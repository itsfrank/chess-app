/** Recorded spar games and the owner's ranked rating against the sparring bot. */
import type { OpponentEngineKind, PlayerColor } from './protocol.ts';

export type SparMode = 'casual' | 'ranked';
/**
 * Ranked games are rated in a separate pool per bot: Maia3 (calibrated on human games) or the
 * browser fallback (Lichess explorer + softened Stockfish), whose ratings aren't comparable.
 */
export type SparPool = OpponentEngineKind;
export const SPAR_POOLS: readonly SparPool[] = ['maia3', 'fallback'];
export const SPAR_POOL_LABELS: Record<SparPool, string> = {
  maia3: 'Maia3',
  fallback: 'Fallback bot',
};
export type SparResult = '1-0' | '0-1' | '1/2-1/2' | '*';
export type SparTermination =
  | 'checkmate'
  | 'stalemate'
  | 'repetition'
  | 'fifty-move'
  | 'insufficient'
  | 'resigned'
  /** A ranked game left unfinished when the next one started: a loss. */
  | 'abandoned'
  /** A casual game stopped with End before it was decided. */
  | 'ended';

export type SparRatingPoint = { rating: number; rd: number };

export type SparGame = {
  id: string;
  mode: SparMode;
  /** Ranked only: the rating pool, i.e. the bot the game was rated against. */
  pool?: SparPool;
  /** Ranked games stop counting if a move comes from a different bot than the pool's. */
  rated: boolean;
  /** Fallback bot only: whether it had a Lichess token, so it played book moves from real games. */
  lichessExplorer?: boolean;
  status: 'playing' | 'finished';
  playerColor: PlayerColor;
  botElo: number;
  /** The bot the game started with, then any other engine that played a move for it. */
  engines: OpponentEngineKind[];
  /** The `SPAR_OPENINGS` id the bot was told to open with; its book move isn't an engine's. */
  opening?: string;
  fogOfWar: boolean;
  sessionId: string;
  /** Start of the whole move list, which includes any moves before the spar began. */
  startFen: string;
  /** How many of `moves` were played before the spar began. */
  startPly: number;
  moves: string[];
  /** When each move from `startPly` on was recorded, in epoch milliseconds. */
  moveTimes: number[];
  takebacks: number;
  coachPauses: number;
  startedAt: string;
  endedAt?: string;
  result: SparResult;
  termination?: SparTermination;
  /** Ranked games only: the player's rating before and (once rated) after. */
  rating?: { before: SparRatingPoint; after?: SparRatingPoint };
};

export type SparRating = SparRatingPoint & {
  pool: SparPool;
  volatility: number;
  games: number;
  /** True until the rating settles (RD at or below `PROVISIONAL_RD`). */
  provisional: boolean;
  /** The bot rating the next ranked game would use. */
  nextBotElo: number;
  /** Colour of the latest ranked game, for "Alternate". */
  lastRankedColor: PlayerColor | null;
};

export type SparRatings = Record<SparPool, SparRating>;

export type SparGamesResponse = { ratings: SparRatings; games: SparGame[] };

export type SparColorChoice = PlayerColor | 'alternate';

export type SparStartRequest = {
  mode: SparMode;
  playerColor: SparColorChoice;
  /** Casual only; ranked games use the player's rating. */
  botElo?: number;
  fogOfWar?: boolean;
  sessionId: string;
  startFen?: string;
  moves?: string[];
  startPly?: number;
  /** The bot that will play; for ranked games it also picks the rating pool. */
  engine: OpponentEngineKind;
  /** Fallback bot only: whether a Lichess token lets it play book moves from real games. */
  lichessExplorer?: boolean;
  /**
   * A `SPAR_OPENINGS` id for the bot to open with. Needs the initial position with no moves,
   * and sets the player's colour ("alternate" resolves to it).
   */
  opening?: string;
};

export type SparUpdateRequest = {
  /** The whole move list so far (prefix included); new moves are timestamped on arrival. */
  moves?: string[];
  /** The engine that played the bot's latest move (omitted for the opening's book move). */
  engine?: OpponentEngineKind;
  action?: 'resign' | 'end' | 'pause';
};

/** Response to an update: the game, or null when an empty game was discarded. */
export type SparUpdateResponse = { game: SparGame | null; ratings: SparRatings };

