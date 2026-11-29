import { RATING_BUCKETS } from '../../shared/protocol';

const PRESETS: readonly { label: string; ratings: readonly number[] }[] = [
  { label: 'All', ratings: RATING_BUCKETS },
  { label: '<1400', ratings: [0, 1000, 1200] },
  { label: '1000–1600', ratings: [1000, 1200, 1400] },
  { label: '1400–2000', ratings: [1400, 1600, 1800] },
  { label: '1800+', ratings: [1800, 2000, 2200, 2500] },
  { label: '2200+', ratings: [2200, 2500] },
];

export function ratingBucketLabel(bucket: number): string {
  if (bucket === 0) return '<1000';
  if (bucket === 2500) return '2500+';
  return String(bucket);
}

/** Formats selected Lichess Elo buckets into a compact human-readable range (e.g. "1400–2000", "1800+"). */
export function formatRatingRange(ratings: readonly number[]): string {
  const unique = [...new Set(ratings)].sort((a, b) => a - b);
  if (unique.length === 0 || unique.length === RATING_BUCKETS.length) return 'All Elo';

  const indices = unique
    .map(r => RATING_BUCKETS.indexOf(r as (typeof RATING_BUCKETS)[number]))
    .filter(i => i >= 0);
  if (indices.length === 0) return 'All Elo';

  const isContiguous = indices.every((idx, pos) => pos === 0 || idx === indices[pos - 1]! + 1);
  if (!isContiguous) {
    return unique.map(ratingBucketLabel).join(', ');
  }

  const firstIdx = indices[0]!;
  const lastIdx = indices[indices.length - 1]!;
  const low = RATING_BUCKETS[firstIdx]!;
  const nextBucket = RATING_BUCKETS[lastIdx + 1];

  if (low === 0 && nextBucket !== undefined) return `<${nextBucket}`;
  if (nextBucket === undefined) return `${low}+`;
  return `${low}–${nextBucket}`;
}

function sameRatings(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort((x, y) => x - y);
  const sortedB = [...b].sort((x, y) => x - y);
  return sortedA.every((v, i) => v === sortedB[i]);
}

/** Reusable Lichess Explorer Elo bucket selector with quick range presets. */
export function ExplorerRatingPicker({
  ratings,
  onChange,
}: {
  ratings: readonly number[];
  onChange: (next: number[]) => void;
}) {
  const selected = new Set(ratings);

  const toggleBucket = (bucket: number) => {
    const next = new Set(selected);
    if (next.has(bucket)) {
      if (next.size <= 1) return; // Lichess requires at least one rating bucket.
      next.delete(bucket);
    } else {
      next.add(bucket);
    }
    onChange([...next].sort((a, b) => a - b));
  };

  return (
    <div className="elo-picker">
      <div className="elo-presets" role="group" aria-label="Elo range presets">
        {PRESETS.map(preset => (
          <button
            key={preset.label}
            type="button"
            className={`elo-preset ${sameRatings(ratings, preset.ratings) ? 'is-active' : ''}`}
            onClick={() => onChange([...preset.ratings])}
          >
            {preset.label}
          </button>
        ))}
      </div>
      <div className="elo-buckets" role="group" aria-label="Lichess rating buckets">
        {RATING_BUCKETS.map(bucket => {
          const active = selected.has(bucket);
          const locked = active && selected.size === 1;
          return (
            <button
              key={bucket}
              type="button"
              className={`elo-bucket ${active ? 'is-active' : ''}`}
              aria-pressed={active}
              disabled={locked}
              title={
                locked
                  ? 'At least one rating bucket must stay selected'
                  : `Toggle ${ratingBucketLabel(bucket)} Elo bucket`
              }
              onClick={() => toggleBucket(bucket)}
            >
              {ratingBucketLabel(bucket)}
            </button>
          );
        })}
      </div>
    </div>
  );
}
