import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import type { Chess, PieceSymbol, Square } from 'chess.js';
import { Chessboard, defaultPieces } from 'react-chessboard';
import type { Annotation } from '../../shared/protocol';
import {
  lastMoveOf,
  legalTargets,
  needsPromotion,
  pendingPromotionFen,
  promotionPickerLayout,
  squareCenter,
  type Promotion,
} from '../chess';
import type { PreviewArrow } from '../proseMoves';

const PROMOTION_NAMES: Record<Promotion, string> = {
  q: 'Queen',
  r: 'Rook',
  b: 'Bishop',
  n: 'Knight',
};
const LAST_MOVE: CSSProperties = { backgroundImage: 'linear-gradient(#d6aa3c61, #d6aa3c61)' };
const SELECTED_SQUARE = 'linear-gradient(#d6aa3c88, #d6aa3c88)';
const MOVE_DOT = 'radial-gradient(circle closest-side, rgba(0, 0, 0, 0.18) 31%, transparent 33%)';
const CAPTURE_RING =
  'radial-gradient(circle closest-side, transparent 77%, rgba(0, 0, 0, 0.18) 79% 95%, transparent 97%)';
const DARK = '#b5a688';
const LIGHT = '#e6ddc9';
const notation = (color: string): CSSProperties => ({ color, fontSize: '11px', fontWeight: 500 });
const ARROW_INSET = 20;
const OVERLAP_OFFSET = 18;
const FILES = 'abcdefgh';

type Selection = { fen: string; from: Square; to?: Square };

export type SquareHighlight = { id?: string; square: Square; color: string };

export type SquareBadge = {
  square: Square;
  glyph: string;
  icon?: 'book';
  className: string;
  title: string;
};

type PhantomPiece = {
  square: Square;
  pieceKey: keyof typeof defaultPieces;
  color: string;
  occupied: boolean;
};

function squareCoords(
  square: Square,
  flipped: boolean,
): { col: number; row: number; isLight: boolean } {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  return {
    col: flipped ? 7 - file : file,
    row: flipped ? rank : 7 - rank,
    isLight: (file + rank) % 2 === 1,
  };
}

function inferPieceSymbol(arrow: PreviewArrow): PieceSymbol {
  if (arrow.piece) return arrow.piece;
  const first = arrow.san[0];
  if (first === 'N') return 'n';
  if (first === 'B') return 'b';
  if (first === 'R') return 'r';
  if (first === 'Q') return 'q';
  if (first === 'K' || first === 'O') return 'k';
  return 'p';
}

function squareFromPoint(
  wrap: HTMLDivElement | null,
  clientX: number,
  clientY: number,
  flipped: boolean,
): Square | null {
  if (!wrap) return null;
  const rect = wrap.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const col = Math.floor(((clientX - rect.left) / rect.width) * 8);
  const row = Math.floor(((clientY - rect.top) / rect.height) * 8);
  if (col < 0 || col > 7 || row < 0 || row > 7) return null;
  const fileIndex = flipped ? 7 - col : col;
  const rank = flipped ? row + 1 : 8 - row;
  return `${FILES[fileIndex]}${rank}` as Square;
}

