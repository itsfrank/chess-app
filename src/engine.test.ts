import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import { engineCacheKey, parseUciInfo, parseUciScore, terminalAnalysis } from './engine';

describe('browser stockfish UCI helpers', () => {
  it('normalizes Black-to-move cp and mate scores to White perspective and rejects bounds', () => {
    const blackToMove = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const parsed = parseUciInfo(
      'info depth 18 seldepth 24 multipv 1 score cp 45 nodes 1000 pv e7e5 g1f3 b8c6',
      blackToMove,
    );
    expect(parsed).toEqual({
      rank: 1,
      candidate: {
        move: 'e7e5',
        san: 'e5',
        evaluation: { type: 'cp', value: -45 },
        continuation: ['e5', 'Nf3', 'Nc6'],
        depth: 18,
      },
    });

    const mate = parseUciInfo('info depth 20 multipv 1 score mate 2 pv e7e5', blackToMove);
    expect(mate?.candidate.evaluation).toEqual({ type: 'mate', value: -2 });

    expect(
      parseUciInfo('info depth 18 multipv 1 score cp 45 lowerbound pv e7e5', blackToMove),
    ).toBeUndefined();
  });

  it('builds terminal analysis for checkmate and stalemate', () => {
    const mated = new Chess('7k/6Q1/5K2/8/8/8/8/8 b - - 0 1');
    expect(terminalAnalysis(mated)).toMatchObject({
      depth: 0,
      evaluation: { type: 'mate', value: 0, winner: 'white' },
      moves: [],
    });

    const stalemate = new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
    expect(terminalAnalysis(stalemate)).toMatchObject({
      depth: 0,
      evaluation: { type: 'cp', value: 0 },
      moves: [],
    });
  });

  it('keys positions by 5 FEN fields omitting only fullmove number', () => {
    const a = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const b = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 12';
    expect(engineCacheKey(a)).toBe(engineCacheKey(b));
  });

  it('parses single-PV scores without requiring multipv and normalizes by side to move', () => {
    expect(parseUciScore('info depth 10 seldepth 14 score cp 85 nodes 5000 pv e2e4', 'w')).toEqual({
      depth: 10,
      evaluation: { type: 'cp', value: 85 },
    });
    expect(parseUciScore('info depth 10 score mate 3 pv d8h4', 'b')).toEqual({
      depth: 10,
      evaluation: { type: 'mate', value: -3 },
    });
    expect(parseUciScore('info depth 10 score cp 40 upperbound pv e2e4', 'w')).toBeUndefined();
  });
});