/** Maia3 accepts 0–5000; outside this band its play stops resembling real players. */
export const SPAR_ELO_LIMITS = { min: 600, max: 2600 } as const;
/** The bot ratings each pool can play at (the fallback clamps to 1000–2200 itself). */
export const SPAR_POOL_ELO_LIMITS: Record<SparPool, { min: number; max: number }> = {
  maia3: SPAR_ELO_LIMITS,
  fallback: { min: 1000, max: 2200 },
};
export const PROVISIONAL_RD = 110;
export const INITIAL_SPAR_RATING = { rating: 1500, rd: 350, volatility: 0.06 } as const;

/** The bot rating for a ranked game: the player's rating to the nearest 25, within the pool's band. */
export function rankedBotElo(rating: number, pool: SparPool = 'maia3'): number {
  const { min, max } = SPAR_POOL_ELO_LIMITS[pool];
  return Math.max(min, Math.min(max, Math.round(rating / 25) * 25));
}

/** Which bot a game was against: its ranked pool, else the bot it started with. */
export const botOf = (game: Pick<SparGame, 'pool' | 'engines'>): SparPool =>
  game.pool ?? game.engines[0] ?? 'maia3';

/** "Maia3 1525" / "Fallback bot 1325". */
export const sparBotName = (pool: SparPool, elo: number) => `${SPAR_POOL_LABELS[pool]} ${elo}`;

/** A game's pool: ranked games recorded before pools existed were all Maia3. */
export const poolOf = (game: Pick<SparGame, 'mode' | 'pool'>): SparPool | null =>
  game.mode === 'ranked' ? (game.pool ?? 'maia3') : null;

export function resolveSparColor(
  choice: SparColorChoice,
  lastRankedColor: PlayerColor | null,
): PlayerColor {
  if (choice !== 'alternate') return choice;
  return lastRankedColor === 'white' ? 'black' : 'white';
}

/** The player's score in a finished game: 1, 0.5 or 0; null while undecided. */
export function playerScore(game: Pick<SparGame, 'result' | 'playerColor'>): number | null {
  if (game.result === '*') return null;
  if (game.result === '1/2-1/2') return 0.5;
  return (game.result === '1-0') === (game.playerColor === 'white') ? 1 : 0;
}

const GLICKO_SCALE = 173.7178;
/** Lichess's system constant: how fast volatility may change. */
const TAU = 0.75;
const MIN_RD = 45;
const MAX_RD = 350;

/**
 * One Glicko-2 rating period with a single game against a bot of fixed rating (its RD is 0, so
 * the bot is a pure anchor). `score` is 1, 0.5 or 0.
 */
export function glicko2Update(
  player: { rating: number; rd: number; volatility: number },
  botRating: number,
  score: number,
): { rating: number; rd: number; volatility: number } {
  const mu = (player.rating - 1500) / GLICKO_SCALE;
  const phi = player.rd / GLICKO_SCALE;
  const sigma = player.volatility;
  const muBot = (botRating - 1500) / GLICKO_SCALE;

  const expected = 1 / (1 + Math.exp(-(mu - muBot)));
  const v = 1 / (expected * (1 - expected));
  const delta = v * (score - expected);

  // New volatility by the Illinois method (Glickman's step 5).
  const a = Math.log(sigma * sigma);
  const f = (x: number) => {
    const ex = Math.exp(x);
    const d = phi * phi + v + ex;
    return (ex * (delta * delta - d)) / (2 * d * d) - (x - a) / (TAU * TAU);
  };
  let lo = a;
  let hi: number;
  if (delta * delta > phi * phi + v) {
    hi = Math.log(delta * delta - phi * phi - v);
  } else {
    let k = 1;
    while (f(a - k * TAU) < 0) k++;
    hi = a - k * TAU;
  }
  let fLo = f(lo);
  let fHi = f(hi);
  for (let i = 0; i < 100 && Math.abs(hi - lo) > 1e-6; i++) {
    const mid = lo + ((lo - hi) * fLo) / (fHi - fLo);
    const fMid = f(mid);
    if (fMid * fHi <= 0) {
      lo = hi;
      fLo = fHi;
    } else {
      fLo /= 2;
    }
    hi = mid;
    fHi = fMid;
  }
  const newSigma = Math.exp(lo / 2);

  const phiStar = Math.sqrt(phi * phi + newSigma * newSigma);
  const newPhi = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const newMu = mu + newPhi * newPhi * (score - expected);
  return {
    rating: GLICKO_SCALE * newMu + 1500,
    rd: Math.max(MIN_RD, Math.min(MAX_RD, GLICKO_SCALE * newPhi)),
    volatility: newSigma,
  };
}
