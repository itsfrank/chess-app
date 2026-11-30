import {
  createContext,
  memo,
  useCallback,
  useContext,
  useDeferredValue,
  useMemo,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { Chess } from 'chess.js';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { STANDARD_START_FEN } from '../../shared/session';
import {
  buildPositionSnapshots,
  connectingMoves,
  hasPieceMoveToken,
  parseProseMentions,
  previewSetupArrows,
  recordKnownArrows,
  MAX_SETUP_PLIES,
  type KnownReplyArrows,
  type PositionSnapshot,
  type PreviewArrow,
  type PreviewHighlight,
  type ProseExploreTarget,
  type ProseMention,
  type ProsePositionContext,
} from '../proseMoves';
import { Icon } from './Icon';

const MENTION_PREFIX = '#chess-mention-';
const DIRECTIVE_PREFIX = '#chess-pos-';
const ANCHOR_PREFIX = '#chess-anchor-';

export type MentionPreview = {
  arrows: PreviewArrow[];
  highlights: PreviewHighlight[];
  /** Optional origin FEN when previewing a move/line from another board position. */
  fen?: string;
  /** Compact display label shown in the board status bar during off-board hover preview. */
  label?: string;
};

export type SectionAnchorTarget = {
  fen: string;
  label: string;
  startFen?: string;
  moves?: string[];
};

type EncodedAnchor = {
  id: string;
  fen: string;
  label: string;
  startFen?: string;
  moves?: string[];
};

type EncodedMention = {
  kind: ProseMention['kind'];
  moves: string[];
  arrows: PreviewArrow[];
  highlights?: PreviewHighlight[];
  fen?: string;
  /**
   * Lead-in arrows from the section anchor to `fen` (e.g. `4. b3` before `4...bxc4 5. bxc4`), drawn
   * first when the board is parked at the anchor rather than at `fen` itself.
   */
  setupArrows?: PreviewArrow[];
  clickable: boolean;
  explore?: ProseExploreTarget;
  label: string;
  isCode?: boolean;
  /** Section anchor metadata when this mention lives inside a `<!-- pos: ... -->` / `<!-- fen: ... -->` scope. */
  anchorId?: string;
  anchorFen?: string;
  anchorLabel?: string;
  anchorStartFen?: string;
  anchorMoves?: string[];
};

type MdastNode = {
  type: string;
  value?: string;
  url?: string;
  depth?: number;
  data?: { hName?: string; hProperties?: Record<string, unknown> };
  children?: MdastNode[];
};

type MentionContextValue = {
  activePreviewId: string | null;
  nudgedAnchorId: string | null;
  isOnBoard: boolean;
  shownFen?: string;
  baseFen?: string;
  basePositionLabel?: string;
  onHoverMention: (preview: MentionPreview | null) => void;
  onHoverInactiveAnchor: (anchorId: string | null) => void;
  onTogglePinMention: (id: string, preview: MentionPreview) => void;
  onJumpAndPreview?: (id: string, preview: MentionPreview, target?: SectionAnchorTarget) => void;
  onJumpToAnchor?: (anchor: SectionAnchorTarget) => void;
  onExploreLine: (label: string, target: ProseExploreTarget) => void;
};

const MentionContext = createContext<MentionContextValue | null>(null);

const BLOCK_TYPES = new Set(['paragraph', 'listItem', 'heading', 'blockquote', 'tableCell']);

function encodeMentionHref(payload: EncodedMention): string {
  return `${MENTION_PREFIX}${encodeURIComponent(JSON.stringify(payload))}`;
}

function encodeAnchorHref(payload: EncodedAnchor): string {
  return `${ANCHOR_PREFIX}${encodeURIComponent(JSON.stringify(payload))}`;
}

const decodedMentions = new Map<string, EncodedMention | null>();
const decodedAnchors = new Map<string, EncodedAnchor | null>();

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

function decodeAnchorHref(href: string | undefined): EncodedAnchor | null {
  if (!href || !href.startsWith(ANCHOR_PREFIX)) return null;
  const cached = decodedAnchors.get(href);
  if (cached !== undefined) return cached;
  let decoded: EncodedAnchor | null;
  try {
    decoded = JSON.parse(decodeURIComponent(href.slice(ANCHOR_PREFIX.length))) as EncodedAnchor;
  } catch {
    decoded = null;
  }
  if (decodedAnchors.size > 2000) decodedAnchors.clear();
  decodedAnchors.set(href, decoded);
  return decoded;
}

function plainTextOf(node: MdastNode): string {
  if (typeof node.value === 'string') return node.value;
  if (node.children) return node.children.map(plainTextOf).join('');
  return '';
}

const MOVE_NUM_ONLY = /^\d+(?:\.{1,3}|…)$/;
const MOVE_TOKEN =
  /^(?:\d+(?:\.{1,3}|…)\s*)?(?:(?:\.{2,3}|…)\s*)?(?:[O0]-[O0](?:-[O0])?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][1-8](?:=[QRBN])?)[+#]?[!?]{0,2}$/;

/**
 * True when an inline code span consists solely of 2+ chess move tokens (one atomic variation like
 * `5. f3 axb5 6. e4`). If such a span only partially resolves against the anchored position,
 * splitting it into isolated sub-moves creates bogus arrows on an unrelated opening.
 */
function isPureMoveSequenceCode(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const parts = trimmed.split(/\s+/);
  let moveCount = 0;
  for (const part of parts) {
    if (MOVE_NUM_ONLY.test(part)) continue;
    if (!MOVE_TOKEN.test(part)) return false;
    moveCount += 1;
  }
  return moveCount >= 2;
}

type ActiveSectionMeta = {
  id: string;
  fen: string;
  label: string;
  startFen?: string;
  moves?: string[];
  /**
   * Moves from `fen` (the section's anchor) to the current parse context's `baseFen` when a silent
   * inline hint moved the parser a few plies past the anchor while keeping the section's pill.
   */
  leadIn?: string[];
};

function transformTextToNodes(
  text: string,
  context: ProsePositionContext,
  recentSnapshots: PositionSnapshot[],
  allSnapshots: readonly PositionSnapshot[],
  surrounding: { before: string; after: string },
  isCode = false,
  knownArrows?: KnownReplyArrows,
  sectionMeta?: ActiveSectionMeta,
): MdastNode[] | null {
  const mentions = parseProseMentions(
    text,
    context,
    recentSnapshots,
    allSnapshots,
    surrounding,
    knownArrows,
  );
  if (mentions.length === 0) return null;
  if (isCode && isPureMoveSequenceCode(text)) {
    const trimmed = text.trim();
    if (mentions.length !== 1 || mentions[0]!.raw.trim() !== trimmed) {
      return null;
    }
  }
  if (knownArrows) recordKnownArrows(knownArrows, mentions);
  // Position the board must be parked at for this text's mentions to count as "on board".
  const sectionFen = sectionMeta?.fen ?? context.rootBaseFen ?? context.baseFen;

  const nodes: MdastNode[] = [];
  let cursor = 0;

  for (const mention of mentions) {
    if (mention.start > cursor) {
      const slice = text.slice(cursor, mention.start);
      nodes.push({
        type: isCode && slice.trim().length > 0 ? 'inlineCode' : 'text',
        value: slice,
      });
    }
    const setupArrows =
      mention.kind !== 'square' && mention.fen && sectionFen
        ? previewSetupArrows(
            sectionFen,
            [...(sectionMeta?.leadIn ?? []), ...(mention.prefixMoves ?? [])],
            mention.fen,
          )
        : null;
    const href = encodeMentionHref({
      kind: mention.kind,
      moves: mention.moves,
      arrows: mention.arrows,
      ...(mention.highlights?.length ? { highlights: mention.highlights } : {}),
      ...(mention.fen ? { fen: mention.fen } : {}),
      ...(setupArrows ? { setupArrows } : {}),
      clickable: mention.clickable,
      ...(mention.explore ? { explore: mention.explore } : {}),
      label: mention.label,
      ...(isCode ? { isCode: true } : {}),
      ...(sectionMeta
        ? {
            anchorId: sectionMeta.id,
            anchorFen: sectionMeta.fen,
            anchorLabel: sectionMeta.label,
            ...(sectionMeta.startFen && sectionMeta.moves?.length
              ? { anchorStartFen: sectionMeta.startFen, anchorMoves: sectionMeta.moves }
              : {}),
          }
        : {}),
    });
    nodes.push({
      type: 'link',
      url: href,
      children: [{ type: 'text', value: mention.raw }],
    });
    cursor = mention.end;
  }

  if (cursor < text.length) {
    const tail = text.slice(cursor);
    nodes.push({
      type: isCode && tail.trim().length > 0 ? 'inlineCode' : 'text',
      value: tail,
    });
  }
  return nodes;
}

type PositionDirective = {
  kind: 'pos' | 'fen';
  raw: string;
};

const DIRECTIVE_RE = /^<!--\s*(pos|fen)\s*:\s*([^\r\n]+?)\s*-->/i;
const UCI_TOKEN_RE = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/;

function encodeDirectiveHref(directive: PositionDirective): string {
  const encoded = encodeURIComponent(JSON.stringify(directive)).replace(
    /[()]/g,
    c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${DIRECTIVE_PREFIX}${encoded}`;
}

function decodeDirectiveHref(href: string | undefined): PositionDirective | null {
  if (!href || !href.startsWith(DIRECTIVE_PREFIX)) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(href.slice(DIRECTIVE_PREFIX.length))) as {
      kind?: string;
      raw?: string;
    };
    if ((parsed.kind === 'pos' || parsed.kind === 'fen') && typeof parsed.raw === 'string') {
      return { kind: parsed.kind, raw: parsed.raw };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Rewrites `<!-- pos: ... -->` and `<!-- fen: ... -->` position directives into zero-text link
 * placeholders before CommonMark parsing so directives work both on their own line and inline at
 * the start of list items without triggering CommonMark raw HTML block swallowing.
 * Leaves fenced code blocks and inline code spans untouched.
 */
export function preprocessPositionDirectives(markdown: string): string {
  if (!markdown.includes('<!--')) return markdown;

  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx]!;
    if (fenceChar) {
      out.push(line);
      const closeMatch = line.match(/^[ ]{0,3}(`{3,}|~{3,})[ ]*$/);
      if (closeMatch && closeMatch[1]![0] === fenceChar && closeMatch[1]!.length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }

    const openMatch = line.match(/^[ ]{0,3}(`{3,}|~{3,})/);
    if (openMatch) {
      const marker = openMatch[1]!;
      // CommonMark info strings on backtick fences cannot contain backticks.
      if (marker[0] === '~' || !line.slice(openMatch[0].length).includes('`')) {
        fenceChar = marker[0] as '`' | '~';
        fenceLen = marker.length;
        out.push(line);
        continue;
      }
    }

    if (!line.includes('<!--')) {
      out.push(line);
      continue;
    }

    const isFlushLeftStandaloneDirective =
      !line.startsWith(' ') &&
      !line.startsWith('\t') &&
      /^(?:<!--\s*(?:pos|fen)\s*:\s*[^\r\n]+?\s*-->\s*)+$/i.test(line);

    let rebuilt = '';
    let i = 0;
    let inlineTickLen = 0;
    while (i < line.length) {
      if (line[i] === '`') {
        let j = i;
        while (j < line.length && line[j] === '`') j++;
        const runLen = j - i;
        if (inlineTickLen === 0) inlineTickLen = runLen;
        else if (inlineTickLen === runLen) inlineTickLen = 0;
        rebuilt += line.slice(i, j);
        i = j;
        continue;
      }

      if (inlineTickLen === 0 && line[i] === '<' && line.startsWith('<!--', i)) {
        const match = DIRECTIVE_RE.exec(line.slice(i));
        if (match) {
          const kind = match[1]!.toLowerCase() as 'pos' | 'fen';
          const raw = match[2]!.trim();
          rebuilt += `[](${encodeDirectiveHref({ kind, raw })})`;
          i += match[0].length;
          continue;
        }
      }

      rebuilt += line[i]!;
      i += 1;
    }

    if (isFlushLeftStandaloneDirective) {
      if (out.length > 0 && out[out.length - 1]!.trim() !== '') {
        out.push('');
      }
      out.push(rebuilt);
      if (lineIdx + 1 < lines.length && lines[lineIdx + 1]!.trim() !== '') {
        out.push('');
      }
    } else {
      out.push(rebuilt);
    }
  }

  return out.join('\n');
}