export function Board(props: {
  position: Chess;
  flipped: boolean;
  interactive: boolean;
  onMove: (from: Square, to: Square, promotion?: Promotion) => boolean;
  arrows: Annotation[];
  activeArrow: string | null;
  activeHighlight?: string | null;
  previewArrows?: readonly PreviewArrow[];
  previewHighlights?: readonly SquareHighlight[];
  candidates: Annotation[];
  highlights?: SquareHighlight[];
  badge?: SquareBadge;
  evalBar: ReactNode;
  /** Touch-accessible annotate mode: tap square to highlight, tap two squares for an arrow. */
  annotateMode?: boolean;
  onToggleArrow?: (from: Square, to: Square) => void;
  onToggleHighlight?: (square: Square) => void;
  onClearUserAnnotations?: () => void;
  id?: string;
  /** Rendered inside the board frame, e.g. the board-size grip. */
  resizeHandle?: ReactNode;
}) {
  const {
    position,
    flipped,
    interactive,
    onMove,
    arrows,
    activeArrow,
    activeHighlight = null,
    previewArrows = [],
    previewHighlights = [],
    candidates,
    badge,
    evalBar,
    annotateMode = false,
    onToggleArrow,
    onToggleHighlight,
    onClearUserAnnotations,
  } = props;
  const fen = position.fen();
  const wrapRef = useRef<HTMLDivElement>(null);
  const rightDragFrom = useRef<Square | null>(null);
  const [stored, setSelection] = useState<Selection | null>(null);
  const [annotateAnchor, setAnnotateAnchor] = useState<{ fen: string; square: Square } | null>(
    null,
  );

  const selection = !annotateMode && interactive && stored?.fen === fen ? stored : null;
  const activeAnchor = annotateMode && annotateAnchor?.fen === fen ? annotateAnchor.square : null;
  const promoting = selection?.to !== undefined;
  const targets = selection && !promoting ? legalTargets(position, selection.from) : [];
  // While choosing, show the pawn already on the promotion square (Chess.com style).
  const shownFen =
    selection?.to !== undefined ? pendingPromotionFen(position, selection.from, selection.to) : fen;
  const promotionColor = position.turn();

  const cancelPromotion = () => setSelection(null);
  const choosePromotion = (piece: Promotion) => {
    if (!selection?.to) return;
    const { from, to } = selection;
    setSelection(null);
    onMove(from, to, piece);
  };

  useEffect(() => {
    if (!promoting) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setSelection(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [promoting]);

  const move = (from: Square, to: Square) => {
    if (!interactive || promoting || annotateMode) return false;
    if (needsPromotion(position, from, to)) {
      setSelection({ fen, from, to });
      return false;
    }
    setSelection(null);
    return onMove(from, to);
  };

  const handleMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button === 0) {
      if (!annotateMode) onClearUserAnnotations?.();
      return;
    }
    if (event.button !== 2) return;
    if (!onToggleArrow && !onToggleHighlight) return;
    event.preventDefault();
    rightDragFrom.current = squareFromPoint(wrapRef.current, event.clientX, event.clientY, flipped);
  };

  const handleRightUp = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button !== 2) return;
    const from = rightDragFrom.current;
    rightDragFrom.current = null;
    if (!from) return;
    const to = squareFromPoint(wrapRef.current, event.clientX, event.clientY, flipped);
    if (!to) return;
    event.preventDefault();
    if (from === to) onToggleHighlight?.(from);
    else onToggleArrow?.(from, to);
  };

  const squareStyles: Record<string, CSSProperties> = {};
  const lastMove = selection?.to
    ? { from: selection.from, to: selection.to }
    : lastMoveOf(position);
  if (lastMove) squareStyles[lastMove.from] = squareStyles[lastMove.to] = LAST_MOVE;
  const hasAnyFocus =
    activeHighlight !== null ||
    activeArrow !== null ||
    previewArrows.length > 0 ||
    previewHighlights.length > 0;
  for (const highlight of props.highlights ?? []) {
    const isActive = activeHighlight !== null && highlight.id === activeHighlight;
    if (isActive) {
      squareStyles[highlight.square] = {
        ...squareStyles[highlight.square],
        backgroundImage: `linear-gradient(${highlight.color}52, ${highlight.color}52)`,
        boxShadow: `inset 0 0 0 6px ${highlight.color}`,
      };
    } else if (hasAnyFocus) {
      squareStyles[highlight.square] = {
        ...squareStyles[highlight.square],
        backgroundImage: `linear-gradient(${highlight.color}14, ${highlight.color}14)`,
        boxShadow: `inset 0 0 0 2px ${highlight.color}38`,
      };
    } else {
      squareStyles[highlight.square] = {
        ...squareStyles[highlight.square],
        backgroundImage: `linear-gradient(${highlight.color}38, ${highlight.color}38)`,
        boxShadow: `inset 0 0 0 3px ${highlight.color}cc`,
      };
    }
  }
  for (const highlight of previewHighlights) {
    squareStyles[highlight.square] = {
      ...squareStyles[highlight.square],
      backgroundImage: `linear-gradient(${highlight.color}52, ${highlight.color}52)`,
      boxShadow: `inset 0 0 0 5px ${highlight.color}`,
    };
  }
  const hasHighlightFocus = activeHighlight !== null || previewHighlights.length > 0;

  const phantomPieces: PhantomPiece[] = [];
  if (previewArrows.length > 0) {
    // Track pieces moved by earlier arrows in the same preview sequence so chains like e2→e4→e5
    // don't draw a redundant phantom on a square an earlier preview arrow already points into.
    const arrived = new Map<Square, { color: 'w' | 'b'; type: PieceSymbol }>();
    const seen = new Set<string>();
    for (const arrow of previewArrows) {
      const colorChar: 'w' | 'b' = arrow.side === 'white' ? 'w' : 'b';
      const type = inferPieceSymbol(arrow);
      const virtual = arrived.get(arrow.from);
      const live = position.get(arrow.from);
      const matchesVirtual = virtual?.color === colorChar && virtual.type === type;
      const matchesLive = !virtual && live?.color === colorChar && live.type === type;
      if (!matchesVirtual && !matchesLive) {
        const pieceKey = `${colorChar}${type.toUpperCase()}` as keyof typeof defaultPieces;
        const dedupeKey = `${arrow.from}:${pieceKey}`;
        if (!seen.has(dedupeKey)) {
          seen.add(dedupeKey);
          phantomPieces.push({
            square: arrow.from,
            pieceKey,
            color: arrow.color,
            occupied: !!live,
          });
        }
      }
      arrived.delete(arrow.from);
      arrived.set(arrow.to, { color: colorChar, type });
    }
  }
  for (const square of targets) {
    const indicator = position.get(square) ? CAPTURE_RING : MOVE_DOT;
    const prevBg = squareStyles[square]?.backgroundImage;
    squareStyles[square] = {
      ...squareStyles[square],
      backgroundImage: prevBg ? `${indicator}, ${prevBg}` : indicator,
    };
  }
  if (selection && !promoting) {
    const prevBg = squareStyles[selection.from]?.backgroundImage;
    squareStyles[selection.from] = {
      ...squareStyles[selection.from],
      backgroundImage: prevBg ? `${SELECTED_SQUARE}, ${prevBg}` : SELECTED_SQUARE,
    };
  }
  if (activeAnchor) {
    squareStyles[activeAnchor] = {
      ...squareStyles[activeAnchor],
      boxShadow: 'inset 0 0 0 4px #4ade80dd',
    };
  }

  return (
    <>
      <div className="board-and-eval">
        {evalBar}
        <div
          ref={wrapRef}
          className={`board-wrap ${annotateMode ? 'is-annotating' : ''}`}
          onContextMenu={event => event.preventDefault()}
          onMouseDown={handleMouseDown}
          onMouseUp={handleRightUp}
        >
          <Chessboard
            options={{
              id: props.id ?? 'session-board',
              position: shownFen,
              boardOrientation: flipped ? 'black' : 'white',
              animationDurationInMs: 85,
              allowDrawingArrows: false,
              allowDragging: interactive && !promoting && !annotateMode,
              darkSquareStyle: { backgroundColor: DARK },
              lightSquareStyle: { backgroundColor: LIGHT },
              darkSquareNotationStyle: notation(LIGHT),
              lightSquareNotationStyle: notation(DARK),
              squareStyles,
              canDragPiece: ({ square }) =>
                !!square &&
                interactive &&
                !promoting &&
                !annotateMode &&
                position.get(square as Square)?.color === position.turn(),
              onPieceDrop: ({ sourceSquare, targetSquare }) =>
                !!targetSquare && move(sourceSquare as Square, targetSquare as Square),
              onSquareClick: ({ square }) => {
                const target = square as Square;
                if (annotateMode) {
                  if (!activeAnchor) {
                    setAnnotateAnchor({ fen, square: target });
                  } else if (activeAnchor === target) {
                    setAnnotateAnchor(null);
                    onToggleHighlight?.(target);
                  } else {
                    const from = activeAnchor;
                    setAnnotateAnchor(null);
                    onToggleArrow?.(from, target);
                  }
                  return;
                }
                if (!interactive || promoting) return;
                if (selection && targets.includes(target)) move(selection.from, target);
                else {
                  const own = position.get(target)?.color === position.turn();
                  setSelection(own ? { fen, from: target } : null);
                }
              },
            }}
          />
          <PhantomOverlay phantoms={phantomPieces} flipped={flipped} />
          <ArrowOverlay
            arrows={arrows}
            active={activeArrow}
            previewArrows={previewArrows}
            hasHighlightFocus={hasHighlightFocus}
            candidates={candidates}
            badge={badge}
            flipped={flipped}
          />
          {props.resizeHandle}
          {selection?.to && (
            <PromotionPicker
              square={selection.to}
              color={promotionColor}
              flipped={flipped}
              onChoose={choosePromotion}
              onCancel={cancelPromotion}
            />
          )}
        </div>
      </div>
    </>
  );
}

