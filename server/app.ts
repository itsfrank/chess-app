import { Chess } from 'chess.js';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { ServerEvent, SettingsInfo, Totals } from '../shared/protocol.ts';
import { AgentSession } from './agent.ts';
import { resolveAuthUser, type AuthOptions } from './auth.ts';
import { eventLine, type ChatService } from './chat.ts';
import { listGames } from './chesscom.ts';
import { MAX_PGN_CHARS } from './config.ts';
import { DrillStore } from './drills.ts';
import { parseReviewRequest, type GameReviewService } from './game-review.ts';
import { errorMessage, HttpError, readJson, sendJson } from './http.ts';
import { explore } from './lichess.ts';
import type { MaiaOpponent } from './opponent.ts';
import { isAllowedOrigin } from './origin.ts';
import type { ProfileService } from './profile.ts';
import type { Replay } from './recording.ts';
import type { RepertoireService } from './repertoires.ts';
import { SettingsStore } from './settings.ts';
import { parseChatRequest } from './snapshot.ts';
import { serveStatic } from './static.ts';
import { analyze } from './stockfish.ts';

export type AppOptions = {
  lifetime: Totals;
  /** Live chat; absent when serving a recording. */
  chat?: ChatService;
  /** When set, chat turns are answered from this recording and nothing else runs. */
  replay?: Replay;
  opponent?: MaiaOpponent;
  repertoires?: RepertoireService;
  gameReview?: GameReviewService;
  profile?: ProfileService;
  /** Kept in memory only when omitted. */
  drills?: DrillStore;
  /** Kept in memory only when omitted. */
  settings?: SettingsStore;
  /** Kept in memory only when omitted. */
  agent?: AgentSession;
  /** Forward-auth settings; defaults to disabled in direct unit tests. */
  auth?: AuthOptions;
  /** Extra allowed browser origins (e.g. `https://chess.frk.gg`). */
  allowedOrigins?: ReadonlySet<string>;
  /** Whether loopback `http://127.0.0.1|localhost` origins are accepted. */
  allowLoopbackOrigin?: boolean;
  /** When set, serves the built frontend (`dist/`) on non-`/api/*` GET/HEAD routes. */
  staticDir?: string;
};

const statusOf = (error: unknown, fallback: number) =>
  error instanceof HttpError ? error.status : fallback;

