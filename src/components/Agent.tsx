import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Chess, type Square } from 'chess.js';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { AgentArrow, AgentHighlight, AgentLine } from '../../shared/agent';
import { analysisArrows } from '../analysis';
import { gameResult, replayFrom, sanForMove, type Promotion } from '../chess';
import { useAgent } from '../hooks/useAgent';
import { useAnalysis } from '../hooks/useAnalysis';
import { AnalysisPanel, EvalBar, evalLabel } from './AnalysisPanel';
import { Board, type SquareHighlight } from './Board';
import { Icon } from './Icon';
import { HistoryNavigation } from './MoveHistory';

const NO_ARROWS: AgentArrow[] = [];
const NO_HIGHLIGHTS: SquareHighlight[] = [];
const NO_CANDIDATES: AgentArrow[] = [];

const API_ORIGIN = 'http://127.0.0.1:3001/api/agent';

/**
 * Interactive live board driven over `/api/agent/*`.
 * An external agent can set positions, draw arrows/highlights, and present
 * clickable variation lines; moves the user makes on the board are sent back
 * to the server immediately so the agent can read or wait for them.
 */
export function AgentScreen({ modeSwitch }: { modeSwitch: ReactNode }) {
  const controller = useAgent();
  const { state, connected, error } = controller;
  const [activeArrow, setActiveArrow] = useState<string | null>(null);
  const [showApiHelp, setShowApiHelp] = useState(false);
  const [showAnalysis, setShowAnalysis] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const activeLine = useMemo(
    () =>
      state?.activeLine
        ? (state.lines.find(line => line.id === state.activeLine!.id) ?? null)
        : null,
    [state],
  );

  const shownGame = useMemo(() => {
    if (!state) return new Chess();
    try {
      if (activeLine && state.activeLine) {
        return replayFrom(activeLine.baseFen, activeLine.moves.slice(0, state.activeLine.step));
      }
      return replayFrom(state.startFen, state.moves.slice(0, state.ply));
    } catch {
      return new Chess();
    }
  }, [state, activeLine]);

  const shownFen = shownGame.fen();
  const flipped = state?.orientation === 'black';
  const result = gameResult(shownGame);
  const interactive = !!state?.interactive && !result;

  const analysis = useAnalysis(shownFen);
  const candidateArrows =
    showAnalysis && analysis.showArrows
      ? analysisArrows(shownFen, analysis.candidates)
      : NO_CANDIDATES;

  const shownArrows = state && state.arrowsFen === shownFen ? state.arrows : NO_ARROWS;
  const shownHighlights: AgentHighlight[] =
    state && state.arrowsFen === shownFen ? state.highlights : NO_HIGHLIGHTS;

  useEffect(() => {
    if (!activeLine) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') void controller.selectLine(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeLine, controller]);

  const handleMove = (from: Square, to: Square, promotion?: Promotion) => {
    if (!interactive) return false;
    const san = sanForMove(shownGame, from, to, promotion);
    if (!san) return false;
    setActiveArrow(null);
    void controller.playMove(from, to, promotion);
    return true;
  };

  const hasDiverged = useMemo(() => {
    if (!state) return false;
    return (
      state.startFen !== state.anchor.startFen ||
      state.ply !== state.anchor.ply ||
      state.moves.length !== state.anchor.moves.length ||
      state.moves.some((move, index) => move !== state.anchor.moves[index])
    );
  }, [state]);

  const navMoves = activeLine ? activeLine.moves : (state?.moves ?? []);
  const navPly = activeLine && state?.activeLine ? state.activeLine.step : (state?.ply ?? 0);
  const handleSelectNav = (nextPly: number) => {
    if (activeLine) {
      if (nextPly === 0 && activeLine.from === 'current') {
        void controller.selectLine(null);
      } else {
        void controller.selectLine(activeLine.id, nextPly);
      }
      return;
    }
    void controller.selectPly(nextPly);
  };

  const statusText =
    activeLine && state?.activeLine
      ? `Previewing · ${activeLine.label} (${state.activeLine.step}/${activeLine.moves.length})`
      : describeTurn(shownGame, result, state?.interactive ?? true);

  const hasContent =
    !!state &&
    (state.title.length > 0 ||
      state.notes.length > 0 ||
      state.lines.length > 0 ||
      state.arrows.length > 0 ||
      state.highlights.length > 0 ||
      state.moves.length > 0);

  const copyApiUrl = () => {
    void navigator.clipboard?.writeText(API_ORIGIN).then(() => {
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1600);
    });
  };

  const seat = (color: 'white' | 'black') => (
    <strong>{color === 'white' ? 'White' : 'Black'}</strong>
  );

  return (
    <main className="agent">
      <div className="workspace">
        <section className="board-section" aria-label="Agent interactive board">
          <div className="stage">
            <div className="player">
              {seat(flipped ? 'white' : 'black')}
              <span
                className={`agent-connection ${connected ? 'is-live' : 'is-offline'}`}
                title={connected ? 'Connected to live Agent API' : 'Reconnecting to Agent API…'}
              >
                <i aria-hidden="true" />
                {connected ? 'Live' : 'Reconnecting…'}
              </span>
            </div>
            <Board
              id="agent-board"
              position={shownGame}
              flipped={flipped}
              interactive={interactive}
              onMove={handleMove}
              arrows={shownArrows}
              activeArrow={activeArrow}
              candidates={candidateArrows}
              highlights={shownHighlights}
              evalBar={<EvalBar score={analysis.engine.data?.evaluation} flipped={flipped} />}
            />
            <div className="player">
              {seat(flipped ? 'black' : 'white')}
              <span className="label evaluation" title="Stockfish evaluation, from White's side">
                {evalLabel(analysis.engine)}
              </span>
              <strong className="game-status" role="status">
                {statusText}
              </strong>
            </div>
            {activeLine && (
              <div className="sideline-bar" role="region" aria-label="Previewing variation line">
                <span className="agent-line-dot" style={{ background: activeLine.color }} />
                <span className="sideline-moves">
                  <strong>{activeLine.label}</strong>
                </span>
                <button className="sideline-back" onClick={() => void controller.selectLine(null)}>
                  Back to position
                </button>
              </div>
            )}
            <div className="board-toolbar">
              <HistoryNavigation
                moves={navMoves}
                ply={navPly}
                onSelect={handleSelectNav}
                endLabel={activeLine ? 'End of line' : 'Latest move'}
              />
              <div className="controls">
                <button
                  disabled={!state || (activeLine ? navPly === 0 : state.ply === 0)}
                  onClick={() => void controller.undo()}
                >
                  <Icon name="undo" size={15} />
                  Undo
                </button>
                {hasDiverged && (
                  <button
                    title="Return to the position the agent set"
                    onClick={() => void controller.resetToAnchor()}
                  >
                    Reset
                  </button>
                )}
                <button onClick={() => void controller.flip()}>
                  <Icon name="flip" size={15} />
                  Flip
                </button>
              </div>
            </div>
          </div>
        </section>

        <section className="agent-panel" aria-label="Agent session">
          <header className="agent-header">
            <div className="agent-header-top">
              <span className="label">Agent session</span>
              <div className="agent-header-actions">
                <button aria-expanded={showAnalysis} onClick={() => setShowAnalysis(open => !open)}>
                  {showAnalysis ? 'Hide engine' : 'Engine'}
                </button>
                <button aria-expanded={showApiHelp} onClick={() => setShowApiHelp(open => !open)}>
                  API
                </button>
              </div>
            </div>
            <h2>{state?.title || 'Interactive board'}</h2>
            {error && (
              <p className="repertoire-error" role="alert">
                {error}
              </p>
            )}
          </header>

          {showApiHelp && (
            <div className="agent-api-help">
              <div className="agent-api-url">
                <code>{API_ORIGIN}</code>
                <button onClick={copyApiUrl}>{copiedUrl ? 'Copied' : 'Copy'}</button>
              </div>
              <dl>
                <dt>GET /api/agent</dt>
                <dd>Read current position, moves, userMoves, lines, and recent events.</dd>
                <dt>POST /api/agent/state</dt>
                <dd>Set moves/fen, orientation, title, notes, arrows, highlights, and lines.</dd>
                <dt>POST /api/agent/arrows</dt>
                <dd>Draw or clear arrows (by san or from/to) and square highlights.</dd>
                <dt>POST /api/agent/lines</dt>
                <dd>Show clickable variation lines beside the board.</dd>
                <dt>POST /api/agent/move</dt>
                <dd>Play one or more moves on the board.</dd>
                <dt>GET /api/agent/wait?since=N</dt>
                <dd>Long-poll until the user makes a move or navigates.</dd>
              </dl>
            </div>
          )}

          <div className="agent-body">
            {!hasContent ? (
              <div className="agent-empty">
                <p>
                  Waiting for an agent to set up a position, draw arrows, or show lines. You can
                  also move pieces on the board at any time — your moves are readable immediately
                  from the API.
                </p>
                <code>{API_ORIGIN}</code>
              </div>
            ) : (
              <>
                {state.notes && (
                  <div className="agent-notes message-body">
                    <Markdown remarkPlugins={[remarkGfm]}>{state.notes}</Markdown>
                  </div>
                )}

                {(shownArrows.length > 0 || shownHighlights.length > 0) && (
                  <section className="agent-section" aria-label="Board annotations">
                    <h3 className="label">Annotations</h3>
                    <div className="agent-legend">
                      {shownArrows.map(arrow => (
                        <button
                          key={arrow.id}
                          className={`agent-chip ${activeArrow === arrow.id ? 'is-active' : ''}`}
                          onMouseEnter={() => setActiveArrow(arrow.id)}
                          onMouseLeave={() => setActiveArrow(null)}
                          onFocus={() => setActiveArrow(arrow.id)}
                          onBlur={() => setActiveArrow(null)}
                        >
                          <i style={{ background: arrow.color }} />
                          <span>{arrow.label || `${arrow.from} → ${arrow.to}`}</span>
                        </button>
                      ))}
                      {shownHighlights.map((highlight, index) => (
                        <span key={`${highlight.square}-${index}`} className="agent-chip">
                          <i className="is-square" style={{ background: highlight.color }} />
                          <span>{highlight.label || highlight.square}</span>
                        </span>
                      ))}
                    </div>
                  </section>
                )}

                {state.lines.length > 0 && (
                  <section className="agent-section" aria-label="Suggested lines">
                    <div className="agent-section-head">
                      <h3 className="label">Lines</h3>
                      {activeLine && (
                        <button onClick={() => void controller.selectLine(null)}>
                          Exit preview
                        </button>
                      )}
                    </div>
                    <div className="agent-lines">
                      {state.lines.map(line => (
                        <LineCard
                          key={line.id}
                          line={line}
                          activeStep={
                            state.activeLine?.id === line.id ? state.activeLine.step : null
                          }
                          onSelectStep={step => void controller.selectLine(line.id, step)}
                        />
                      ))}
                    </div>
                  </section>
                )}

                {state.moves.length > 0 && (
                  <section className="agent-section" aria-label="Moves on the board">
                    <div className="agent-section-head">
                      <h3 className="label">
                        {state.userMoves.length > 0
                          ? `Board moves (+${state.userMoves.length} yours)`
                          : 'Board moves'}
                      </h3>
                      {hasDiverged && (
                        <button onClick={() => void controller.resetToAnchor()}>
                          Reset to agent position
                        </button>
                      )}
                    </div>
                    <div className="agent-moves-list">
                      <button
                        aria-current={!activeLine && state.ply === 0 ? 'step' : undefined}
                        onClick={() => void controller.selectPly(0)}
                      >
                        Start
                      </button>
                      {state.moves.map((san, index) => {
                        const isUserMove =
                          state.userMoves.length > 0 &&
                          index >= state.moves.length - state.userMoves.length;
                        return (
                          <button
                            key={index}
                            className={isUserMove ? 'is-user-move' : undefined}
                            aria-current={
                              !activeLine && state.ply === index + 1 ? 'step' : undefined
                            }
                            onClick={() => void controller.selectPly(index + 1)}
                          >
                            {formatMoveLabel(state.startFen, index, san)}
                          </button>
                        );
                      })}
                    </div>
                  </section>
                )}
              </>
            )}
          </div>

          {showAnalysis && (
            <div className="agent-analysis-drawer">
              <AnalysisPanel
                analysis={analysis}
                fen={shownFen}
                onPlayLine={(moves, step) => void controller.playMoves(moves.slice(0, step))}
              />
            </div>
          )}
        </section>
      </div>

      <footer className="status-bar">
        {modeSwitch}
        <span>FEN</span>
        <code>{shownFen}</code>
        <span className="usage">
          Agent API · {connected ? 'connected' : 'reconnecting…'}
          {state && state.userMoves.length > 0 ? ` · ${state.userMoves.length} user move(s)` : ''}
        </span>
      </footer>
    </main>
  );
}

function LineCard(props: {
  line: AgentLine;
  activeStep: number | null;
  onSelectStep: (step: number) => void;
}) {
  const { line, activeStep, onSelectStep } = props;
  const isActive = activeStep !== null;

  return (
    <article
      className={`agent-line ${isActive ? 'is-active' : ''}`}
      style={{ borderLeftColor: line.color }}
    >
      <div className="agent-line-header">
        <button
          className="agent-line-title"
          onClick={() => onSelectStep(isActive ? Math.min(activeStep + 1, line.moves.length) : 1)}
        >
          <strong>{line.label}</strong>
        </button>
        {line.from === 'start' && <span className="label">from start</span>}
      </div>
      {line.note && <p className="agent-line-note">{line.note}</p>}
      <div className="agent-line-moves">
        {line.moves.map((san, index) => {
          const step = index + 1;
          return (
            <button
              key={index}
              aria-current={activeStep === step ? 'step' : undefined}
              onClick={() => onSelectStep(step)}
            >
              {formatMoveLabel(line.baseFen, index, san)}
            </button>
          );
        })}
      </div>
    </article>
  );
}

/** Formats move #i played from `baseFen`, e.g. "2. Nf3" or "2… Bf5". */
function formatMoveLabel(baseFen: string, index: number, san: string): string {
  const parts = baseFen.split(' ');
  const startsBlack = parts[1] === 'b';
  const startMove = Number(parts[5]) || 1;
  const isWhite = startsBlack ? index % 2 === 1 : index % 2 === 0;
  const moveNumber = startMove + Math.floor((index + (startsBlack ? 1 : 0)) / 2);
  if (isWhite) return `${moveNumber}. ${san}`;
  if (index === 0) return `${moveNumber}… ${san}`;
  return san;
}

function describeTurn(game: Chess, result: string | null, interactive: boolean): string {
  if (result) return result;
  const check = game.isCheck() ? ' · Check' : '';
  const side = game.turn() === 'w' ? 'White to move' : 'Black to move';
  return interactive ? `${side}${check}` : `${side}${check} · Read-only`;
}