/**
 * Chess.com-style promotion picker drawn over the board: a column of pieces on the promotion
 * file (queen nearest the square) plus a cancel cell, over a dimmed board that also cancels.
 */
function PromotionPicker({
  square,
  color,
  flipped,
  onChoose,
  onCancel,
}: {
  square: Square;
  color: 'w' | 'b';
  flipped: boolean;
  onChoose: (piece: Promotion) => void;
  onCancel: () => void;
}) {
  const { col, pieces, cancelTop } = promotionPickerLayout(square, flipped);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => buttons.current[0]?.focus(), []);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const key = event.key.toLowerCase();
    const direct = pieces.find(({ piece }) => piece === key);
    if (direct) {
      event.preventDefault();
      onChoose(direct.piece);
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const current = buttons.current.findIndex(button => button === document.activeElement);
    const towardCenter = pieces[1]!.row > pieces[0]!.row ? 'ArrowDown' : 'ArrowUp';
    const step = event.key === towardCenter ? 1 : -1;
    const next = (Math.max(0, current) + step + pieces.length) % pieces.length;
    buttons.current[next]?.focus();
  };

  return (
    // Keep board-level handlers (e.g. clearing user annotations on click) out of the picker.
    <div className="promotion-layer" onMouseDown={event => event.stopPropagation()}>
      <button
        type="button"
        className="promotion-scrim"
        aria-label="Cancel promotion"
        tabIndex={-1}
        onClick={onCancel}
      />
      <div
        className="promotion-picker"
        role="dialog"
        aria-label="Choose promotion piece"
        style={{ left: `${col * 12.5}%` }}
        onKeyDown={handleKeyDown}
      >
        {pieces.map(({ piece, row }, index) => {
          const Piece =
            defaultPieces[`${color}${piece.toUpperCase()}` as keyof typeof defaultPieces];
          return (
            <button
              key={piece}
              ref={el => {
                buttons.current[index] = el;
              }}
              type="button"
              className="promotion-choice"
              style={{ top: `${row * 12.5}%` }}
              aria-label={`Promote to ${PROMOTION_NAMES[piece]}`}
              title={`${PROMOTION_NAMES[piece]} (${piece.toUpperCase()})`}
              onClick={() => onChoose(piece)}
            >
              {Piece?.({ svgStyle: { width: '86%', height: '86%' } })}
            </button>
          );
        })}
        <button
          type="button"
          className="promotion-cancel"
          style={{ top: `${cancelTop * 12.5}%` }}
          aria-label="Cancel promotion"
          title="Cancel (Esc)"
          onClick={onCancel}
        >
          ×
        </button>
      </div>
    </div>
  );
}