function parseMoveTokens(raw: string): { tokens: string[]; startsAfterMoveOne: boolean } {
  const cleaned = raw
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/…/g, '...')
    .trim();
  const leadNum = cleaned.match(/^(\d+)\s*(?:\.+|\))/);
  const startsAfterMoveOne =
    (leadNum !== null && Number.parseInt(leadNum[1]!, 10) > 1) || cleaned.startsWith('...');

  const tokens: string[] = [];
  for (const part of cleaned.split(/\s+/)) {
    if (!part) continue;
    // Strip move numbers like "1.", "1)", "3...", "12." attached to or separate from the move.
    const stripped = part
      .replace(/^\d+(?:\.+|\))/, '')
      .replace(/^\.{2,3}/, '')
      .replace(/[!?]+$/, '')
      .replace(/^0-0-0([+#]?)$/, 'O-O-O$1')
      .replace(/^0-0([+#]?)$/, 'O-O$1');
    if (!stripped || /^\d+$/.test(stripped) || /^(?:1-0|0-1|1\/2-1\/2|\*)$/.test(stripped)) {
      continue;
    }
    tokens.push(stripped);
  }
  return { tokens, startsAfterMoveOne };
}

function tryReplayMoves(
  startFen: string,
  baseMoves: readonly string[],
  tokens: readonly string[],
): { fen: string; moves: string[] } | null {
  let chess: Chess;
  try {
    chess = new Chess(startFen);
    for (const m of baseMoves) chess.move(m);
  } catch {
    return null;
  }
  const canonical = [...baseMoves];
  for (const token of tokens) {
    let played = null;
    try {
      played = chess.move(token);
    } catch {
      const uci = UCI_TOKEN_RE.exec(token);
      if (uci) {
        try {
          played = chess.move({
            from: uci[1]!,
            to: uci[2]!,
            ...(uci[3] ? { promotion: uci[3] } : {}),
          });
        } catch {
          played = null;
        }
      }
    }
    if (!played) return null;
    canonical.push(played.san);
  }
  return { fen: chess.fen(), moves: canonical };
}

function formatLastMoveLabel(startFen: string, moveIndex: number, san: string): string {
  const parts = startFen.split(' ');
  const startTurn = parts[1] === 'b' ? 1 : 0;
  const startMoveNum = Number.parseInt(parts[5] ?? '1', 10) || 1;
  const absPly = startTurn + moveIndex;
  const moveNum = startMoveNum + Math.floor(absPly / 2);
  return absPly % 2 === 1 ? `${moveNum}...${san}` : `${moveNum}. ${san}`;
}

function formatFenLabel(fen: string): string {
  const parts = fen.split(' ');
  const turn = parts[1] === 'b' ? 'Black' : 'White';
  const moveNum = Number.parseInt(parts[5] ?? '1', 10) || 1;
  return `Move ${moveNum} · ${turn}`;
}

type MentionScope = {
  context: ProsePositionContext;
  snapshots: PositionSnapshot[];
  recent: PositionSnapshot[];
  knownArrows: KnownReplyArrows;
  section?: ActiveSectionMeta;
};

function resolveDirectiveContext(
  directive: PositionDirective,
  currentScope: MentionScope,
  rootContext: ProsePositionContext,
  rootSnapshots: PositionSnapshot[],
  rootKnownArrows: KnownReplyArrows,
  rootLabel?: string,
): {
  context: ProsePositionContext;
  snapshots: PositionSnapshot[];
  knownArrows: KnownReplyArrows;
  label: string;
  isReset: boolean;
} | null {
  const trimmed = directive.raw.trim();
  if (!trimmed) return null;
  const pipeIdx = trimmed.indexOf('|');
  const raw = (pipeIdx >= 0 ? trimmed.slice(0, pipeIdx) : trimmed).trim();
  const customLabel =
    pipeIdx >= 0
      ? trimmed
          .slice(pipeIdx + 1)
          .trim()
          .slice(0, 48)
      : '';
  if (!raw) return null;
  const rootBaseFen = rootContext.rootBaseFen ?? rootContext.baseFen;

  if (directive.kind === 'fen') {
    let chess: Chess;
    try {
      chess = new Chess(raw);
    } catch {
      return null;
    }
    const fen = chess.fen();
    const nextContext: ProsePositionContext = {
      baseFen: fen,
      basePly: 0,
      rootBaseFen,
      lines: rootContext.lines,
    };
    return {
      context: nextContext,
      snapshots: buildPositionSnapshots(nextContext),
      knownArrows: new Map(),
      label: customLabel || formatFenLabel(fen),
      isReset: false,
    };
  }

  if (/^reset$/i.test(raw)) {
    return {
      context: rootContext,
      snapshots: rootSnapshots,
      knownArrows: rootKnownArrows,
      label: customLabel || rootLabel || 'Reply position',
      isReset: true,
    };
  }

  if (/^(?:start|startpos)$/i.test(raw)) {
    const nextContext: ProsePositionContext = {
      baseFen: STANDARD_START_FEN,
      basePly: 0,
      rootBaseFen,
      startFen: STANDARD_START_FEN,
      moves: [],
      lines: rootContext.lines,
    };
    return {
      context: nextContext,
      snapshots: buildPositionSnapshots(nextContext),
      knownArrows: new Map(),
      label: customLabel || 'Start',
      isReset: false,
    };
  }

  const { tokens, startsAfterMoveOne } = parseMoveTokens(raw);
  if (tokens.length === 0) return null;

  const tryFromScope = (): {
    startFen: string;
    moves: string[];
    fen: string;
    basePly: number;
  } | null => {
    const cur = currentScope.context;
    if (cur.startFen && cur.moves) {
      const prefixMoves = cur.moves.slice(0, cur.basePly);
      const checkPrefix = tryReplayMoves(cur.startFen, prefixMoves, []);
      if (checkPrefix && checkPrefix.fen === cur.baseFen) {
        const replayed = tryReplayMoves(cur.startFen, prefixMoves, tokens);
        if (!replayed) return null;
        return {
          startFen: cur.startFen,
          moves: replayed.moves,
          fen: replayed.fen,
          basePly: replayed.moves.length,
        };
      }
    }
    const direct = tryReplayMoves(cur.baseFen, [], tokens);
    if (!direct) return null;
    return {
      startFen: cur.baseFen,
      moves: direct.moves,
      fen: direct.fen,
      basePly: direct.moves.length,
    };
  };

  const tryFromStart = (): {
    startFen: string;
    moves: string[];
    fen: string;
    basePly: number;
  } | null => {
    const replayed = tryReplayMoves(STANDARD_START_FEN, [], tokens);
    if (!replayed) return null;
    return {
      startFen: STANDARD_START_FEN,
      moves: replayed.moves,
      fen: replayed.fen,
      basePly: replayed.moves.length,
    };
  };

  const resolved = startsAfterMoveOne
    ? (tryFromScope() ?? tryFromStart())
    : (tryFromStart() ?? tryFromScope());
  if (!resolved) return null;

  const nextContext: ProsePositionContext = {
    baseFen: resolved.fen,
    basePly: resolved.basePly,
    rootBaseFen,
    startFen: resolved.startFen,
    moves: resolved.moves,
    lines: rootContext.lines,
  };
  const lastSan = resolved.moves[resolved.moves.length - 1];
  const defaultLabel = lastSan
    ? formatLastMoveLabel(resolved.startFen, resolved.moves.length - 1, lastSan)
    : formatFenLabel(resolved.fen);
  return {
    context: nextContext,
    snapshots: buildPositionSnapshots(nextContext),
    knownArrows: new Map(),
    label: customLabel || defaultLabel,
    isReset: false,
  };
}

function isWhitespaceOnlyNodes(nodes: readonly MdastNode[]): boolean {
  for (const child of nodes) {
    if (child.type !== 'text') return false;
    if (typeof child.value === 'string' && child.value.trim().length > 0) return false;
  }
  return true;
}

const SCOPE_FORK_TYPES = new Set(['listItem', 'blockquote']);

function remarkStripPositionDirectives() {
  return () => (tree: MdastNode) => {
    const strip = (node: MdastNode): boolean => {
      if (!node.children) return false;
      if (node.type === 'code') return false;
      let strippedHere = false;
      let trimNextSpace = false;
      const next: MdastNode[] = [];
      for (const child of node.children) {
        if (child.type === 'link' && decodeDirectiveHref(child.url)) {
          strippedHere = true;
          trimNextSpace = true;
          continue;
        }
        if (trimNextSpace && child.type === 'text' && typeof child.value === 'string') {
          trimNextSpace = false;
          const shouldTrim = next.length === 0 || /\s$/.test(plainTextOf(next[next.length - 1]!));
          const cleaned = shouldTrim
            ? child.value.replace(/^(?:[ \t]*\r?\n|[ \t]+)/, '')
            : child.value;
          if (cleaned.length > 0) {
            next.push({ ...child, value: cleaned });
          }
          continue;
        }
        trimNextSpace = false;
        const childStripped = strip(child);
        if (
          child.type === 'paragraph' &&
          childStripped &&
          child.children &&
          isWhitespaceOnlyNodes(child.children)
        ) {
          continue;
        }
        next.push(child);
      }
      node.children = next;
      return strippedHere;
    };
    strip(tree);
  };
}

type RetryEntry = {
  parent: MdastNode;
  node: MdastNode;
  isCode: boolean;
  before: string;
  after: string;
  context: ProsePositionContext;
  snapshots: PositionSnapshot[];
  knownArrows: KnownReplyArrows;
  section?: ActiveSectionMeta;
};

export function remarkChessMentions(rootContext: ProsePositionContext, rootLabel?: string) {
  const rootSnapshots = buildPositionSnapshots(rootContext);
  const rootSection: ActiveSectionMeta = {
    id: 'root',
    fen: rootContext.baseFen,
    label: rootLabel ?? '',
  };

  const newSectionMeta = (
    id: string,
    resolved: { context: ProsePositionContext; label: string },
  ): ActiveSectionMeta => ({
    id,
    fen: resolved.context.baseFen,
    label: resolved.label,
    ...(resolved.context.startFen && resolved.context.moves?.length
      ? { startFen: resolved.context.startFen, moves: [...resolved.context.moves] }
      : {}),
  });

  /**
   * Keeps the enclosing section (or the reply root) as the visual anchor for a silent inline hint
   * that lands at most `MAX_SETUP_PLIES` past it, recording the connecting moves as `leadIn`.
   */
  const inheritSection = (
    parent: ActiveSectionMeta | undefined,
    resolved: { context: ProsePositionContext },
  ): ActiveSectionMeta | null => {
    const base = parent ?? rootSection;
    const target = resolved.context;
    const path =
      target.startFen && target.moves ? { start: target.startFen, moves: target.moves } : null;
    if (!path) return null;
    const lead = connectingMoves(base.fen, path.start, path.moves);
    if (!lead || lead.length > MAX_SETUP_PLIES) return null;
    return { ...base, leadIn: lead };
  };

  return () => (tree: MdastNode) => {
    const rootKnownArrows: KnownReplyArrows = new Map();
    const retryEntries: RetryEntry[] = [];
    let anchorSeq = 0;

    /** Directive-only paragraph at the reply's top level: starts (or ends, for reset) a band. */
    const isSectionDirective = (node: MdastNode | undefined): boolean =>
      node?.type === 'paragraph' &&
      !!node.children?.length &&
      node.children.some(c => c.type === 'link' && decodeDirectiveHref(c.url) !== null) &&
      node.children.every(
        c =>
          (c.type === 'link' && decodeDirectiveHref(c.url) !== null) ||
          (c.type === 'text' && typeof c.value === 'string' && c.value.trim().length === 0),
      );

    const anchorTag = (meta: ActiveSectionMeta): MdastNode => ({
      type: 'link',
      url: encodeAnchorHref({
        id: meta.id,
        fen: meta.fen,
        label: meta.label,
        ...(meta.startFen && meta.moves?.length
          ? { startFen: meta.startFen, moves: meta.moves }
          : {}),
      }),
      children: [],
    });

    /**
     * Every directive reached here is an inline hint (top-level section directives are handled by
     * `visitRoot`). `owner` is the nearest enclosing list item: a hint's scope stays inside it, and
     * a hint that is not a short continuation of the enclosing anchor tints it as a per-bullet band.
     */
    const visit = (
      node: MdastNode,
      scope: MentionScope,
      outerBefore: string,
      outerAfter: string,
      owner?: MdastNode,
    ): boolean => {
      if (!node.children) return false;
      if (node.type === 'link' || node.type === 'code') return false;

      const isBlock = BLOCK_TYPES.has(node.type);
      const childOwner = node.type === 'listItem' ? node : owner;
      // Outside list items, a block holding an inline hint keeps the hint to itself.
      const holdsHint =
        !owner &&
        isBlock &&
        node.children.some(c => c.type === 'link' && decodeDirectiveHref(c.url) !== null);
      const activeScope: MentionScope =
        SCOPE_FORK_TYPES.has(node.type) || holdsHint
          ? {
              context: scope.context,
              snapshots: scope.snapshots,
              recent: [...scope.recent],
              knownArrows: scope.knownArrows,
              section: scope.section,
            }
          : isBlock
            ? {
                get context() {
                  return scope.context;
                },
                set context(v) {
                  scope.context = v;
                },
                get snapshots() {
                  return scope.snapshots;
                },
                set snapshots(v) {
                  scope.snapshots = v;
                },
                get knownArrows() {
                  return scope.knownArrows;
                },
                set knownArrows(v) {
                  scope.knownArrows = v;
                },
                get section() {
                  return scope.section;
                },
                set section(v) {
                  scope.section = v;
                },
                recent: [...scope.recent],
              }
            : scope;

      const childTexts = node.children.map(plainTextOf);
      let strippedDirective = false;
      let trimNextSpace = false;

      const next: MdastNode[] = [];
      for (let i = 0; i < node.children.length; i++) {
        const child = node.children[i]!;

        if (child.type === 'link') {
          const directive = decodeDirectiveHref(child.url);
          if (directive) {
            const resolved = resolveDirectiveContext(
              directive,
              activeScope,
              rootContext,
              rootSnapshots,
              rootKnownArrows,
              rootLabel,
            );
            if (resolved) {
              let sectionMeta: ActiveSectionMeta | undefined;
              if (!resolved.isReset) {
                const inherited = inheritSection(activeScope.section, resolved);
                if (inherited) {
                  sectionMeta = inherited;
                } else {
                  // Divergent hint: its owner (bullet, else this block) becomes a tinted band.
                  sectionMeta = newSectionMeta(`hint-${++anchorSeq}`, resolved);
                  const target = owner ?? node;
                  target.data = {
                    ...target.data,
                    hProperties: { ...target.data?.hProperties, className: 'anchor-band-item' },
                  };
                  next.push(anchorTag(sectionMeta));
                }
              }
              activeScope.context = resolved.context;
              activeScope.snapshots = resolved.snapshots;
              activeScope.knownArrows = resolved.knownArrows;
              activeScope.section = sectionMeta;
              activeScope.recent.length = 0;
              // A block that writes through to its parent's scope also clears the parent's buffer.
              if (activeScope !== scope && !SCOPE_FORK_TYPES.has(node.type) && !holdsHint) {
                scope.recent.length = 0;
              }
            }
            strippedDirective = true;
            trimNextSpace = true;
            continue;
          }
        }

        const before = isBlock
          ? childTexts.slice(0, i).join('').slice(-80)
          : `${outerBefore}${childTexts.slice(0, i).join('')}`.slice(-80);
        const after = isBlock
          ? childTexts
              .slice(i + 1)
              .join('')
              .slice(0, 60)
          : `${childTexts.slice(i + 1).join('')}${outerAfter}`.slice(0, 60);

        if (
          (child.type === 'text' || child.type === 'inlineCode') &&
          typeof child.value === 'string'
        ) {
          let textValue = child.value;
          if (trimNextSpace && child.type === 'text') {
            trimNextSpace = false;
            const prevText = next.length > 0 ? plainTextOf(next[next.length - 1]!) : '';
            const shouldTrim = prevText.length === 0 || /\s$/.test(prevText);
            if (shouldTrim) {
              textValue = textValue.replace(/^(?:[ \t]*\r?\n|[ \t]+)/, '');
              if (textValue.length === 0) continue;
            }
          } else {
            trimNextSpace = false;
          }

          const isCode = child.type === 'inlineCode';
          const currentContext = activeScope.context;
          const currentSnapshots = activeScope.snapshots;
          const currentKnownArrows = activeScope.knownArrows;
          const currentSection = activeScope.section;
          const replaced = transformTextToNodes(
            textValue,
            currentContext,
            activeScope.recent,
            currentSnapshots,
            { before, after },
            isCode,
            currentKnownArrows,
            currentSection,
          );
          if (replaced) {
            for (const part of replaced) {
              next.push(part);
              if (
                (part.type === 'text' || part.type === 'inlineCode') &&
                typeof part.value === 'string' &&
                hasPieceMoveToken(part.value)
              ) {
                retryEntries.push({
                  parent: node,
                  node: part,
                  isCode,
                  before,
                  after,
                  context: currentContext,
                  snapshots: currentSnapshots,
                  knownArrows: currentKnownArrows,
                  section: currentSection,
                });
              }
            }
          } else {
            const kept = textValue === child.value ? child : { ...child, value: textValue };
            next.push(kept);
            if (hasPieceMoveToken(textValue)) {
              retryEntries.push({
                parent: node,
                node: kept,
                isCode,
                before,
                after,
                context: currentContext,
                snapshots: currentSnapshots,
                knownArrows: currentKnownArrows,
                section: currentSection,
              });
            }
          }
        } else {
          trimNextSpace = false;
          const childStripped = visit(child, activeScope, before, after, childOwner);
          if (
            child.type === 'paragraph' &&
            childStripped &&
            child.children &&
            isWhitespaceOnlyNodes(child.children)
          ) {
            continue;
          }
          next.push(child);
        }
      }
      node.children = next;
      return strippedDirective;
    };

    const rootScope: MentionScope = {
      context: rootContext,
      snapshots: rootSnapshots,
      recent: [],
      knownArrows: rootKnownArrows,
    };

    /** Resolves a section directive paragraph against the current scope and installs the result. */
    const applySectionDirective = (
      paragraph: MdastNode,
    ): { meta?: ActiveSectionMeta; isReset: boolean } | null => {
      let last: { meta?: ActiveSectionMeta; isReset: boolean } | null = null;
      for (const c of paragraph.children ?? []) {
        const directive = c.type === 'link' ? decodeDirectiveHref(c.url) : null;
        if (!directive) continue;
        const resolved = resolveDirectiveContext(
          directive,
          rootScope,
          rootContext,
          rootSnapshots,
          rootKnownArrows,
          rootLabel,
        );
        if (!resolved) continue;
        const meta = resolved.isReset ? undefined : newSectionMeta(`sec-${++anchorSeq}`, resolved);
        rootScope.context = resolved.context;
        rootScope.snapshots = resolved.snapshots;
        rootScope.knownArrows = resolved.knownArrows;
        rootScope.section = meta;
        rootScope.recent.length = 0;
        last = { meta, isReset: resolved.isReset };
      }
      return last;
    };

    const isResetDirective = (paragraph: MdastNode): boolean => {
      const links = (paragraph.children ?? []).filter(c => c.type === 'link');
      const last = links[links.length - 1];
      const directive = last ? decodeDirectiveHref(last.url) : null;
      return !!directive && /^reset\b/i.test(directive.raw.trim());
    };

    /**
     * Top level: each section directive opens a band (a tinted container with a corner position
     * tag) that runs until the next section directive, the next heading of the same or higher rank
     * (any heading if the band has none), an own-line reset, or the end of the reply. A heading
     * right after (or, failing that, right before) a directive is paired with it: the directive is
     * applied first, so the heading's own moves resolve against the section, and the heading becomes
     * the band's first line. When a band closes without a replacement, the reply scope is restored.
     */
    const visitRoot = () => {
      const children = tree.children ?? [];
      const childTexts = children.map(plainTextOf);

      // Each heading has at most one owner; a directive claims the heading after it first.
      const headingOwner = new Map<number, number>();
      children.forEach((child, i) => {
        if (!isSectionDirective(child) || isResetDirective(child)) return;
        if (children[i + 1]?.type === 'heading' && !headingOwner.has(i + 1)) {
          headingOwner.set(i + 1, i);
        } else if (children[i - 1]?.type === 'heading' && !headingOwner.has(i - 1)) {
          headingOwner.set(i - 1, i);
        }
      });

      const out: MdastNode[] = [];
      const consumed = new Set<number>();
      let band: MdastNode | null = null;
      let bandRank: number | null = null;

      const visitInto = (child: MdastNode, i: number) => {
        const before = childTexts.slice(0, i).join('').slice(-80);
        const after = childTexts
          .slice(i + 1)
          .join('')
          .slice(0, 60);
        const stripped = visit(child, rootScope, before, after);
        if (
          child.type === 'paragraph' &&
          stripped &&
          child.children &&
          isWhitespaceOnlyNodes(child.children)
        ) {
          return;
        }
        (band ? band.children! : out).push(child);
      };

      const openBand = (meta: ActiveSectionMeta, heading?: MdastNode) => {
        band = {
          type: 'anchorBand',
          data: { hName: 'div', hProperties: { className: 'anchor-band' } },
          children: [anchorTag(meta)],
        };
        bandRank = heading?.depth ?? null;
        out.push(band);
      };

      const restoreReplyScope = () => {
        rootScope.context = rootContext;
        rootScope.snapshots = rootSnapshots;
        rootScope.knownArrows = rootKnownArrows;
        rootScope.section = undefined;
        rootScope.recent.length = 0;
      };

      for (let i = 0; i < children.length; i++) {
        if (consumed.has(i)) continue;
        const child = children[i]!;

        if (isSectionDirective(child)) {
          const applied = applySectionDirective(child);
          if (!applied) continue; // Invalid directive: ignored, current band continues.
          band = null;
          bandRank = null;
          if (applied.isReset || !applied.meta) continue;
          const pairedAfter = headingOwner.get(i + 1) === i ? children[i + 1] : undefined;
          openBand(applied.meta, pairedAfter);
          if (pairedAfter) {
            consumed.add(i + 1);
            visitInto(pairedAfter, i + 1);
          }
          continue;
        }

        if (child.type === 'heading') {
          const ownerIdx = headingOwner.get(i);
          if (ownerIdx !== undefined && ownerIdx > i) {
            // Heading written before its directive: apply the directive first.
            consumed.add(ownerIdx);
            const applied = applySectionDirective(children[ownerIdx]!);
            if (applied?.meta) {
              openBand(applied.meta, child);
              visitInto(child, i);
              continue;
            }
          }
          if (band && (bandRank === null || (child.depth ?? 6) <= bandRank)) {
            band = null;
            bandRank = null;
            restoreReplyScope();
          }
        }

        visitInto(child, i);
      }
      tree.children = out;
    };
    visitRoot();

    // Second pass (only on nodes that still contain an unresolved explicit piece move): resolves
    // forward references like "blocking Qxa1" once a later line (e.g. "9. Nxd5 Bxa1 10. Qxa1!")
    // established the exact move arrow in the same reply/section.
    if (retryEntries.length > 0) {
      for (const entry of retryEntries) {
        if (entry.knownArrows.size === 0) continue;
        const siblings = entry.parent.children;
        if (!siblings || typeof entry.node.value !== 'string') continue;
        const idx = siblings.indexOf(entry.node);
        if (idx < 0) continue;
        const replaced = transformTextToNodes(
          entry.node.value,
          entry.context,
          [],
          entry.snapshots,
          { before: entry.before, after: entry.after },
          entry.isCode,
          entry.knownArrows,
          entry.section,
        );
        if (replaced) {
          siblings.splice(idx, 1, ...replaced);
        }
      }
    }
  };
}

/** Corner position tag of an anchor band (section or per-bullet). Click jumps the board there. */
function SectionAnchorControl({
  anchor,
  ctx,
}: {
  anchor: EncodedAnchor;
  ctx: MentionContextValue;
}) {
  const isSynced = !!ctx.shownFen && anchor.fen === ctx.shownFen;
  if (isSynced) {
    return (
      <span
        className="band-tag is-synced"
        title={`Board is at ${anchor.label} — hover moves here to preview`}
      >
        <i className="reply-pos-dot" aria-hidden="true" />
        <span>{anchor.label}</span>
      </span>
    );
  }
  const isNudged = ctx.nudgedAnchorId === anchor.id;
  return (
    <button
      type="button"
      className={['band-tag', isNudged ? 'is-nudged' : ''].filter(Boolean).join(' ')}
      title={`Set board to ${anchor.label} to preview moves here`}
      onClick={() =>
        ctx.onJumpToAnchor?.({
          fen: anchor.fen,
          label: anchor.label,
          ...(anchor.startFen && anchor.moves?.length
            ? { startFen: anchor.startFen, moves: anchor.moves }
            : {}),
        })
      }
    >
      <span>{anchor.label}</span>
      <span className="band-tag-jump">
        · jump <Icon name="undo" size={11} />
      </span>
    </button>
  );
}

const setupPreviewCache = new Map<string, PreviewArrow[]>();

/** Lead-in arrows followed by the mention's own arrows, numbered as one continuous sequence. */
function withSetupSteps(setup: PreviewArrow[], arrows: PreviewArrow[]): PreviewArrow[] {
  // Memoized so hover/pin state compares stable arrays across re-renders.
  const key = JSON.stringify([setup, arrows]);
  const cached = setupPreviewCache.get(key);
  if (cached) return cached;
  const combined = [...setup, ...arrows].map((arrow, i) => ({ ...arrow, step: i + 1 }));
  if (setupPreviewCache.size > 500) setupPreviewCache.clear();
  setupPreviewCache.set(key, combined);
  return combined;
}

/**
 * Stable module-level anchor component so react-markdown never unmounts/remounts mention
 * buttons when hover state changes in the parent workspace.
 */
function MentionAnchor({ href, children }: { href?: string; children?: ReactNode }) {
  const ctx = useContext(MentionContext);
  if (href?.startsWith(DIRECTIVE_PREFIX)) return null;
  const sectionAnchor = decodeAnchorHref(href);
  if (sectionAnchor && ctx) {
    return <SectionAnchorControl anchor={sectionAnchor} ctx={ctx} />;
  }
  const mention = decodeMentionHref(href);
  if (!mention || !ctx) {
    return (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  }

  const sectionFen = mention.anchorFen ?? ctx.baseFen;
  const targetFen = mention.fen ?? sectionFen;
  const isSectionActive =
    mention.kind === 'square'
      ? true
      : ctx.shownFen
        ? sectionFen === ctx.shownFen || (mention.fen !== undefined && mention.fen === ctx.shownFen)
        : ctx.isOnBoard;
  const isInactiveMove = !isSectionActive && mention.kind !== 'square';
  const isPinned = isSectionActive && ctx.activePreviewId === href;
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
    isInactiveMove ? 'is-offboard' : '',
    isPinned ? 'is-pinned' : '',
  ]
    .filter(Boolean)
    .join(' ');

  // Board parked at the section anchor (not at the mention's own origin): draw the connecting
  // lead-in moves first so every arrow starts from a piece actually on the board.
  const boardAtSection = ctx.shownFen
    ? sectionFen === ctx.shownFen
    : ctx.isOnBoard && sectionFen === ctx.baseFen;
  const withSetup =
    isSectionActive &&
    boardAtSection &&
    mention.setupArrows?.length &&
    !(ctx.shownFen && mention.fen === ctx.shownFen);
  const previewArrows = withSetup
    ? withSetupSteps(mention.setupArrows!, mention.arrows)
    : mention.arrows;

  const preview: MentionPreview = {
    arrows: previewArrows,
    highlights: mention.highlights ?? [],
    ...(mention.kind !== 'square' ? { fen: targetFen, label: mention.label } : {}),
  };

  const anchorLabel = mention.anchorLabel || ctx.basePositionLabel || "this section's position";
  const title = isInactiveMove
    ? mention.clickable
      ? `Click to jump and explore line`
      : `Click to jump to ${anchorLabel}`
    : mention.clickable
      ? 'Hover to preview · click to explore line'
      : mention.kind === 'square'
        ? 'Hover (or tap) to highlight square on the board'
        : mention.kind === 'plan'
          ? 'Hover (or tap) to preview multi-move plan'
          : 'Hover (or tap) to preview move arrow';

  const handleEnter = () => {
    if (isInactiveMove) {
      ctx.onHoverInactiveAnchor(mention.anchorId ?? 'root');
      return;
    }
    ctx.onHoverMention(preview);
  };

  const handleLeave = () => {
    if (isInactiveMove) {
      ctx.onHoverInactiveAnchor(null);
      return;
    }
    ctx.onHoverMention(null);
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
          ctx.onHoverInactiveAnchor(null);
          ctx.onHoverMention(null);
          ctx.onExploreLine(mention.label, mention.explore);
        } else if (isInactiveMove && href && ctx.onJumpAndPreview) {
          ctx.onHoverInactiveAnchor(null);
          const sectionTarget: SectionAnchorTarget | undefined =
            targetFen && targetFen !== ctx.baseFen
              ? {
                  fen: targetFen,
                  label: mention.anchorLabel || mention.label,
                  ...(mention.anchorFen === targetFen &&
                  mention.anchorStartFen &&
                  mention.anchorMoves?.length
                    ? { startFen: mention.anchorStartFen, moves: mention.anchorMoves }
                    : {}),
                }
              : undefined;
          ctx.onJumpAndPreview(href, preview, sectionTarget);
        } else if (href) {
          ctx.onTogglePinMention(href, preview);
        }
      }}
    >
      {children}
    </button>
  );
}

const PLAIN_PLUGINS = [remarkGfm, remarkStripPositionDirectives()];

const BAND_SELECTOR = '.anchor-band, .anchor-band-item';
const INTERACTIVE_SELECTOR = 'a, button, input, select, textarea, summary, label, [role="button"]';
/** Pointer travel (px) beyond which a click is treated as a drag, e.g. selecting text. */
const CLICK_SLOP_PX = 4;
let bandPointerDown: { x: number; y: number } | null = null;

function rememberBandPointerDown(event: ReactPointerEvent<HTMLElement>) {
  bandPointerDown = event.isPrimary ? { x: event.clientX, y: event.clientY } : null;
}

/** True when (x, y) lies on a rendered character, as opposed to padding, gaps, or line ends. */
function isPointOverText(x: number, y: number): boolean {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  let node: Node | null = null;
  let offset = 0;
  const position = doc.caretPositionFromPoint?.(x, y);
  if (position) {
    node = position.offsetNode;
    offset = position.offset;
  } else {
    const range = doc.caretRangeFromPoint?.(x, y);
    if (range) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  }
  if (!node || node.nodeType !== Node.TEXT_NODE) return false;
  const length = node.textContent?.length ?? 0;
  const range = document.createRange();
  // The caret lands between characters, so test the glyph on either side of it.
  for (const start of [offset - 1, offset]) {
    if (start < 0 || start >= length) continue;
    range.setStart(node, start);
    range.setEnd(node, start + 1);
    for (const rect of range.getClientRects()) {
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return true;
    }
  }
  return false;
}

/**
 * A plain click on a band's empty space acts like its corner tag's jump button. Clicks on text,
 * controls, after a drag, or that leave a selection are left alone so text stays selectable.
 */
function handleBandWhitespaceClick(event: ReactMouseEvent<HTMLElement>) {
  const start = bandPointerDown;
  bandPointerDown = null;
  if (event.button !== 0 || event.defaultPrevented) return;
  if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
  const target = event.target as Element | null;
  if (!target?.closest || target.closest(INTERACTIVE_SELECTOR)) return;
  const band = target.closest(BAND_SELECTOR);
  if (!band || !event.currentTarget.contains(band)) return;
  if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > CLICK_SLOP_PX) {
    return;
  }
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed) return;
  if (isPointOverText(event.clientX, event.clientY)) return;
  const tag = band.querySelector<HTMLButtonElement>(
    ':scope > button.band-tag, :scope > p > button.band-tag',
  );
  tag?.click();
}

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
  shownFen,
  basePositionLabel,
  onHoverMention,
  onHoverOffBoard,
  onTogglePinMention,
  onJumpAndPreview,
  onJumpToAnchor,
  onExploreLine,
  deferInitialParse = false,
}: {
  markdown: string;
  context: ProsePositionContext;
  activePreviewId: string | null;
  isOnBoard?: boolean;
  shownFen?: string;
  basePositionLabel?: string;
  onHoverMention: (preview: MentionPreview | null) => void;
  onHoverOffBoard?: (hovering: boolean) => void;
  onTogglePinMention: (id: string, preview: MentionPreview) => void;
  onJumpAndPreview?: (id: string, preview: MentionPreview, target?: SectionAnchorTarget) => void;
  onJumpToAnchor?: (anchor: SectionAnchorTarget) => void;
  onExploreLine: (label: string, target: ProseExploreTarget) => void;
  /**
   * Paint plain Markdown first and resolve mentions in a follow-up render. For notes that mount
   * in a batch (opening a session with dozens of replies); a single new reply parses straight
   * away, so it doesn't flash from plain text to mention buttons.
   */
  deferInitialParse?: boolean;
}) {
  const [nudgedAnchorId, setNudgedAnchorId] = useState<string | null>(null);

  // Resolving chess mentions is the costly step, so context changes resolve in a deferred
  // (interruptible) render: when a new mainline or new sidebar lines change every reply's
  // context at once, React can yield to input between replies.
  const deferredContext = useDeferredValue<ProsePositionContext | null>(
    context,
    deferInitialParse ? null : context,
  );
  const plugins = useMemo(
    () =>
      deferredContext
        ? [remarkGfm, remarkChessMentions(deferredContext, basePositionLabel)]
        : PLAIN_PLUGINS,
    [deferredContext, basePositionLabel],
  );

  const handleHoverInactiveAnchor = useCallback(
    (anchorId: string | null) => {
      setNudgedAnchorId(anchorId);
      onHoverOffBoard?.(anchorId === 'root');
    },
    [onHoverOffBoard],
  );

  const ctxValue = useMemo<MentionContextValue>(
    () => ({
      activePreviewId,
      nudgedAnchorId,
      isOnBoard,
      shownFen,
      baseFen: context.baseFen,
      basePositionLabel,
      onHoverMention,
      onHoverInactiveAnchor: handleHoverInactiveAnchor,
      onTogglePinMention,
      onJumpAndPreview,
      onJumpToAnchor,
      onExploreLine,
    }),
    [
      activePreviewId,
      nudgedAnchorId,
      isOnBoard,
      shownFen,
      context.baseFen,
      basePositionLabel,
      onHoverMention,
      handleHoverInactiveAnchor,
      onTogglePinMention,
      onJumpAndPreview,
      onJumpToAnchor,
      onExploreLine,
    ],
  );

  const processedMarkdown = useMemo(() => preprocessPositionDirectives(markdown), [markdown]);

  // Parsing Markdown and resolving chess mentions is the expensive part, and it depends only on
  // the text and its position context. Keeping the same element lets React skip the whole tree
  // when hover/pin/on-board state changes; `MentionAnchor`s still update through context.
  const rendered = useMemo(
    () => (
      <Markdown remarkPlugins={plugins} components={MARKDOWN_COMPONENTS}>
        {processedMarkdown}
      </Markdown>
    ),
    [processedMarkdown, plugins],
  );

  return (
    <MentionContext.Provider value={ctxValue}>
      {/* `display: contents` wrapper: only here to delegate band clicks. */}
      <div
        className="notes-markdown"
        onPointerDown={rememberBandPointerDown}
        onClick={handleBandWhitespaceClick}
      >
        {rendered}
      </div>
    </MentionContext.Provider>
  );
});