/** The HTTP API (and optional built frontend): usage, analysis, opponent, chat, drills, repertoires, and agent board. */
export function createApp(options: AppOptions): Server {
  const { lifetime, chat, replay, opponent, repertoires, gameReview, profile } = options;
  const settings = options.settings ?? new SettingsStore();
  const drills = options.drills ?? new DrillStore();
  const agent = options.agent ?? new AgentSession();
  const auth: AuthOptions = options.auth ?? { required: false };
  const allowedOrigins = options.allowedOrigins;
  const allowLoopbackOrigin = options.allowLoopbackOrigin ?? true;
  const staticDir = options.staticDir;
  const usage = (res: ServerResponse) =>
    sendJson(res, 200, { lifetime: replay?.initialLifetime ?? lifetime });

  /** Answers with JSON from `respond`, whose signal aborts if the client goes away. */
  const json = async (res: ServerResponse, respond: (signal: AbortSignal) => Promise<unknown>) => {
    const controller = new AbortController();
    const onClose = () => controller.abort();
    res.on('close', onClose);
    try {
      sendJson(res, 200, await respond(controller.signal));
    } catch (error) {
      sendJson(res, statusOf(error, 502), { message: errorMessage(error) });
    } finally {
      res.off('close', onClose);
    }
  };

  const opponentMove = (req: IncomingMessage, res: ServerResponse) => {
    if (!opponent) {
      return sendJson(res, 409, { message: 'Opponent play is unavailable during offline replay.' });
    }
    return json(res, async signal => opponent.move(await readJson(req), signal));
  };

  /** Engine lines or explorer statistics for the position shown in the analysis panel. */
  const position =
    (lookup: (fen: string, signal: AbortSignal) => Promise<unknown>) =>
    (req: IncomingMessage, res: ServerResponse) =>
      json(res, async signal => lookup(parseFen(await readJson(req)), signal));
  const analysis = position((fen, signal) =>
    analyze(fen, [], signal, undefined, settings.current.analysisSeconds * 1000),
  );

  /** `GET` reads the settings and the models to choose from; `PUT` changes some of them. */
  const appSettings = (req: IncomingMessage, res: ServerResponse) =>
    json(res, async (): Promise<SettingsInfo> => {
      // Without a model listing, as during a replay, any model id is taken on trust.
      const models = (await chat?.models().catch(() => [])) ?? [];
      if (req.method === 'PUT') {
        settings.update(
          await readJson(req),
          models.map(model => model.id),
        );
      }
      return { settings: settings.current, models };
    });
  const explorer = position((fen, signal) => explore(fen, {}, signal));

  /** `/api/chesscom/games?username=…&before=…`: a page of the player's recent games. */
  const games = (req: IncomingMessage, res: ServerResponse) =>
    json(res, signal => {
      const query = new URL(req.url!, 'http://localhost').searchParams;
      const before = query.get('before');
      return listGames(query.get('username') ?? '', before ? Number(before) : undefined, signal);
    });

  /** `/api/profile?username=…&refresh=1`: cross-game patterns from recent games and cached reviews. */
  const playerProfile = (req: IncomingMessage, res: ServerResponse) =>
    json(res, async signal => {
      if (!profile) throw new HttpError(503, 'Player profile is unavailable');
      const query = new URL(req.url!, 'http://localhost').searchParams;
      const username = query.get('username') ?? settings.current.chesscomUsername;
      return profile.get(username, signal, query.get('refresh') === '1');
    });

  /** Streams a game's review as NDJSON: the engine's verdict on each position, and its book depth. */
  const review = async (req: IncomingMessage, res: ServerResponse) => {
    const controller = new AbortController();
    const onClose = () => controller.abort();
    res.on('close', onClose);
    try {
      if (!gameReview) throw new HttpError(503, 'Game review is unavailable');
      const { moves, refresh } = parseReviewRequest(await readJson(req));
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache' });
      const line = (value: object) => res.write(JSON.stringify(value) + '\n');
      line({ depth: gameReview.configuredDepth });
      await gameReview.evaluate(
        moves,
        controller.signal,
        (ply, result, stale) => line({ ply, ...result, stale }),
        book => line({ book }),
        refresh,
      );
    } catch (error) {
      if (!res.headersSent) sendJson(res, statusOf(error, 502), { message: errorMessage(error) });
      else if (!controller.signal.aborted)
        res.write(JSON.stringify({ error: errorMessage(error) }) + '\n');
    } finally {
      res.off('close', onClose);
      res.end();
    }
  };

  /** `/api/repertoires`, `/api/repertoires/:id` and `/api/repertoires/:id/:action`. */
  const repertoire = (req: IncomingMessage, res: ServerResponse) =>
    json(res, async () => {
      if (!repertoires) throw new HttpError(503, 'Repertoires are unavailable');
      const [id, action] = req.url!.split('/').slice(3);
      const route = `${req.method} ${id ? (action ?? ':id') : ''}`.trim();
      if (route === 'GET') return repertoires.list();
      if (route === 'POST') return repertoires.import(await readJson(req, MAX_PGN_CHARS));
      if (route === 'GET :id') return repertoires.report(id);
      if (route === 'DELETE :id') return repertoires.remove(id) ?? {};
      if (req.method !== 'POST') throw new HttpError(404, 'Not found');
      const body = ((await readJson(req)) ?? {}) as Record<string, unknown>;
      if (action === 'accept') return repertoires.accept(id, body.findingId);
      if (action === 'revert') return repertoires.revert(id, body.changeId);
      if (action === 'dismiss') return repertoires.dismiss(id, body.findingId, body.dismissed);
      if (action === 'analyze') return repertoires.analyze(id, body.ratings);
      if (action === 'games') return repertoires.syncGames(id, body.username);
      if (action === 'stop') return repertoires.stop(id) ?? repertoires.report(id);
      throw new HttpError(404, 'Not found');
    });

  /** `/api/drills`, `/api/drills/:id`, and `/api/drills/:id/review`. */
  const drillRoutes = (req: IncomingMessage, res: ServerResponse) =>
    json(res, async () => {
      const [id, action] = req.url!.split('?')[0].split('/').slice(3);
      const route = `${req.method} ${id ? (action ?? ':id') : ''}`.trim();
      if (route === 'GET') return drills.list();
      if (route === 'POST') return drills.addMany(await readJson(req));
      if (route === 'DELETE :id') return drills.remove(id);
      if (route === 'POST review') return drills.review(id, await readJson(req));
      throw new HttpError(404, 'Not found');
    });

  /** Live SSE stream of `AgentState` updates for the browser Agent mode (and external listeners). */
  const agentStream = (res: ServerResponse) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const send = (state: unknown) => {
      if (!res.destroyed) res.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
    };
    const unsubscribe = agent.subscribe(send);
    send(agent.snapshot());
    const keepalive = setInterval(() => {
      if (!res.destroyed) res.write(': keepalive\n\n');
    }, 20_000);
    res.on('close', () => {
      clearInterval(keepalive);
      unsubscribe();
    });
  };

  /** `/api/agent` and `/api/agent/:action`: live board control for external agents. */
  const agentRoutes = (req: IncomingMessage, res: ServerResponse) => {
    const parsed = new URL(req.url!, 'http://localhost');
    const [action, extra] = parsed.pathname.split('/').slice(3);
    if (req.method === 'GET' && action === 'stream' && !extra) {
      agentStream(res);
      return;
    }
    void json(res, async signal => {
      if (extra) throw new HttpError(404, 'Not found');
      const key = `${req.method} ${action ?? ''}`.trim();
      if (key === 'GET' || key === 'GET state') return agent.snapshot();
      if (key === 'POST state' || key === 'PUT state') return agent.setState(await readJson(req));
      if (key === 'POST move') return agent.playMove(await readJson(req));
      if (key === 'POST arrows') return agent.setArrows(await readJson(req));
      if (key === 'POST lines') return agent.setLines(await readJson(req));
      if (key === 'POST navigate') return agent.navigate(await readJson(req));
      if (key === 'POST reset') return agent.reset();
      if (key === 'GET events') {
        const since = parseNonNegativeInt(parsed.searchParams.get('since'), 0, 'since');
        const actor = parseActorFilter(parsed.searchParams.get('actor'), 'any');
        const snap = agent.snapshot();
        return { seq: snap.seq, version: snap.version, events: agent.eventsSince(since, actor) };
      }
      if (key === 'GET wait') {
        const since = parseNonNegativeInt(
          parsed.searchParams.get('since'),
          agent.snapshot().seq,
          'since',
        );
        const timeout = parseNonNegativeInt(parsed.searchParams.get('timeout'), 30_000, 'timeout');
        const actor = parseActorFilter(parsed.searchParams.get('actor'), 'user');
        return agent.waitForEvent(since, timeout, actor, signal);
      }
      throw new HttpError(404, 'Not found');
    });
  };

  const chatTurn = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const request = parseChatRequest(await readJson(req));
      if (replay) {
        const events = replay.next(request);
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'X-Chess-Replay': 'true' });
        res.end(events.map(eventLine).join(''));
      } else if (chat) {
        await chat.handle(request, res);
      } else {
        throw new HttpError(503, 'Chat is unavailable');
      }
    } catch (error) {
      // Only reached before the stream starts; mid-stream failures are sent as events.
      sendError(res, statusOf(error, 400), errorMessage(error));
    }
  };

  return createServer((req, res) => {
    const url = req.url ?? '/';
    const route = `${req.method} ${url}`;
    if (route === 'GET /healthz' || route === 'HEAD /healthz') {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (!isAllowedOrigin(req.headers.origin, allowedOrigins, allowLoopbackOrigin)) {
      sendError(res, 403, 'Request origin is not allowed.');
      return;
    }
    const authUser = resolveAuthUser(req.headers, auth);
    if (!authUser) {
      if (url.startsWith('/api/')) {
        sendJson(res, 401, { message: 'Authentication required' });
      } else {
        res
          .writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' })
          .end('Authentication required');
      }
      return;
    }

    if (route === 'GET /api/me') sendJson(res, 200, authUser);
    else if (route === 'GET /api/usage') usage(res);
    else if (route === 'GET /api/settings' || route === 'PUT /api/settings')
      void appSettings(req, res);
    else if (route === 'POST /api/analysis') void analysis(req, res);
    else if (route === 'POST /api/explorer') void explorer(req, res);
    else if (route === 'POST /api/opponent') void opponentMove(req, res);
    else if (route === 'POST /api/chat') void chatTurn(req, res);
    else if (/^GET \/api\/chesscom\/games(\?|$)/.test(route)) void games(req, res);
    else if (/^GET \/api\/profile(\?|$)/.test(route)) void playerProfile(req, res);
    else if (route === 'POST /api/games/review') void review(req, res);
    else if (/^\/api\/repertoires(\/|$)/.test(url)) void repertoire(req, res);
    else if (/^\/api\/drills(\/|$|\?)/.test(url)) void drillRoutes(req, res);
    else if (/^\/api\/agent(\/|$|\?)/.test(url)) agentRoutes(req, res);
    else if (staticDir && serveStatic(req, res, staticDir)) return;
    else res.writeHead(404).end();
  });
}

function sendError(res: ServerResponse, status: number, message: string) {
  if (res.destroyed || res.headersSent) return;
  const event: ServerEvent = { type: 'error', message };
  res.writeHead(status, { 'Content-Type': 'application/x-ndjson' }).end(eventLine(event));
}

function parseFen(body: unknown): string {
  const fen = (body as { fen?: unknown } | null)?.fen;
  try {
    if (typeof fen === 'string') return new Chess(fen).fen();
  } catch {
    // Reported below.
  }
  throw new HttpError(400, 'Invalid position');
}

function parseNonNegativeInt(raw: string | null, fallback: number, name: string): number {
  if (raw === null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new HttpError(400, `${name} must be a non-negative integer`);
  }
  return value;
}

function parseActorFilter(raw: string | null, fallback: 'user' | 'agent' | 'any') {
  if (raw === null || raw === '') return fallback;
  if (raw === 'user' || raw === 'agent' || raw === 'any') return raw;
  throw new HttpError(400, 'actor must be "user", "agent", or "any"');
}
