import { useEffect, useState } from 'react';
import { Chess } from 'chess.js';
import type { ChesscomGame, PlayerColor } from '../../shared/protocol';
import type { SessionState, SessionStatePatch } from '../../shared/session';
import type { SparGame } from '../../shared/spar';
import { fetchRecentChesscomGames } from '../chesscom';
import { useAppContext } from '../settings';
import { SparGamesTab, sparGamePatch } from './SparGamesTab';

type LoadTab = 'chesscom' | 'spar' | 'pgn' | 'fen';

function buildPgn(state: SessionState): string {
  const game = new Chess(state.startFen);
  if (state.players.white) game.setHeader('White', state.players.white);
  if (state.players.black) game.setHeader('Black', state.players.black);
  for (const san of state.moves) {
    try {
      game.move(san);
    } catch {
      break;
    }
  }
  return game.pgn();
}

function formatPlayedDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Modal for loading a Chess.com game, PGN, or FEN into the live session, or copying FEN/PGN out. */
export function LoadDialog({
  state,
  onLoad,
  onClose,
}: {
  state: SessionState;
  onLoad: (patch: Omit<SessionStatePatch, 'expectedVersion'>) => Promise<void>;
  onClose: () => void;
}) {
  const { me, settings, openSettings } = useAppContext();
  const isOwner = me?.role === 'owner';
  const [tab, setTab] = useState<LoadTab>(settings.chesscomUsername ? 'chesscom' : 'pgn');
  const [pgn, setPgn] = useState('');
  const [fen, setFen] = useState('');
  const [title, setTitle] = useState('');
  const [orientation, setOrientation] = useState<PlayerColor>(state.orientation);
  const [gamesResult, setGamesResult] = useState<{
    key: string;
    games: ChesscomGame[];
    error: string;
  }>({ key: '', games: [], error: '' });
  const [refreshTick, setRefreshTick] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState<'fen' | 'pgn' | null>(null);
  const [error, setError] = useState('');

  const fetchKey = settings.chesscomUsername ? `${settings.chesscomUsername}:${refreshTick}` : '';
  const loadingGames = tab === 'chesscom' && !!fetchKey && gamesResult.key !== fetchKey;
  const games = gamesResult.key === fetchKey ? gamesResult.games : [];
  const activeError =
    error || (tab === 'chesscom' && gamesResult.key === fetchKey ? gamesResult.error : '');

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (tab !== 'chesscom' || !settings.chesscomUsername || !fetchKey) return;
    const controller = new AbortController();
    fetchRecentChesscomGames(settings.chesscomUsername, controller.signal, refreshTick > 0)
      .then(list => {
        if (!controller.signal.aborted) setGamesResult({ key: fetchKey, games: list, error: '' });
      })
      .catch(caught => {
        if (!controller.signal.aborted) {
          setGamesResult({
            key: fetchKey,
            games: [],
            error: caught instanceof Error ? caught.message : 'Could not load Chess.com games.',
          });
        }
      });
    return () => controller.abort();
  }, [tab, settings.chesscomUsername, refreshTick, fetchKey]);

  const loadGame = async (game: ChesscomGame) => {
    setSubmitting(true);
    setError('');
    try {
      const gameTitle = `${game.white.name} vs ${game.black.name}${game.opening ? ` · ${game.opening}` : ''}`;
      await onLoad({
        pgn: game.pgn,
        orientation: game.playerColor,
        players: { white: game.white.name, black: game.black.name },
        title: gameTitle.slice(0, 120),
        notes: '',
        annotationScope: 'all',
      });
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load game.');
      setSubmitting(false);
    }
  };

  const loadSparGame = async (game: SparGame) => {
    setSubmitting(true);
    setError('');
    try {
      await onLoad(sparGamePatch(game));
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load game.');
      setSubmitting(false);
    }
  };

  const submitForm = async () => {
    setSubmitting(true);
    setError('');
    try {
      if (tab === 'pgn') {
        if (!pgn.trim()) throw new Error('Paste a PGN first.');
        await onLoad({
          pgn: pgn.trim(),
          orientation,
          ...(title.trim() ? { title: title.trim() } : {}),
          annotationScope: 'all',
        });
      } else if (tab === 'fen') {
        if (!fen.trim()) throw new Error('Paste a FEN first.');
        await onLoad({
          fen: fen.trim(),
          orientation,
          ...(title.trim() ? { title: title.trim() } : {}),
          annotationScope: 'all',
        });
      }
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load position.');
      setSubmitting(false);
    }
  };

  const copyOut = (kind: 'fen' | 'pgn') => {
    const text = kind === 'fen' ? state.shownFen : buildPgn(state);
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(kind);
      setTimeout(() => setCopied(null), 1600);
    });
  };

  return (
    <div className="settings-backdrop" onPointerDown={onClose}>
      <div
        className="setup-popover settings-dialog load-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Load or copy position"
        onPointerDown={event => event.stopPropagation()}
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Escape') onClose();
        }}
      >
        <div className="dialog-head">
          <h2>Load position</h2>
          <div className="dialog-tabs" role="tablist">
            {(
              [
                ['chesscom', 'Chess.com'],
                ...(isOwner ? [['spar', 'Spar']] : []),
                ['pgn', 'PGN'],
                ['fen', 'FEN'],
              ] as [LoadTab, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => {
                  setError('');
                  setTab(key);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {tab === 'chesscom' && (
          <div className="load-chesscom">
            {!settings.chesscomUsername ? (
              <div className="load-empty">
                <p>Set your chess.com username in Settings to browse recent games.</p>
                <button
                  type="button"
                  className="start-game"
                  onClick={() => {
                    onClose();
                    openSettings();
                  }}
                >
                  Open Settings
                </button>
              </div>
            ) : (
              <>
                <div className="load-chesscom-bar">
                  <span className="label">Recent games · {settings.chesscomUsername}</span>
                  <button
                    type="button"
                    disabled={loadingGames}
                    onClick={() => setRefreshTick(n => n + 1)}
                  >
                    {loadingGames ? 'Loading…' : 'Refresh'}
                  </button>
                </div>
                <div className="load-games-list">
                  {loadingGames && !games.length ? (
                    <p className="repertoire-note">Fetching recent games from chess.com…</p>
                  ) : !games.length ? (
                    <p className="repertoire-note">No recent standard games found.</p>
                  ) : (
                    games.map(game => {
                      const opp = game.playerColor === 'white' ? game.black : game.white;
                      const you = game.playerColor === 'white' ? game.white : game.black;
                      const won =
                        (game.playerColor === 'white' && game.result === '1-0') ||
                        (game.playerColor === 'black' && game.result === '0-1');
                      const draw = game.result === '1/2-1/2';
                      const outcome = draw ? '½' : won ? 'W' : 'L';
                      return (
                        <button
                          key={game.url}
                          type="button"
                          className="load-game-row"
                          disabled={submitting}
                          onClick={() => void loadGame(game)}
                        >
                          <span className={`load-outcome is-${outcome.toLowerCase()}`}>
                            {outcome}
                          </span>
                          <span className="load-game-main">
                            <strong>
                              vs {opp.name}
                              {opp.rating ? ` (${opp.rating})` : ''}
                            </strong>
                            <small>
                              {game.playerColor} ({you.rating ?? '—'}) · {game.timeClass} ·{' '}
                              {game.opening ?? `${Math.ceil(game.moves.length / 2)} moves`}
                            </small>
                          </span>
                          <span className="label">{formatPlayedDate(game.playedAt)}</span>
                        </button>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {tab === 'spar' && isOwner && (
          <SparGamesTab submitting={submitting} onLoadGame={game => void loadSparGame(game)} />
        )}

        {(tab === 'pgn' || tab === 'fen') && (
          <form
            className="load-form"
            onSubmit={event => {
              event.preventDefault();
              void submitForm();
            }}
          >
            <label className="setup-field">
              <span className="label">{tab === 'pgn' ? 'PGN' : 'FEN'}</span>
              {tab === 'pgn' ? (
                <textarea
                  rows={5}
                  value={pgn}
                  placeholder="1. d4 d5 2. c4 e6 3. Nc3 Nf6…"
                  autoFocus
                  onChange={event => setPgn(event.target.value)}
                />
              ) : (
                <input
                  type="text"
                  value={fen}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
                  autoFocus
                  onChange={event => setFen(event.target.value)}
                />
              )}
            </label>
            <div className="settings-row">
              <label className="setup-field" style={{ flex: 1 }}>
                <span className="label">Title (optional)</span>
                <input
                  type="text"
                  value={title}
                  maxLength={120}
                  placeholder="Study title"
                  onChange={event => setTitle(event.target.value)}
                />
              </label>
              <label className="setup-field">
                <span className="label">Your side</span>
                <select
                  value={orientation}
                  onChange={event => setOrientation(event.target.value as PlayerColor)}
                >
                  <option value="white">White</option>
                  <option value="black">Black</option>
                </select>
              </label>
            </div>
            <div className="settings-actions">
              <button type="button" onClick={onClose}>
                Cancel
              </button>
              <button className="start-game" disabled={submitting}>
                {submitting ? 'Loading…' : `Load ${tab.toUpperCase()}`}
              </button>
            </div>
          </form>
        )}

        {activeError && (
          <p className="settings-error" role="alert">
            {activeError}
          </p>
        )}

        <div className="load-copy-footer">
          <span className="label">Current board</span>
          <div className="load-copy-actions">
            <button type="button" onClick={() => copyOut('fen')}>
              {copied === 'fen' ? 'Copied FEN' : 'Copy FEN'}
            </button>
            <button type="button" onClick={() => copyOut('pgn')}>
              {copied === 'pgn' ? 'Copied PGN' : 'Copy PGN'}
            </button>
            {(tab === 'chesscom' || tab === 'spar') && (
              <button type="button" onClick={onClose}>
                Close
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
