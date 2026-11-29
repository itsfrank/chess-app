import { describe, expect, it } from 'vitest';
import type { Candidate, ExplorerResult } from '../shared/protocol';
import { pickHumanLikeCandidate, pickWeightedExplorerMove } from './sparring';

describe('sparring fallback move selection', () => {
  it('samples Lichess explorer moves by frequency and skips sparse positions', () => {
    const explorer: ExplorerResult = {
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      totalGames: 1000,
      opening: null,
      moves: [
        {
          uci: 'e2e4',
          san: 'e4',
          games: 600,
          frequency: 0.6,
          whiteWins: 300,
          draws: 100,
          blackWins: 200,
          averageRating: 1600,
        },
        {
          uci: 'd2d4',
          san: 'd4',
          games: 400,
          frequency: 0.4,
          whiteWins: 200,
          draws: 80,
          blackWins: 120,
          averageRating: 1600,
        },
      ],
      otherGames: 0,
    };

    expect(pickWeightedExplorerMove(explorer, () => 0.1)).toBe('e4');
    expect(pickWeightedExplorerMove(explorer, () => 0.85)).toBe('d4');
    expect(pickWeightedExplorerMove({ ...explorer, totalGames: 10 })).toBeNull();
  });

  it('calibrates Stockfish MultiPV selection by opponent Elo', () => {
    const candidates: Candidate[] = [
      {
        move: 'e2e4',
        san: 'e4',
        evaluation: { type: 'cp', value: 120 },
        continuation: ['e4'],
        depth: 12,
      },
      {
        move: 'd2d4',
        san: 'd4',
        evaluation: { type: 'cp', value: -80 },
        continuation: ['d4'],
        depth: 12,
      },
    ];

    // At 2200 Elo, a 200cp drop is filtered out (maxDrop ~80cp) so the top move is always chosen.
    expect(pickHumanLikeCandidate(candidates, 'w', 2200, () => 0.99)?.san).toBe('e4');
    // At 1000 Elo, a 200cp inaccuracy remains in the plausible sampling pool.
    expect(pickHumanLikeCandidate(candidates, 'w', 1000, () => 0.95)?.san).toBe('d4');
  });
});
