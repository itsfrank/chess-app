import { createContext, memo, useContext, useDeferredValue, useMemo, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  buildPositionSnapshots,
  parseProseMentions,
  type PositionSnapshot,
  type PreviewArrow,
  type PreviewHighlight,
  type ProseExploreTarget,
  type ProseMention,
  type ProsePositionContext,
} from '../proseMoves';

const MENTION_PREFIX = '#chess-mention-';

export type MentionPreview = {
  arrows: PreviewArrow[];
  highlights: PreviewHighlight[];
};

type EncodedMention = {
  kind: ProseMention['kind'];
  moves: string[];
  arrows: PreviewArrow[];
  highlights?: PreviewHighlight[];
  clickable: boolean;
  explore?: ProseExploreTarget;
  label: string;
  isCode?: boolean;
};

type MdastNode = {
  type: string;
  value?: string;
  url?: string;
  children?: MdastNode[];
};

type MentionContextValue = {
  activePreviewId: string | null;
  isOnBoard: boolean;
  basePositionLabel?: string;
  onHoverMention: (preview: MentionPreview | null) => void;
  onHoverOffBoard?: (hovering: boolean) => void;
  onTogglePinMention: (id: string, preview: MentionPreview) => void;
  onJumpAndPreview?: (id: string, preview: MentionPreview) => void;
  onExploreLine: (label: string, target: ProseExploreTarget) => void;
};

const MentionContext = createContext<MentionContextValue | null>(null);

const BLOCK_TYPES = new Set(['paragraph', 'listItem', 'heading', 'blockquote', 'tableCell']);

function encodeMentionHref(payload: EncodedMention): string {
  return `${MENTION_PREFIX}${encodeURIComponent(JSON.stringify(payload))}`;
}

const decodedMentions = new Map<string, EncodedMention | null>();

function decodeMentionHref(href: string | undefined): EncodedMention | null {
  if (!href || !href.startsWith(MENTION_PREFIX)) return null;
  const cached = decodedMentions.get(href);
  if (cached !== undefined) return cached;
  let decoded: EncodedMention | null;
  try {
    decoded = JSON.parse(decodeURIComponent(href.slice(MENTION_PREFIX.length))) as EncodedMention;
  } catch {
    decoded = null;
  }
  if (decodedMentions.size > 5000) decodedMentions.clear();
  decodedMentions.set(href, decoded);
  return decoded;
}

function plainTextOf(node: MdastNode): string {
  if (typeof node.value === 'string') return node.value;
  if (node.children) return node.children.map(plainTextOf).join('');
  return '';
}

function transformTextToNodes(
  text: string,
  context: ProsePositionContext,
  recentSnapshots: PositionSnapshot[],
  allSnapshots: readonly PositionSnapshot[],
  surrounding: { before: string; after: string },
  isCode = false,
): MdastNode[] | null {
  const mentions = parseProseMentions(text, context, recentSnapshots, allSnapshots, surrounding);
  if (mentions.length === 0) return null;

  const nodes: MdastNode[] = [];
  let cursor = 0;

  for (const mention of mentions) {
    if (mention.start > cursor) {
      nodes.push({
        type: isCode ? 'inlineCode' : 'text',
        value: text.slice(cursor, mention.start),
      });
    }
    const href = encodeMentionHref({
      kind: mention.kind,
      moves: mention.moves,
      arrows: mention.arrows,
      ...(mention.highlights?.length ? { highlights: mention.highlights } : {}),
      clickable: mention.clickable,
      ...(mention.explore ? { explore: mention.explore } : {}),
      label: mention.label,
      ...(isCode ? { isCode: true } : {}),
    });
    nodes.push({
      type: 'link',
      url: href,
      children: [{ type: 'text', value: mention.raw }],
    });
    cursor = mention.end;
  }

  if (cursor < text.length) {
    nodes.push({ type: isCode ? 'inlineCode' : 'text', value: text.slice(cursor) });
  }
  return nodes;
}