function PhantomOverlay({
  phantoms,
  flipped,
}: {
  phantoms: readonly PhantomPiece[];
  flipped: boolean;
}) {
  if (phantoms.length === 0) return null;
  return (
    <div className="phantom-overlay" aria-hidden="true">
      {phantoms.map(phantom => {
        const { col, row, isLight } = squareCoords(phantom.square, flipped);
        const Piece = defaultPieces[phantom.pieceKey];
        const veil = isLight ? `${LIGHT}cc` : `${DARK}cc`;
        return (
          <div
            key={`${phantom.square}-${phantom.pieceKey}`}
            className={`phantom-piece ${phantom.occupied ? 'is-occupied' : ''}`}
            style={{
              left: `${col * 12.5}%`,
              top: `${row * 12.5}%`,
              borderColor: `${phantom.color}bb`,
              backgroundColor: phantom.occupied ? veil : `${phantom.color}18`,
            }}
          >
            {Piece?.({ svgStyle: { width: '90%', height: '90%' } })}
          </div>
        );
      })}
    </div>
  );
}

function ArrowOverlay(props: {
  arrows: Annotation[];
  active: string | null;
  previewArrows: readonly PreviewArrow[];
  hasHighlightFocus: boolean;
  candidates: Annotation[];
  badge?: SquareBadge;
  flipped: boolean;
}) {
  const { arrows, active, previewArrows, hasHighlightFocus, candidates, badge, flipped } = props;
  const hasPreview = previewArrows.length > 0;
  const dimArrows = hasPreview || hasHighlightFocus;
  const [badgeX, badgeY] = badge ? squareCenter(badge.square, flipped) : [0, 0];
  const sameSquares = (a: { from: Square; to: Square }, b: { from: Square; to: Square }) =>
    (a.from === b.from && a.to === b.to) || (a.from === b.to && a.to === b.from);

  const geometry = (
    arrow: { from: Square; to: Square; color: string },
    markerId: string,
    offset = 0,
  ) => {
    const [x1, y1] = squareCenter(arrow.from, flipped);
    const [x2, y2] = squareCenter(arrow.to, flipped);
    const length = Math.hypot(x2 - x1, y2 - y1) || 1;
    const [dx, dy] = [(x2 - x1) / length, (y2 - y1) / length];
    return {
      x1: x1 - dy * offset,
      y1: y1 + dx * offset,
      x2: x2 - dy * offset - dx * ARROW_INSET,
      y2: y2 + dx * offset - dy * ARROW_INSET,
      strokeLinecap: 'round' as const,
      stroke: arrow.color,
      markerEnd: `url(#${markerId})`,
    };
  };

  return (
    <svg className="annotation-overlay" viewBox="0 0 800 800" aria-hidden="true">
      <defs>
        {arrows.map((arrow, index) => (
          <marker
            key={`a-${index}`}
            id={`head-a-${index}`}
            markerWidth="4"
            markerHeight="4"
            refX="3"
            refY="2"
            orient="auto"
          >
            <path d="M0,0 L4,2 L0,4 Z" fill={arrow.color} />
          </marker>
        ))}
        {candidates.map((arrow, index) => (
          <marker
            key={`c-${index}`}
            id={`head-c-${index}`}
            markerWidth="4"
            markerHeight="4"
            refX="3"
            refY="2"
            orient="auto"
          >
            <path d="M0,0 L4,2 L0,4 Z" fill={arrow.color} />
          </marker>
        ))}
        {previewArrows.map((arrow, index) => (
          <marker
            key={`p-${index}`}
            id={`head-p-${index}`}
            markerWidth="4"
            markerHeight="4"
            refX="3"
            refY="2"
            orient="auto"
          >
            <path d="M0,0 L4,2 L0,4 Z" fill={arrow.color} />
          </marker>
        ))}
      </defs>
      {candidates.map((candidate, index) => {
        const overlaps = arrows.some(arrow => sameSquares(arrow, candidate));
        return (
          <line
            key={`c-${index}`}
            {...geometry(candidate, `head-c-${index}`, overlaps ? OVERLAP_OFFSET : 0)}
            strokeWidth={10}
            strokeDasharray="1 20"
            opacity={dimArrows ? 0.18 : 0.95}
          />
        );
      })}
      {arrows.map((arrow, index) => {
        const isActive = active === arrow.id;
        return (
          <line
            key={`a-${index}`}
            {...geometry(arrow, `head-a-${index}`)}
            strokeWidth={isActive ? 15 : 12}
            opacity={dimArrows ? 0.22 : isActive ? 1 : active ? 0.22 : 0.86}
          />
        );
      })}
      {previewArrows.map((arrow, index) => {
        // Count prior preview arrows sharing the exact same square pair so overlapping moves fan cleanly.
        let priorSame = 0;
        for (let i = 0; i < index; i++) {
          if (sameSquares(previewArrows[i]!, arrow)) priorSame += 1;
        }
        const offset =
          priorSame === 0 ? 0 : (priorSame % 2 === 1 ? 1 : -1) * Math.ceil(priorSame / 2) * 20;
        const geom = geometry(arrow, `head-p-${index}`, offset);
        const showStep = previewArrows.length >= 2 && arrow.step !== undefined;
        // Place step badge 34% along the shaft so multiple captures onto one square never stack badges.
        const bx = geom.x1 + (geom.x2 - geom.x1) * 0.34;
        const by = geom.y1 + (geom.y2 - geom.y1) * 0.34;
        return (
          <g key={`p-${index}`} className="preview-arrow">
            {arrow.setup ? (
              // Lead-in move from the parked anchor position: softer so the hovered line stands out.
              <line {...geom} strokeWidth={10} strokeDasharray="22 14" opacity={0.5} />
            ) : (
              <line {...geom} strokeWidth={13} opacity={0.94} />
            )}
            {showStep && (
              <>
                <circle
                  cx={bx}
                  cy={by}
                  r={16}
                  fill={arrow.color}
                  opacity={arrow.setup ? 0.6 : 1}
                  stroke="#131110"
                  strokeWidth={3}
                />
                <text
                  x={bx}
                  y={by + 1}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill="#ffffff"
                  fontSize="20"
                  fontWeight="700"
                  fontFamily="var(--sans)"
                >
                  {arrow.step}
                </text>
              </>
            )}
          </g>
        );
      })}
      {badge && !dimArrows && (
        <g
          className={`square-badge ${badge.className}`}
          transform={`translate(${Math.min(badgeX + 40, 778)} ${Math.max(badgeY - 40, 22)})`}
        >
          <title>{badge.title}</title>
          <circle r="20" />
          {badge.icon === 'book' ? (
            <path d="M-1.2 -5.2 C-3.8 -7.4 -7.5 -8.0 -10.8 -7.2 L-10.8 5.6 C-7.4 4.9 -3.8 5.6 -1.2 7.8 Z M1.2 -5.2 C3.8 -7.4 7.5 -8.0 10.8 -7.2 L10.8 5.6 C7.4 4.9 3.8 5.6 1.2 7.8 Z" />
          ) : (
            <text textAnchor="middle" dominantBaseline="central">
              {badge.glyph}
            </text>
          )}
        </g>
      )}
    </svg>
  );
}
