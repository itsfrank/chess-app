import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { AgentSession } from './agent.ts';
import { createApp } from './app.ts';
import { ChatService } from './chat.ts';
import { CLAUDE_BRIDGE, DRILLS_FILE, PORT, SETTINGS_FILE, splitModel } from './config.ts';
import { DrillStore } from './drills.ts';
import { GameReviewService } from './game-review.ts';
import { MaiaOpponent } from './opponent.ts';
import { ProfileService } from './profile.ts';
import { Replay } from './recording.ts';
import { RepertoireService } from './repertoires.ts';
import { SettingsStore } from './settings.ts';
import { loadTotals } from './usage.ts';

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
const server = createApp({
  ...services,
  repertoires,
  gameReview,
  profile,
  drills,
  settings,
  agent,
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Chess API: http://127.0.0.1:${PORT}${replayLog ? ' (offline replay)' : ''}`);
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
