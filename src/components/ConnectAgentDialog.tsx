import { useEffect, useMemo, useState } from 'react';
import { useAppContext } from '../settings';
import { Icon } from './Icon';

const FRKGG_NEW_KEY_URL = 'https://frk.gg/?newKey=chess&label=chess-agent';

/** Onboarding / Getting Started modal accessible anytime via the top-right `?` icon button. */
export function ConnectAgentDialog({
  sessionId,
  onClose,
}: {
  sessionId: string;
  onClose: () => void;
}) {
  const { me, settings } = useAppContext();
  const [includeStockfish, setIncludeStockfish] = useState(true);
  const [includeLichess, setIncludeLichess] = useState(true);
  const [copied, setCopied] = useState<'id' | 'prompt' | null>(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://chess.frk.gg';
  const isDev = me?.devMode === true;
  const shareLichessToken =
    settings.shareLichessTokenWithAgents && settings.lichessToken.trim().length > 0;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const promptText = useMemo(() => {
    const authLine = isDev
      ? `- Auth header (local dev): \`Authorization: Bearer dev\` (or \`$CHESS_API_KEY\`)`
      : `- Auth header: \`Authorization: Bearer $CHESS_API_KEY\` (if unset, ask me to create a \`chess\` key at ${FRKGG_NEW_KEY_URL} and export \`CHESS_API_KEY\`)`;

    const lines = [
      `Connect to my live interactive chess board session:`,
      `- Base URL: ${origin}`,
      `- Session ID: ${sessionId}`,
      authLine,
      `- First, fetch \`GET ${origin}/api/help\` to see the exact endpoints, request schemas, and \`expectedVersion\` concurrency rules, then read \`GET ${origin}/api/sessions/${sessionId}\`.`,
      `- Treat \`userSide\` (matching board \`orientation\`) in the session state as the side I am playing unless I say otherwise.`,
      `- Give fast progressive feedback: before running slow Stockfish/analysis scripts, immediately post a brief preliminary take (\`notes\` + \`agentStatus: "Checking lines…"\`) so I have ideas to inspect while you dig deeper, then follow up with \`appendNotes\` (or updated \`notes\`), verified \`lines\`, and \`agentStatus: null\`. Use \`notesPly\` instead of \`ply\` on follow-ups so you don't yank my board if I'm browsing.`,
      `- Use \`POST /api/sessions/${sessionId}/state\` to set positions/notes/arrows/highlights/multiple sidebar lines, or pass \`quiz: { prompt, solution, alternatives?, hints?, solutionNote? }\` to test me with a Fog-of-War active-recall puzzle. Use \`GET /api/sessions/${sessionId}/events?since=<cursor>&wait=25000&actor=user\` to observe my moves, quiz attempts, and right-click annotations.`,
    ];

    if (includeStockfish) {
      lines.push(
        `- (Optional) Engine analysis: check if \`stockfish\` is installed locally in your environment (\`which stockfish\`). If not, offer to install it (e.g. \`brew install stockfish\` or \`apt install stockfish\`) so you can verify tactics and lines locally before annotating the board.`,
      );
    }

    if (includeLichess) {
      if (shareLichessToken) {
        const bearer = isDev ? 'dev' : '$CHESS_API_KEY';
        lines.push(
          `- (Optional) Opening frequencies: if we need move popularity data, fetch my read-only Lichess token straight to a \`0600\` file (never echo or print the token): \`umask 077 && mkdir -p ~/.cache/chess-app && curl -fsS -H "Authorization: Bearer ${bearer}" "${origin}/api/lichess-token" -o ~/.cache/chess-app/lichess-token\`, then query \`https://explorer.lichess.org/lichess\` with \`-H "Authorization: Bearer $(cat ~/.cache/chess-app/lichess-token)"\`.`,
        );
      } else {
        lines.push(
          `- (Optional) Opening frequencies: if we need move popularity data, check if \`$LICHESS_TOKEN\` is set and query \`https://explorer.lichess.org/lichess\` directly (if unset, ask me for a read-only zero-scope Lichess PAT).`,
        );
      }
    }

    return lines.join('\n');
  }, [origin, sessionId, isDev, includeStockfish, includeLichess, shareLichessToken]);

  const copy = (kind: 'id' | 'prompt', text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(kind);
      setTimeout(() => setCopied(null), 1800);
    });
  };

  return (
    <div className="settings-backdrop" onPointerDown={onClose}>
      <div
        className="setup-popover settings-dialog connect-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Connect an agent"
        onPointerDown={event => event.stopPropagation()}
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Escape') onClose();
        }}
      >
        <div className="dialog-head">
          <h2>Connect an agent</h2>
          <span className="label">{isDev ? 'Local dev mode' : 'frk.gg API key'}</span>
        </div>

        <p className="connect-lead">
          Paste this prompt into Claude Code, Codex, Antigravity, Pi, or T3 Code so the agent can
          read your board, see your right-click arrows/highlights, and push lines &amp; annotations
          directly into this session.
        </p>

        <div className="setup-field">
          <span className="label">Current session ID</span>
          <div className="connect-id-row">
            <code>{sessionId}</code>
            <button type="button" onClick={() => copy('id', sessionId)}>
              <Icon name={copied === 'id' ? 'check' : 'copy'} size={14} />
              {copied === 'id' ? 'Copied' : 'Copy ID'}
            </button>
          </div>
        </div>

        {!isDev && (
          <div className="setup-field">
            <span className="label">1. Create a scoped API key (once)</span>
            <small>
              Generate a <code>chess</code> key at{' '}
              <a href={FRKGG_NEW_KEY_URL} target="_blank" rel="noreferrer">
                frk.gg/?newKey=chess
              </a>{' '}
              and set <code>export CHESS_API_KEY=&quot;frk_k_…&quot;</code> in your shell/agent
              environment.
            </small>
          </div>
        )}

        <div className="setup-field">
          <span className="label">
            {isDev ? 'Getting Started prompt' : '2. Paste into your agent'}
          </span>
          <div className="connect-options">
            <label className="switch-label">
              <input
                type="checkbox"
                className="switch"
                checked={includeStockfish}
                onChange={event => setIncludeStockfish(event.target.checked)}
              />
              Include optional local Stockfish install
            </label>
            <label className="switch-label">
              <input
                type="checkbox"
                className="switch"
                checked={includeLichess}
                onChange={event => setIncludeLichess(event.target.checked)}
              />
              Include optional Lichess explorer setup
            </label>
          </div>
          <textarea className="connect-prompt" readOnly rows={9} value={promptText} />
        </div>

        <div className="settings-actions">
          <button type="button" onClick={onClose}>
            Close
          </button>
          <button type="button" className="start-game" onClick={() => copy('prompt', promptText)}>
            <Icon name={copied === 'prompt' ? 'check' : 'copy'} size={14} />
            {copied === 'prompt' ? 'Copied prompt' : 'Copy Getting Started prompt'}
          </button>
        </div>
      </div>
    </div>
  );
}
