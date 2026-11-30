import type { IncomingHttpHeaders } from 'node:http';
import type { AuthMethod, AuthRole } from '../shared/protocol.ts';

export type AuthUser = {
  id: string;
  user: string;
  email: string;
  role: AuthRole;
  authMethod: AuthMethod;
  keyId?: string;
};

export type AuthOptions = {
  /** When true (production), valid `X-Auth-*` headers including `X-Auth-Method` are required. */
  required: boolean;
  /** Identity used when `required` is false and no gateway headers or dev bearer token are present. */
  devUser?: AuthUser;
};

export const VALID_USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const DEV_BEARER_FRIEND = /^dev-([A-Za-z0-9_-]{1,40})$/;

export const DEV_AUTH_USER: AuthUser = {
  id: 'dev',
  user: 'dev',
  email: 'dev@localhost',
  role: 'owner',
  authMethod: 'session',
};

function headerValue(headers: IncomingHttpHeaders, name: string): string {
  const raw = headers[name];
  if (typeof raw === 'string') return raw.trim();
  if (Array.isArray(raw) && raw.length > 0) return raw[0].trim();
  return '';
}

/**
 * Reads the forward-auth headers injected by frkgg's Caddy gateway:
 * `X-Auth-Id`, `X-Auth-User`, `X-Auth-Email`, `X-Auth-Role`, `X-Auth-Method`, `X-Auth-Key-Id`.
 */
export function extractAuthUser(headers: IncomingHttpHeaders): AuthUser | null {
  const id = headerValue(headers, 'x-auth-id');
  const user = headerValue(headers, 'x-auth-user');
  const email = headerValue(headers, 'x-auth-email');
  const role = headerValue(headers, 'x-auth-role');
  const method = headerValue(headers, 'x-auth-method');
  const keyId = headerValue(headers, 'x-auth-key-id');

  if (!VALID_USER_ID.test(id) || !user) return null;
  if (role !== 'owner' && role !== 'member') return null;
  if (method !== 'session' && method !== 'key') return null;
  if (method === 'key' && !keyId) return null;

  return {
    id,
    user,
    email,
    role,
    authMethod: method,
    ...(method === 'key' ? { keyId } : {}),
  };
}

/**
 * Local dev convenience: `Authorization: Bearer dev` (or `Bearer dev-<name>`) simulates
 * a gateway-authenticated API key locally when `DEV_AUTH_BYPASS=true` (never in production).
 */
function extractDevBearer(headers: IncomingHttpHeaders): AuthUser | null {
  const raw = headerValue(headers, 'authorization');
  if (!raw.toLowerCase().startsWith('bearer ')) return null;
  const token = raw.slice(7).trim();
  if (token === 'dev') {
    return {
      id: 'dev',
      user: 'dev',
      email: 'dev@localhost',
      role: 'owner',
      authMethod: 'key',
      keyId: 'dev',
    };
  }
  const friend = DEV_BEARER_FRIEND.exec(token);
  if (friend) {
    const name = friend[1];
    return {
      id: name,
      user: name,
      email: `${name}@localhost`,
      role: 'member',
      authMethod: 'key',
      keyId: `dev-${name}`,
    };
  }
  return null;
}

/**
 * Resolves the caller's identity for a request. Always honors valid `X-Auth-*`
 * headers; falls back to dev bearer / `devUser` only when auth is not required.
 */
export function resolveAuthUser(
  headers: IncomingHttpHeaders,
  options: AuthOptions,
): AuthUser | null {
  const forwarded = extractAuthUser(headers);
  if (forwarded) return forwarded;
  if (options.required) return null;
  const devKey = extractDevBearer(headers);
  if (devKey) return devKey;
  return options.devUser ?? DEV_AUTH_USER;
}
