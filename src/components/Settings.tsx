import { useEffect, useState } from 'react';
import { ENGINE_DEPTH_LIMITS, type UserSettings } from '../../shared/protocol';
import { STOCKFISH_LICENSE_URL, STOCKFISH_SOURCE_URL } from '../engine';
import { validateLichessToken } from '../lichess';
import { useAppContext } from '../settings';
import { ExplorerRatingPicker, formatRatingRange } from './ExplorerRatingPicker';

const LICHESS_TOKEN_CREATE_URL =
  'https://lichess.org/account/oauth/token/create?description=chess.frk.gg';
const FRKGG_NEW_KEY_URL = 'https://frk.gg/?newKey=chess&label=chess-agent';

/** Per-user settings dialog (chess.com username, synced read-only Lichess PAT, browser engine depth). */
export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const { settings, save } = useAppContext();
  const [draft, setDraft] = useState<UserSettings>(settings);
  const [error, setError] = useState('');
  const [verifyNote, setVerifyNote] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [saving, setSaving] = useState(false);

  const set = (changes: Partial<UserSettings>) => setDraft(prev => ({ ...prev, ...changes }));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const verifyToken = async () => {
    setVerifying(true);
    setError('');
    setVerifyNote('');
    try {
      const user = await validateLichessToken(draft.lichessToken);
      setVerifyNote(`Verified as ${user}.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Token verification failed.');
    } finally {
      setVerifying(false);
    }
  };

  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      if (draft.lichessToken.trim() && draft.lichessToken.trim() !== settings.lichessToken) {
        await validateLichessToken(draft.lichessToken);
      }
      await save(draft);
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save settings.');
      setSaving(false);
    }
  };

  return (
    <div className="settings-backdrop" onPointerDown={onClose}>
      <form
        className="setup-popover settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onPointerDown={event => event.stopPropagation()}
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Escape') onClose();
        }}
        onSubmit={event => {
          event.preventDefault();
          void submit();
        }}
      >
        <h2>Settings</h2>

        <label className="setup-field">
          <span className="label">chess.com username</span>
          <input
            type="text"
            value={draft.chesscomUsername}
            maxLength={50}
            autoComplete="off"
            spellCheck={false}
            placeholder="Username"
            autoFocus
            onChange={event => set({ chesscomUsername: event.target.value })}
          />
          <small>Used by Load → Chess.com to list your recent games directly in the browser.</small>
        </label>

        <div className="setup-field">
          <span className="label">Lichess Opening Explorer token</span>
          <div className="settings-row">
            <input
              type="password"
              value={draft.lichessToken}
              maxLength={200}
              autoComplete="off"
              spellCheck={false}
              placeholder="lip_…"
              aria-label="Lichess personal access token"
              onChange={event => {
                setVerifyNote('');
                set({ lichessToken: event.target.value });
              }}
            />
            <button
              type="button"
              disabled={!draft.lichessToken.trim() || verifying}
              onClick={() => void verifyToken()}
            >
              {verifying ? 'Checking…' : 'Verify'}
            </button>
          </div>
          <small>
            Synced to your account across devices so your browser can query Lichess directly.{' '}
            <a href={LICHESS_TOKEN_CREATE_URL} target="_blank" rel="noreferrer">
              Create a token on Lichess
            </a>{' '}
            and <strong>leave all permission scopes unchecked</strong> (read-only) so exposure risk
            is minimal.
          </small>
          <label className="switch-label">
            <input
              type="checkbox"
              className="switch"
              disabled={!draft.lichessToken.trim()}
              checked={draft.shareLichessTokenWithAgents && !!draft.lichessToken.trim()}
              onChange={event => set({ shareLichessTokenWithAgents: event.target.checked })}
            />
            Allow agents to fetch this token
          </label>
          <small>
            Off by default. When enabled, agents using your <code>chess</code> API key can download
            this token directly to a local file via <code>GET /api/lichess-token</code> (without
            pasting it into chat).
          </small>
          {verifyNote && <small className="settings-ok">{verifyNote}</small>}
        </div>

        <fieldset className="setup-field">
          <legend className="label">
            Lichess Explorer Elo range ({formatRatingRange(draft.explorerRatings)})
          </legend>
          <ExplorerRatingPicker
            ratings={draft.explorerRatings}
            onChange={explorerRatings => set({ explorerRatings })}
          />
          <small>
            Each Lichess rating bucket includes games up to the next bucket (e.g. 1400–2000 selects
            1400, 1600, and 1800).
          </small>
        </fieldset>

        <fieldset className="setup-field">
          <legend className="label">Browser Stockfish (WASM)</legend>
          <label className="switch-label">
            <input
              type="checkbox"
              className="switch"
              checked={draft.engineEnabled}
              onChange={event => set({ engineEnabled: event.target.checked })}
            />
            Enable local browser analysis
          </label>
          <label className="settings-number">
            <span>Target depth</span>
            <input
              type="number"
              min={ENGINE_DEPTH_LIMITS.min}
              max={ENGINE_DEPTH_LIMITS.max}
              step={1}
              value={draft.engineDepth}
              required
              onChange={event => set({ engineDepth: event.target.valueAsNumber })}
            />
            <span className="label">plies</span>
          </label>
          <small>
            Runs locally in a Web Worker using{' '}
            <a href={STOCKFISH_SOURCE_URL} target="_blank" rel="noreferrer">
              Stockfish 19 WASM
            </a>{' '}
            (
            <a href={STOCKFISH_LICENSE_URL} target="_blank" rel="noreferrer">
              GPL-3.0
            </a>
            ).
          </small>
        </fieldset>

        <div className="setup-field">
          <span className="label">Agent API keys</span>
          <small>
            Manage per-account <code>chess</code> API keys on{' '}
            <a href={FRKGG_NEW_KEY_URL} target="_blank" rel="noreferrer">
              frk.gg
            </a>
            . Keys grant access to your board sessions only (never settings edits or session
            deletion; Lichess token access is opt-in above).
          </small>
        </div>

        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
        <div className="settings-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="start-game" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}
