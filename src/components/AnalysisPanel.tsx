import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import type { Analysis, Evaluation, ExplorerResult } from '../../shared/protocol';
import { formatLine, lineColors, scoreText, whiteShare } from '../analysis';
import {
  MAX_ENGINE_LINES,
  STOCKFISH_LABEL,
  STOCKFISH_LICENSE_URL,
  STOCKFISH_SOURCE_URL,
} from '../engine';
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
  const {
    tab,
    setTab,
    engine,
    engineLines,
    showMoreEngineLines,
    resetEngineLines,
    explorer,
    retry,
    showArrows,
    setShowArrows,
  } = analysis;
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
                engineLines={engineLines}
                engineEnabled={engineEnabled}
                running={!!engine.running}
                onShowMore={showMoreEngineLines}
                onShowLess={resetEngineLines}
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
  engineLines,
  engineEnabled,
  running,
  onShowMore,
  onShowLess,
  onPlayLine,
  onHoverPreview,
}: {
  fen: string;
  analysis: Analysis;
  engineLines: number;
  engineEnabled: boolean;
  running: boolean;
  onShowMore: () => void;
  onShowLess: () => void;
  onPlayLine?: (moves: string[], step: number) => void;
  onHoverPreview?: (preview: MentionPreview | null) => void;
}) {
  const [hovered, setHovered] = useState<{ line: number; ply: number } | null>(null);
  const legalMoveCount = useMemo(() => {
    try {
      return new Chess(fen).moves().length;
    } catch {
      return 0;
    }
  }, [fen]);

  if (!analysis.moves.length)
    return <div className="analysis-message">Game over · no legal moves</div>;

  const visibleMoves = analysis.moves.slice(0, engineLines);
  const maxLines = Math.min(MAX_ENGINE_LINES, legalMoveCount);
  const remaining = Math.max(0, maxLines - engineLines);
  const canShowMore = remaining > 0 && (engineEnabled || analysis.moves.length > engineLines);
  const canShowLess = engineLines > SHOWN_LINES;
  const computingMore = running && visibleMoves.length < Math.min(engineLines, maxLines);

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

  return (
    <>
      <div
        className={`explorer-moves-list${visibleMoves.length > SHOWN_LINES ? ' is-expanded' : ''}`}
      >
        {visibleMoves.map((line, index) => {
          const dotColor = lineColors[index];
          return (
            <div className="analysis-line engine-line" key={index}>
              <i
                className={`dot${dotColor ? '' : ' is-extra'}`}
                style={dotColor ? { background: dotColor } : undefined}
                aria-hidden="true"
              />
              <b>{scoreText(line.evaluation)}</b>
              <span onMouseLeave={clearPreview}>
                {formatLine(fen, line.continuation).map((move, ply) => {
                  const isPreviewed =
                    hovered !== null && hovered.line === index && ply <= hovered.ply;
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
          );
        })}
      </div>
      {(canShowMore || canShowLess || computingMore) && (
        <div className="analysis-caption explorer-caption">
          <span>
            {computingMore
              ? `Analyzing top ${Math.min(engineLines, maxLines)} lines…`
              : `Top ${visibleMoves.length} of ${legalMoveCount} legal moves`}
          </span>
          <span className="explorer-more-actions">
            {canShowMore && (
              <button type="button" className="explorer-more-btn" onClick={onShowMore}>
                Show more (+{Math.min(3, remaining)})
              </button>
            )}
            {canShowLess && (
              <button type="button" className="explorer-more-btn" onClick={onShowLess}>
                Less
              </button>
            )}
          </span>
        </div>
      )}
    </>
  );
}

function formatCompactGames(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(count >= 10_000_000 ? 0 : 1)}M`;
  if (count >= 10_000) return `${Math.round(count / 1_000)}k`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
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
  const [visibleState, setVisibleState] = useState<{ fen: string; count: number }>({
    fen,
    count: SHOWN_LINES,
  });
  const visibleCount = visibleState.fen === fen ? visibleState.count : SHOWN_LINES;
  const visibleMoves = explorer.moves.slice(0, visibleCount);
  const remaining = Math.max(0, explorer.moves.length - visibleCount);
  const canShowLess = visibleCount > SHOWN_LINES;

  const previewMove = (san: string) => {
    if (!onHoverPreview) return;
    const arrows = previewMovesFromFen(fen, [san]);
    onHoverPreview(arrows.length > 0 ? { arrows, highlights: [] } : null);
  };

  const clearPreview = () => onHoverPreview?.(null);

  return (
    <>
      {explorer.opening && <div className="analysis-opening">{explorer.opening.name}</div>}
      {visibleMoves.length ? (
        <div
          className={`explorer-moves-list${visibleMoves.length > SHOWN_LINES ? ' is-expanded' : ''}`}
        >
          {visibleMoves.map((move, index) => {
            const total = move.whiteWins + move.draws + move.blackWins;
            const whiteExact = total > 0 ? (move.whiteWins / total) * 100 : 0;
            const drawExact = total > 0 ? (move.draws / total) * 100 : 0;
            const blackExact = total > 0 ? (move.blackWins / total) * 100 : 0;
            const whitePct = Math.round(whiteExact);
            const drawPct = Math.round(drawExact);
            const blackPct = total > 0 ? Math.max(0, 100 - whitePct - drawPct) : 0;
            const wdlTitle =
              total > 0
                ? `White ${whitePct}% (${move.whiteWins.toLocaleString()}) · Draw ${drawPct}% (${move.draws.toLocaleString()}) · Black ${blackPct}% (${move.blackWins.toLocaleString()})`
                : 'No completed games';
            const dotColor = lineColors[index];

            return (
              <div className="analysis-line explorer-line" key={move.san}>
                <i
                  className={`dot${dotColor ? '' : ' is-extra'}`}
                  style={dotColor ? { background: dotColor } : undefined}
                  aria-hidden="true"
                />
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
                <strong className="explorer-freq">
                  {move.frequency === null ? '—' : `${(move.frequency * 100).toFixed(0)}%`}
                </strong>
                <span className="explorer-games" title={`${move.games.toLocaleString()} games`}>
                  {formatCompactGames(move.games)}
                </span>
                <span className="explorer-wdl" title={wdlTitle} aria-label={wdlTitle}>
                  {whiteExact > 0 && (
                    <span className="wdl-seg is-white" style={{ width: `${whiteExact}%` }}>
                      {whitePct >= 18 ? `${whitePct}%` : ''}
                    </span>
                  )}
                  {drawExact > 0 && (
                    <span className="wdl-seg is-draw" style={{ width: `${drawExact}%` }}>
                      {drawPct >= 18 ? `${drawPct}%` : ''}
                    </span>
                  )}
                  {blackExact > 0 && (
                    <span className="wdl-seg is-black" style={{ width: `${blackExact}%` }}>
                      {blackPct >= 18 ? `${blackPct}%` : ''}
                    </span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="analysis-message">No games found for this position.</div>
      )}
      <div className="analysis-caption explorer-caption">
        <span>
          {explorer.totalGames.toLocaleString()} games ({ratingSummary}) · Lichess
        </span>
        {(remaining > 0 || canShowLess) && (
          <span className="explorer-more-actions">
            {remaining > 0 && (
              <button
                type="button"
                className="explorer-more-btn"
                onClick={() =>
                  setVisibleState({
                    fen,
                    count: Math.min(explorer.moves.length, visibleCount + 3),
                  })
                }
              >
                Show more (+{Math.min(3, remaining)})
              </button>
            )}
            {canShowLess && (
              <button
                type="button"
                className="explorer-more-btn"
                onClick={() => setVisibleState({ fen, count: SHOWN_LINES })}
              >
                Less
              </button>
            )}
          </span>
        )}
      </div>
    </>
  );
}
