import { useEffect, useRef, useState } from 'react';
import { OPPONENT_ELOS, type OpponentElo, type PlayerColor } from '../../shared/protocol';
import {
  resolveSparColor,
  SPAR_POOL_LABELS,
  type SparColorChoice,
  type SparMode,
  type SparPool,
  type SparRating,
  type SparRatings,
} from '../../shared/spar';
import { openingPlayerColor, SPAR_OPENINGS, sparOpening } from '../../shared/spar-openings';
import type { ActiveSpar } from '../hooks/useSparring';
import { Icon } from './Icon';

const MODE_STORAGE_KEY = 'chess-app.sparMode';
const RANKED_COLOR_STORAGE_KEY = 'chess-app.sparRankedColor';
const OPENING_STORAGE_KEY = 'chess-app.sparOpening';
const OPENING_IDS = ['', ...SPAR_OPENINGS.map(opening => opening.id)];

function readStored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw && (allowed as readonly string[]).includes(raw)) return raw as T;
  } catch {
    // Ignore storage errors.
  }
  return fallback;
}

function writeStored(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors.
  }
}

export type SparStartChoice = {
  mode: SparMode;
  playerColor: PlayerColor;
  /** Casual: the chosen rating. Ranked: the server sets it from your rating. */
  elo: number;
  fogOfWar: boolean;
  /** A `SPAR_OPENINGS` id the bot opens with; only for games from the initial position. */
  opening: string | null;
};

/** "1540 ±80" with a provisional marker while the rating is still settling. */
export function formatSparRating(rating: Pick<SparRating, 'rating' | 'rd' | 'provisional'>) {
  return `${Math.round(rating.rating)}${rating.provisional ? '?' : ''} ±${Math.round(rating.rd)}`;
}

/**
 * Toolbar button + compact popover for launching a Spar & Coach game against Maia3
 * (or human-like Lichess + Stockfish fallback) from the current position.
 */
