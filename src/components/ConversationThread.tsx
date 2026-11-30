import { memo, useCallback, useMemo, useState } from 'react';
import type {
  AgentStatus,
  NotesStage,
  SessionArrow,
  SessionHighlight,
  SessionMessage,
  SessionNoteEntry,
  SessionPositionRef,
  SessionWebhookSummary,
} from '../../shared/session';
import { useInitialIds } from '../hooks/useInitialIds';
import type { ProseContextLine, ProseExploreTarget, ProsePositionContext } from '../proseMoves';
import { Icon } from './Icon';
import { NotesMarkdown, type MentionPreview, type SectionAnchorTarget } from './NotesMarkdown';

function summarizeMarks(
  arrows: readonly SessionArrow[],
  highlights: readonly SessionHighlight[],
): string {
  const parts: string[] = [];
  if (arrows.length > 0) {
    parts.push(
      arrows.length === 1 ? `↗ ${arrows[0]!.from}→${arrows[0]!.to}` : `↗ ${arrows.length} arrows`,
    );
  }
  if (highlights.length > 0) {
    parts.push(
      highlights.length <= 2
        ? `◼ ${highlights.map(h => h.square).join(', ')}`
        : `◼ ${highlights.length} squares`,
    );
  }
  return parts.join(' · ');
}

function deliveryLabel(
  delivery: SessionMessage['delivery'],
  agentWorking: boolean,
): { text: string; tone: 'ok' | 'pending' | 'fail' } {
  if (delivery.status === 'failed') return { text: 'Delivery failed', tone: 'fail' };
  if (delivery.status === 'sending') return { text: 'Sending…', tone: 'pending' };
  if (delivery.status === 'delivered') {
    return {
      text: agentWorking ? 'Delivered · working' : 'Delivered',
      tone: 'ok',
    };
  }
  return { text: 'Queued', tone: 'pending' };
}

function positionRefFromMessage(message: SessionMessage): SessionPositionRef {
  const { context } = message;
  return {
    fen: context.shownFen,
    ply: context.activeLine || context.proseLine ? null : context.ply,
    label: context.positionLabel,
    activeLine: context.activeLine,
    ...(context.proseLine ? { proseLine: context.proseLine } : {}),
  };
}

type TimelineItem =
  | { kind: 'user'; id: string; at: string; order: number; message: SessionMessage }
  | { kind: 'agent'; id: string; at: string; order: number; entry: SessionNoteEntry };

/**
 * Unified chronological conversation timeline pairing user messages and agent replies in order,
 * with per-turn base-position controls right beside each turn so users never have to scroll to
 * the top to reset the board or get hover feedback.
 */
