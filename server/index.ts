import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { AgentSession } from './agent.ts';
import { createApp } from './app.ts';
import { ChatService } from './chat.ts';
import {
  ALLOWED_ORIGINS,
  CLAUDE_BRIDGE,
  DEV_AUTH_BYPASS,
  DRILLS_FILE,
  HOST,
  IS_PRODUCTION,
  PORT,
  SETTINGS_FILE,
  STATIC_DIR,
  splitModel,
} from './config.ts';
import { DrillStore } from './drills.ts';
import { GameReviewService } from './game-review.ts';
import { MaiaOpponent } from './opponent.ts';
import { ProfileService } from './profile.ts';
import { Replay } from './recording.ts';
import { RepertoireService } from './repertoires.ts';
import { SettingsStore } from './settings.ts';
import { loadTotals } from './usage.ts';

if (IS_PRODUCTION && process.env.DEV_AUTH_BYPASS === 'true') {
  console.warn('Ignoring DEV_AUTH_BYPASS=true in production; X-Auth-* headers remain required.');
}
if (IS_PRODUCTION && ALLOWED_ORIGINS.size === 0) {
  console.warn(
    'ALLOWED_ORIGINS is empty in production; browser requests with an Origin header will be rejected.',
  );
}

/** Model, engines and conversations for live use; a replay server needs none of them. */
async function liveServices(gameReview: GameReviewService, profile: ProfileService) {
  const modelRuntime = await ModelRuntime.create();
  // Not fatal: the model can be changed in the settings, which need the backend running.
  const { provider, id } = splitModel(settings.current.model);
  if (provider !== CLAUDE_BRIDGE.provider && !modelRuntime.getModel(provider, id)) {
    console.warn(`Pi model ${provider}/${id} is unavailable.`);
  }
  const lifetime = loadTotals();
  return {
    lifetime,
    chat: new ChatService({
      modelRuntime,
      settings,
      lifetime,
      reviewGame: game => gameReview.summary(game.moves, game.clocks, game.timeControl),
      playerProfile: () => profile.cachedDigest(settings.current.chesscomUsername),
    }),
    opponent: new MaiaOpponent(),
  };
}

const settings = new SettingsStore(SETTINGS_FILE);
const drills = new DrillStore(DRILLS_FILE);
const agent = new AgentSession();
/** Game review uses only Stockfish, so like the repertoires it also works beside a replay. */
const gameReview = new GameReviewService({ depth: () => settings.current.gameReviewDepth });
const profile = new ProfileService({ cachedReview: moves => gameReview.cachedReview(moves) });
const replayLog = process.env.REPLAY_LOG;
const services = replayLog
  ? { lifetime: loadTotals(), replay: new Replay(replayLog), chat: undefined, opponent: undefined }
  : await liveServices(gameReview, profile);
/** Repertoire analysis uses only Stockfish and Lichess, so it also works beside a replay. */
const repertoires = new RepertoireService({ depth: () => settings.current.repertoireDepth });
const staticDir = existsSync(join(STATIC_DIR, 'index.html')) ? STATIC_DIR : undefined;
const server = createApp({
  ...services,
  repertoires,
  gameReview,
  profile,
  drills,
  settings,
  agent,
  auth: { required: !DEV_AUTH_BYPASS },
  allowedOrigins: ALLOWED_ORIGINS,
  allowLoopbackOrigin: !IS_PRODUCTION && (DEV_AUTH_BYPASS || ALLOWED_ORIGINS.size === 0),
  staticDir,
});
// Keep idle sockets open longer than Node's 5s default to avoid Caddy reverse-proxy 502 races.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

server.listen(PORT, HOST, () => {
  const modes = [
    replayLog ? 'offline replay' : null,
    staticDir ? 'static' : null,
    DEV_AUTH_BYPASS ? 'dev-auth-bypass' : 'forward-auth',
  ].filter(Boolean);
  console.log(`Chess server: http://${HOST}:${PORT} (${modes.join(', ')})`);
});

const shutdown = () => {
  services.opponent?.close();
  services.chat?.dispose();
  repertoires.dispose();
  gameReview.dispose();
  agent.dispose();
  server.close();
  // Streaming responses would otherwise keep the process alive.
  server.closeAllConnections();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
