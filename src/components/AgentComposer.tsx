import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import type { SessionArrow, SessionHighlight, SessionWebhookSummary } from '../../shared/session';
import { Icon } from './Icon';

const MAX_CITATION_LENGTH = 500;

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

function formatRelativeTime(iso?: string): string | null {
  if (!iso) return null;
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const sec = Math.floor(ms / 1000);
  if (sec < 5) return 'just now';
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  return `${hr}h ago`;
}

/**
 * Floating "Cite" button that appears when the user highlights text inside `containerRef`
 * (e.g. coaching notes or variation explanations), attaching the excerpt to the next message.
 */
export function SelectionCiteButton({
  containerRef,
  onCite,
}: {
  containerRef: RefObject<HTMLElement | null>;
  onCite: (excerpt: string) => void;
}) {
  const [selection, setSelection] = useState<{
    text: string;
    x: number;
    y: number;
    below: boolean;
  } | null>(null);

  useEffect(() => {
    let rafId = 0;

    const readSelection = () => {
      const container = containerRef.current;
      const sel = window.getSelection();
      if (!container || !sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelection(null);
        return;
      }
      const range = sel.getRangeAt(0);
      if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
        setSelection(null);
        return;
      }
      const text = sel.toString().replace(/\s+/g, ' ').trim().slice(0, MAX_CITATION_LENGTH);
      if (text.length < 2) {
        setSelection(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setSelection(null);
        return;
      }
      const below = rect.top < 54;
      const centerX = rect.left + rect.width / 2;
      const clampedX = Math.max(54, Math.min(window.innerWidth - 54, centerX));
      setSelection({
        text,
        x: clampedX,
        y: below ? rect.bottom + 8 : rect.top - 8,
        below,
      });
    };

    const scheduleRead = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(readSelection);
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelection(null);
    };

    const container = containerRef.current;
    document.addEventListener('selectionchange', scheduleRead);
    document.addEventListener('mouseup', scheduleRead);
    document.addEventListener('touchend', scheduleRead);
    document.addEventListener('keydown', onKey);
    container?.addEventListener('scroll', scheduleRead, { passive: true });
    window.addEventListener('resize', scheduleRead);

    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener('selectionchange', scheduleRead);
      document.removeEventListener('mouseup', scheduleRead);
      document.removeEventListener('touchend', scheduleRead);
      document.removeEventListener('keydown', onKey);
      container?.removeEventListener('scroll', scheduleRead);
      window.removeEventListener('resize', scheduleRead);
    };
  }, [containerRef]);

  if (!selection) return null;

  return (
    <button
      type="button"
      className={`selection-cite-btn ${selection.below ? 'is-below' : ''}`}
      style={{ left: `${selection.x}px`, top: `${selection.y}px` }}
      onMouseDown={event => event.preventDefault()}
      onClick={() => {
        const excerpt = selection.text;
        window.getSelection()?.removeAllRanges();
        setSelection(null);
        onCite(excerpt);
      }}
    >
      <span className="selection-cite-glyph" aria-hidden="true">
        “
      </span>
      Cite
    </button>
  );
}

/**
 * Compact middle-placed message composer anchored between the scrollable notes pane and the
 * collapsible Engine/Explorer drawer, with live webhook status, citations, and board-context chips.
 */
