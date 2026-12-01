/** Move-quality labels for a game, from one engine verdict per position. */
import { Chess } from 'chess.js';
import type { Evaluation, PlayerColor, PositionEval } from './protocol.ts';
import { STANDARD_START_FEN } from './session.ts';

/** Best first. A move's label is the first whose limit covers the winning chances it gave up. */
export const QUALITIES = [
  { id: 'book', label: 'Book', glyph: '📖', maxLoss: 0 },
  { id: 'great', label: 'Great', glyph: '!', maxLoss: 0 },
  { id: 'best', label: 'Best', glyph: '★', maxLoss: 1 },
  { id: 'excellent', label: 'Excellent', glyph: '✓', maxLoss: 2 },
  { id: 'good', label: 'Good', glyph: '✓', maxLoss: 5 },
  { id: 'inaccuracy', label: 'Inaccuracy', glyph: '?!', maxLoss: 10 },
  { id: 'mistake', label: 'Mistake', glyph: '?', maxLoss: 20 },
  { id: 'blunder', label: 'Blunder', glyph: '??', maxLoss: 100 },
] as const;
export type Quality = (typeof QUALITIES)[number];
export type QualityId = Quality['id'];

export type MoveReview = {
  quality: Quality;
  /** Percentage points of winning chances the move gave up, for the side that played it. */
  loss: number;
  /** The mover's winning chances before and after the move, 0 to 100. */
  before: number;
  after: number;
  /** The engine's top choice in SAN. */
  best: string | null;
  /** 0 to 100 for this one move. */
  accuracy: number;
};

export type GameReview = {
  /** One entry per half-move; undefined where the engine has not reached yet. */
  moves: (MoveReview | undefined)[];
  /** Half-moves reviewed so far. */
  done: number;
};

/** White's winning chances from 0 to 100, on the curve Lichess fits to real games. */
export function winChance(evaluation: Evaluation): number {
  if (evaluation.type === 'mate') {
    return evaluation.value > 0 || (evaluation.value === 0 && evaluation.winner === 'white')
      ? 100
      : 0;
  }
  const centipawns = Math.max(-1000, Math.min(1000, evaluation.value));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * centipawns)) - 1);
}

/** Lichess's accuracy for one move, from the winning chances it gave up. */
const moveAccuracy = (loss: number) =>
  Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));

/** The engine's second choice must cost more than this for its first to be the only good move. */
const GREAT_GAP = 10;
const PIECE_VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

/**
 * Moves the mover needs to deliver mate (positive) or has until it is mated (negative), counted
 * from the position before its move; null without a forced mate. `afterMove` evaluations come
 * from the opponent's turn, so a winning mate there needs the move just played added back.
 */
function mateMoves(evaluation: Evaluation, mover: PlayerColor, afterMove: boolean): number | null {
  if (evaluation.type !== 'mate') return null;
  const forMover =
    evaluation.value === 0
      ? evaluation.winner === mover
        ? 1
        : -1
      : mover === 'white'
        ? evaluation.value
        : -evaluation.value;
  return afterMove && forMover > 0 && evaluation.value !== 0 ? forMover + 1 : forMover;
}

/**
 * How many moves a forced mate was slowed down by the move (the winner taking longer, or the
 * loser getting mated sooner). Winning chances can't see this: every forced mate counts as 100.
 */
function mateDelay(mover: PlayerColor, before: PositionEval, after: PositionEval): number {
  const was = mateMoves(before.evaluation, mover, false);
  const is = mateMoves(after.evaluation, mover, true);
  if (was === null || is === null || Math.sign(was) !== Math.sign(is)) return 0;
  // Either way the count rises: the win takes more moves, or the loss (negative) comes sooner.
  return Math.max(0, is - was);
}

/**
 * Labels the move `san`, given the engine's verdicts on the positions before
 * and after it. An `obvious` move, such as taking back, is never Great.
 */
export function reviewMove(
  san: string,
  mover: PlayerColor,
  before: PositionEval,
  after: PositionEval,
  obvious = false,
): MoveReview {
  const side = (chance: number) => (mover === 'white' ? chance : 100 - chance);
  const [was, is] = [side(winChance(before.evaluation)), side(winChance(after.evaluation))];
  // Two searches of the same line rarely agree exactly, so the engine's own move never loses.
  const loss = san === before.best ? 0 : Math.max(0, was - is);
  // Great: the engine's move, when every alternative was a mistake and it had to be found.
  const onlyMove = !!before.second && !obvious && was - side(winChance(before.second)) > GREAT_GAP;
  let quality =
    san !== before.best
      ? QUALITIES.find(q => q.maxLoss > 0 && loss <= q.maxLoss)!
      : QUALITIES.find(q => q.id === (onlyMove ? 'great' : 'best'))!;
  // A slower forced mate is never Best: one or two moves slower is Excellent, more is Good.
  const delay = san === before.best ? 0 : mateDelay(mover, before, after);
  if (delay > 0) {
    const floor = QUALITIES.findIndex(q => q.id === (delay <= 2 ? 'excellent' : 'good'));
    quality = QUALITIES[Math.max(QUALITIES.indexOf(quality), floor)]!;
  }
  return { quality, loss, before: was, after: is, best: before.best, accuracy: moveAccuracy(loss) };
}

type MoveFacts = { mover: PlayerColor; obvious: boolean };

/** Recent games' per-move facts; reviews rerun on every engine update, the moves rarely change. */
const factsCache = new Map<string, readonly MoveFacts[]>();

/** Who played each move and whether it was obvious; throws on an illegal move like `move()`. */
function moveFacts(startFen: string, moves: readonly string[]): readonly MoveFacts[] {
  const key = `${startFen}|${moves.join(' ')}`;
  const cached = factsCache.get(key);
  if (cached) return cached;
  const board = new Chess(startFen);
  let captureSquare = '';
  const facts = moves.map(san => {
    const mover: PlayerColor = board.turn() === 'w' ? 'white' : 'black';
    const move = board.move(san);
    // Taking back, or taking a piece worth at least the one that takes, needs no finding.
    const obvious =
      !!move.captured &&
      (move.to === captureSquare || PIECE_VALUE[move.captured] >= PIECE_VALUE[move.piece]);
    captureSquare = move.captured ? move.to : '';
    return { mover, obvious };
  });
  if (factsCache.size >= 8) factsCache.delete(factsCache.keys().next().value!);
  factsCache.set(key, facts);
  return facts;
}

/** A move that gives up more than this is an error, and never opening theory. */
export const ERROR_LOSS = 5;

/**
 * Reviews a game from `evals`, the verdicts on its positions in order starting
 * with `startFen` (one more than there are moves when complete). The first
 * `book` half-moves are known opening theory and are labelled Book, up to the
 * first of them that the engine calls an error.
 */
export function reviewGame(
  moves: readonly string[],
  evals: readonly (PositionEval | undefined)[],
  book = 0,
  startFen = STANDARD_START_FEN,
): GameReview {
  const facts = moveFacts(startFen, moves);
  let bookRemaining = book;
  const reviews = moves.map((san, index) => {
    const { mover, obvious } = facts[index]!;
    const [before, after] = [evals[index], evals[index + 1]];
    if (!before || !after) return undefined;
    const review = reviewMove(san, mover, before, after, obvious);
    if (index >= bookRemaining || review.loss > ERROR_LOSS) bookRemaining = 0;
    return index < bookRemaining ? { ...review, quality: QUALITIES[0] } : review;
  });
  return {
    moves: reviews,
    done: reviews.filter(Boolean).length,
  };
}
