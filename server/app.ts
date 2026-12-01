import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { OPPONENT_ELOS, type MeInfo, type OpponentStatus } from '../shared/protocol.ts';
import type { SessionActor, SessionState } from '../shared/session.ts';
import { resolveAuthUser, type AuthOptions, type AuthUser } from './auth.ts';
import { IS_PRODUCTION, STREAM_KEEPALIVE_MS, STREAM_MAX_LIFETIME_MS } from './config.ts';
import { HttpError, readJson, sendHttpError, sendJson } from './http.ts';
import { MaiaOpponent } from './opponent.ts';
import { isAllowedOrigin } from './origin.ts';
import { parseActorFilter, parseEventTypes, parseWaitParam, SessionManager } from './sessions.ts';
import { UserSettingsStore } from './settings.ts';
import { SparStore } from './spar.ts';
import { serveStatic } from './static.ts';

const HELP_MD_PATH = fileURLToPath(new URL('./help.md', import.meta.url));
const HELP_MD = readFileSync(HELP_MD_PATH, 'utf8');
const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const OWNER_ONLY_SECTION = /<!-- owner-only -->\n?([\s\S]*?)<!-- \/owner-only -->\n*/g;

/** The help markdown for `role`: owner-only sections are kept for the owner and dropped otherwise. */
export function helpForRole(markdown: string, role: AuthUser['role']): string {
  return markdown.replace(OWNER_ONLY_SECTION, (_, body: string) =>
    role === 'owner' ? `${body.trimEnd()}\n\n` : '',
  );
}

export type AppOptions = {
  settings?: UserSettingsStore;
  sessions?: SessionManager;
  opponent?: MaiaOpponent;
  spar?: SparStore;
  /** Forward-auth settings; defaults to dev-bypass in direct unit tests unless specified. */
  auth?: AuthOptions;
  /** Extra allowed browser origins (e.g. `https://chess.frk.gg`). */
  allowedOrigins?: ReadonlySet<string>;
  /** Whether loopback `http://127.0.0.1|localhost` origins are accepted. */
  allowLoopbackOrigin?: boolean;
  /** When set, serves the built frontend (`dist/`) on non-`/api/*` GET/HEAD routes. */
  staticDir?: string;
  /** Whether to require Origin + JSON Content-Type on cookie-authenticated (`session`) mutations. */
  strictSessionCsrf?: boolean;
};

