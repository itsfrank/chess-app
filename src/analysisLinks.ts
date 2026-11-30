import { Chess } from 'chess.js';
import { STANDARD_START_FEN } from '../shared/session';

/** A start position plus SAN moves (the line containing the position being shown). */
export type MovePath = { startFen: string; moves: readonly string[] };

/** A line plus how many of its moves lead to the shown position (later ones are "future"). */
export type AnalysisLine = MovePath & { ply: number };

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
 * Chess.com and Lichess analysis links for the shown position. With a line, both get every
 * move of it (earlier and later ones) and open on the shown position, so the user can step
 * either way. Without one, they get the bare FEN.
 */
export function externalAnalysisLinks(
  fen: string,
  flipped: boolean,
  line: AnalysisLine | null,
): { chessCom: string; lichess: string } {
  const pgn = line && line.moves.length > 0 ? pathToPgn(line) : null;
  if (!pgn || !line) {
    return {
      chessCom: `https://www.chess.com/analysis?fen=${encodeURIComponent(fen)}&flip=${flipped ? 'true' : 'false'}`,
      lichess: `https://lichess.org/analysis/${fen.trim().replace(/\s+/g, '_')}?color=${flipped ? 'black' : 'white'}`,
    };
  }
  const ply = Math.max(0, Math.min(line.ply, line.moves.length));
  const encoded = encodeURIComponent(pgn);
  // Chess.com's `move` is the 0-based index of the last move played (omitted: start position);
  // Lichess's `#N` is the absolute half-move number, counted from the game's first move.
  const chessComMove = ply > 0 ? `&move=${ply - 1}` : '';
  return {
    chessCom: `https://www.chess.com/analysis?pgn=${encoded}&flip=${flipped ? 'true' : 'false'}${chessComMove}`,
    lichess: `https://lichess.org/analysis/pgn/${encoded}?color=${flipped ? 'black' : 'white'}#${plyOfFen(line.startFen) + ply}`,
  };
}
