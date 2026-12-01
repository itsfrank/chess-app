import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Chess } from 'chess.js';
import type { OpponentEngineKind, PlayerColor } from '../shared/protocol.ts';
import { STANDARD_START_FEN } from '../shared/session.ts';
import { openingPlayerColor, sparOpening, type SparOpening } from '../shared/spar-openings.ts';
import {
  glicko2Update,
  INITIAL_SPAR_RATING,
  playerScore,
  PROVISIONAL_RD,
  poolOf,
  rankedBotElo,
  resolveSparColor,
  SPAR_ELO_LIMITS,
  SPAR_POOLS,
  type SparGame,
  type SparGamesResponse,
  type SparMode,
  type SparPool,
  type SparRating,
  type SparRatings,
  type SparResult,
  type SparTermination,
  type SparUpdateResponse,
} from '../shared/spar.ts';
import { VALID_USER_ID } from './auth.ts';
import { HttpError } from './http.ts';

type StoredRating = { rating: number; rd: number; volatility: number; games: number };
type SparFile = { version: 2; ratings: Record<SparPool, StoredRating>; games: SparGame[] };
/** Before rating pools: a single rating, which was always Maia3's. */
type SparFileV1 = { version: 1; rating: StoredRating; games: SparGame[] };

const MAX_MOVES = 1000;

const freshRating = (): StoredRating => ({ ...INITIAL_SPAR_RATING, games: 0 });

const freshFile = (): SparFile => ({
  version: 2,
  ratings: { maia3: freshRating(), fallback: freshRating() },
  games: [],
});