function remarkChessMentions(context: ProsePositionContext) {
  const allSnapshots = buildPositionSnapshots(context);
  return () => (tree: MdastNode) => {
    const visit = (
      node: MdastNode,
      recentSnapshots: PositionSnapshot[],
      outerBefore: string,
      outerAfter: string,
    ) => {
      if (!node.children) return;
      if (node.type === 'link' || node.type === 'code') return;

      const isBlock = BLOCK_TYPES.has(node.type);
      const scopedRecent = isBlock ? [...recentSnapshots] : recentSnapshots;
      const childTexts = node.children.map(plainTextOf);

      const next: MdastNode[] = [];
      for (let i = 0; i < node.children.length; i++) {
        const child = node.children[i]!;
        const before = isBlock
          ? childTexts.slice(0, i).join('').slice(-80)
          : `${outerBefore}${childTexts.slice(0, i).join('')}`.slice(-80);
        const after = isBlock
          ? childTexts
              .slice(i + 1)
              .join('')
              .slice(0, 60)
          : `${childTexts.slice(i + 1).join('')}${outerAfter}`.slice(0, 60);

        if (child.type === 'text' && typeof child.value === 'string') {
          const replaced = transformTextToNodes(
            child.value,
            context,
            scopedRecent,
            allSnapshots,
            { before, after },
            false,
          );
          if (replaced) next.push(...replaced);
          else next.push(child);
        } else if (child.type === 'inlineCode' && typeof child.value === 'string') {
          const replaced = transformTextToNodes(
            child.value,
            context,
            scopedRecent,
            allSnapshots,
            { before, after },
            true,
          );
          if (replaced) next.push(...replaced);
          else next.push(child);
        } else {
          visit(child, scopedRecent, before, after);
          next.push(child);
        }
      }
      node.children = next;
    };
    visit(tree, [], '', '');
  };
}

/**
 * Stable module-level anchor component so react-markdown never unmounts/remounts mention
 * buttons when hover state changes in the parent workspace.
 */
