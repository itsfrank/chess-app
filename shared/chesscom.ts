/** Pure Chess.com PGN archive parser used directly in the browser. */
import { Chess } from 'chess.js';
import type { ChesscomGame, GameResult } from './protocol.ts';

type RawSide = { username?: string; rating?: number };
export type RawChesscomGame = {
  url?: string;
  pgn?: string;
  rules?: string;
  end_time?: number;
  time_class?: string;
  time_control?: string;
  white?: RawSide;
  black?: RawSide;
};

/** Start of a `…/games/YYYY/MM` archive URL in Unix seconds. */
export function monthStart(archive: string): number {
  const [, year, month] = archive.match(/\/(\d{4})\/(\d{2})$/) ?? [];
  return Date.UTC(Number(year), Number(month) - 1, 1) / 1000;
}

/** Extracts an opening name from a chess.com ECOUrl header. */
export function openingName(url: string | undefined): string | null {
  const slug = url?.match(/\/openings\/([^/?#]+)/)?.[1];
  if (!slug) return null;
  return slug
    .replace(/-/g, ' ')
    .replace(/[ .]+\d+\..*$/, '')
    .slice(0, 120);
}

/** Parses one standard chess.com game, returning null for variants or invalid PGNs. */
export function parseChesscomGame(raw: RawChesscomGame, username: string): ChesscomGame | null {
  if (raw.rules !== 'chess' || !raw.pgn || !raw.url || !raw.end_time) return null;
  const board = new Chess();
  try {
    board.loadPgn(raw.pgn);
  } catch {
    return null;
  }
  const headers = board.getHeaders();
  const result = headers.Result as GameResult;
  const moves = board.history();
  if (headers.FEN || !moves.length || !['1-0', '0-1', '1/2-1/2'].includes(result)) return null;
  const player = (side: RawSide | undefined) => ({
    name: side?.username ?? '?',
    rating: Number.isFinite(side?.rating) ? side!.rating! : null,
  });
  const lower = username.trim().toLowerCase();
  return {
    url: raw.url,
    playedAt: new Date(raw.end_time * 1000).toISOString(),
    white: player(raw.white),
    black: player(raw.black),
    playerColor: raw.black?.username?.toLowerCase() === lower ? 'black' : 'white',
    result,
    termination: (headers.Termination ?? '').slice(0, 120),
    timeClass: raw.time_class ?? '',
    timeControl: raw.time_control ?? '',
    opening: openingName(headers.ECOUrl),
    pgn: raw.pgn,
    moves,
  };
}
