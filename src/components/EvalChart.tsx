import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import type { Evaluation } from '../../shared/protocol';
import { scoreText, whiteShare } from '../analysis';
import type { EvalChartPoint } from '../hooks/useGameEvalChart';

const CHART_HEIGHT = 64;
const EDGE_PAD = 3;

function evalToY(score: Evaluation, height: number): number {
  const share = Math.max(4, Math.min(96, whiteShare(score)));
  return height * (1 - share / 100);
}

function compactScore(score: Evaluation): string {
  if (score.type === 'mate' && score.value === 0) {
    return score.winner === 'white' ? '1–0' : '0–1';
  }
  return scoreText(score);
}

/**
 * Interactive Chess.com-style game evaluation area chart.
 * Hovering draws a vertical hairline and value dot at the nearest move; clicking jumps to that ply.
 */
export function EvalChart({
  points,
  currentPly,
  scanning,
  fogReason,
  onSelectPly,
}: {
  points: readonly EvalChartPoint[];
  currentPly: number | null;
  scanning: boolean;
  fogReason?: string | null;
  onSelectPly: (ply: number) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const clipId = useId();
  const [width, setWidth] = useState(520);
  const [hoveredPly, setHoveredPly] = useState<number | null>(null);
  // The chart div only exists once there are points (and no fog), so measure when it appears.
  const drawn = points.length >= 2 && !fogReason;

  useEffect(() => {
    const node = wrapRef.current;
    if (!node) return;
    const measure = () => {
      const next = Math.round(node.clientWidth);
      if (next > 0) setWidth(next);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [drawn]);

  if (points.length < 2) return null;

  if (fogReason) {
    return (
      <div className="eval-chart is-fog" role="region" aria-label={fogReason}>
        <span className="eval-chart-fog-label">{fogReason}</span>
      </div>
    );
  }

  const maxPly = points.length - 1;
  const xOf = (ply: number) => (maxPly > 0 ? (ply / maxPly) * width : 0);

  const plyFromClientX = (clientX: number): number => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.round(ratio * maxPly);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    setHoveredPly(plyFromClientX(event.clientX));
  };

  const handleClick = (event: PointerEvent<HTMLDivElement>) => {
    const target = plyFromClientX(event.clientX);
    onSelectPly(target);
  };

  // Build smooth white-area segments over evaluated points (typically one contiguous prefix 0..k).
  const evaluated = points.filter((p): p is EvalChartPoint & { evaluation: Evaluation } =>
    Boolean(p.evaluation),
  );
  let areaPath = '';
  if (evaluated.length >= 2) {
    const coords = evaluated.map(
      p => `${xOf(p.ply).toFixed(1)},${evalToY(p.evaluation, CHART_HEIGHT).toFixed(1)}`,
    );
    const firstX = xOf(evaluated[0]!.ply).toFixed(1);
    const lastX = xOf(evaluated[evaluated.length - 1]!.ply).toFixed(1);
    areaPath = `M ${firstX},${CHART_HEIGHT} L ${coords.join(' L ')} L ${lastX},${CHART_HEIGHT} Z`;
  } else if (evaluated.length === 1) {
    const y = evalToY(evaluated[0]!.evaluation, CHART_HEIGHT).toFixed(1);
    areaPath = `M 0,${CHART_HEIGHT} L 0,${y} L ${width},${y} L ${width},${CHART_HEIGHT} Z`;
  }

  const activePoint =
    currentPly !== null && currentPly >= 0 && currentPly <= maxPly ? points[currentPly] : null;
  const hoveredPoint =
    hoveredPly !== null && hoveredPly >= 0 && hoveredPly <= maxPly ? points[hoveredPly] : null;

  const hoverX = hoveredPoint ? xOf(hoveredPoint.ply) : 0;
  const hoverY =
    hoveredPoint?.evaluation !== undefined
      ? Math.max(
          EDGE_PAD + 2,
          Math.min(CHART_HEIGHT - EDGE_PAD - 2, evalToY(hoveredPoint.evaluation, CHART_HEIGHT)),
        )
      : null;

  const activeX = activePoint ? xOf(activePoint.ply) : 0;
  const activeY =
    activePoint?.evaluation !== undefined
      ? Math.max(
          EDGE_PAD + 2,
          Math.min(CHART_HEIGHT - EDGE_PAD - 2, evalToY(activePoint.evaluation, CHART_HEIGHT)),
        )
      : null;

  const tooltipLeftPct = hoveredPoint
    ? Math.max(10, Math.min(90, (hoveredPoint.ply / maxPly) * 100))
    : 50;

  return (
    <div
      ref={wrapRef}
      className={`eval-chart ${scanning ? 'is-scanning' : ''}`}
      role="region"
      aria-label="Game evaluation chart — hover to inspect, click to jump to a move"
      onPointerMove={handlePointerMove}
      onPointerLeave={() => setHoveredPly(null)}
      onClick={handleClick}
    >
      {hoveredPoint && (
        <div
          className="eval-chart-tooltip"
          style={{ left: `${tooltipLeftPct}%` }}
          aria-hidden="true"
        >
          <span>{hoveredPoint.label}</span>
          {hoveredPoint.evaluation && <strong>{compactScore(hoveredPoint.evaluation)}</strong>}
        </div>
      )}

      <svg
        className="eval-chart-svg"
        width={width}
        height={CHART_HEIGHT}
        viewBox={`0 0 ${width} ${CHART_HEIGHT}`}
        aria-hidden="true"
      >
        <defs>
          <clipPath id={clipId}>
            <rect x="0" y="0" width={width} height={CHART_HEIGHT} rx="5" ry="5" />
          </clipPath>
        </defs>

        <g clipPath={`url(#${clipId})`}>
          {/* Black advantage background */}
          <rect x="0" y="0" width={width} height={CHART_HEIGHT} fill="#2b2722" />

          {/* White advantage area fill */}
          {areaPath && <path d={areaPath} fill="#e6ddc9" />}

          {/* Equality (0.0) midline */}
          <line
            x1="0"
            y1={CHART_HEIGHT / 2}
            x2={width}
            y2={CHART_HEIGHT / 2}
            stroke="rgba(141, 132, 116, 0.55)"
            strokeWidth="1"
          />

          {/* Current ply indicator */}
          {activePoint && (!hoveredPoint || hoveredPoint.ply !== activePoint.ply) && (
            <>
              <line
                x1={activeX}
                y1="0"
                x2={activeX}
                y2={CHART_HEIGHT}
                stroke="rgba(217, 196, 138, 0.6)"
                strokeWidth="1.5"
              />
              {activeY !== null && (
                <circle
                  cx={activeX}
                  cy={activeY}
                  r="3.2"
                  fill="#d9c48a"
                  stroke="#131110"
                  strokeWidth="1.5"
                />
              )}
            </>
          )}

          {/* Hovered move vertical line & value dot */}
          {hoveredPoint && (
            <>
              <line
                x1={hoverX}
                y1="0"
                x2={hoverX}
                y2={CHART_HEIGHT}
                stroke="#d9c48a"
                strokeWidth="1.5"
              />
              {hoverY !== null && (
                <circle
                  cx={hoverX}
                  cy={hoverY}
                  r="4.5"
                  fill="#d9c48a"
                  stroke="#131110"
                  strokeWidth="2"
                />
              )}
            </>
          )}
        </g>
      </svg>
    </div>
  );
}
