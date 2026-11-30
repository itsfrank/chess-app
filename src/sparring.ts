import { Chess } from 'chess.js';
import {
  RATING_BUCKETS,
  type Candidate,
  type Evaluation,
  type ExplorerResult,
  type OpponentMoveResponse,
} from '../shared/protocol';
import { browserStockfish } from './engine';
import { fetchLichessExplorer } from './lichess';

const EXPLORER_MIN_TOTAL_GAMES = 30;
const EXPLORER_MIN_MOVE_GAMES = 5;

/** Converts an evaluation into centipawns from the side-to-move's perspective. */
function sideScoreCp(evaluation: Evaluation, turn: 'w' | 'b'): number {
  const sign = turn === 'w' ? 1 : -1;
  if (evaluation.type === 'mate') {
    const val =
      evaluation.value === 0
        ? evaluation.winner === 'white'
          ? 10_000
          : -10_000
        : evaluation.value > 0
          ? 10_000 - evaluation.value * 10
          : -10_000 - evaluation.value * 10;
    return val * sign;
  }
  return evaluation.value * sign;
}

/**
 * Picks a move from Lichess Explorer weighted by game frequency, simulating a real human player
 * in the requested Elo band. Returns `null` if the position is out of book (< 30 games).
 */
export function pickWeightedExplorerMove(
  explorer: ExplorerResult,
  rng: () => number = Math.random,
): string | null {
  if (explorer.totalGames < EXPLORER_MIN_TOTAL_GAMES) return null;
  const eligible = explorer.moves.filter(m => m.games >= EXPLORER_MIN_MOVE_GAMES);
  if (eligible.length === 0) return null;
  const total = eligible.reduce((sum, m) => sum + m.games, 0);
  if (total <= 0) return null;
  let roll = rng() * total;
  for (const move of eligible) {
    roll -= move.games;
    if (roll <= 0) return move.san;
  }
  return eligible[eligible.length - 1]!.san;
}

/**
 * Samples a human-like move from Stockfish MultiPV candidates via Elo-calibrated softmax.
 * Lower ratings tolerate larger centipawn drops; 2000–2200 strongly prefers the best move.
 */
export function pickHumanLikeCandidate(
  candidates: readonly Candidate[],
  turn: 'w' | 'b',
  elo: number,
  rng: () => number = Math.random,
): Candidate | null {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0]!;

  const scores = candidates.map(c => sideScoreCp(c.evaluation, turn));
  const best = Math.max(...scores);
  // Temperature (centipawns): ~210 at 1000 Elo down to ~22 at 2200 Elo.
  const clampedElo = Math.max(1000, Math.min(2200, elo));
  const t = (clampedElo - 1000) / 1200;
  const temperature = 210 * Math.pow(0.105, t);
  const maxDrop = 520 - t * 440; // ~520 cp at 1000 down to ~80 cp at 2200

  const weights = scores.map(score => {
    const drop = Math.max(0, best - score);
    if (drop > maxDrop) return 0;
    return Math.exp(-drop / temperature);
  });
  const total = weights.reduce((sum, w) => sum + w, 0);
  if (total <= 0) return candidates[0]!;

  let roll = rng() * total;
  for (let i = 0; i < candidates.length; i++) {
    roll -= weights[i]!;
    if (roll <= 0) return candidates[i]!;
  }
  return candidates[0]!;
}

/** Picks the two closest Lichess rating buckets around `elo`. */
function explorerBucketsForElo(elo: number): number[] {
  const buckets = [...RATING_BUCKETS].filter(b => b >= 1000);
  const lower = buckets.filter(b => b <= elo).at(-1) ?? 1000;
  const upper = buckets.find(b => b > elo);
  return upper ? [lower, upper] : [lower];
}

/**
 * Browser-only human-like opponent fallback when server-side Maia3 is not installed.
 * Uses Lichess human opening frequencies in book, then Elo-calibrated browser Stockfish.
 */
export async function chooseFallbackOpponentMove(
  fen: string,
  elo: number,
  lichessToken: string,
  signal: AbortSignal,
): Promise<OpponentMoveResponse> {
  const board = new Chess(fen);
  if (board.isGameOver()) throw new Error('The game has ended');

  if (lichessToken.trim()) {
    try {
      const explorer = await fetchLichessExplorer(
        {
          fen,
          token: lichessToken,
          ratings: explorerBucketsForElo(elo),
          speeds: ['blitz', 'rapid', 'classical'],
        },
        signal,
      );
      if (signal.aborted) throw new Error('Opponent request cancelled');
      const san = pickWeightedExplorerMove(explorer);
      if (san) {
        const played = board.move(san);
        return {
          move: `${played.from}${played.to}${played.promotion ?? ''}`,
          san: played.san,
          fen: board.fen(),
          engine: 'fallback',
        };
      }
    } catch {
      if (signal.aborted) throw new Error('Opponent request cancelled');
      // Fall through to browser Stockfish if Explorer fails or is rate-limited.
    }
  }

  let latestCandidates: Candidate[] = [];
  const targetDepth = elo >= 1800 ? 12 : 10;
  const result = await browserStockfish.analyze(
    fen,
    {
      targetDepth,
      movetimeMs: 450,
      onUpdate: partial => {
        if (partial.moves.length > 0) latestCandidates = partial.moves;
      },
    },
    signal,
  );
  if (signal.aborted) throw new Error('Opponent request cancelled');
  const candidates = result?.moves.length ? result.moves : latestCandidates;
  const chosen = pickHumanLikeCandidate(candidates, board.turn(), elo);
  if (!chosen) {
    const legal = board.moves({ verbose: true });
    if (legal.length === 0) throw new Error('No legal moves available');
    const first = legal[0]!;
    const played = board.move(first);
    return {
      move: `${played.from}${played.to}${played.promotion ?? ''}`,
      san: played.san,
      fen: board.fen(),
      engine: 'fallback',
    };
  }
  const played = board.move(chosen.san);
  return {
    move: `${played.from}${played.to}${played.promotion ?? ''}`,
    san: played.san,
    fen: board.fen(),
    engine: 'fallback',
  };
}
