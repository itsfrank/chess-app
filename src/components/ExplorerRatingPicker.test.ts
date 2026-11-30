import { describe, expect, it } from 'vitest';
import { RATING_BUCKETS } from '../../shared/protocol';
import {
  RATING_STOPS,
  boundsFromRatings,
  bucketsForBounds,
  formatRatingRange,
} from './ExplorerRatingPicker';

const stopIdx = (value: (typeof RATING_STOPS)[number]) => RATING_STOPS.indexOf(value);

describe('ExplorerRatingPicker range helpers', () => {
  it('maps all 4 range kinds to Lichess buckets and labels cleanly', () => {
    // 1. All (0 to ∞)
    const all = bucketsForBounds(stopIdx(0), stopIdx(Infinity));
    expect(all).toEqual([...RATING_BUCKETS]);
    expect(boundsFromRatings(all)).toEqual({ lo: 0, hi: 9 });
    expect(formatRatingRange(all)).toBe('All Elo');

    // 2. 0 to x (e.g. 0–1800)
    const below1800 = bucketsForBounds(stopIdx(0), stopIdx(1800));
    expect(below1800).toEqual([0, 1000, 1200, 1400, 1600]);
    expect(boundsFromRatings(below1800)).toEqual({ lo: 0, hi: 5 });
    expect(formatRatingRange(below1800)).toBe('0–1800');

    // 3. x to ∞ (e.g. 1800+)
    const above1800 = bucketsForBounds(stopIdx(1800), stopIdx(Infinity));
    expect(above1800).toEqual([1800, 2000, 2200, 2500]);
    expect(boundsFromRatings(above1800)).toEqual({ lo: 5, hi: 9 });
    expect(formatRatingRange(above1800)).toBe('1800+');

    // 4. a to b (e.g. 1200–1800, regardless of click order)
    const mid = bucketsForBounds(stopIdx(1800), stopIdx(1200));
    expect(mid).toEqual([1200, 1400, 1600]);
    expect(boundsFromRatings(mid)).toEqual({ lo: 2, hi: 5 });
    expect(formatRatingRange(mid)).toBe('1200–1800');
  });

  it('normalizes empty or non-contiguous legacy bucket selections into a contiguous span', () => {
    expect(boundsFromRatings([])).toEqual({ lo: 0, hi: 9 });
    expect(formatRatingRange([])).toBe('All Elo');

    // Legacy sparse selection [1200, 1600] spans 1200–1800 cleanly
    expect(boundsFromRatings([1200, 1600])).toEqual({ lo: 2, hi: 5 });
    expect(formatRatingRange([1200, 1600])).toBe('1200–1800');
  });
});
