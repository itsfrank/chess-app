import { Chess } from 'chess.js';
import { STANDARD_START_FEN } from '../shared/session';

/** A start position plus the SAN moves that reach the position being shown. */
export type MovePath = { startFen: string; moves: readonly string[] };

/**
 * Prefixes a line that starts at `baseFen` with the mainline moves that reach it, so an
 * external board can step back past the line's start. Returns the line unchanged when
 * `baseFen` is not on the mainline.
 */
export function withMainlinePrefix(
  baseFen: string,
  moves: readonly string[],
  mainline: MovePath,
): MovePath {
  try {
    const game = new Chess(mainline.startFen);
    if (game.fen() === baseFen) return { startFen: mainline.startFen, moves };
    for (let i = 0; i < mainline.moves.length; i++) {
      game.move(mainline.moves[i]!);
      if (game.fen() === baseFen) {
        return {
          startFen: mainline.startFen,
          moves: [...mainline.moves.slice(0, i + 1), ...moves],
        };
      }
    }
  } catch {
    // Malformed mainline: fall back to the line alone.
  }
  return { startFen: baseFen, moves };
}

/** Half-move index of a FEN counted from the game's first move (0 = before White's first move). */
function plyOfFen(fen: string): number {
  const [, turn, , , , fullmove] = fen.split(' ');
  return (Math.max(1, Number(fullmove) || 1) - 1) * 2 + (turn === 'b' ? 1 : 0);
}

/**
 * Minimal PGN for `path` (no placeholder headers, to keep URLs short); a non-standard start
 * gets `SetUp`/`FEN` headers. Returns null if any move is illegal.
 */
export function pathToPgn(path: MovePath): string | null {
  const game = new Chess(path.startFen);
  const parts: string[] = [];
  for (const san of path.moves) {
    const ply = plyOfFen(game.fen());
    const moveNumber = Math.floor(ply / 2) + 1;
    if (ply % 2 === 0) parts.push(`${moveNumber}.`);
    else if (parts.length === 0) parts.push(`${moveNumber}...`);
    try {
      parts.push(game.move(san).san);
    } catch {
      return null;
    }
  }
  const movetext = parts.join(' ');
  return path.startFen === STANDARD_START_FEN
    ? movetext
    : `[SetUp "1"]\n[FEN "${path.startFen}"]\n\n${movetext}`;
}

/**
 * Chess.com and Lichess analysis links for the shown position. With a move path, both get the
 * whole line so the user can step back through it (Lichess opens on the last move; Chess.com
 * opens at the start). Without one, they get the bare FEN.
 */
export function externalAnalysisLinks(
  fen: string,
  flipped: boolean,
  path: MovePath | null,
): { chessCom: string; lichess: string } {
  const pgn = path && path.moves.length > 0 ? pathToPgn(path) : null;
  if (!pgn || !path) {
    return {
      chessCom: `https://www.chess.com/analysis?fen=${encodeURIComponent(fen)}&flip=${flipped ? 'true' : 'false'}`,
      lichess: `https://lichess.org/analysis/${fen.trim().replace(/\s+/g, '_')}?color=${flipped ? 'black' : 'white'}`,
    };
  }
  const lastPly = plyOfFen(path.startFen) + path.moves.length;
  const encoded = encodeURIComponent(pgn);
  return {
    chessCom: `https://www.chess.com/analysis?pgn=${encoded}&flip=${flipped ? 'true' : 'false'}`,
    lichess: `https://lichess.org/analysis/pgn/${encoded}?color=${flipped ? 'black' : 'white'}#${lastPly}`,
  };
}
