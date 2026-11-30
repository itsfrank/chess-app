import type { CapturablePiece } from '../chess';

const PIECE_NAMES: Record<CapturablePiece, string> = {
  p: 'pawn',
  n: 'knight',
  b: 'bishop',
  r: 'rook',
  q: 'queen',
};

/**
 * Miniature Chess.com-style captured piece silhouettes plus `+N` material advantage,
 * displayed inline next to the White/Black player label.
 */
export function CapturedPieces({
  pieces,
  advantage,
  pieceColor,
}: {
  pieces: readonly CapturablePiece[];
  advantage: number;
  pieceColor: 'white' | 'black';
}) {
  if (pieces.length === 0 && advantage === 0) return null;

  const groups: { type: CapturablePiece; count: number }[] = [];
  for (const type of pieces) {
    const prev = groups[groups.length - 1];
    if (prev && prev.type === type) prev.count += 1;
    else groups.push({ type, count: 1 });
  }

  const summaryParts = groups.map(g =>
    g.count > 1 ? `${g.count} ${PIECE_NAMES[g.type]}s` : `1 ${PIECE_NAMES[g.type]}`,
  );
  if (advantage > 0) summaryParts.push(`+${advantage}`);

  return (
    <span
      className={`captured-material is-${pieceColor}`}
      aria-label={`Captured: ${summaryParts.join(', ')}`}
    >
      {groups.map(group => (
        <span className="captured-group" key={group.type} aria-hidden="true">
          {Array.from({ length: group.count }, (_, index) => (
            <PieceSilhouette key={index} type={group.type} />
          ))}
        </span>
      ))}
      {advantage > 0 && <span className="captured-advantage">+{advantage}</span>}
    </span>
  );
}

function PieceSilhouette({ type }: { type: CapturablePiece }) {
  return (
    <svg
      className="captured-piece"
      viewBox="2 2 20 20"
      width="19"
      height="19"
      aria-hidden="true"
      focusable="false"
    >
      {type === 'p' && (
        <path d="M12 4.6a3.1 3.1 0 1 0 0 6.2 3.1 3.1 0 0 0 0-6.2Zm-2.6 6.7c-.9.4-1.2 1.5-.6 2.1l.8.8c-1.2 1.4-2.3 2.9-3 4.8h10.8c-.7-1.9-1.8-3.4-3-4.8l.8-.8c.6-.6.3-1.7-.6-2.1H9.4ZM5.4 19.6h13.2v2H5.4v-2Z" />
      )}
      {type === 'n' && (
        <path d="M10.4 3.4 9.1 5.6C7.1 6.9 5.3 8.9 4.5 11.2c-.4 1 .2 2.1 1.3 2.3l1.8.2c.8-.5 1.8-1.1 2.7-1.5-.4 1.5-1.6 2.9-3.2 4.3-.6.6-.9 1.4-1 2.4h12.2c.3-3.3.2-6.9-1.2-10-1.1-2.6-3.5-4.3-6.7-5.5ZM5.2 19.6h13.6v2H5.2v-2Z" />
      )}
      {type === 'b' && (
        <>
          <circle cx="12" cy="4" r="1.7" />
          <path d="M12 6.1c-3 1.9-4.7 4.4-4.7 7 0 1.4.7 2.5 1.8 3.2-.6.7-1.2 1.5-1.6 2.4h9c-.4-.9-1-1.7-1.6-2.4 1.1-.7 1.8-1.8 1.8-3.2 0-1.1-.3-2.1-.8-3.1l-3.1 3.1-1.1-1.1 3.1-3.1c-.8-1-1.7-1.9-2.8-2.8ZM5.2 19.6h13.6v2H5.2v-2Z" />
        </>
      )}
      {type === 'r' && (
        <path d="M5.8 4.2v4.6l1.8 1.4v6.3L6 18.8h12l-1.6-2.3v-6.3l1.8-1.4V4.2h-2.7v2.2h-2.1V4.2h-2.8v2.2H8.5V4.2H5.8ZM5.2 19.6h13.6v2H5.2v-2Z" />
      )}
      {type === 'q' && (
        <>
          <circle cx="4" cy="7.2" r="1.5" />
          <circle cx="7.9" cy="4.9" r="1.5" />
          <circle cx="12" cy="4" r="1.5" />
          <circle cx="16.1" cy="4.9" r="1.5" />
          <circle cx="20" cy="7.2" r="1.5" />
          <path d="M4.5 9.1 7 18.8h10l2.5-9.7-3.2 3.9-.3-5.9-2.5 5L12 6.2l-1.5 5.9-2.5-5-.3 5.9-3.2-3.9ZM5.2 19.6h13.6v2H5.2v-2Z" />
        </>
      )}
    </svg>
  );
}
