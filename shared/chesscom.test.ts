import { describe, expect, it } from 'vitest';
import { monthStart, openingName, parseChesscomGame } from './chesscom.ts';

describe('shared/chesscom', () => {
  it('parses standard games and skips variants', () => {
    const game = parseChesscomGame(
      {
        rules: 'chess',
        url: 'https://www.chess.com/game/live/1',
        end_time: 1_700_000_000,
        time_class: 'rapid',
        time_control: '600',
        white: { username: 'ItsFrank', rating: 1500 },
        black: { username: 'Opponent', rating: 1490 },
        pgn: '[Result "1-0"]\n[ECOUrl "https://www.chess.com/openings/Queens-Gambit-Declined-3.Nc3"]\n\n1. d4 d5 2. c4 e6 1-0',
      },
      'itsfrank',
    );
    expect(game).toMatchObject({
      playerColor: 'white',
      result: '1-0',
      opening: 'Queens Gambit Declined',
      moves: ['d4', 'd5', 'c4', 'e6'],
    });

    expect(
      parseChesscomGame({ rules: 'chess960', url: 'x', end_time: 1, pgn: '1. e4 1-0' }, 'itsfrank'),
    ).toBeNull();
  });

  it('extracts opening names and archive timestamps', () => {
    expect(openingName('https://www.chess.com/openings/Sicilian-Defense-Open-2.Nf3')).toBe(
      'Sicilian Defense Open',
    );
    expect(monthStart('https://api.chess.com/pub/player/hikaru/games/2026/11')).toBe(
      Date.UTC(2026, 10, 1) / 1000,
    );
  });
});