export function AgentComposer({
  webhook,
  positionLabel,
  userMovesCount,
  userArrows,
  userHighlights,
  citations,
  focusSignal,
  disabled,
  lockedMessage = null,
  onRemoveCitation,
  onSend,
  onDisconnectWebhook,
  onOpenConnectHelp,
}: {
  webhook: SessionWebhookSummary | null;
  positionLabel: string;
  userMovesCount: number;
  userArrows: readonly SessionArrow[];
  userHighlights: readonly SessionHighlight[];
  citations: readonly string[];
  focusSignal: number;
  disabled: boolean;
  /** When set, sending is off and this replaces the placeholder (e.g. during a ranked game). */
  lockedMessage?: string | null;
  onRemoveCitation: (index: number) => void;
  onSend: (text: string) => Promise<void>;
  onDisconnectWebhook: () => Promise<void>;
  onOpenConnectHelp: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (focusSignal > 0) {
      textareaRef.current?.focus();
    }
  }, [focusSignal]);

  useEffect(
    () => () => {
      if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    if (!popoverOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setPopoverOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPopoverOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [popoverOpen]);

  const marksSummary = summarizeMarks(userArrows, userHighlights);
  const hasMarks = marksSummary.length > 0;
  const hasCitations = citations.length > 0;
  const hasContextToNudge = hasMarks || userMovesCount > 0 || hasCitations;
  const trimmed = draft.trim();
  const isNudge = !trimmed && hasContextToNudge;
  const expanded = pinnedOpen || hovered || focused || popoverOpen;

  const handlePointerEnter = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse') return;
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    setHovered(true);
  };

  const handlePointerLeave = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse') return;
    if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
    leaveTimerRef.current = setTimeout(() => {
      setHovered(false);
      leaveTimerRef.current = null;
    }, 140);
  };

  const handleFocusCapture = () => setFocused(true);

  const handleBlurCapture = (event: ReactFocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && rootRef.current?.contains(next)) return;
    setFocused(false);
  };

  const expandAndFocus = () => {
    setPinnedOpen(true);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const collapseComposer = () => {
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    setPinnedOpen(false);
    setHovered(false);
    setFocused(false);
    setPopoverOpen(false);
    if (
      document.activeElement instanceof HTMLElement &&
      rootRef.current?.contains(document.activeElement)
    ) {
      document.activeElement.blur();
    }
  };

  const resizeTextarea = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(112, el.scrollHeight)}px`;
  };

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    setDraft(event.target.value);
    setSendError(null);
    resizeTextarea(event.target);
  };

  const submit = async () => {
    if (disabled || lockedMessage || sending) return;
    let payloadText = trimmed;
    if (!payloadText) {
      if (!hasContextToNudge) return;
      if (hasCitations) {
        payloadText = 'Can you explain this part?';
      } else if (hasMarks && userMovesCount > 0) {
        payloadText = 'Thoughts on the moves I played and my board marks here?';
      } else if (hasMarks) {
        payloadText = 'Thoughts on my board marks here?';
      } else {
        payloadText = 'Thoughts on the moves I just played?';
      }
    }

    setSending(true);
    setSendError(null);
    try {
      await onSend(payloadText);
      setDraft('');
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
        textareaRef.current.blur();
      }
      setPinnedOpen(false);
      setFocused(false);
    } catch (caught) {
      setSendError(caught instanceof Error ? caught.message : 'Could not send message');
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      collapseComposer();
    }
  };

  const connTone = !webhook ? 'idle' : webhook.lastStatus === 'failed' ? 'err' : 'live';
  const connLabel = !webhook
    ? expanded
      ? 'Polling'
      : 'Ask agent…'
    : webhook.lastStatus === 'failed'
      ? `Webhook error · ${webhook.label}`
      : expanded
        ? webhook.label
        : `Ask ${webhook.label}…`;
  const lastDeliveredRel = formatRelativeTime(webhook?.lastDeliveredAt);
  const sendTitle = sending
    ? 'Sending…'
    : isNudge
      ? hasCitations
        ? 'Ask about cited quote'
        : 'Ask about this position'
      : 'Send message (Enter)';

  return (
    <div
      className={`agent-composer ${expanded ? 'is-expanded' : 'is-collapsed'}`}
      ref={rootRef}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onFocusCapture={handleFocusCapture}
      onBlurCapture={handleBlurCapture}
    >
      {popoverOpen && (
        <div className="composer-popover" role="dialog" aria-label="Agent connection details">
          <div className="composer-popover-head">
            <span>{webhook ? `Webhook: ${webhook.label}` : 'No webhook attached'}</span>
            <button
              type="button"
              className="composer-popover-close"
              aria-label="Close"
              onClick={() => setPopoverOpen(false)}
            >
              ✕
            </button>
          </div>
          {webhook ? (
            <>
              <div className="composer-popover-meta">
                <div>POST {webhook.urlPreview}</div>
                <div>{webhook.hasSecret ? 'HMAC-SHA256 signed' : 'Unsigned webhook'}</div>
                {webhook.lastStatus === 'delivered' && (
                  <div>
                    Last delivery: HTTP {webhook.lastHttpStatus ?? 200}
                    {lastDeliveredRel ? ` · ${lastDeliveredRel}` : ''}
                  </div>
                )}
                {webhook.lastStatus === 'failed' && (
                  <div className="is-warn">
                    Last error: {webhook.lastError || 'Delivery failed'}
                  </div>
                )}
              </div>
              <button
                type="button"
                className="composer-popover-disconnect"
                onClick={() => {
                  setPopoverOpen(false);
                  void onDisconnectWebhook();
                }}
              >
                Disconnect webhook
              </button>
            </>
          ) : (
            <>
              <div className="composer-popover-meta">
                Messages are saved to session events so polling agents can read them.
                Webhook-capable agents can self-register via <code>PUT /webhook</code> for instant
                wake-up.
              </div>
              <button
                type="button"
                className="composer-popover-link"
                onClick={() => {
                  setPopoverOpen(false);
                  onOpenConnectHelp();
                }}
              >
                Connect an agent…
              </button>
            </>
          )}
        </div>
      )}

      <div
        className="composer-bar"
        onClick={event => {
          if (expanded) return;
          if ((event.target as HTMLElement).closest('button')) return;
          expandAndFocus();
        }}
      >
        <button
          type="button"
          className="composer-conn-btn"
          aria-expanded={popoverOpen}
          title={expanded ? 'Agent connection status' : 'Ask agent'}
          onClick={() => {
            if (!expanded) {
              expandAndFocus();
              return;
            }
            setPopoverOpen(open => !open);
          }}
        >
          <i className={`composer-conn-dot is-${connTone}`} aria-hidden="true" />
          <span>{connLabel}</span>
        </button>
        {hasMarks && <span className="composer-marks-chip">{marksSummary}</span>}
        {!expanded && hasCitations && (
          <span className="composer-marks-chip">
            “ {citations.length} quote{citations.length > 1 ? 's' : ''}
          </span>
        )}
        {!expanded && trimmed.length > 0 && <span className="composer-marks-chip">draft</span>}
        <span className="composer-pos-chip">
          {positionLabel}
          {userMovesCount > 0 ? ` (+${userMovesCount})` : ''}
        </span>
        <button
          type="button"
          className="composer-collapse-toggle"
          aria-expanded={expanded}
          aria-label={expanded ? 'Collapse message box' : 'Expand message box'}
          title={expanded ? 'Collapse' : 'Expand'}
          onClick={() => (expanded ? collapseComposer() : expandAndFocus())}
        >
          <Icon
            name="chevronDown"
            size={15}
            style={{
              transform: expanded ? undefined : 'rotate(180deg)',
              transition: 'transform 0.16s ease',
            }}
          />
        </button>
      </div>

      <div className="composer-drawer" aria-hidden={!expanded}>
        <div className="composer-drawer-inner">
          {hasCitations && (
            <div className="composer-citations" aria-label="Cited excerpts">
              {citations.map((quote, index) => (
                <div className="composer-citation-chip" key={`${index}-${quote.slice(0, 16)}`}>
                  <span className="composer-citation-text">“{quote}”</span>
                  <button
                    type="button"
                    className="composer-citation-remove"
                    aria-label="Remove citation"
                    title="Remove citation"
                    onClick={() => onRemoveCitation(index)}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="composer-field">
            <textarea
              ref={textareaRef}
              className="composer-input"
              rows={1}
              tabIndex={expanded ? 0 : -1}
              disabled={disabled || !!lockedMessage}
              value={draft}
              onChange={handleChange}
              onKeyDown={handleKeyDown}
              placeholder={
                lockedMessage
                  ? lockedMessage
                  : hasCitations
                    ? 'Ask about the cited passage…'
                    : hasContextToNudge
                      ? 'Ask about your moves or marks…'
                      : 'Ask the agent about this position…'
              }
              aria-label="Message to agent"
            />
            <button
              type="button"
              className={`composer-send ${isNudge ? 'is-nudge' : ''}`}
              tabIndex={expanded ? 0 : -1}
              disabled={disabled || !!lockedMessage || sending || (!trimmed && !hasContextToNudge)}
              aria-label={sendTitle}
              title={sendTitle}
              onClick={() => void submit()}
            >
              <Icon name="arrowUp" size={15} />
            </button>
          </div>

          {sendError && (
            <div className="composer-error" role="alert">
              {sendError}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