function MentionAnchor({ href, children }: { href?: string; children?: ReactNode }) {
  const ctx = useContext(MentionContext);
  const mention = decodeMentionHref(href);
  if (!mention || !ctx) {
    return (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  }

  const isPinned = ctx.activePreviewId === href;
  const isMoveOffBoard = !ctx.isOnBoard && mention.kind !== 'square';
  const sideClass =
    mention.kind === 'line' || mention.kind === 'square'
      ? ''
      : mention.arrows[0]?.side === 'black'
        ? 'is-black'
        : 'is-white';
  const className = [
    'chess-mention',
    `is-${mention.kind}`,
    sideClass,
    mention.clickable ? 'is-clickable' : '',
    mention.isCode ? 'is-code' : '',
    isMoveOffBoard ? 'is-offboard' : '',
    isPinned ? 'is-pinned' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const preview: MentionPreview = {
    arrows: mention.arrows,
    highlights: mention.highlights ?? [],
  };

  const baseLabel = ctx.basePositionLabel || "this reply's position";
  const title = isMoveOffBoard
    ? mention.clickable
      ? `Click to explore line from ${baseLabel}`
      : `Board is elsewhere — click to jump to ${baseLabel} & preview`
    : mention.clickable
      ? 'Hover to preview arrows · click to explore line'
      : mention.kind === 'square'
        ? 'Hover (or tap) to highlight square on the board'
        : mention.kind === 'plan'
          ? 'Hover (or tap) to preview multi-move plan'
          : 'Hover (or tap) to preview move arrow';

  const handleEnter = () => {
    if (isMoveOffBoard) ctx.onHoverOffBoard?.(true);
    else ctx.onHoverMention(preview);
  };

  const handleLeave = () => {
    if (isMoveOffBoard) ctx.onHoverOffBoard?.(false);
    else ctx.onHoverMention(null);
  };

  return (
    <button
      type="button"
      className={className}
      title={title}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      onFocus={handleEnter}
      onBlur={handleLeave}
      onClick={() => {
        if (mention.clickable && mention.explore) {
          ctx.onHoverOffBoard?.(false);
          ctx.onHoverMention(null);
          ctx.onExploreLine(mention.label, mention.explore);
        } else if (isMoveOffBoard && href && ctx.onJumpAndPreview) {
          ctx.onHoverOffBoard?.(false);
          ctx.onJumpAndPreview(href, preview);
        } else if (href) {
          ctx.onTogglePinMention(href, preview);
        }
      }}
    >
      {children}
    </button>
  );
}

const PLAIN_PLUGINS = [remarkGfm];

const MARKDOWN_COMPONENTS: Components = {
  a: MentionAnchor,
};

/**
 * Renders Markdown notes with interactive hoverable chess mentions:
 *  - Single move: hover to show arrow (tap on touch devices to toggle)
 *  - Same-side multi-move plan: hover to show all arrows in that player's color
 *  - Two-player alternating line: hover to show all arrows colored per player, click to explore
 *  - Square mention: hover to highlight the square on the board
 */
export const NotesMarkdown = memo(function NotesMarkdown({
  markdown,
  context,
  activePreviewId,
  isOnBoard = true,
  basePositionLabel,
  onHoverMention,
  onHoverOffBoard,
  onTogglePinMention,
  onJumpAndPreview,
  onExploreLine,
  deferInitialParse = false,
}: {
  markdown: string;
  context: ProsePositionContext;
  activePreviewId: string | null;
  isOnBoard?: boolean;
  basePositionLabel?: string;
  onHoverMention: (preview: MentionPreview | null) => void;
  onHoverOffBoard?: (hovering: boolean) => void;
  onTogglePinMention: (id: string, preview: MentionPreview) => void;
  onJumpAndPreview?: (id: string, preview: MentionPreview) => void;
  onExploreLine: (label: string, target: ProseExploreTarget) => void;
  /**
   * Paint plain Markdown first and resolve mentions in a follow-up render. For notes that mount
   * in a batch (opening a session with dozens of replies); a single new reply parses straight
   * away, so it doesn't flash from plain text to mention buttons.
   */
  deferInitialParse?: boolean;
}) {
  // Resolving chess mentions is the costly step, so context changes resolve in a deferred
  // (interruptible) render: when a new mainline or new sidebar lines change every reply's
  // context at once, React can yield to input between replies.
  const deferredContext = useDeferredValue<ProsePositionContext | null>(
    context,
    deferInitialParse ? null : context,
  );
  const plugins = useMemo(
    () => (deferredContext ? [remarkGfm, remarkChessMentions(deferredContext)] : PLAIN_PLUGINS),
    [deferredContext],
  );
  const ctxValue = useMemo<MentionContextValue>(
    () => ({
      activePreviewId,
      isOnBoard,
      basePositionLabel,
      onHoverMention,
      onHoverOffBoard,
      onTogglePinMention,
      onJumpAndPreview,
      onExploreLine,
    }),
    [
      activePreviewId,
      isOnBoard,
      basePositionLabel,
      onHoverMention,
      onHoverOffBoard,
      onTogglePinMention,
      onJumpAndPreview,
      onExploreLine,
    ],
  );

  // Parsing Markdown and resolving chess mentions is the expensive part, and it depends only on
  // the text and its position context. Keeping the same element lets React skip the whole tree
  // when hover/pin/on-board state changes; `MentionAnchor`s still update through context.
  const rendered = useMemo(
    () => (
      <Markdown remarkPlugins={plugins} components={MARKDOWN_COMPONENTS}>
        {markdown}
      </Markdown>
    ),
    [markdown, plugins],
  );

  return <MentionContext.Provider value={ctxValue}>{rendered}</MentionContext.Provider>;
});
