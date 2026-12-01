import { describe, expect, it } from 'vitest';
import type { PlayerColor, PositionEval } from './protocol.ts';
import { reviewGame, reviewMove, winChance } from './quality.ts';

const cp = (value: number, best: string | null = 'e4', second?: number): PositionEval => ({
  evaluation: { type: 'cp', value },
  best,
  ...(second !== undefined ? { second: { type: 'cp', value: second } } : {}),
});

describe('move quality classifier', () => {
  it('converts evaluations to winning chances on Lichess logistic curve', () => {
    expect(winChance({ type: 'cp', value: 0 })).toBeCloseTo(50, 1);
    expect(winChance({ type: 'mate', value: 3 })).toBe(100);
    expect(winChance({ type: 'mate', value: -2 })).toBe(0);
    expect(winChance({ type: 'mate', value: 0, winner: 'white' })).toBe(100);
    expect(winChance({ type: 'mate', value: 0, winner: 'black' })).toBe(0);
  });

  it('classifies best, great, excellent, good, inaccuracy, mistake, and blunder', () => {
    const label = (before: number, after: number, mover: PlayerColor = 'white', san = 'd4') =>
      reviewMove(san, mover, cp(before, 'e4'), cp(after)).quality.id;

    expect(label(30, 20, 'white', 'e4')).toBe('best');
    // Near-equal alternatives (<= 1% win-chance loss, ~10 cp near 0.0) also earn Best.
    expect(label(30, 35)).toBe('best');
    expect(label(30, 22)).toBe('best');
    expect(label(30, 15)).toBe('excellent');
    expect(label(30, -15)).toBe('good');
    expect(label(30, -60)).toBe('inaccuracy');
    expect(label(30, -160)).toBe('mistake');
    expect(label(30, -500)).toBe('blunder');
    expect(label(-30, 500, 'black')).toBe('blunder');

    // Only good move is Great unless it is marked obvious (e.g. recapture) or runner-up is close.
    expect(reviewMove('e4', 'white', cp(300, 'e4', 0), cp(300)).quality.id).toBe('great');
    expect(reviewMove('e4', 'white', cp(300, 'e4', 0), cp(300), true).quality.id).toBe('best');
    expect(reviewMove('e4', 'white', cp(300, 'e4', 260), cp(300)).quality.id).toBe('best');
  });

  it('never calls a move that slows down a forced mate Best', () => {
    const mate = (value: number, best = 'Re8+'): PositionEval => ({
      evaluation: { type: 'mate', value },
      best,
    });
    const delivered = (winner: PlayerColor): PositionEval => ({
      evaluation: { type: 'mate', value: 0, winner },
      best: null,
    });
    // White has mate in 3; after a move, Black is to move and mate counts one fewer White move.
    expect(reviewMove('Qg6', 'white', mate(3), mate(2)).quality.id).toBe('best');
    expect(reviewMove('Qg6', 'white', mate(3), mate(3)).quality.id).toBe('excellent');
    expect(reviewMove('Qg6', 'white', mate(3), mate(4)).quality.id).toBe('excellent');
    expect(reviewMove('Qg6', 'white', mate(3), mate(6)).quality.id).toBe('good');
    expect(reviewMove('Qg6', 'white', mate(1), delivered('white')).quality.id).toBe('best');
    expect(reviewMove('Qg6', 'white', mate(2), delivered('white')).quality.id).toBe('best');
    // Black to move with mate in 2 (negative = Black mates).
    expect(reviewMove('Qg2', 'black', mate(-2), mate(-1)).quality.id).toBe('best');
    expect(reviewMove('Qg2', 'black', mate(-2), mate(-3)).quality.id).toBe('excellent');
    // The defender: getting mated sooner than the best defence allows is not Best either.
    expect(reviewMove('Kh8', 'black', mate(3), mate(3)).quality.id).toBe('best');
    expect(reviewMove('Kh8', 'black', mate(3), mate(2)).quality.id).toBe('excellent');
    // The engine's own move keeps its label even if a later search counts the mate differently.
    expect(reviewMove('Re8+', 'white', mate(3), mate(3)).quality.id).toBe('best');
  });

  it('reviews full games with Book prefix, error cutoff, and recapture guard', () => {
    const moves = ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6'];
    const evals: PositionEval[] = [
      cp(20, 'e4'),
      cp(20, 'e5'),
      cp(20, 'Nf3'),
      cp(-80, 'Nc6'), // after 2. Qh5 (White inaccuracy)
      cp(-80, 'Nf3'),
      cp(-450, 'g6'), // after 3. Bc4 (White blunder)
      cp(200, 'd3'), // after 3...Nf6 (Black blunder)
    ];

    const plain = reviewGame(moves, evals);
    expect(plain.done).toBe(6);
    expect(plain.moves.map(m => m?.quality.id)).toEqual([
      'best',
      'best',
      'inaccuracy',
      'best',
      'blunder',
      'blunder',
    ]);

    // Book prefix applies up to the first move that exceeds ERROR_LOSS
    const booked = reviewGame(moves, evals, 4);
    expect(booked.moves.map(m => m?.quality.id)).toEqual([
      'book',
      'book',
      'inaccuracy',
      'best',
      'blunder',
      'blunder',
    ]);
  });

  it('supports Black-to-move custom starting FENs', () => {
    const blackToMove = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const evals: PositionEval[] = [cp(20, 'e5'), cp(400, 'd4')];
    const reviewed = reviewGame(['f6'], evals, 0, blackToMove);
    expect(reviewed.moves[0]?.quality.id).toBe('blunder');
  });
});
