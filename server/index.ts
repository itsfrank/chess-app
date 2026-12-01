import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './app.ts';
import {
  ALLOWED_ORIGINS,
  DEV_AUTH_BYPASS,
  HOST,
  IS_PRODUCTION,
  PORT,
  STATIC_DIR,
  USERS_DIR,
} from './config.ts';
import { MaiaOpponent } from './opponent.ts';
import { SessionManager } from './sessions.ts';
import { UserSettingsStore } from './settings.ts';
import { SparStore } from './spar.ts';

if (IS_PRODUCTION && process.env.DEV_AUTH_BYPASS === 'true') {
  console.warn('Ignoring DEV_AUTH_BYPASS=true in production; X-Auth-* headers remain required.');
}
if (IS_PRODUCTION && ALLOWED_ORIGINS.size === 0) {
  console.warn(
    'ALLOWED_ORIGINS is empty in production; browser requests with an Origin header will be rejected.',
  );
}

const settings = new UserSettingsStore(USERS_DIR);
const sessions = new SessionManager({
  usersDir: USERS_DIR,
  allowLoopbackWebhooks: !IS_PRODUCTION,
});
const opponent = new MaiaOpponent();
const spar = new SparStore(USERS_DIR);
const staticDir = existsSync(join(STATIC_DIR, 'index.html')) ? STATIC_DIR : undefined;

const server = createApp({
  settings,
  sessions,
  opponent,
  spar,
  auth: { required: !DEV_AUTH_BYPASS },
  allowedOrigins: ALLOWED_ORIGINS,
  allowLoopbackOrigin: !IS_PRODUCTION && (DEV_AUTH_BYPASS || ALLOWED_ORIGINS.size === 0),
  staticDir,
  strictSessionCsrf: IS_PRODUCTION,
});

// Keep idle sockets open longer than Node's 5s default to avoid Caddy reverse-proxy 502 races.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

server.listen(PORT, HOST, () => {
  const modes = [
    staticDir ? 'static' : null,
    DEV_AUTH_BYPASS ? 'dev-auth-bypass' : 'forward-auth',
  ].filter(Boolean);
  console.log(`Chess server: http://${HOST}:${PORT} (${modes.join(', ')})`);
});

const shutdown = () => {
  opponent.close();
  sessions.dispose();
  server.close();
  server.closeAllConnections();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