/** HTTP API + static frontend for the live multi-session chess board workspace. */
export function createApp(options: AppOptions = {}): Server {
  const settings = options.settings ?? new UserSettingsStore();
  const sessions = options.sessions ?? new SessionManager();
  const opponent = options.opponent ?? new MaiaOpponent();
  const spar = options.spar ?? new SparStore();
  const auth: AuthOptions = options.auth ?? { required: false };
  const allowedOrigins = options.allowedOrigins;
  const allowLoopbackOrigin = options.allowLoopbackOrigin ?? true;
  const staticDir = options.staticDir;
  const strictSessionCsrf = options.strictSessionCsrf ?? auth.required;

  const actorOf = (user: AuthUser): SessionActor => (user.authMethod === 'key' ? 'agent' : 'user');

  const requireSessionMethod = (user: AuthUser) => {
    if (user.authMethod !== 'session') {
      throw new HttpError(403, 'This action requires a browser session', 'SESSION_ONLY');
    }
  };

  /** Spar records and ranked play are for the account owner only. */
  const requireOwner = (user: AuthUser) => {
    if (user.role !== 'owner') {
      throw new HttpError(403, 'Spar records are only available to the owner', 'OWNER_ONLY');
    }
  };

  /** Runs an async JSON handler with AbortController wired strictly to `res.on('close')`. */
  const json = async (res: ServerResponse, respond: (signal: AbortSignal) => Promise<unknown>) => {
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', onClose);
    try {
      sendJson(res, 200, await respond(controller.signal));
    } catch (error) {
      sendHttpError(res, error, 500);
    } finally {
      res.off('close', onClose);
    }
  };

  const sessionStream = (user: AuthUser, sessionId: string, res: ServerResponse) => {
    let unsubscribe: (() => void) | undefined;
    let keepalive: NodeJS.Timeout | undefined;
    let lifetime: NodeJS.Timeout | undefined;

    const cleanup = () => {
      if (keepalive) clearInterval(keepalive);
      if (lifetime) clearTimeout(lifetime);
      unsubscribe?.();
      unsubscribe = undefined;
    };

    try {
      const initial = sessions.get(user.id, sessionId, false);
      const send = (state: SessionState) => {
        if (!res.destroyed && !res.writableEnded) {
          res.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
        }
      };
      unsubscribe = sessions.subscribe(user.id, sessionId, {
        send,
        close: () => {
          cleanup();
          if (!res.destroyed && !res.writableEnded) res.end();
        },
      });
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      send(initial);
      keepalive = setInterval(() => {
        if (!res.destroyed && !res.writableEnded) res.write(': keepalive\n\n');
      }, STREAM_KEEPALIVE_MS);
      lifetime = setTimeout(() => {
        cleanup();
        if (!res.destroyed && !res.writableEnded) res.end();
      }, STREAM_MAX_LIFETIME_MS);
      res.on('close', cleanup);
    } catch (error) {
      cleanup();
      sendHttpError(res, error, 500);
    }
  };

  const handleSessions = (user: AuthUser, req: IncomingMessage, res: ServerResponse) => {
    const parsed = new URL(req.url!, 'http://localhost');
    const [, , , id, action, subId, subAction, extra] = parsed.pathname.split('/');
    if (extra) {
      sendHttpError(res, new HttpError(404, 'Not found'));
      return;
    }

    if (req.method === 'GET' && id && action === 'stream' && !subId) {
      sessionStream(user, id, res);
      return;
    }

    void json(res, async signal => {
      const actor = actorOf(user);
      if (!id) {
        if (req.method === 'GET') return { sessions: sessions.list(user.id) };
        if (req.method === 'POST') return sessions.create(user.id, await readJson(req));
        throw new HttpError(404, 'Not found');
      }

      if (!action) {
        if (req.method === 'GET') {
          return sessions.get(user.id, id, parsed.searchParams.get('include') === 'events');
        }
        if (req.method === 'DELETE') {
          requireSessionMethod(user);
          const rawVer = parsed.searchParams.get('expectedVersion');
          const ver = rawVer === null ? NaN : Number(rawVer);
          if (!Number.isInteger(ver) || ver < 1) {
            throw new HttpError(400, 'expectedVersion query parameter must be a positive integer');
          }
          return sessions.remove(user.id, id, ver);
        }
        throw new HttpError(404, 'Not found');
      }

      if (req.method === 'POST' && action === 'message' && subId && subAction === 'retry') {
        return sessions.retryMessageDelivery(user.id, id, subId);
      }
      if (subId || subAction) {
        throw new HttpError(404, 'Not found');
      }

      if (req.method === 'POST' && action === 'state') {
        return sessions.setState(user.id, id, await readJson(req), actor);
      }
      if (req.method === 'POST' && action === 'move') {
        return sessions.playMove(user.id, id, await readJson(req), actor);
      }
      if (req.method === 'POST' && action === 'navigate') {
        return sessions.navigate(user.id, id, await readJson(req), actor);
      }
      if (req.method === 'POST' && action === 'message') {
        return sessions.sendMessage(user.id, id, await readJson(req), actor);
      }
      if (req.method === 'POST' && action === 'quiz') {
        return sessions.quizAction(user.id, id, await readJson(req), actor);
      }
      if (req.method === 'PUT' && action === 'webhook') {
        return sessions.setWebhook(user.id, id, await readJson(req));
      }
      if (req.method === 'DELETE' && action === 'webhook') {
        const rawVer = parsed.searchParams.get('expectedVersion');
        const ver = rawVer === null ? undefined : Number(rawVer);
        if (ver !== undefined && (!Number.isInteger(ver) || ver < 1)) {
          throw new HttpError(400, 'expectedVersion query parameter must be a positive integer');
        }
        return sessions.deleteWebhook(user.id, id, ver);
      }
      if (req.method === 'GET' && action === 'events') {
        return sessions.readOrWaitEvents(user.id, id, {
          since: parsed.searchParams.get('since'),
          waitMs: parseWaitParam(parsed.searchParams.get('wait')),
          actor: parseActorFilter(parsed.searchParams.get('actor')),
          types: parseEventTypes(parsed.searchParams.get('types')),
          signal,
        });
      }
      throw new HttpError(404, 'Not found');
    });
  };

  return createServer((req, res) => {
    const rawUrl = req.url ?? '/';
    const parsed = new URL(rawUrl, 'http://localhost');
    const pathname = parsed.pathname;
    const method = req.method ?? 'GET';

    if ((method === 'GET' || method === 'HEAD') && pathname === '/healthz') {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (!isAllowedOrigin(req.headers.origin, allowedOrigins, allowLoopbackOrigin)) {
      sendHttpError(res, new HttpError(403, 'Request origin is not allowed', 'ORIGIN_NOT_ALLOWED'));
      return;
    }

    const authUser = resolveAuthUser(req.headers, auth);
    if (!authUser) {
      if (pathname.startsWith('/api/')) {
        sendHttpError(res, new HttpError(401, 'Authentication required', 'AUTH_REQUIRED'));
      } else {
        res
          .writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' })
          .end('Authentication required');
      }
      return;
    }

    // Cookie-authenticated (`session`) mutations enforce explicit Origin + JSON Content-Type.
    if (
      authUser.authMethod === 'session' &&
      MUTATION_METHODS.has(method) &&
      pathname.startsWith('/api/')
    ) {
      if (strictSessionCsrf && !req.headers.origin) {
        sendHttpError(
          res,
          new HttpError(403, 'Origin header required for browser mutations', 'ORIGIN_REQUIRED'),
        );
        return;
      }
      if (method !== 'DELETE') {
        const contentType = req.headers['content-type'] ?? '';
        const hasBody =
          req.headers['transfer-encoding'] !== undefined ||
          (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0');
        if (hasBody && !contentType.toLowerCase().includes('application/json')) {
          sendHttpError(
            res,
            new HttpError(415, 'Content-Type must be application/json', 'UNSUPPORTED_MEDIA_TYPE'),
          );
          return;
        }
      }
    }

    if (method === 'GET' && pathname === '/api/help') {
      const helpMarkdown = IS_PRODUCTION ? HELP_MD : readFileSync(HELP_MD_PATH, 'utf8');
      res
        .writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Cache-Control': 'no-cache',
        })
        .end(helpForRole(helpMarkdown, authUser.role));
      return;
    }

    if (method === 'GET' && pathname === '/api/me') {
      const me: MeInfo = {
        id: authUser.id,
        user: authUser.user,
        email: authUser.email,
        role: authUser.role,
        authMethod: authUser.authMethod,
        devMode: !auth.required,
      };
      sendJson(res, 200, me);
      return;
    }

    if (pathname === '/api/settings' && (method === 'GET' || method === 'PUT')) {
      void json(res, async () => {
        // Both GET and PUT are browser-only so API keys cannot read arbitrary settings or flip toggles.
        requireSessionMethod(authUser);
        if (method === 'PUT') return settings.update(authUser.id, await readJson(req));
        return settings.get(authUser.id);
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/lichess-token') {
      try {
        const userSettings = settings.get(authUser.id);
        if (!userSettings.shareLichessTokenWithAgents) {
          throw new HttpError(
            403,
            'Lichess token sharing with agents is disabled in Settings',
            'LICHESS_TOKEN_SHARING_DISABLED',
          );
        }
        if (!userSettings.lichessToken) {
          throw new HttpError(
            404,
            'No Lichess token is configured in Settings',
            'LICHESS_TOKEN_NOT_CONFIGURED',
          );
        }
        res
          .writeHead(200, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
          })
          .end(userSettings.lichessToken);
      } catch (error) {
        sendHttpError(res, error, 500);
      }
      return;
    }

    if (method === 'GET' && pathname === '/api/opponent/status') {
      const status: OpponentStatus = {
        maiaAvailable: opponent.isAvailable(),
        elos: OPPONENT_ELOS,
      };
      sendJson(res, 200, status);
      return;
    }

    if (method === 'POST' && pathname === '/api/opponent/move') {
      void json(res, async signal => opponent.move(await readJson(req), signal));
      return;
    }

    if (pathname === '/api/spar/games' || pathname.startsWith('/api/spar/')) {
      void json(res, async () => {
        requireOwner(authUser);
        const [, , , resource, id, extra] = pathname.split('/');
        if (extra) throw new HttpError(404, 'Not found');
        if (resource === 'rating' && !id && method === 'GET') return spar.ratings(authUser.id);
        if (resource !== 'games') throw new HttpError(404, 'Not found');
        if (!id) {
          if (method === 'GET') return spar.list(authUser.id);
          if (method === 'POST') return spar.start(authUser.id, await readJson(req));
        } else if (id === 'active' && method === 'GET') {
          return { game: spar.active(authUser.id, parsed.searchParams.get('sessionId') ?? '') };
        } else if (method === 'PATCH') {
          return spar.update(authUser.id, id, await readJson(req));
        }
        throw new HttpError(404, 'Not found');
      });
      return;
    }

    if (pathname === '/api/sessions' || pathname.startsWith('/api/sessions/')) {
      handleSessions(authUser, req, res);
      return;
    }

    if (staticDir && serveStatic(req, res, staticDir)) return;

    if (pathname.startsWith('/api/')) {
      sendHttpError(res, new HttpError(404, 'Not found'));
    } else {
      res.writeHead(404).end();
    }
  });
}
