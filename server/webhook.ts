import { createHmac, randomBytes } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { SessionMessage } from '../shared/session.ts';
import { HttpError } from './http.ts';

const MAX_WEBHOOK_URL_LENGTH = 2048;
const WEBHOOK_TIMEOUT_MS = 5000;

export type WebhookTarget = {
  url: string;
  secret?: string;
};

export type WebhookMessagePayload = {
  event: 'user.message';
  deliveryId: string;
  sessionId: string;
  version: number;
  seq: number;
  sentAt: string;
  message: {
    id: string;
    at: string;
    actor: SessionMessage['actor'];
    text: string;
    citations?: string[];
    shownFen: string;
    ply: number;
    positionLabel: string;
    activeLine: SessionMessage['context']['activeLine'];
    proseLine?: SessionMessage['context']['proseLine'];
    userMoves: string[];
    userArrows: SessionMessage['context']['userArrows'];
    userHighlights: SessionMessage['context']['userHighlights'];
  };
};

export type WebhookDeliveryResult = {
  ok: boolean;
  httpStatus?: number;
  error?: string;
};

export type WebhookDeliverOptions = {
  allowLoopback?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  lookupImpl?: (hostname: string) => Promise<readonly { address: string }[]>;
};

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function stripBrackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && parts[2] === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmark range
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

/** Returns true if `rawIp` is loopback, RFC1918, link-local, metadata, ULA, or multicast. */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = stripBrackets(rawIp.trim().toLowerCase());
  const version = isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version !== 6) return true;

  if (ip === '::' || ip === '::1') return true;
  if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // fc00::/7 ULA
  if (/^fe[89ab]/.test(ip)) return true; // fe80::/10 link-local
  if (ip.startsWith('ff')) return true; // multicast

  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (ip.startsWith('::ffff:')) {
    const rest = ip.slice('::ffff:'.length);
    if (isIP(rest) === 4) return isPrivateIpv4(rest);
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1]!, 16);
      const lo = parseInt(hexMatch[2]!, 16);
      const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateIpv4(v4);
    }
    return true;
  }

  return false;
}

/** Validates a webhook URL syntax and protocol/host guardrails. */
export function validateWebhookUrl(rawUrl: string, allowLoopback = false): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_WEBHOOK_URL_LENGTH) {
    throw new HttpError(400, 'webhook url must be a non-empty URL (max 2048 chars)');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HttpError(400, 'webhook url is not a valid URL');
  }
  if (parsed.username || parsed.password) {
    throw new HttpError(400, 'webhook url must not include embedded credentials');
  }

  const host = stripBrackets(parsed.hostname.toLowerCase());
  const isLoopback = LOOPBACK_HOSTS.has(host) || host.startsWith('127.');

  if (parsed.protocol === 'https:') {
    if (!allowLoopback) {
      if (
        isLoopback ||
        host.endsWith('.localhost') ||
        host.endsWith('.local') ||
        host.endsWith('.internal')
      ) {
        throw new HttpError(400, 'webhook url must target a public host');
      }
      if (isIP(host) && isPrivateOrReservedIp(host)) {
        throw new HttpError(400, 'webhook url must not target a private or reserved IP');
      }
    }
    return parsed;
  }

  if (parsed.protocol === 'http:' && allowLoopback && isLoopback) {
    return parsed;
  }

  throw new HttpError(
    400,
    allowLoopback
      ? 'webhook url must use https:// (or http://localhost in dev)'
      : 'webhook url must use https://',
  );
}

/** Redacts long path tokens and query parameters so secrets in webhook URLs are never exposed. */
export function redactWebhookUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const segments = parsed.pathname.split('/').map(seg => {
      if (!seg || seg.length <= 8) return seg;
      return `…${seg.slice(-4)}`;
    });
    const path = segments.join('/') || '/';
    return `${parsed.origin}${path}`;
  } catch {
    return 'configured';
  }
}

/** Computes a standard `sha256=<hex>` HMAC signature over raw request bytes. */
export function signWebhookPayload(secret: string, rawBody: string): string {
  const digest = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  return `sha256=${digest}`;
}

export function generateDeliveryId(): string {
  return randomBytes(12).toString('hex');
}

/** Delivers a signed JSON webhook POST with SSRF DNS checks, no redirects, and bounded timeout. */
export async function deliverWebhook(
  target: WebhookTarget,
  payload: WebhookMessagePayload,
  options: WebhookDeliverOptions = {},
): Promise<WebhookDeliveryResult> {
  const allowLoopback = options.allowLoopback ?? false;
  const timeoutMs = options.timeoutMs ?? WEBHOOK_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const lookupImpl =
    options.lookupImpl ?? ((hostname: string) => dnsLookup(hostname, { all: true }));

  let parsed: URL;
  try {
    parsed = validateWebhookUrl(target.url, allowLoopback);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Invalid webhook URL' };
  }

  if (!allowLoopback) {
    const host = stripBrackets(parsed.hostname.toLowerCase());
    if (!isIP(host)) {
      try {
        const records = await lookupImpl(host);
        if (!records.length || records.some(r => isPrivateOrReservedIp(r.address))) {
          return { ok: false, error: 'Webhook host resolved to a private or non-public IP' };
        }
      } catch {
        return { ok: false, error: 'Could not resolve webhook hostname' };
      }
    }
  }

  const rawBody = JSON.stringify(payload);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'chess-app-webhook/1.0',
    'X-Chess-Event': payload.event,
    'X-Chess-Delivery': payload.deliveryId,
  };
  if (target.secret) {
    headers['X-Chess-Signature'] = signWebhookPayload(target.secret, rawBody);
  }

  try {
    const response = await fetchImpl(parsed.toString(), {
      method: 'POST',
      headers,
      body: rawBody,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) {
      return { ok: true, httpStatus: response.status };
    }
    return {
      ok: false,
      httpStatus: response.status,
      error: `Webhook returned HTTP ${response.status}`,
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.name === 'TimeoutError'
          ? 'Webhook timed out'
          : error.message
        : 'Webhook request failed';
    return { ok: false, error: message.slice(0, 160) };
  }
}
