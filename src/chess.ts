import { Chess, type Move, type Square } from 'chess.js';
import type { PlayerColor } from '../shared/protocol';

export type Promotion = 'q' | 'r' | 'b' | 'n';
export type CapturablePiece = 'p' | 'n' | 'b' | 'r' | 'q';
export type CapturedSide = { pieces: CapturablePiece[]; advantage: number };

const CAPTURE_ORDER: readonly CapturablePiece[] = ['p', 'n', 'b', 'r', 'q'];
const START_COUNTS: Record<CapturablePiece, number> = { p: 8, n: 2, b: 2, r: 2, q: 1 };
const PIECE_VALUES: Record<CapturablePiece, number> = { p: 1, n: 3, b: 3, r: 5, q: 9 };

/**
 * Pieces missing from each opponent's starting set (ordered pawn → queen) plus
 * net material advantage on the board for each side.
 */
export function capturedMaterial(game: Chess): { white: CapturedSide; black: CapturedSide } {
  const onBoard = {
    w: { p: 0, n: 0, b: 0, r: 0, q: 0 },
    b: { p: 0, n: 0, b: 0, r: 0, q: 0 },
  };
  let whitePoints = 0;
  let blackPoints = 0;

  for (const row of game.board()) {
    for (const piece of row) {
      if (!piece || piece.type === 'k') continue;
      onBoard[piece.color][piece.type] += 1;
      if (piece.color === 'w') whitePoints += PIECE_VALUES[piece.type];
      else blackPoints += PIECE_VALUES[piece.type];
    }
  }

  const missing = (color: 'w' | 'b'): CapturablePiece[] => {
    const out: CapturablePiece[] = [];
    for (const type of CAPTURE_ORDER) {
      const count = Math.max(0, START_COUNTS[type] - onBoard[color][type]);
      for (let i = 0; i < count; i++) out.push(type);
    }
    return out;
  };

  const diff = whitePoints - blackPoints;
  return {
    white: { pieces: missing('b'), advantage: Math.max(0, diff) },
    black: { pieces: missing('w'), advantage: Math.max(0, -diff) },
  };
}

/** The position reached by playing `moves` (SAN) from the starting position. */
export function replay(moves: readonly string[]): Chess {
  const game = new Chess();
  for (const san of moves) game.move(san);
  return game;
}

/** The position reached by playing `moves` (SAN) from `startFen`. */
export function replayFrom(startFen: string, moves: readonly string[]): Chess {
  const game = new Chess(startFen);
  let last: Move | null = null;
  for (const san of moves) last = game.move(san);
  lastMoves.set(game, last);
  return game;
}

const lastMoves = new WeakMap<Chess, Move | null>();

/**
 * The most recent move played on `game` (undefined at its starting position).
 *
 * `game.history({ verbose: true })` replays and re-validates the whole game, which is far too
 * slow to call on every render of a long game, so the answer is cached per instance (and primed
 * by `replayFrom`). Callers must treat `game` as immutable once they ask.
 */
export function lastMoveOf(game: Chess): Move | undefined {
  let last = lastMoves.get(game);
  if (last === undefined) {
    last = game.history({ verbose: true }).at(-1) ?? null;
    lastMoves.set(game, last);
  }
  return last ?? undefined;
}

/** Whose turn it is after `plies` half-moves from the starting position. */
export const sideToMove = (plies: number): PlayerColor => (plies % 2 === 0 ? 'white' : 'black');

export function legalTargets(game: Chess, from: Square): Square[] {
  return game.moves({ square: from, verbose: true }).map(move => move.to);
}

export function needsPromotion(game: Chess, from: Square, to: Square): boolean {
  return game
    .moves({ square: from, verbose: true })
    .some(move => move.to === to && !!move.promotion);
}

/** Chess.com's picker order, nearest the promotion square first. */
export const PROMOTION_ORDER: readonly Promotion[] = ['q', 'n', 'r', 'b'];

/**
 * Where the on-board promotion picker sits, in board-grid units (0–7 from the top-left of the
 * displayed board): one column on the promotion file, pieces running from the promotion square
 * toward the middle, then a half-height cancel cell. `cancelTop` is in rows (may be fractional).
 */
export function promotionPickerLayout(
  square: Square,
  flipped: boolean,
): { col: number; pieces: { piece: Promotion; row: number }[]; cancelTop: number } {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  const col = flipped ? 7 - file : file;
  const row = flipped ? rank : 7 - rank;
  const down = row < 4;
  const pieces = PROMOTION_ORDER.map((piece, i) => ({ piece, row: down ? row + i : row - i }));
  return { col, pieces, cancelTop: down ? row + 4 : row - 3.5 };
}

/**
 * The position shown while a promotion is being chosen: the pawn moved onto the promotion
 * square (replacing any captured piece), so it doesn't snap back under the picker.
 */
export function pendingPromotionFen(game: Chess, from: Square, to: Square): string {
  const preview = new Chess(game.fen());
  const pawn = preview.remove(from);
  if (!pawn) return game.fen();
  preview.remove(to);
  preview.put(pawn, to);
  return preview.fen();
}

/** SAN for the move if it is legal in `game`, which is left untouched; otherwise null. */
export function sanForMove(
  game: Chess,
  from: Square,
  to: Square,
  promotion?: Promotion,
): string | null {
  try {
    return new Chess(game.fen()).move({ from, to, promotion }).san;
  } catch {
    return null;
  }
}

/** Centre of a square in the 800×800 overlay coordinate system. */
export function squareCenter(square: Square, flipped: boolean): [number, number] {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  return [(flipped ? 7 - file : file) * 100 + 50, (flipped ? rank : 7 - rank) * 100 + 50];
}

/** How the game ended, or null while it is still in progress. */
export function gameResult(game: Chess): string | null {
  if (game.isCheckmate()) return 'Checkmate';
  if (game.isStalemate()) return 'Draw · Stalemate';
  if (game.isThreefoldRepetition()) return 'Draw · Repetition';
  if (game.isInsufficientMaterial()) return 'Draw · Insufficient material';
  if (game.isDraw()) return 'Draw · Fifty-move rule';
  return null;
}

/** Where a position sits in the game: the half-moves played to reach it and the move that did. */
export type PositionInfo = { ply: number; label: string };

/**
 * Every position of the game keyed by FEN, labelled like a scoresheet:
 * "11. Nf1" for White's moves and "11… Be6" for Black's. A repeated
 * position keeps its latest occurrence.
 */
export function gamePositions(moves: readonly string[]): Map<string, PositionInfo> {
  const game = new Chess();
  const positions = new Map([[game.fen(), { ply: 0, label: 'Starting position' }]]);
  moves.forEach((san, index) => {
    game.move(san);
    const label = `${Math.floor(index / 2) + 1}${index % 2 === 0 ? '.' : '…'} ${san}`;
    positions.set(game.fen(), { ply: index + 1, label });
  });
  return positions;
}
