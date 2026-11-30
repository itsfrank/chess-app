import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import { MaiaOpponent, parseOpponentRequest } from './opponent.ts';

const CUSTOM_BENKO_FEN = 'rnbqkb1r/3ppp1p/p4np1/2pP4/8/2N5/PP2PPPP/R1BQKBNR w KQkq - 0 6';

const makeReq = (moves: string[] = [], playerColor: 'white' | 'black' = 'black', elo = 1600) => {
  const board = new Chess();
  for (const move of moves) board.move(move);
  return { moves, fen: board.fen(), playerColor, elo };
};

describe('Maia3 opponent requests', () => {
  it('reconstructs UCI move history including castling and custom startFen', () => {
    expect(parseOpponentRequest(makeReq(['e4', 'e5', 'Nf3'], 'white')).uciMoves).toEqual([
      'e2e4',
      'e7e5',
      'g1f3',
    ]);
    expect(
      parseOpponentRequest(
        makeReq(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'O-O'], 'white'),
      ).uciMoves.at(-1),
    ).toBe('e1g1');

    const custom = parseOpponentRequest({
      startFen: CUSTOM_BENKO_FEN,
      moves: [],
      fen: CUSTOM_BENKO_FEN,
      playerColor: 'black',
      elo: 1600,
    });
    expect(custom.startFen).toBe(CUSTOM_BENKO_FEN);
    expect(custom.uciMoves).toEqual([]);
  });

  it('rejects invalid inputs, FEN mismatches, human turns, and finished games', () => {
    for (const bad of [
      null,
      {},
      { ...makeReq(), moves: ['illegal'] },
      { ...makeReq(), fen: 'not-a-fen' },
      makeReq([], 'white'),
      makeReq([], 'black', 5000),
      { ...makeReq(), playerColor: 'red' },
      makeReq(['f3', 'e5', 'g4', 'Qh4#'], 'black'),
    ]) {
      expect(() => parseOpponentRequest(bad)).toThrow();
    }
  });

  it('plays legal moves with real local Maia3 when installed', async () => {
    const engine = new MaiaOpponent();
    if (!engine.isAvailable()) return;
    try {
      const opening = await engine.move(
        makeReq(['d4', 'Nf6', 'c4', 'c5', 'd5', 'b5', 'cxb5', 'a6', 'bxa6'], 'white', 1600),
      );
      expect(opening.engine).toBe('maia3');
      expect(opening.san).toBeTruthy();

      const fromCustomFen = await engine.move({
        startFen: CUSTOM_BENKO_FEN,
        moves: [],
        fen: CUSTOM_BENKO_FEN,
        playerColor: 'black',
        elo: 1800,
      });
      const verify = new Chess(CUSTOM_BENKO_FEN);
      verify.move(fromCustomFen.move);
      expect(verify.fen()).toBe(fromCustomFen.fen);

      const ac = new AbortController();
      ac.abort();
      await expect(engine.move(makeReq([], 'black', 1600), ac.signal)).rejects.toThrow(
        /cancelled/i,
      );
    } finally {
      engine.close();
    }
  }, 30_000);
});
