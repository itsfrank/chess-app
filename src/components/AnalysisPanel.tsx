import { useEffect, useId, useRef, useState } from 'react';
import type { Analysis, Evaluation, ExplorerResult } from '../../shared/protocol';
import { formatLine, lineColors, scoreText, whiteShare } from '../analysis';
import { STOCKFISH_LABEL, STOCKFISH_LICENSE_URL, STOCKFISH_SOURCE_URL } from '../engine';
import type { AnalysisState, AnalysisTab } from '../hooks/useAnalysis';
import { previewMovesFromFen } from '../proseMoves';
import { ExplorerRatingPicker, formatRatingRange } from './ExplorerRatingPicker';
import { Icon } from './Icon';
import type { MentionPreview } from './NotesMarkdown';

const COLLAPSE_STORAGE_KEY = 'chess-app.analysisCollapsed';

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

const TABS: [AnalysisTab, string][] = [
  ['engine', 'Engine'],
  ['explorer', 'Explorer'],
];
const SHOWN_LINES = lineColors.length;

function barScoreText(score: Evaluation): string {
  if (score.type === 'mate') {
    if (score.value === 0) return score.winner === 'white' ? '1–0' : '0–1';
    return `M${Math.abs(score.value)}`;
  }
  const pawns = Math.abs(score.value) / 100;
  return pawns >= 10 ? String(Math.round(pawns)) : pawns.toFixed(1);
}

export function EvalBar({
  score,
  flipped,
  masked = false,
}: {
  score: Evaluation | undefined;
  flipped: boolean;
  masked?: boolean;
}) {
  if (masked) {
    return (
      <div
        className="eval-bar is-masked"
        role="img"
        aria-label="Evaluation hidden (Fog of War)"
        title="Evaluation hidden (Fog of War)"
      >
        <span className="eval-bar-fog" aria-hidden="true">
          ?
        </span>
      </div>
    );
  }
  const description = score ? `White evaluation: ${scoreText(score)}` : 'Evaluation unavailable';
  const whiteAhead = score
    ? score.type === 'mate'
      ? score.value > 0 || score.winner === 'white'
      : score.value >= 0
    : true;
  const labelAtTop = flipped ? whiteAhead : !whiteAhead;
  return (
    <div className="eval-bar" role="img" aria-label={description} title={description}>
      <div
        className="eval-white"
        style={{ height: `${whiteShare(score)}%`, [flipped ? 'top' : 'bottom']: 0 }}
      />
      {score && (
        <span
          className={`eval-bar-score ${labelAtTop ? 'is-top' : 'is-bottom'} ${
            whiteAhead ? 'is-white' : 'is-black'
          }`}
          aria-hidden="true"
        >
          {barScoreText(score)}
        </span>
      )}
    </div>
  );
}

