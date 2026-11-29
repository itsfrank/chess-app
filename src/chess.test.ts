import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import {
  capturedMaterial,
  gamePositions,
  gameResult,
  lastMoveOf,
  legalTargets,
  needsPromotion,
  replay,
  replayFrom,
  sanForMove,
  sideToMove,
  squareCenter,
} from './chess';

describe('board rules', () => {
  it('knows the last move of a replayed or hand-played game', () => {
    const start = new Chess().fen();
    expect(lastMoveOf(replayFrom(start, []))).toBeUndefined();
    const replayed = replayFrom(start, ['e4', 'e5', 'Nf3']);
    expect(lastMoveOf(replayed)).toMatchObject({ from: 'g1', to: 'f3', san: 'Nf3' });
    const played = new Chess(replayed.fen());
    played.move('Nc6');
    expect(lastMoveOf(played)).toMatchObject({ from: 'b8', to: 'c6', san: 'Nc6' });
  });

  it('replays SAN history from the starting position', () => {
    expect(replay([]).fen()).toBe(new Chess().fen());
    expect(replay(['e4', 'e5', 'Nf3']).history()).toEqual(['e4', 'e5', 'Nf3']);
    expect(() => replay(['e5'])).toThrow();
  });

  it('knows whose turn follows a number of half-moves', () => {
    expect(sideToMove(0)).toBe('white');
    expect(sideToMove(3)).toBe('black');
  });

  it('returns SAN for legal moves and null for illegal ones without changing the game', () => {
    const game = new Chess();
    const initial = game.fen();
    expect(sanForMove(game, 'e2', 'e5')).toBeNull();
    expect(sanForMove(game, 'e2', 'e4')).toBe('e4');
    expect(sanForMove(game, 'g1', 'f3')).toBe('Nf3');
    expect(game.fen()).toBe(initial);
    expect(legalTargets(game, 'e2')).toEqual(expect.arrayContaining(['e3', 'e4']));
  });

  it('requires a promotion choice and supports underpromotion', () => {
    const game = new Chess('7k/P7/8/8/8/8/8/7K w - - 0 1');
    expect(needsPromotion(game, 'a7', 'a8')).toBe(true);
    expect(sanForMove(game, 'a7', 'a8')).toBeNull();
    expect(sanForMove(game, 'a7', 'a8', 'n')).toBe('a8=N');
  });

  it('maps square centers in both orientations', () => {
    expect(squareCenter('a1', false)).toEqual([50, 750]);
    expect(squareCenter('h8', false)).toEqual([750, 50]);
    expect(squareCenter('a1', true)).toEqual([750, 50]);
  });

  it('describes how a game ended', () => {
    expect(gameResult(new Chess())).toBeNull();
    expect(gameResult(replay(['f3', 'e5', 'g4', 'Qh4#']))).toBe('Checkmate');
    expect(gameResult(new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'))).toBe('Draw · Stalemate');
    expect(gameResult(new Chess('7k/8/6K1/8/8/8/8/8 b - - 0 1'))).toBe(
      'Draw · Insufficient material',
    );
  });
});

describe('game positions', () => {
  it('labels every position with the move that reached it', () => {
    const positions = gamePositions(['e4', 'e5', 'Nf3']);
    expect(positions.get(new Chess().fen())).toEqual({ ply: 0, label: 'Starting position' });
    expect(positions.get(replay(['e4']).fen())).toEqual({ ply: 1, label: '1. e4' });
    expect(positions.get(replay(['e4', 'e5']).fen())).toEqual({ ply: 2, label: '1… e5' });
    expect(positions.get(replay(['e4', 'e5', 'Nf3']).fen())).toEqual({ ply: 3, label: '2. Nf3' });
    expect(positions.size).toBe(4);
  });
});

describe('capturedMaterial', () => {
  it('returns empty captures and zero advantage at the start', () => {
    expect(capturedMaterial(new Chess())).toEqual({
      white: { pieces: [], advantage: 0 },
      black: { pieces: [], advantage: 0 },
    });
  });

  it('tracks captured pieces in pawn-to-queen order and computes material advantage', () => {
    const equal = replay(['e4', 'd5', 'exd5', 'Qxd5']);
    expect(capturedMaterial(equal)).toEqual({
      white: { pieces: ['p'], advantage: 0 },
      black: { pieces: ['p'], advantage: 0 },
    });

    // Black is missing a pawn, a knight, and the queen; White is intact.
    const whiteUp = new Chess('r1b1kbnr/ppp1pppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
    expect(capturedMaterial(whiteUp)).toEqual({
      white: { pieces: ['p', 'n', 'q'], advantage: 13 },
      black: { pieces: [], advantage: 0 },
    });
  });

  it('handles promotions without negative counts', () => {
    // White promoted a pawn into a second queen; Black is otherwise equal.
    const promoted = new Chess('rnbqkbnr/pppppppp/8/8/8/8/1PPPPPPP/RNBQKBNR w KQkq - 0 1');
    promoted.put({ type: 'q', color: 'w' }, 'a5');
    expect(capturedMaterial(promoted)).toEqual({
      white: { pieces: [], advantage: 8 },
      black: { pieces: ['p'], advantage: 0 },
    });
  });
});
