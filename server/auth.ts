import type { IncomingHttpHeaders } from 'node:http';

export type AuthRole = 'owner' | 'member';

export type AuthUser = {
  id: string;
  user: string;
  email: string;
  role: AuthRole;
};

export type AuthOptions = {
  /** When true, requests without valid `X-Auth-*` headers are rejected with 401. */
  required: boolean;
  /** Identity used when `required` is false and no `X-Auth-*` headers are present. */
  devUser?: AuthUser;
};

export const DEV_AUTH_USER: AuthUser = {
  id: '0',
  user: 'dev',
  email: 'dev@localhost',
  role: 'owner',
};

function headerValue(headers: IncomingHttpHeaders, name: string): string {
  const raw = headers[name];
  if (typeof raw === 'string') return raw.trim();
  if (Array.isArray(raw) && raw.length > 0) return raw[0].trim();
  return '';
}

/**
 * Reads the forward-auth headers injected by frkgg's Caddy gateway
 * (`X-Auth-Id`, `X-Auth-User`, `X-Auth-Email`, `X-Auth-Role`).
 */
export function extractAuthUser(headers: IncomingHttpHeaders): AuthUser | null {
  const id = headerValue(headers, 'x-auth-id');
  const user = headerValue(headers, 'x-auth-user');
  const email = headerValue(headers, 'x-auth-email');
  const role = headerValue(headers, 'x-auth-role');
  if (!id || !user) return null;
  if (role !== 'owner' && role !== 'member') return null;
  return { id, user, email, role };
}

/**
 * Resolves the caller's identity for a request. Always honors valid `X-Auth-*`
 * headers; falls back to `devUser` only when auth is not required.
 */
export function resolveAuthUser(
  headers: IncomingHttpHeaders,
  options: AuthOptions,
): AuthUser | null {
  const forwarded = extractAuthUser(headers);
  if (forwarded) return forwarded;
  if (options.required) return null;
  return options.devUser ?? DEV_AUTH_USER;
}