export function SparMenuButton({
  defaultColor,
  defaultElo,
  positionLabel,
  atInitialPosition,
  maiaAvailable,
  isActive,
  disabled,
  canRank,
  ratings,
  rankedInProgress,
  onOpen,
  onStart,
}: {
  defaultColor: PlayerColor;
  defaultElo: OpponentElo;
  positionLabel: string;
  /** A casual game would start from the initial position, so the bot can be given an opening. */
  atInitialPosition: boolean;
  maiaAvailable: boolean | null;
  isActive: boolean;
  disabled: boolean;
  /** Owner only: ranked play against a bot matched to your rating. */
  canRank: boolean;
  /** Your rating in each bot's pool. */
  ratings: SparRatings | null;
  /** An unfinished ranked game exists; starting another resigns it. */
  rankedInProgress: boolean;
  onOpen: () => void;
  onStart: (options: SparStartChoice) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<SparMode>(() =>
    canRank ? readStored<SparMode>(MODE_STORAGE_KEY, ['casual', 'ranked'], 'casual') : 'casual',
  );
  const [playerColor, setPlayerColor] = useState<PlayerColor>(defaultColor);
  const [rankedColor, setRankedColor] = useState<SparColorChoice>(() =>
    readStored<SparColorChoice>(
      RANKED_COLOR_STORAGE_KEY,
      ['white', 'black', 'alternate'],
      'alternate',
    ),
  );
  const [elo, setElo] = useState<OpponentElo>(defaultElo);
  const [fogOfWar, setFogOfWar] = useState(true);
  const [openingId, setOpeningId] = useState(() =>
    readStored(OPENING_STORAGE_KEY, OPENING_IDS, ''),
  );
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState('');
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
      setStartError('');
      onOpen();
    }
    setOpen(v => !v);
  };

  const ranked = canRank && mode === 'ranked';
  // Ranked games are rated against whichever bot this server has: Maia3, else the fallback.
  const pool: SparPool = maiaAvailable ? 'maia3' : 'fallback';
  const rating = ratings?.[pool] ?? null;
  const rankedBlocked = ranked && maiaAvailable === null;
  const chooseMode = (next: SparMode) => {
    setMode(next);
    writeStored(MODE_STORAGE_KEY, next);
  };
  // Ranked games always start from move 1; casual ones only when the board is there.
  const openingAllowed = ranked || atInitialPosition;
  const opening = openingAllowed ? sparOpening(openingId) : null;
  const forcedColor = opening ? openingPlayerColor(opening) : null;
  const chooseOpening = (id: string) => {
    setOpeningId(id);
    writeStored(OPENING_STORAGE_KEY, id);
  };
  const chooseRankedColor = (next: SparColorChoice) => {
    setRankedColor(next);
    writeStored(RANKED_COLOR_STORAGE_KEY, next);
  };

  const submit = async () => {
    setStarting(true);
    setStartError('');
    try {
      await onStart(
        ranked
          ? {
              mode: 'ranked',
              playerColor:
                forcedColor ?? resolveSparColor(rankedColor, rating?.lastRankedColor ?? null),
              elo: rating?.nextBotElo ?? 1500,
              fogOfWar: true,
              opening: opening?.id ?? null,
            }
          : {
              mode: 'casual',
              playerColor: forcedColor ?? playerColor,
              elo,
              fogOfWar,
              opening: opening?.id ?? null,
            },
      );
      setOpen(false);
    } catch (caught) {
      setStartError(caught instanceof Error ? caught.message : 'Could not start the game.');
    } finally {
      setStarting(false);
    }
  };

  const openingField = (
    <div className="spar-field">
      <label className="label" htmlFor="spar-opening">
        Bot opens with
      </label>
      <select
        id="spar-opening"
        className="spar-opening-select"
        value={openingAllowed ? openingId : ''}
        disabled={!openingAllowed}
        title={openingAllowed ? undefined : 'Only for a game from the starting position'}
        onChange={event => chooseOpening(event.target.value)}
      >
        <option value="">Its own choice</option>
        {(['white', 'black'] as const).map(botColor => (
          <optgroup
            key={botColor}
            label={
              botColor === 'white'
                ? 'Bot plays White · you’re Black'
                : 'Bot plays Black · you’re White'
            }
          >
            {SPAR_OPENINGS.filter(o => o.botColor === botColor).map(o => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {opening && (
        <p className="spar-popover-note spar-opening-note">
          {opening.botColor === 'white'
            ? `You play Black. The bot opens 1. ${opening.line[0]}, then plays its own moves.`
            : `You play White. If you open 1. ${opening.line[0]}, the bot answers 1…${opening.line[1]}; open with anything else and it picks its own reply.`}
        </p>
      )}
    </div>
  );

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

          {canRank && (
            <div className="spar-segmented spar-mode-switch" role="group" aria-label="Game type">
              <button type="button" aria-pressed={!ranked} onClick={() => chooseMode('casual')}>
                Casual
              </button>
              <button type="button" aria-pressed={ranked} onClick={() => chooseMode('ranked')}>
                Ranked
              </button>
            </div>
          )}

          {ranked ? (
            <>
              <p className="spar-popover-sub">
                A new game from the start against {pool === 'maia3' ? 'Maia3' : 'the fallback bot'}{' '}
                at your rating. Eval stays hidden, and there&rsquo;s no takeback or coach until
                it&rsquo;s over: resign to get help.
              </p>
              {pool === 'fallback' && (
                <p className="spar-popover-note">
                  Maia3 isn&rsquo;t available here, so this game is rated in a separate{' '}
                  <strong>fallback-bot</strong> pool (bot 1000–2200, Lichess book + softened
                  Stockfish). It won&rsquo;t mix with your Maia3 rating.
                </p>
              )}
              <div className="spar-rating-line">
                <span className="label">{SPAR_POOL_LABELS[pool]} rating</span>
                <strong>{rating ? formatSparRating(rating) : '…'}</strong>
                <span className="spar-rating-meta">
                  {rating
                    ? `${rating.games} rated game${rating.games === 1 ? '' : 's'} · bot ${rating.nextBotElo}`
                    : ''}
                </span>
              </div>
              {openingField}
              <div className="spar-field">
                <span className="label">Play as</span>
                <div className="spar-segmented" role="group" aria-label="Play as">
                  {(['white', 'black', 'alternate'] as const).map(choice => (
                    <button
                      key={choice}
                      type="button"
                      disabled={!!forcedColor}
                      aria-pressed={forcedColor ? forcedColor === choice : rankedColor === choice}
                      onClick={() => chooseRankedColor(choice)}
                    >
                      {choice === 'white' ? 'White' : choice === 'black' ? 'Black' : 'Alternate'}
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <>
              <p className="spar-popover-sub">
                Start from <code>{positionLabel}</code>. Pause anytime to unlock eval &amp; ask your
                coach.
              </p>

              {openingField}
              <div className="spar-field">
                <span className="label">Play as</span>
                <div className="spar-segmented" role="group" aria-label="Play as">
                  <button
                    type="button"
                    disabled={!!forcedColor}
                    aria-pressed={(forcedColor ?? playerColor) === 'white'}
                    onClick={() => setPlayerColor('white')}
                  >
                    White
                  </button>
                  <button
                    type="button"
                    disabled={!!forcedColor}
                    aria-pressed={(forcedColor ?? playerColor) === 'black'}
                    onClick={() => setPlayerColor('black')}
                  >
                    Black
                  </button>
                </div>
              </div>

              <div className="spar-field">
                <span className="label">Opponent strength</span>
                <div className="spar-elo-pills" role="group" aria-label="Opponent Elo">
                  {OPPONENT_ELOS.map(value => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={elo === value}
                      onClick={() => setElo(value)}
                    >
                      {value}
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
            </>
          )}

          {rankedInProgress && (
            <p className="spar-popover-warning">
              Starting a new game resigns your unfinished ranked game.
            </p>
          )}
          {startError && <p className="spar-popover-warning">{startError}</p>}

          <div className="spar-popover-actions">
            <button type="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="spar-start-btn"
              disabled={starting || rankedBlocked || (ranked && !rating)}
              onClick={() => void submit()}
            >
              {ranked ? 'Play ranked' : 'Start sparring'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Rating change for a finished ranked game, e.g. "1512 (−14)". */
function ratingChange(spar: ActiveSpar): string | null {
  const rating = spar.record?.rating;
  if (spar.mode !== 'ranked' || !rating) return null;
  if (!spar.record?.rated) return 'unrated';
  if (!rating.after) return null;
  const delta = Math.round(rating.after.rating) - Math.round(rating.before.rating);
  return `${Math.round(rating.after.rating)} (${delta >= 0 ? '+' : '−'}${Math.abs(delta)})`;
}

/**
 * Live status bar under the board during a Spar & Coach game. Casual games offer Takeback,
 * Pause & Coach and Resign; ranked games only Resign, which unlocks the coach.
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
  onResign,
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
  onResign: () => void;
  onAskCoachReview: () => void;
  onEnd: () => void;
}) {
  const [confirmingResign, setConfirmingResign] = useState(false);
  const ranked = spar.mode === 'ranked';
  const engineName = ranked
    ? SPAR_POOL_LABELS[spar.record?.pool ?? spar.engineUsed]
    : spar.engineUsed === 'maia3'
      ? 'Maia3'
      : 'Human-like';
  const isPlaying = spar.status === 'playing';
  const isPaused = spar.status === 'paused';
  const isFinished = spar.status === 'finished';
  const opponent = `${engineName} ${spar.elo}`;
  const outcome = spar.resigned ? 'You resigned' : resultText || opponent;
  const change = isFinished ? ratingChange(spar) : null;

  return (
    <div
      className={`spar-bar is-${spar.status} ${ranked ? 'is-ranked' : ''}`}
      role="region"
      aria-label="Sparring session controls"
    >
      <div className="spar-bar-info">
        <i className={`spar-dot ${thinking ? 'is-thinking' : ''}`} aria-hidden="true" />
        <strong className="spar-bar-title">
          {isPaused
            ? `Paused · ${opponent}`
            : isFinished
              ? `Game over · ${outcome}`
              : `${ranked ? 'Ranked · ' : ''}vs ${opponent}`}
        </strong>
        {error ? (
          <span className="spar-bar-error">{error}</span>
        ) : thinking ? (
          <span className="spar-bar-meta">thinking…</span>
        ) : isPaused ? (
          <span className="spar-bar-meta">eval unlocked</span>
        ) : change ? (
          <span className="spar-bar-meta spar-rating-change">{change}</span>
        ) : null}
      </div>

      <div className="spar-bar-actions">
        {error && (
          <button type="button" onClick={onRetry}>
            Retry
          </button>
        )}
        {isPlaying && !ranked && canTakeback && (
          <button type="button" onClick={onTakeback} title="Take back your last move">
            Takeback
          </button>
        )}
        {isPlaying && !ranked && (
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
        {!isFinished &&
          (confirmingResign ? (
            <>
              <button
                type="button"
                className="spar-resign-confirm"
                onClick={() => {
                  setConfirmingResign(false);
                  onResign();
                }}
              >
                Resign{ranked ? ' (counts as a loss)' : ''}
              </button>
              <button type="button" onClick={() => setConfirmingResign(false)}>
                Keep playing
              </button>
            </>
          ) : (
            <button
              type="button"
              title={ranked ? 'Resign to unlock the eval and your coach' : 'Resign this game'}
              onClick={() => setConfirmingResign(true)}
            >
              Resign
            </button>
          ))}
        {isFinished && (
          <button type="button" className="spar-coach-btn" onClick={onAskCoachReview}>
            Review with coach
          </button>
        )}
        {(!ranked || isFinished) && (
          <button type="button" className="spar-end-btn" onClick={onEnd}>
            End
          </button>
        )}
      </div>
    </div>
  );
}
