import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { parseAllowedOrigins } from './origin.ts';

/** Persistent state root: per-user settings and live board sessions under `/users/<authId>/`. */
export const DATA_DIR = process.env.DATA_DIR || fileURLToPath(new URL('../.data', import.meta.url));
export const STATIC_DIR =
  process.env.STATIC_DIR || fileURLToPath(new URL('../dist', import.meta.url));
export const USERS_DIR = join(DATA_DIR, 'users');
export const MAIA_DIR = process.env.MAIA_DIR || join(DATA_DIR, 'maia3-spike');

export const HOST = process.env.HOST || '127.0.0.1';
export const PORT = Number(process.env.PORT || 3001);
export const IS_PRODUCTION = process.env.NODE_ENV === 'production';

/** Dev-only bypass for standalone local development; never honored when NODE_ENV=production. */
export const DEV_AUTH_BYPASS = !IS_PRODUCTION && process.env.DEV_AUTH_BYPASS === 'true';
export const ALLOWED_ORIGINS = parseAllowedOrigins(process.env.ALLOWED_ORIGINS);

export const MAX_BODY_CHARS = 512_000;
export const MAX_SESSIONS_PER_USER = 50;
export const MAX_EVENTS_RETAINED = 500;
export const MAX_WAIT_MS = 45_000;
export const DEFAULT_WAIT_MS = 25_000;
export const MAX_STREAMS_PER_USER = 6;
export const MAX_WAITS_PER_USER = 4;
export const STREAM_MAX_LIFETIME_MS = 60 * 60 * 1000;
export const STREAM_KEEPALIVE_MS = 20_000;