export const ConversationThread = memo(function ConversationThread({
  sessionId,
  messages,
  noteEntries,
  legacyNotes,
  legacyStage,
  legacyNotesFen,
  legacyNotesPly,
  legacyNotesLabel,
  shownFen,
  startFen,
  moves,
  contextLines,
  webhook,
  agentStatus,
  activePreviewId,
  onJumpToPosition,
  onJumpAndPreview,
  onHoverMention,
  onTogglePinMention,
  onExploreLine,
  onRetryMessage,
}: {
  sessionId: string;
  messages: readonly SessionMessage[];
  noteEntries: readonly SessionNoteEntry[];
  legacyNotes: string;
  legacyStage: NotesStage;
  legacyNotesFen: string | null;
  legacyNotesPly: number | null;
  legacyNotesLabel: string | null;
  shownFen: string;
  startFen?: string;
  moves: readonly string[];
  contextLines: readonly ProseContextLine[];
  webhook: SessionWebhookSummary | null;
  agentStatus: AgentStatus | null;
  activePreviewId: string | null;
  onJumpToPosition: (position: SessionPositionRef) => void;
  onJumpAndPreview: (position: SessionPositionRef, id: string, preview: MentionPreview) => void;
  onHoverMention: (preview: MentionPreview | null) => void;
  onTogglePinMention: (id: string, preview: MentionPreview) => void;
  onExploreLine: (label: string, target: ProseExploreTarget) => void;
  onRetryMessage: (messageId: string) => Promise<void>;
}) {
  const effectiveEntries = useMemo<readonly SessionNoteEntry[]>(() => {
    if (noteEntries.length > 0) return noteEntries;
    if (!legacyNotes.trim()) return [];
    const fallbackAt =
      messages.length > 0 ? `${messages[messages.length - 1]!.at}z` : '1970-01-01T00:00:00.000Z';
    return [
      {
        id: 'legacy-notes',
        at: fallbackAt,
        markdown: legacyNotes,
        stage: legacyStage,
        position: {
          fen: legacyNotesFen ?? shownFen,
          ply: legacyNotesPly,
          label: legacyNotesLabel ?? 'Position',
          activeLine: null,
        },
      },
    ];
  }, [
    noteEntries,
    legacyNotes,
    legacyStage,
    legacyNotesFen,
    legacyNotesPly,
    legacyNotesLabel,
    shownFen,
    messages,
  ]);

  const timeline = useMemo<TimelineItem[]>(() => {
    const items: TimelineItem[] = [];
    messages.forEach((message, order) => {
      items.push({ kind: 'user', id: message.id, at: message.at, order, message });
    });
    effectiveEntries.forEach((entry, order) => {
      items.push({ kind: 'agent', id: entry.id, at: entry.at, order, entry });
    });
    items.sort((a, b) => {
      if (a.at !== b.at) return a.at < b.at ? -1 : 1;
      if (a.kind !== b.kind) return a.kind === 'user' ? -1 : 1;
      return a.order - b.order;
    });
    return items;
  }, [messages, effectiveEntries]);

  const initialEntryIds = useInitialIds(
    sessionId,
    effectiveEntries.map(entry => entry.id),
  );

  const lastItem = timeline[timeline.length - 1];
  const pendingUserMsgId = lastItem?.kind === 'user' ? lastItem.id : null;
  const agentWorking = agentStatus?.state === 'working';
  const agentName = webhook?.label || 'Agent';

  if (timeline.length === 0 && !agentWorking) return null;

  return (
    <div className="thread-stream" aria-label="Conversation">
      {timeline.map(item =>
        item.kind === 'user' ? (
          <UserTurn
            key={item.id}
            message={item.message}
            isPendingReply={item.id === pendingUserMsgId}
            isOnBoard={shownFen === item.message.context.shownFen}
            webhook={webhook}
            agentWorking={agentWorking}
            onJumpToPosition={onJumpToPosition}
            onRetry={onRetryMessage}
          />
        ) : (
          <AgentReplyTurn
            key={item.id}
            entry={item.entry}
            deferInitialParse={initialEntryIds.has(item.id)}
            agentName={agentName}
            isOnBoard={shownFen === item.entry.position.fen}
            shownFen={shownFen}
            agentWorking={agentWorking}
            startFen={startFen}
            moves={moves}
            contextLines={contextLines}
            activePreviewId={activePreviewId}
            onJumpToPosition={onJumpToPosition}
            onJumpAndPreview={onJumpAndPreview}
            onHoverMention={onHoverMention}
            onTogglePinMention={onTogglePinMention}
            onExploreLine={onExploreLine}
          />
        ),
      )}

      {agentWorking && (
        <div className="agent-working-banner" role="status" aria-live="polite">
          <i className="agent-working-dot" aria-hidden="true" />
          <span>{agentStatus?.message || `${agentName} is analyzing…`}</span>
        </div>
      )}
    </div>
  );
});

function parseQuizResultSummary(text: string): { label: string; score: string } | null {
  const firstLine = text.split('\n', 1)[0]?.trim() ?? '';
  const setMatch = /^Finished quiz set(?:\s+"([^"]+)")?\s+\(([^)]+)\):?$/.exec(firstLine);
  if (setMatch) {
    const label = setMatch[1] || 'Quiz set results';
    const score = setMatch[2]!.replace(/^all\s+/i, '').replace(/,\s*/g, ' · ');
    return { label, score };
  }
  const singleMatch = /^Finished quiz:\s+(Solved|Revealed)\s+\(([^)]+)\)/.exec(firstLine);
  if (singleMatch) {
    return { label: 'Quiz result', score: `${singleMatch[1]} · ${singleMatch[2]}` };
  }
  return null;
}

