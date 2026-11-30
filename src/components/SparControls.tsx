import { useEffect, useRef, useState } from 'react';
import { OPPONENT_ELOS, type OpponentElo, type PlayerColor } from '../../shared/protocol';
import type { ActiveSpar } from '../hooks/useSparring';
import { Icon } from './Icon';

/**
 * Toolbar button + compact popover for launching a Spar & Coach game against Maia3
 * (or human-like Lichess + Stockfish fallback) from the current position.
 */
export function SparMenuButton({
  defaultColor,
  defaultElo,
  positionLabel,
  maiaAvailable,
  isActive,
  disabled,
  onStart,
}: {
  defaultColor: PlayerColor;
  defaultElo: OpponentElo;
  positionLabel: string;
  maiaAvailable: boolean | null;
  isActive: boolean;
  disabled: boolean;
  onStart: (options: { playerColor: PlayerColor; elo: OpponentElo; fogOfWar: boolean }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [playerColor, setPlayerColor] = useState<PlayerColor>(defaultColor);
  const [elo, setElo] = useState<OpponentElo>(defaultElo);
  const [fogOfWar, setFogOfWar] = useState(true);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const handleToggle = () => {
    if (!open) {
      setPlayerColor(defaultColor);
      setElo(defaultElo);
    }
    setOpen(v => !v);
  };

  return (
    <div className="spar-menu-wrap" ref={wrapRef}>
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={isActive || open ? 'is-toggled' : undefined}
        title="Spar from this position against Maia3 with Pause & Coach"
        onClick={handleToggle}
      >
        <Icon name="swords" size={14} />
        Spar
      </button>

      {open && (
        <div className="spar-popover" role="dialog" aria-label="Start Spar & Coach">
          <div className="spar-popover-head">
            <strong>Spar &amp; Coach</strong>
            <span className={`spar-engine-tag ${maiaAvailable ? 'is-maia' : ''}`}>
              <i aria-hidden="true" />
              {maiaAvailable ? 'Maia3 · 5M' : 'Lichess + Stockfish'}
            </span>
          </div>

          <p className="spar-popover-sub">
            Start from <code>{positionLabel}</code>. Pause anytime to unlock eval &amp; ask your
            coach.
          </p>

          <div className="spar-field">
            <span className="label">Play as</span>
            <div className="spar-segmented" role="group" aria-label="Play as">
              <button
                type="button"
                aria-pressed={playerColor === 'white'}
                onClick={() => setPlayerColor('white')}
              >
                White
              </button>
              <button
                type="button"
                aria-pressed={playerColor === 'black'}
                onClick={() => setPlayerColor('black')}
              >
                Black
              </button>
            </div>
          </div>

          <div className="spar-field">
            <span className="label">Opponent strength</span>
            <div className="spar-elo-pills" role="group" aria-label="Opponent Elo">
              {OPPONENT_ELOS.map(rating => (
                <button
                  key={rating}
                  type="button"
                  aria-pressed={elo === rating}
                  onClick={() => setElo(rating)}
                >
                  {rating}
                </button>
              ))}
            </div>
          </div>

          <label className="switch-label spar-fog-toggle">
            <input
              type="checkbox"
              className="switch"
              checked={fogOfWar}
              onChange={event => setFogOfWar(event.target.checked)}
            />
            Hide eval &amp; engine while playing
          </label>

          <div className="spar-popover-actions">
            <button type="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="spar-start-btn"
              onClick={() => {
                setOpen(false);
                onStart({ playerColor, elo, fogOfWar });
              }}
            >
              Start sparring
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Sleek live status bar shown directly beneath the board during an active, paused, or finished
 * Spar & Coach game with 1-click "Pause & Coach", "Resume", "Takeback", and "Review" actions.
 */
export function SparBar({
  spar,
  thinking,
  error,
  resultText,
  canTakeback,
  onPauseForCoach,
  onResume,
  onTakeback,
  onRetry,
  onAskCoachReview,
  onEnd,
}: {
  spar: ActiveSpar;
  thinking: boolean;
  error: string | null;
  resultText: string | null;
  canTakeback: boolean;
  onPauseForCoach: () => void;
  onResume: () => void;
  onTakeback: () => void;
  onRetry: () => void;
  onAskCoachReview: () => void;
  onEnd: () => void;
}) {
  const engineName = spar.engineUsed === 'maia3' ? 'Maia3' : 'Human-like';
  const isPlaying = spar.status === 'playing';
  const isPaused = spar.status === 'paused';
  const isFinished = spar.status === 'finished';

  return (
    <div
      className={`spar-bar is-${spar.status}`}
      role="region"
      aria-label="Sparring session controls"
    >
      <div className="spar-bar-info">
        <i className={`spar-dot ${thinking ? 'is-thinking' : ''}`} aria-hidden="true" />
        <strong className="spar-bar-title">
          {isPaused
            ? `Paused · ${engineName} ${spar.elo}`
            : isFinished
              ? `Game over · ${resultText || `${engineName} ${spar.elo}`}`
              : `vs ${engineName} ${spar.elo}`}
        </strong>
        {error ? (
          <span className="spar-bar-error">{error}</span>
        ) : thinking ? (
          <span className="spar-bar-meta">thinking…</span>
        ) : isPaused ? (
          <span className="spar-bar-meta">eval unlocked</span>
        ) : null}
      </div>

      <div className="spar-bar-actions">
        {error && (
          <button type="button" onClick={onRetry}>
            Retry
          </button>
        )}
        {isPlaying && canTakeback && (
          <button type="button" onClick={onTakeback} title="Take back your last move">
            Takeback
          </button>
        )}
        {isPlaying && (
          <button
            type="button"
            className="spar-coach-btn"
            title="Freeze opponent, reveal eval/engine, and ask your coach"
            onClick={onPauseForCoach}
          >
            <Icon name="pause" size={12} />
            Pause &amp; Coach
          </button>
        )}
        {isPaused && (
          <button type="button" className="spar-coach-btn" onClick={onResume}>
            <Icon name="play" size={12} />
            Resume spar
          </button>
        )}
        {isFinished && (
          <button type="button" className="spar-coach-btn" onClick={onAskCoachReview}>
            Review with coach
          </button>
        )}
        <button type="button" className="spar-end-btn" onClick={onEnd}>
          End
        </button>
      </div>
    </div>
  );
}