export function AnalysisPanel({
  analysis,
  fen,
  engineEnabled,
  explorerRatings,
  fogReason,
  onToggleEngine,
  onChangeExplorerRatings,
  onOpenSettings,
  onPlayLine,
  onHoverPreview,
}: {
  analysis: AnalysisState;
  fen: string;
  engineEnabled: boolean;
  explorerRatings: readonly number[];
  fogReason?: string | null;
  onToggleEngine: (enabled: boolean) => void;
  onChangeExplorerRatings: (ratings: number[]) => void;
  onOpenSettings: () => void;
  onPlayLine?: (moves: string[], step: number) => void;
  onHoverPreview?: (preview: MentionPreview | null) => void;
}) {
  const { tab, setTab, engine, explorer, retry, showArrows, setShowArrows } = analysis;
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [eloOpen, setEloOpen] = useState(false);
  const eloWrapRef = useRef<HTMLDivElement>(null);
  const result = tab === 'engine' ? engine : explorer;
  const id = useId();
  const ratingSummary = formatRatingRange(explorerRatings);

  useEffect(() => {
    if (!eloOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (!eloWrapRef.current?.contains(event.target as Node)) setEloOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setEloOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [eloOpen]);

  const updateCollapsed = (next: boolean) => {
    setCollapsed(next);
    if (next) {
      setEloOpen(false);
      onHoverPreview?.(null);
    }
    try {
      window.localStorage.setItem(COLLAPSE_STORAGE_KEY, next ? '1' : '0');
    } catch {
      // Ignore storage errors (private mode / quota).
    }
  };

  const source =
    tab === 'explorer'
      ? `Lichess · ${ratingSummary}`
      : !engineEnabled
        ? 'Stockfish · paused'
        : engine.data
          ? `${STOCKFISH_LABEL} · d${engine.data.depth}${engine.running ? '…' : ''}`
          : STOCKFISH_LABEL;

  const needsLichessToken =
    tab === 'explorer' &&
    (explorer.errorCode === 'LICHESS_TOKEN_REQUIRED' ||
      explorer.errorCode === 'LICHESS_TOKEN_INVALID');

  if (fogReason) {
    return (
      <section className="analysis-panel is-collapsed is-fog" aria-label="Position analysis hidden">
        <div className="analysis-fog-bar">
          <Icon name="eyeOff" size={14} />
          <span>{fogReason}</span>
        </div>
      </section>
    );
  }

  return (
    <section
      className={`analysis-panel ${collapsed ? 'is-collapsed' : ''}`}
      aria-label="Position analysis"
    >
      <div className="analysis-header">
        <div className="analysis-tabs" role="tablist" aria-label="Position analysis">
          {TABS.map(([name, title]) => (
            <button
              key={name}
              type="button"
              role="tab"
              id={`${id}-tab-${name}`}
              aria-selected={!collapsed && tab === name}
              aria-controls={`${id}-panel-${name}`}
              onClick={() => {
                onHoverPreview?.(null);
                setTab(name);
                if (collapsed) updateCollapsed(false);
              }}
            >
              {title}
            </button>
          ))}
        </div>
        <span className="label analysis-source">{source}</span>
        <button
          type="button"
          className="analysis-collapse-toggle"
          aria-expanded={!collapsed}
          aria-controls={`${id}-panel-${tab}`}
          aria-label={collapsed ? 'Expand engine and explorer' : 'Collapse engine and explorer'}
          title={collapsed ? 'Expand' : 'Collapse'}
          onClick={() => updateCollapsed(!collapsed)}
        >
          <Icon
            name="chevronDown"
            size={16}
            style={{
              transform: collapsed ? 'rotate(180deg)' : undefined,
              transition: 'transform 0.16s ease',
            }}
          />
        </button>
      </div>
      {!collapsed && (
        <>
          <div
            className="analysis-body"
            role="tabpanel"
            id={`${id}-panel-${tab}`}
            aria-labelledby={`${id}-tab-${tab}`}
          >
            {tab === 'engine' && !engineEnabled && !engine.data ? (
              <div className="analysis-message">
                Browser engine paused.{' '}
                <button onClick={() => onToggleEngine(true)}>Resume Stockfish</button>
              </div>
            ) : result.error ? (
              <div className="analysis-message">
                {result.error}{' '}
                {needsLichessToken ? (
                  <button onClick={onOpenSettings}>Open Settings</button>
                ) : (
                  <button onClick={retry}>Retry</button>
                )}
              </div>
            ) : !result.data ? (
              <div className="analysis-message">
                {tab === 'engine' ? 'Analyzing position in browser…' : 'Loading Lichess moves…'}
              </div>
            ) : tab === 'engine' ? (
              <EngineLines
                fen={fen}
                analysis={engine.data!}
                onPlayLine={onPlayLine}
                onHoverPreview={onHoverPreview}
              />
            ) : (
              <ExplorerMoves
                fen={fen}
                explorer={explorer.data!}
                ratingSummary={ratingSummary}
                onPlayLine={onPlayLine}
                onHoverPreview={onHoverPreview}
              />
            )}
          </div>
          <div className="analysis-controls">
            <label className="switch-label">
              <input
                type="checkbox"
                className="switch"
                checked={engineEnabled}
                onChange={event => onToggleEngine(event.target.checked)}
              />
              Engine
            </label>
            <label className="switch-label">
              <input
                type="checkbox"
                className="switch"
                checked={showArrows}
                onChange={event => setShowArrows(event.target.checked)}
              />
              Show arrows
            </label>
            {tab === 'explorer' ? (
              <div className="elo-control-wrap" ref={eloWrapRef}>
                <button
                  type="button"
                  className={`elo-trigger ${eloOpen ? 'is-open' : ''}`}
                  aria-expanded={eloOpen}
                  aria-haspopup="dialog"
                  title="Configure Lichess Explorer Elo range"
                  onClick={() => setEloOpen(open => !open)}
                >
                  <span>Elo: {ratingSummary}</span>
                  <Icon
                    name="chevronDown"
                    size={13}
                    style={{
                      transform: eloOpen ? 'rotate(180deg)' : undefined,
                      transition: 'transform 0.14s ease',
                    }}
                  />
                </button>
                {eloOpen && (
                  <div
                    className="elo-popover"
                    role="dialog"
                    aria-label="Lichess Explorer Elo range"
                  >
                    <div className="elo-popover-head">
                      <span>Lichess Elo range</span>
                      <span className="elo-popover-summary">{ratingSummary}</span>
                    </div>
                    <ExplorerRatingPicker
                      ratings={explorerRatings}
                      onChange={onChangeExplorerRatings}
                    />
                  </div>
                )}
              </div>
            ) : (
              <span className="analysis-attribution">
                <a href={STOCKFISH_SOURCE_URL} target="_blank" rel="noreferrer">
                  Stockfish
                </a>{' '}
                (
                <a href={STOCKFISH_LICENSE_URL} target="_blank" rel="noreferrer">
                  GPLv3
                </a>
                )
              </span>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function EngineLines({
  fen,
  analysis,
  onPlayLine,
  onHoverPreview,
}: {
  fen: string;
  analysis: Analysis;
  onPlayLine?: (moves: string[], step: number) => void;
  onHoverPreview?: (preview: MentionPreview | null) => void;
}) {
  const [hovered, setHovered] = useState<{ line: number; ply: number } | null>(null);

  if (!analysis.moves.length)
    return <div className="analysis-message">Game over · no legal moves</div>;

  const previewPrefix = (lineIndex: number, continuation: readonly string[], ply: number) => {
    setHovered({ line: lineIndex, ply });
    if (!onHoverPreview) return;
    const arrows = previewMovesFromFen(fen, continuation.slice(0, ply + 1));
    onHoverPreview(arrows.length > 0 ? { arrows, highlights: [] } : null);
  };

  const clearPreview = () => {
    setHovered(null);
    onHoverPreview?.(null);
  };

  return analysis.moves.slice(0, SHOWN_LINES).map((line, index) => (
    <div className="analysis-line engine-line" key={index}>
      <i className="dot" style={{ background: lineColors[index] }} aria-hidden="true" />
      <b>{scoreText(line.evaluation)}</b>
      <span onMouseLeave={clearPreview}>
        {formatLine(fen, line.continuation).map((move, ply) => {
          const isPreviewed = hovered !== null && hovered.line === index && ply <= hovered.ply;
          const className = [
            'line-move',
            ply === 0 ? 'first-move' : '',
            isPreviewed ? 'is-previewed' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return onPlayLine ? (
            <button
              key={ply}
              type="button"
              className={className}
              title="Play this line on the board"
              onMouseEnter={() => previewPrefix(index, line.continuation, ply)}
              onFocus={() => previewPrefix(index, line.continuation, ply)}
              onBlur={clearPreview}
              onClick={() => {
                clearPreview();
                onPlayLine(line.continuation, ply + 1);
              }}
            >
              {move}
            </button>
          ) : (
            <span
              key={ply}
              className={className}
              onMouseEnter={() => previewPrefix(index, line.continuation, ply)}
            >
              {move}{' '}
            </span>
          );
        })}
      </span>
    </div>
  ));
}

function ExplorerMoves({
  fen,
  explorer,
  ratingSummary,
  onPlayLine,
  onHoverPreview,
}: {
  fen: string;
  explorer: ExplorerResult;
  ratingSummary: string;
  onPlayLine?: (moves: string[], step: number) => void;
  onHoverPreview?: (preview: MentionPreview | null) => void;
}) {
  const previewMove = (san: string) => {
    if (!onHoverPreview) return;
    const arrows = previewMovesFromFen(fen, [san]);
    onHoverPreview(arrows.length > 0 ? { arrows, highlights: [] } : null);
  };

  const clearPreview = () => onHoverPreview?.(null);

  return (
    <>
      {explorer.opening && <div className="analysis-opening">{explorer.opening.name}</div>}
      {explorer.moves.length ? (
        explorer.moves.slice(0, SHOWN_LINES).map((move, index) => (
          <div className="analysis-line explorer-line" key={move.san}>
            <i className="dot" style={{ background: lineColors[index] }} aria-hidden="true" />
            {onPlayLine ? (
              <button
                type="button"
                className="explorer-move"
                title={`Play ${move.san} on the board`}
                onMouseEnter={() => previewMove(move.san)}
                onMouseLeave={clearPreview}
                onFocus={() => previewMove(move.san)}
                onBlur={clearPreview}
                onClick={() => {
                  clearPreview();
                  onPlayLine([move.san], 1);
                }}
              >
                {move.san}
              </button>
            ) : (
              <b>{move.san}</b>
            )}
            <span className="frequency-bar" aria-hidden="true">
              <i style={{ width: `${(move.frequency ?? 0) * 100}%` }} />
            </span>
            <span>{move.games.toLocaleString()}</span>
            <strong>
              {move.frequency === null ? '—' : `${(move.frequency * 100).toFixed(1)}%`}
            </strong>
          </div>
        ))
      ) : (
        <div className="analysis-message">No games found for this position.</div>
      )}
      <div className="analysis-caption">
        {explorer.totalGames.toLocaleString()} games ({ratingSummary}) · rated Lichess games
      </div>
    </>
  );
}
