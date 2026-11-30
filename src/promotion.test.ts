import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import { pendingPromotionFen, promotionPickerLayout } from './chess';

describe('promotionPickerLayout', () => {
  it('runs down from a top-edge square: queen, knight, rook, bishop, then cancel', () => {
    expect(promotionPickerLayout('h8', false)).toEqual({
      col: 7,
      pieces: [
        { piece: 'q', row: 0 },
        { piece: 'n', row: 1 },
        { piece: 'r', row: 2 },
        { piece: 'b', row: 3 },
      ],
      cancelTop: 4,
    });
  });

  it('runs up from a bottom-edge square with the queen still nearest it', () => {
    // Black promoting on a1, seen from White: a1 is the bottom-left square.
    expect(promotionPickerLayout('a1', false)).toEqual({
      col: 0,
      pieces: [
        { piece: 'q', row: 7 },
        { piece: 'n', row: 6 },
        { piece: 'r', row: 5 },
        { piece: 'b', row: 4 },
      ],
      cancelTop: 3.5,
    });
  });

  it('mirrors files and ranks when the board is flipped', () => {
    expect(promotionPickerLayout('h8', true).col).toBe(0);
    expect(promotionPickerLayout('h8', true).pieces[0]).toEqual({ piece: 'q', row: 7 });
    expect(promotionPickerLayout('a1', true)).toMatchObject({ col: 7, cancelTop: 4 });
  });
});

describe('pendingPromotionFen', () => {
  it('moves the pawn onto the square, replacing a captured piece', () => {
    const game = new Chess('1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1');
    expect(pendingPromotionFen(game, 'a7', 'b8').split(' ')[0]).toBe('1P2k3/8/8/8/8/8/8/4K3');
    expect(game.fen()).toBe('1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1');
  });
});
