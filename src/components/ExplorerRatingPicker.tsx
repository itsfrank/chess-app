import { useState, type KeyboardEvent } from 'react';
import { RATING_BUCKETS } from '../../shared/protocol';

/**
 * Discrete boundary stops for Lichess Explorer rating ranges.
 * Each adjacent pair `(RATING_STOPS[i], RATING_STOPS[i + 1])` corresponds to `RATING_BUCKETS[i]`
 * (e.g. `1200–1800` maps to `[1200, 1400, 1600]`, covering ratings 1200–1799 on Lichess).
 */
export const RATING_STOPS = [...RATING_BUCKETS, Infinity] as const;

const MAX_STOP_IDX = RATING_STOPS.length - 1;

export function stopLabel(stop: number): string {
  return stop === Infinity ? '∞' : String(stop);
}

/** Converts two boundary stop indices (in either order) into the inclusive Lichess rating buckets. */
export function bucketsForBounds(aIdx: number, bIdx: number): number[] {
  const lo = Math.max(0, Math.min(MAX_STOP_IDX - 1, Math.min(aIdx, bIdx)));
  const hi = Math.max(lo + 1, Math.min(MAX_STOP_IDX, Math.max(aIdx, bIdx)));
  return RATING_BUCKETS.slice(lo, hi);
}

/** Maps a Lichess bucket array onto its contiguous `[lo, hi]` stop indices in `RATING_STOPS`. */
export function boundsFromRatings(ratings: readonly number[]): { lo: number; hi: number } {
  const indices = [...new Set(ratings)]
    .map(r => RATING_BUCKETS.indexOf(r as (typeof RATING_BUCKETS)[number]))
    .filter(i => i >= 0)
    .sort((a, b) => a - b);

  if (indices.length === 0 || indices.length === RATING_BUCKETS.length) {
    return { lo: 0, hi: MAX_STOP_IDX };
  }
  return {
    lo: indices[0]!,
    hi: indices[indices.length - 1]! + 1,
  };
}

/** Formats selected Lichess Elo buckets into a compact range (e.g. "All Elo", "0–1800", "1800+", "1200–1800"). */
export function formatRatingRange(ratings: readonly number[]): string {
  const { lo, hi } = boundsFromRatings(ratings);
  if (lo === 0 && hi === MAX_STOP_IDX) return 'All Elo';
  if (lo === 0) return `0–${RATING_STOPS[hi]}`;
  if (hi === MAX_STOP_IDX) return `${RATING_STOPS[lo]}+`;
  return `${RATING_STOPS[lo]}–${RATING_STOPS[hi]}`;
}

/**
 * Click-two-bounds Lichess Explorer Elo ribbon (`0 … ∞`).
 * Supports All (`0–∞`), `0–x`, `x+` (`x–∞`), and `a–b`, wrapping cleanly to a 0-gap 5×2 grid
 * inside narrow containers via CSS `@container`.
 */
export function ExplorerRatingPicker({
  ratings,
  onChange,
}: {
  ratings: readonly number[];
  onChange: (next: number[]) => void;
}) {
  const { lo, hi } = boundsFromRatings(ratings);
  const isAll = lo === 0 && hi === MAX_STOP_IDX;
  const [pending, setPending] = useState<number | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const previewLo =
    pending !== null && hoverIdx !== null && hoverIdx !== pending
      ? Math.min(pending, hoverIdx)
      : null;
  const previewHi =
    pending !== null && hoverIdx !== null && hoverIdx !== pending
      ? Math.max(pending, hoverIdx)
      : null;

  const handleStopClick = (idx: number) => {
    if (pending === null) {
      setPending(idx);
      return;
    }
    if (pending === idx) {
      setPending(null);
      return;
    }
    const next = bucketsForBounds(pending, idx);
    setPending(null);
    setHoverIdx(null);
    onChange(next);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && pending !== null) {
      event.stopPropagation();
      setPending(null);
      setHoverIdx(null);
    }
  };

  return (
    <div className="elo-picker" onKeyDown={handleKeyDown}>
      <div
        className="elo-ribbon"
        role="group"
        aria-label="Lichess Elo range bounds"
        onMouseLeave={() => setHoverIdx(null)}
      >
        {RATING_STOPS.map((stop, idx) => {
          const isPending = pending === idx;
          const isEndpoint = pending === null && (idx === lo || idx === hi);
          const inRange = pending === null && idx > lo && idx < hi;
          const inPreview =
            previewLo !== null && previewHi !== null && idx >= previewLo && idx <= previewHi;
          const label = stopLabel(stop);
          const ariaLabel =
            stop === Infinity
              ? 'No upper Elo limit (∞)'
              : stop === 0
                ? '0 Elo (minimum)'
                : `${stop} Elo`;

          const className = [
            'elo-stop',
            isPending ? 'is-pending' : '',
            isEndpoint ? 'is-endpoint' : '',
            inRange ? 'in-range' : '',
            !isPending && inPreview ? 'in-preview' : '',
          ]
            .filter(Boolean)
            .join(' ');

          return (
            <button
              key={label}
              type="button"
              className={className}
              aria-label={ariaLabel}
              aria-pressed={isEndpoint || isPending}
              onMouseEnter={() => setHoverIdx(idx)}
              onFocus={() => setHoverIdx(idx)}
              onBlur={() => setHoverIdx(prev => (prev === idx ? null : prev))}
              onClick={() => handleStopClick(idx)}
            >
              {label}
            </button>
          );
        })}
      </div>

      <div className="elo-ribbon-foot">
        <span className="elo-ribbon-hint">
          {pending !== null
            ? `From ${stopLabel(RATING_STOPS[pending]!)} — pick 2nd bound`
            : 'Pick 2 bounds (0 or ∞ for open-ended)'}
        </span>
        <button
          type="button"
          className={`elo-all-btn ${pending === null && isAll ? 'is-active' : ''}`}
          onClick={() => {
            setPending(null);
            setHoverIdx(null);
            onChange([...RATING_BUCKETS]);
          }}
        >
          All
        </button>
      </div>
    </div>
  );
}