const UserTurn = memo(function UserTurn({
  message,
  isPendingReply,
  isOnBoard,
  webhook,
  agentWorking,
  onJumpToPosition,
  onRetry,
}: {
  message: SessionMessage;
  isPendingReply: boolean;
  isOnBoard: boolean;
  webhook: SessionWebhookSummary | null;
  agentWorking: boolean;
  onJumpToPosition: (position: SessionPositionRef) => void;
  onRetry: (messageId: string) => Promise<void>;
}) {
  const [retrying, setRetrying] = useState(false);
  const [showQuizDetails, setShowQuizDetails] = useState(false);
  const marks = summarizeMarks(message.context.userArrows, message.context.userHighlights);
  const status = deliveryLabel(message.delivery, agentWorking);
  const showDelivery = isPendingReply || message.delivery.status === 'failed';
  const posRef = useMemo(() => positionRefFromMessage(message), [message]);
  const quizSummary = useMemo(() => parseQuizResultSummary(message.text), [message.text]);

  const handleRetry = async () => {
    setRetrying(true);
    try {
      await onRetry(message.id);
    } finally {
      setRetrying(false);
    }
  };

  return (
    <article className="thread-user" aria-label="Your message">
      <div className="thread-user-head">
        <span className="user-prompt-who">You</span>
        {isOnBoard ? (
          <span className="turn-pos-pill is-synced" title="Board is at this message's position">
            <i className="reply-pos-dot" aria-hidden="true" />
            <span>{message.context.positionLabel}</span>
          </span>
        ) : (
          <button
            type="button"
            className="turn-pos-btn"
            title={`Jump board to ${message.context.positionLabel}`}
            onClick={() => onJumpToPosition(posRef)}
          >
            <Icon name="undo" size={11} />
            <span>{message.context.positionLabel}</span>
          </button>
        )}
        {marks && <span className="user-ctx-chip">{marks}</span>}
        {showDelivery && (
          <span className={`user-delivery-tag is-${status.tone}`}>
            {status.tone === 'ok' ? '✓ ' : status.tone === 'fail' ? '⚠ ' : ''}
            {status.text}
          </span>
        )}
      </div>

      {message.citations && message.citations.length > 0 && (
        <div className="user-citations">
          {message.citations.map((quote, idx) => (
            <blockquote className="user-citation" key={idx}>
              {quote}
            </blockquote>
          ))}
        </div>
      )}

      {quizSummary ? (
        <div className="user-quiz-result">
          <button
            type="button"
            className="user-quiz-pill"
            aria-expanded={showQuizDetails}
            title={showQuizDetails ? 'Hide quiz breakdown' : 'Show quiz breakdown'}
            onClick={() => setShowQuizDetails(open => !open)}
          >
            <Icon name="check" size={12} />
            <span className="user-quiz-pill-label">{quizSummary.label}</span>
            <span className="user-quiz-pill-score">{quizSummary.score}</span>
            <Icon
              name="chevronDown"
              size={12}
              style={{
                transform: showQuizDetails ? 'rotate(180deg)' : undefined,
                transition: 'transform 0.14s ease',
              }}
            />
          </button>
          {showQuizDetails && (
            <div className="user-prompt-text user-quiz-details">{message.text}</div>
          )}
        </div>
      ) : (
        <div className="user-prompt-text">{message.text}</div>
      )}

      {message.delivery.status === 'failed' && (
        <div className="user-retry-row" role="status">
          <span>{message.delivery.error || "Couldn't reach agent"} — saved in session.</span>
          {webhook && (
            <button
              type="button"
              className="user-retry-btn"
              disabled={retrying}
              onClick={() => void handleRetry()}
            >
              {retrying ? 'Retrying…' : 'Retry'}
            </button>
          )}
        </div>
      )}
    </article>
  );
});

