import { useEffect, useRef } from 'react';
import { defaultPieces } from 'react-chessboard';
import type { Chess } from 'chess.js';
const icons = {
  branch: 'M5 20V4m0 12C5 9 18 16 18 5M2 4h6M15 5h6',
  tree: 'M5 5v14m0-9h10m-10 9h10M3 3h4v4H3zm12 5h5v4h-5zm0 9h5v4h-5z',
  flip: 'M4 9a8 8 0 0 1 13-4l3 3m0-5v5h-5m5 7a8 8 0 0 1-13 4l-3-3m0 5v-5h5',
  note: 'M5 3h14v18H5zM9 8h6m-6 4h6m-6 4h3',
  analyze: 'M3 19h18M4 15l5-6 4 4 7-9m-5 0h5v5',
  light: 'M9 17c0-4-4-4-4-9a7 7 0 0 1 14 0c0 5-4 5-4 9zm1 4h4',
  pause: 'M8 5v14M16 5v14',
  play: 'M6 4v16l13-8z',
  next: 'm9 5 7 7-7 7',
  back: 'm15 5-7 7 7 7',
  down: 'm6 9 6 6 6-6',
  arrow: 'M4 20 20 4M7 4h13v13',
  check: 'm4 13 5 5L20 6',
  close: 'm6 6 12 12M6 18 18 6',
  clock: 'M12 7v5l4 2m5-2a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
  settings: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 5h4v4H7zm6 10h4v4h-4z',
};
export function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      stroke="currentColor"
      fill="none"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={icons[name]} />
    </svg>
  );
}
export function Piece({ code }: { code: string }) {
  const P = defaultPieces[code];
  return (
    <span className="piece">
      <P />
    </span>
  );
}
export function Moves({ game, jump }: { game: Chess; jump?: (ply: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const moves = game.history({ verbose: true });
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [moves.length]);
  return (
    <div ref={ref} className="moves">
      {!moves.length && <span>Starting position</span>}
      {moves.map((m, i) => (
        <button key={i} disabled={!jump} onClick={() => jump?.(i + 1)}>
          {(m.color === 'w' || !i) && (
            <small>
              {m.before.split(' ')[5]}
              {m.color === 'w' ? '.' : '…'}
            </small>
          )}
          {m.san}
        </button>
      ))}
    </div>
  );
}
