import type { IncomingMessage, ServerResponse } from 'node:http';
import { MAX_BODY_CHARS } from './config.ts';

/** An error safe to expose to callers, with HTTP status, stable error code, and optional payload. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra?: Record<string, unknown>;

  constructor(
    status: number,
    message: string,
    code = defaultCode(status),
    extra?: Record<string, unknown>,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

function defaultCode(status: number): string {
  if (status === 400) return 'BAD_REQUEST';
  if (status === 401) return 'AUTH_REQUIRED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status === 413) return 'PAYLOAD_TOO_LARGE';
  if (status === 415) return 'UNSUPPORTED_MEDIA_TYPE';
  if (status === 429) return 'TOO_MANY_REQUESTS';
  return 'INTERNAL_ERROR';
}

export const errorMessage = (error: unknown, fallback = 'Request failed') =>
  error instanceof Error && error.message ? error.message : fallback;

export async function readJson(req: IncomingMessage, limit = MAX_BODY_CHARS): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer);
    totalBytes += buf.length;
    if (totalBytes > limit) throw new HttpError(413, 'Request too large');
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'Request body is not valid JSON');
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown) {
  if (res.destroyed || res.headersSent) return;
  res
    .writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(JSON.stringify(body));
}

export function sendHttpError(res: ServerResponse, error: unknown, fallbackStatus = 500) {
  if (error instanceof HttpError) {
    sendJson(res, error.status, {
      error: error.message,
      code: error.code,
      ...error.extra,
    });
    return;
  }
  sendJson(res, fallbackStatus, {
    error: errorMessage(error),
    code: defaultCode(fallbackStatus),
  });
}