const AgentReplyTurn = memo(function AgentReplyTurn({
  entry,
  deferInitialParse,
  agentName,
  isOnBoard,
  shownFen,
  agentWorking,
  startFen,
  moves,
  contextLines,
  activePreviewId,
  onJumpToPosition,
  onJumpAndPreview,
  onHoverMention,
  onTogglePinMention,
  onExploreLine,
}: {
  entry: SessionNoteEntry;
  deferInitialParse: boolean;
  agentName: string;
  isOnBoard: boolean;
  shownFen: string;
  agentWorking: boolean;
  startFen?: string;
  moves: readonly string[];
  contextLines: readonly ProseContextLine[];
  activePreviewId: string | null;
  onJumpToPosition: (position: SessionPositionRef) => void;
  onJumpAndPreview: (position: SessionPositionRef, id: string, preview: MentionPreview) => void;
  onHoverMention: (preview: MentionPreview | null) => void;
  onTogglePinMention: (id: string, preview: MentionPreview) => void;
  onExploreLine: (label: string, target: ProseExploreTarget) => void;
}) {
  const [offBoardHover, setOffBoardHover] = useState(false);

  const replyContext = useMemo<ProsePositionContext>(
    () => ({
      baseFen: entry.position.fen,
      basePly: entry.position.ply ?? 0,
      startFen,
      moves,
      lines: contextLines,
    }),
    [entry.position.fen, entry.position.ply, startFen, moves, contextLines],
  );

  const positionRefFromAnchor = useCallback(
    (anchor: SectionAnchorTarget): SessionPositionRef => {
      if (anchor.fen === entry.position.fen) return entry.position;
      return {
        fen: anchor.fen,
        ply: null,
        label: anchor.label,
        activeLine: null,
        ...(anchor.startFen && anchor.moves?.length
          ? {
              proseLine: {
                label: anchor.label,
                moves: anchor.moves,
                step: anchor.moves.length,
                baseFen: anchor.startFen,
                basePly: 0,
              },
            }
          : {}),
      };
    },
    [entry.position],
  );

  const handleJumpToAnchor = useCallback(
    (anchor: SectionAnchorTarget) => {
      onJumpToPosition(positionRefFromAnchor(anchor));
    },
    [onJumpToPosition, positionRefFromAnchor],
  );

  const handleJumpAndPreview = useCallback(
    (id: string, preview: MentionPreview, target?: SectionAnchorTarget) => {
      const targetPosition = target
        ? positionRefFromAnchor(target)
        : preview.fen && preview.fen !== entry.position.fen
          ? {
              fen: preview.fen,
              ply: null,
              label: preview.label || entry.position.label,
              activeLine: null,
            }
          : entry.position;
      onJumpAndPreview(targetPosition, id, preview);
    },
    [entry.position, onJumpAndPreview, positionRefFromAnchor],
  );

  const handleHoverOffBoard = useCallback((hovering: boolean) => {
    setOffBoardHover(hovering);
  }, []);

  const showOffBoardHint = !isOnBoard && offBoardHover;

  return (
    <article
      className={`thread-reply ${isOnBoard ? 'is-on-board' : 'is-off-board'}`}
      aria-label={`${agentName} reply for ${entry.position.label}`}
    >
      <header className="thread-reply-head">
        <div className="thread-reply-who">
          <span className="thread-reply-name">{agentName}</span>
          {entry.stage === 'preliminary' && (
            <em className="agent-stage-badge">
              {agentWorking ? 'Preliminary' : 'Preliminary take'}
            </em>
          )}
        </div>

        {isOnBoard ? (
          <span
            className="reply-pos-pill is-synced"
            title="Board matches this reply's base position — hover moves to preview"
          >
            <i className="reply-pos-dot" aria-hidden="true" />
            <span>{entry.position.label}</span>
          </span>
        ) : (
          <button
            type="button"
            className={`reply-pos-btn ${showOffBoardHint ? 'is-nudged' : ''}`}
            title={`Set board to ${entry.position.label} so hover arrows match this reply`}
            onClick={() => onJumpToPosition(entry.position)}
          >
            <Icon name="undo" size={12} />
            <span>
              {showOffBoardHint
                ? `Jump to ${entry.position.label} to preview`
                : `Jump · ${entry.position.label}`}
            </span>
          </button>
        )}
      </header>

      <div className="agent-notes message-body">
        <NotesMarkdown
          markdown={entry.markdown}
          context={replyContext}
          activePreviewId={activePreviewId}
          isOnBoard={isOnBoard}
          shownFen={shownFen}
          basePositionLabel={entry.position.label}
          onHoverMention={onHoverMention}
          onHoverOffBoard={handleHoverOffBoard}
          onTogglePinMention={onTogglePinMention}
          onJumpAndPreview={handleJumpAndPreview}
          onJumpToAnchor={handleJumpToAnchor}
          onExploreLine={onExploreLine}
          deferInitialParse={deferInitialParse}
        />
      </div>
    </article>
  );
});