/** Reads a stored file, upgrading the single-rating version 1 to per-pool ratings. */
function migrate(parsed: unknown): SparFile | null {
  if (!isRecord(parsed) || !Array.isArray(parsed.games)) return null;
  if (parsed.version === 2 && isRecord(parsed.ratings)) {
    const file = parsed as SparFile;
    for (const pool of SPAR_POOLS) file.ratings[pool] ??= freshRating();
    return file;
  }
  if (parsed.version === 1 && isRecord(parsed.rating)) {
    const old = parsed as SparFileV1;
    return {
      version: 2,
      ratings: { maia3: old.rating, fallback: freshRating() },
      games: old.games.map(g => (g.mode === 'ranked' ? { ...g, pool: g.pool ?? 'maia3' } : g)),
    };
  }
  return null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function parseEngine(value: unknown): OpponentEngineKind {
  if (value !== 'maia3' && value !== 'fallback') {
    throw new HttpError(400, 'engine must be "maia3" or "fallback"');
  }
  return value;
}

function parseMoves(value: unknown): string[] {
  if (!Array.isArray(value) || value.some(m => typeof m !== 'string')) {
    throw new HttpError(400, 'moves must be an array of SAN strings');
  }
  if (value.length > MAX_MOVES) throw new HttpError(400, 'Too many moves');
  return value as string[];
}

/** Replays `moves` (as SAN) from `startFen`, keeping history so repetition is detected. */
function replay(startFen: string, moves: readonly string[]): { board: Chess; sans: string[] } {
  let board: Chess;
  try {
    board = new Chess(startFen);
  } catch {
    throw new HttpError(400, 'Invalid startFen');
  }
  const sans: string[] = [];
  for (const move of moves) {
    try {
      sans.push(board.move(move).san);
    } catch {
      throw new HttpError(400, `Illegal move: ${move}`);
    }
  }
  return { board, sans };
}

/** The result and reason when the position on `board` ends the game, else null. */
function decided(board: Chess): { result: SparResult; termination: SparTermination } | null {
  if (board.isCheckmate()) {
    return { result: board.turn() === 'w' ? '0-1' : '1-0', termination: 'checkmate' };
  }
  const draw = (termination: SparTermination) => ({ result: '1/2-1/2' as const, termination });
  if (board.isStalemate()) return draw('stalemate');
  if (board.isInsufficientMaterial()) return draw('insufficient');
  if (board.isThreefoldRepetition()) return draw('repetition');
  if (board.isDraw()) return draw('fifty-move');
  return null;
}

const lossFor = (color: PlayerColor): SparResult => (color === 'white' ? '0-1' : '1-0');

/** Whether the player has made a move of their own since the spar began. */
function playerHasMoved(game: SparGame): boolean {
  const board = new Chess(game.startFen);
  for (let i = 0; i < game.moves.length; i++) {
    const mover: PlayerColor = board.turn() === 'w' ? 'white' : 'black';
    if (i >= game.startPly && mover === game.playerColor) return true;
    board.move(game.moves[i]!);
  }
  return false;
}

/**
 * False when the bot was due to play its opening move and played something else: the game
 * then no longer counts for the rating.
 */
function followsOpening(game: SparGame): boolean {
  const opening = sparOpening(game.opening);
  if (!opening) return true;
  const botIndex = opening.line.length - 1;
  if (game.moves.length <= botIndex) return true;
  const onLine = game.moves.slice(0, botIndex).every((san, i) => opening.line[i] === san);
  return !onLine || game.moves[botIndex] === opening.line[botIndex];
}

/**
 * The owner's spar games and ranked rating, stored per user at `<usersDir>/<userId>/spar.json`.
 * Without `usersDir` (tests) everything stays in memory.
 */
export class SparStore {
  private readonly usersDir?: string;
  private readonly cache = new Map<string, SparFile>();
  private readonly now: () => number;

  constructor(usersDir?: string, now: () => number = Date.now) {
    this.usersDir = usersDir;
    this.now = now;
  }

  list(userId: string): SparGamesResponse {
    const file = this.load(userId);
    return {
      ratings: this.ratingsOf(file),
      games: [...file.games].reverse().map(cloneGame),
    };
  }

  ratings(userId: string): SparRatings {
    return this.ratingsOf(this.load(userId));
  }

  /** The unfinished game played in `sessionId`, if any. */
  active(userId: string, sessionId: string): SparGame | null {
    const game = this.load(userId).games.find(
      g => g.status === 'playing' && g.sessionId === sessionId,
    );
    return game ? cloneGame(game) : null;
  }

  /** Starts a game; any other unfinished game is settled first (a ranked one as a loss). */
  start(userId: string, input: unknown): SparUpdateResponse {
    if (!isRecord(input)) throw new HttpError(400, 'Spar request must be a JSON object');
    const mode = input.mode;
    if (mode !== 'casual' && mode !== 'ranked') {
      throw new HttpError(400, 'mode must be "casual" or "ranked"');
    }
    const colorChoice = input.playerColor;
    if (colorChoice !== 'white' && colorChoice !== 'black' && colorChoice !== 'alternate') {
      throw new HttpError(400, 'playerColor must be "white", "black" or "alternate"');
    }
    if (typeof input.sessionId !== 'string' || !input.sessionId.trim()) {
      throw new HttpError(400, 'sessionId is required');
    }
    const engine = parseEngine(input.engine);
    const startFen =
      input.startFen === undefined ? STANDARD_START_FEN : String(input.startFen).trim();
    const moves = input.moves === undefined ? [] : parseMoves(input.moves);
    const startPly = input.startPly === undefined ? moves.length : Number(input.startPly);
    if (!Number.isInteger(startPly) || startPly < 0 || startPly > moves.length) {
      throw new HttpError(400, 'startPly must be between 0 and the number of moves');
    }
    const ranked = mode === 'ranked';
    const { board, sans } = replay(startFen, moves);
    if (ranked) {
      if (moves.length > 0 || board.fen() !== STANDARD_START_FEN) {
        throw new HttpError(400, 'Ranked games start from the initial position');
      }
    }
    if (decided(board)) throw new HttpError(400, 'The game is already over');
    let opening: SparOpening | null = null;
    if (input.opening !== undefined && input.opening !== null) {
      opening = sparOpening(typeof input.opening === 'string' ? input.opening : null);
      if (!opening) throw new HttpError(400, 'Unknown opening');
      if (moves.length > 0 || board.fen() !== STANDARD_START_FEN) {
        throw new HttpError(400, 'An opening needs a game from the initial position');
      }
      if (colorChoice !== 'alternate' && colorChoice !== openingPlayerColor(opening)) {
        throw new HttpError(400, `Against ${opening.name} you play ${openingPlayerColor(opening)}`);
      }
    }

    // Work on a copy so a request that fails halfway changes nothing.
    const file = structuredClone(this.load(userId));
    for (const open of file.games.filter(g => g.status === 'playing')) {
      this.settle(file, open, open.mode === 'ranked' ? 'abandoned' : 'ended');
    }
    file.games = file.games.filter(g => g.status === 'finished' || g.moves.length > 0);

    // Ranked games are rated in the pool of the bot that plays them.
    const pool: SparPool = engine;
    const rating = this.ratingsOf(file)[pool];
    let botElo: number;
    if (ranked) {
      botElo = rating.nextBotElo;
    } else {
      botElo = Number(input.botElo);
      if (
        !Number.isInteger(botElo) ||
        botElo < SPAR_ELO_LIMITS.min ||
        botElo > SPAR_ELO_LIMITS.max
      ) {
        throw new HttpError(400, 'botElo must be a whole number within the supported range');
      }
    }
    const game: SparGame = {
      id: randomUUID(),
      mode: mode as SparMode,
      ...(ranked ? { pool } : {}),
      rated: ranked,
      ...(engine === 'fallback' ? { lichessExplorer: input.lichessExplorer === true } : {}),
      status: 'playing',
      playerColor: opening
        ? openingPlayerColor(opening)
        : resolveSparColor(colorChoice, rating.lastRankedColor),
      botElo,
      engines: [engine],
      ...(opening ? { opening: opening.id } : {}),
      fogOfWar: ranked ? true : input.fogOfWar !== false,
      sessionId: input.sessionId.trim().slice(0, 64),
      startFen,
      startPly,
      moves: sans,
      moveTimes: [],
      takebacks: 0,
      coachPauses: 0,
      startedAt: new Date(this.now()).toISOString(),
      result: '*',
      ...(ranked ? { rating: { before: { rating: rating.rating, rd: rating.rd } } } : {}),
    };
    file.games.push(game);
    this.save(userId, file);
    return { game: cloneGame(game), ratings: this.ratingsOf(file) };
  }

  /** Records moves, the engine used, a pause, a resignation, or End. */
  update(userId: string, id: string, input: unknown): SparUpdateResponse {
    if (!isRecord(input)) throw new HttpError(400, 'Spar update must be a JSON object');
    const file = structuredClone(this.load(userId));
    const game = file.games.find(g => g.id === id);
    if (!game) throw new HttpError(404, 'Spar game not found');
    if (game.status === 'finished') {
      throw new HttpError(409, 'This game is already over', 'SPAR_FINISHED', {
        game: cloneGame(game),
      });
    }

    if (input.engine !== undefined) {
      const engine = parseEngine(input.engine);
      if (!game.engines.includes(engine)) game.engines.push(engine);
      // A move from a different bot than the pool's makes the rating meaningless.
      const pool = poolOf(game);
      if (pool && engine !== pool) game.rated = false;
    }

    if (input.moves !== undefined) {
      const { board, sans } = replay(game.startFen, parseMoves(input.moves));
      const prefix = game.moves.slice(0, game.startPly);
      if (sans.length < game.startPly || prefix.some((san, i) => sans[i] !== san)) {
        throw new HttpError(409, 'Moves before the spar began cannot change', 'SPAR_PREFIX');
      }
      let common = game.startPly;
      while (common < game.moves.length && game.moves[common] === sans[common]) common++;
      if (common < game.moves.length) {
        if (game.mode === 'ranked') {
          throw new HttpError(409, 'Ranked games have no takebacks', 'SPAR_NO_TAKEBACK');
        }
        game.takebacks++;
      }
      const at = this.now();
      game.moveTimes = [
        ...game.moveTimes.slice(0, common - game.startPly),
        ...sans.slice(common).map(() => at),
      ];
      game.moves = sans;
      if (!followsOpening(game)) game.rated = false;
      const over = decided(board);
      if (over) this.finish(file, game, over.result, over.termination);
    }

    let discarded = false;
    if (game.status === 'playing' && input.action !== undefined) {
      if (input.action === 'pause') {
        if (game.mode === 'ranked') {
          throw new HttpError(409, 'Ranked games cannot be paused', 'SPAR_NO_PAUSE');
        }
        game.coachPauses++;
      } else if (input.action === 'resign' || input.action === 'end') {
        discarded = this.settle(
          file,
          game,
          input.action === 'resign' || game.mode === 'ranked' ? 'resigned' : 'ended',
        );
      } else {
        throw new HttpError(400, 'action must be "resign", "end" or "pause"');
      }
    }

    this.save(userId, file);
    return { game: discarded ? null : cloneGame(game), ratings: this.ratingsOf(file) };
  }

  /**
   * Ends an undecided game: a game where the player never moved is discarded (returns true);
   * otherwise resigning or abandoning loses and End leaves the result open.
   */
  private settle(file: SparFile, game: SparGame, how: 'resigned' | 'abandoned' | 'ended'): boolean {
    if (!playerHasMoved(game)) {
      file.games = file.games.filter(g => g !== game);
      return true;
    }
    this.finish(file, game, how === 'ended' ? '*' : lossFor(game.playerColor), how);
    return false;
  }

  private finish(file: SparFile, game: SparGame, result: SparResult, termination: SparTermination) {
    game.status = 'finished';
    game.result = result;
    game.termination = termination;
    game.endedAt = new Date(this.now()).toISOString();
    const score = playerScore(game);
    const pool = poolOf(game);
    if (pool && game.rated && score !== null && game.rating) {
      const current = file.ratings[pool];
      const next = glicko2Update(current, game.botElo, score);
      file.ratings[pool] = { ...next, games: current.games + 1 };
      game.rating.after = { rating: next.rating, rd: next.rd };
    }
  }

  private ratingsOf(file: SparFile): SparRatings {
    // "Alternate" follows the latest ranked game in either pool.
    const lastRanked = [...file.games].reverse().find(g => g.mode === 'ranked');
    const ratingOf = (pool: SparPool): SparRating => {
      const stored = file.ratings[pool];
      return {
        pool,
        rating: stored.rating,
        rd: stored.rd,
        volatility: stored.volatility,
        games: stored.games,
        provisional: stored.rd > PROVISIONAL_RD,
        nextBotElo: rankedBotElo(stored.rating, pool),
        lastRankedColor: lastRanked?.playerColor ?? null,
      };
    };
    return { maia3: ratingOf('maia3'), fallback: ratingOf('fallback') };
  }

  private load(userId: string): SparFile {
    if (!VALID_USER_ID.test(userId)) throw new HttpError(400, 'Invalid user identity');
    const cached = this.cache.get(userId);
    if (cached) return cached;
    let loaded = freshFile();
    const path = this.fileOf(userId);
    if (path) {
      try {
        const parsed = migrate(JSON.parse(readFileSync(path, 'utf8')));
        if (!parsed) throw new Error('Unrecognised spar file');
        loaded = parsed;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          // Keep the unreadable file for inspection instead of overwriting it with a fresh one.
          throw new HttpError(500, 'Spar records could not be read', 'SPAR_STORE_CORRUPT');
        }
      }
    }
    this.cache.set(userId, loaded);
    return loaded;
  }

  private save(userId: string, file: SparFile) {
    this.cache.set(userId, file);
    const path = this.fileOf(userId);
    if (!path) return;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(file), { mode: 0o600 });
    renameSync(tmp, path);
  }

  private fileOf(userId: string): string | undefined {
    return this.usersDir ? join(this.usersDir, userId, 'spar.json') : undefined;
  }
}

function cloneGame(game: SparGame): SparGame {
  return structuredClone(game);
}
