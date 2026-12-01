/**
 * Openings the spar bot can be told to play: real first moves only, the five most common for
 * each colour, so a ranked game against a forced opening is still a game a real player at
 * that rating would play. Black's first moves answer a specific White first move; if the
 * player opens with something else, the bot chooses freely.
 */
import type { PlayerColor } from './protocol.ts';
import { STANDARD_START_FEN } from './session.ts';

export type SparOpening = {
  id: string;
  /** The colour the bot plays; the player takes the other. */
  botColor: PlayerColor;
  /** SAN from the initial position, ending with the bot's forced move. */
  line: readonly string[];
  name: string;
};

export const SPAR_OPENINGS: readonly SparOpening[] = [
  { id: 'e4', botColor: 'white', line: ['e4'], name: '1. e4' },
  { id: 'd4', botColor: 'white', line: ['d4'], name: '1. d4' },
  { id: 'c4', botColor: 'white', line: ['c4'], name: '1. c4 (English)' },
  { id: 'Nf3', botColor: 'white', line: ['Nf3'], name: '1. Nf3 (Réti)' },
  { id: 'g3', botColor: 'white', line: ['g3'], name: '1. g3' },
  { id: 'e4-e5', botColor: 'black', line: ['e4', 'e5'], name: '1. e4 e5' },
  { id: 'e4-c5', botColor: 'black', line: ['e4', 'c5'], name: '1. e4 c5 (Sicilian)' },
  { id: 'e4-e6', botColor: 'black', line: ['e4', 'e6'], name: '1. e4 e6 (French)' },
  { id: 'e4-c6', botColor: 'black', line: ['e4', 'c6'], name: '1. e4 c6 (Caro-Kann)' },
  { id: 'e4-d5', botColor: 'black', line: ['e4', 'd5'], name: '1. e4 d5 (Scandinavian)' },
  { id: 'd4-d5', botColor: 'black', line: ['d4', 'd5'], name: '1. d4 d5' },
  { id: 'd4-Nf6', botColor: 'black', line: ['d4', 'Nf6'], name: '1. d4 Nf6 (Indian)' },
  { id: 'd4-e6', botColor: 'black', line: ['d4', 'e6'], name: '1. d4 e6' },
  { id: 'd4-g6', botColor: 'black', line: ['d4', 'g6'], name: '1. d4 g6 (Modern)' },
  { id: 'd4-f5', botColor: 'black', line: ['d4', 'f5'], name: '1. d4 f5 (Dutch)' },
];

export const sparOpening = (id: string | null | undefined): SparOpening | null =>
  (id && SPAR_OPENINGS.find(opening => opening.id === id)) || null;

export const openingPlayerColor = (opening: SparOpening): PlayerColor =>
  opening.botColor === 'white' ? 'black' : 'white';

/**
 * The move the bot must play next: the opening's move when the game so far (from the initial
 * position) follows the line and the bot is to move; otherwise null and the bot plays freely.
 */
export function openingMove(
  opening: SparOpening | null,
  startFen: string,
  moves: readonly string[],
): string | null {
  if (!opening || startFen !== STANDARD_START_FEN) return null;
  const botIndex = opening.line.length - 1;
  if (moves.length !== botIndex) return null;
  return moves.every((san, i) => opening.line[i] === san) ? opening.line[botIndex]! : null;
}

/** Whether the game reached the opening's position (the player didn't leave the line first). */
export function openingReached(opening: SparOpening, moves: readonly string[]): boolean {
  return opening.line.every((san, i) => moves[i] === san);
}
