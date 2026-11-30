import { Chess } from 'chess.js';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { describe, expect, it } from 'vitest';
import { STANDARD_START_FEN } from '../../shared/session';
import type { ProsePositionContext } from '../proseMoves';
import { preprocessPositionDirectives, remarkChessMentions } from './NotesMarkdown';

type AstNode = {
  type: string;
  value?: string;
  url?: string;
  depth?: number;
  data?: { hProperties?: { className?: string } };
  children?: AstNode[];
};

type DecodedMentionLink = {
  text: string;
  kind: string;
  moves: string[];
  fen?: string;
  clickable: boolean;
  explore?: { baseFen: string; basePly: number; moves: string[]; startStep: number };
  setupArrows?: { san: string; setup?: boolean; step?: number }[];
  anchorId?: string;
  anchorFen?: string;
  anchorLabel?: string;
};

type DecodedAnchorLink = {
  id: string;
  fen: string;
  label: string;
  startFen?: string;
  moves?: string[];
};

function fenAfter(moves: readonly string[]): string {
  const chess = new Chess(STANDARD_START_FEN);
  for (const m of moves) chess.move(m);
  return chess.fen();
}

function parseMentionsTree(markdown: string, context: ProsePositionContext, rootLabel?: string) {
  const processed = preprocessPositionDirectives(markdown);
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkChessMentions(context, rootLabel) as never);
  const tree = processor.parse(processed) as AstNode;
  processor.runSync(tree as never);

  const mentions: DecodedMentionLink[] = [];
  const anchors: DecodedAnchorLink[] = [];
  const directiveLinks: string[] = [];
  const emptyParagraphs: AstNode[] = [];

  const collectText = (n: AstNode): string => {
    if (typeof n.value === 'string') return n.value;
    return n.children ? n.children.map(collectText).join('') : '';
  };

  const walk = (node: AstNode) => {
    if (node.type === 'paragraph' && (!node.children || node.children.length === 0)) {
      emptyParagraphs.push(node);
    }
    if (node.type === 'link' && typeof node.url === 'string') {
      if (node.url.startsWith('#chess-pos-')) {
        directiveLinks.push(node.url);
      } else if (node.url.startsWith('#chess-anchor-')) {
        anchors.push(
          JSON.parse(
            decodeURIComponent(node.url.slice('#chess-anchor-'.length)),
          ) as DecodedAnchorLink,
        );
      } else if (node.url.startsWith('#chess-mention-')) {
        const payload = JSON.parse(
          decodeURIComponent(node.url.slice('#chess-mention-'.length)),
        ) as Omit<DecodedMentionLink, 'text'>;
        mentions.push({ text: collectText(node), ...payload });
      }
    }
    if (node.children) {
      for (const child of node.children) walk(child);
    }
  };
  walk(tree);

  return { tree, mentions, anchors, directiveLinks, emptyParagraphs };
}

const decodeTag = (node: AstNode | undefined): DecodedAnchorLink | null =>
  node?.type === 'link' && node.url?.startsWith('#chess-anchor-')
    ? (JSON.parse(decodeURIComponent(node.url.slice('#chess-anchor-'.length))) as DecodedAnchorLink)
    : null;

const textOf = (n: AstNode): string =>
  typeof n.value === 'string' ? n.value : (n.children ?? []).map(textOf).join('');

/** Decoded mention payloads inside `node`, keyed by their visible text. */
function mentionsIn(
  node: AstNode,
): Map<string, { anchorId?: string; fen?: string; anchorFen?: string }> {
  const found = new Map<string, { anchorId?: string; fen?: string; anchorFen?: string }>();
  const walk = (n: AstNode) => {
    if (n.type === 'link' && n.url?.startsWith('#chess-mention-')) {
      found.set(textOf(n), JSON.parse(decodeURIComponent(n.url.slice('#chess-mention-'.length))));
    }
    n.children?.forEach(walk);
  };
  walk(node);
  return found;
}

describe('NotesMarkdown multi-anchor position directives', () => {
  const jobavaMoves = ['d4', 'Nf6', 'Nc3', 'd5', 'Bf4', 'c5', 'e3', 'g6'];
  const jobavaFen = fenAfter(jobavaMoves);
  const jobavaContext: ProsePositionContext = {
    baseFen: jobavaFen,
    basePly: jobavaMoves.length,
    startFen: STANDARD_START_FEN,
    moves: jobavaMoves,
  };

  it('scopes silent inline bullet directives to each list item and its nested sub-bullets without leaking', () => {
    const md = [
      '1. <!-- pos: 1. d4 Nf6 2. c4 c5 3. d5 b5 4. cxb5 a6 --> **After `5...axb5`** (`5. f3`, `5. e3`):',
      '   - `5. f3 axb5 6. e4` -> `6...Qa5+! 7. Bd2 b4!`',
      '   - `5. e3 axb5 6. Bxb5` -> `6...Qa5+! 7. Nc3 Bb7!`',
      '2. <!-- pos: 1. d4 Nf6 2. c4 c5 3. d5 b5 --> **Move-4 split**:',
      '   - Pawn defends `c4` (`4. b3`, `4. e3`) -> `4...bxc4!`',
      '   - Piece develops (`4. Nc3`, `4. Qc2`, `4. Nf3`) -> `4...b4!`',
      '3. Back on Jobava mainline: `5. Nb5` threatens `6. Nc7+`.',
    ].join('\n');

    const { mentions, anchors, directiveLinks, emptyParagraphs } = parseMentionsTree(
      md,
      jobavaContext,
    );

    expect(directiveLinks).toEqual([]);
    expect(emptyParagraphs).toEqual([]);
    // Both hints jump far from the Jobava reply position, so each bullet becomes a tinted band
    // with its own corner tag (short continuations would stay silent).
    expect(anchors.map(a => [a.id, a.label])).toEqual([
      ['hint-1', '4...a6'],
      ['hint-2', '3...b5'],
    ]);

    const benkoAfter4a6 = fenAfter(['d4', 'Nf6', 'c4', 'c5', 'd5', 'b5', 'cxb5', 'a6']);
    const benkoAfter5f3 = fenAfter([
      'd4',
      'Nf6',
      'c4',
      'c5',
      'd5',
      'b5',
      'cxb5',
      'a6',
      'f3',
      'axb5',
      'e4',
    ]);
    const benkoAfter3b5 = fenAfter(['d4', 'Nf6', 'c4', 'c5', 'd5', 'b5']);

    // Bullet 1 nested variations resolve against Benko 4...a6 and inherit bullet 1's anchorId/anchorFen
    const f3Line = mentions.find(m => m.text === '5. f3 axb5 6. e4');
    expect(f3Line).toBeDefined();
    expect(f3Line?.fen).toBe(benkoAfter4a6);
    expect(f3Line?.anchorId).toBe('hint-1');
    expect(f3Line?.anchorFen).toBe(benkoAfter4a6);
    expect(f3Line?.clickable).toBe(true);

    const qa5Line = mentions.find(m => m.text === '6...Qa5+! 7. Bd2 b4!');
    expect(qa5Line).toBeDefined();
    expect(qa5Line?.fen).toBe(benkoAfter5f3);
    expect(qa5Line?.anchorId).toBe('hint-1');
    expect(qa5Line?.anchorFen).toBe(benkoAfter4a6);
    // Board parked at 4...a6: hovering draws the 3-ply lead-in `5. f3 axb5 6. e4` first.
    expect(qa5Line?.setupArrows?.map(a => a.san)).toEqual(['f3', 'axb5', 'e4']);
    expect(qa5Line?.clickable).toBe(true);

    const bb7Line = mentions.find(m => m.text === '6...Qa5+! 7. Nc3 Bb7!');
    expect(bb7Line).toBeDefined();
    expect(bb7Line?.clickable).toBe(true);

    // Bullet 2 resolves against Benko 3...b5 (4. b3, 4. e3 -> 4...bxc4!; 4. Nc3, 4. Qc2, 4. Nf3 -> 4...b4!)
    const b3Move = mentions.find(m => m.text === '4. b3');
    expect(b3Move?.fen).toBe(benkoAfter3b5);
    expect(b3Move?.clickable).toBe(true);

    const bxc4Move = mentions.find(m => m.text === '4...bxc4!');
    expect(bxc4Move).toBeDefined();
    expect(bxc4Move?.clickable).toBe(true);

    const b4Move = mentions.find(m => m.text === '4...b4!');
    expect(b4Move).toBeDefined();
    expect(b4Move?.clickable).toBe(true);

    // Bullet 3 has no directive, so it inherits the root Jobava scope (no leak from bullet 2!)
    const nb5Move = mentions.find(m => m.text === '5. Nb5');
    expect(nb5Move).toBeDefined();
    expect(nb5Move?.fen).toBe(jobavaFen);
  });

  it('supports standalone section directives, relative continuations, fen directives, and pos: reset', () => {
    const sicilianFen = fenAfter(['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3']);
    const md = [
      '<!-- pos: 1. d4 Nf6 2. c4 c5 3. d5 b5 4. cxb5 a6 | Benko 4...a6 -->',
      '### Benko Accepted & Declined',
      'Try `5. f3 axb5 6. e4`.',
      '',
      '- <!-- pos: 5. f3 axb5 6. e4 --> Now `6...Qa5+!` wins material.',
      '',
      `<!-- fen: ${sicilianFen} | Najdorf -->`,
      'In the Najdorf, `5...a6` stops Bb5+.',
      '',
      '<!-- pos: reset -->',
      'Back to Jobava: `5. Nb5`.',
    ].join('\n');

    const { mentions, anchors, directiveLinks, emptyParagraphs } = parseMentionsTree(
      md,
      jobavaContext,
      '4...g6',
    );

    expect(directiveLinks).toEqual([]);
    expect(emptyParagraphs).toEqual([]);
    // Own-line directives start bands; the reset ends the Najdorf band without starting one.
    expect(anchors.map(a => ({ label: a.label, id: a.id }))).toEqual([
      { label: 'Benko 4...a6', id: 'sec-1' },
      { label: 'Najdorf', id: 'sec-2' },
    ]);

    const benkoAfter5f3 = fenAfter([
      'd4',
      'Nf6',
      'c4',
      'c5',
      'd5',
      'b5',
      'cxb5',
      'a6',
      'f3',
      'axb5',
      'e4',
    ]);
    const qa5 = mentions.find(m => m.text === '6...Qa5+!');
    expect(qa5?.fen).toBe(benkoAfter5f3);
    expect(qa5?.clickable).toBe(true);
    // The silent inline hint is a short continuation, so it stays under the Benko section's pill.
    expect(qa5?.anchorId).toBe('sec-1');
    expect(qa5?.setupArrows?.map(a => a.san)).toEqual(['f3', 'axb5', 'e4']);

    const a6 = mentions.find(m => m.text === '5...a6');
    expect(a6?.fen).toBe(sicilianFen);
    expect(a6?.clickable).toBe(true);

    const nb5 = mentions.find(m => m.text === '5. Nb5');
    expect(nb5?.fen).toBe(jobavaFen);
  });

  it('keeps one-move permutation bullets under their base section anchor with lead-in setup arrows', () => {
    const benkoAfter3b5 = fenAfter(['d4', 'Nf6', 'c4', 'c5', 'd5', 'b5']);
    const md = [
      '<!-- pos: 1. d4 Nf6 2. c4 c5 3. d5 b5 -->',
      '**Move-4 split**',
      '- <!-- pos: 4. b3 --> Pawn defends c4: snap `4...bxc4 5. bxc4 d6 6. Nc3 g6`.',
      '- Piece develops (4. Nc3): kick immediately with `4...b4 5. Nb1 d6`.',
    ].join('\n');

    const { mentions, anchors } = parseMentionsTree(md, jobavaContext);

    // Only the standalone directive renders a divider pill; the per-bullet hint stays silent.
    expect(anchors.map(a => a.id)).toEqual(['sec-1']);

    const bxc4Line = mentions.find(m => m.text === '4...bxc4 5. bxc4 d6 6. Nc3 g6');
    expect(bxc4Line?.anchorId).toBe('sec-1');
    expect(bxc4Line?.anchorFen).toBe(benkoAfter3b5);
    expect(bxc4Line?.setupArrows?.map(a => [a.san, a.setup])).toEqual([['b3', true]]);

    // Same result without any hint: rolling prose context `(4. Nc3)` supplies the lead-in.
    const b4Line = mentions.find(m => m.text === '4...b4 5. Nb1 d6');
    expect(b4Line?.anchorId).toBe('sec-1');
    expect(b4Line?.setupArrows?.map(a => a.san)).toEqual(['Nc3']);

    // A mention that starts at the anchor itself needs no lead-in.
    expect(mentions.find(m => m.text === '4. Nc3')?.setupArrows).toBeUndefined();
  });

  it('leaves directives inside fenced code blocks and inline code untouched, and ignores invalid directives safely', () => {
    const md = [
      'Example inline: `<!-- pos: 1. e4 e5 -->`',
      '',
      '```markdown',
      '<!-- pos: 1. e4 e5 -->',
      '```',
      '',
      '<!-- pos: 1. Qxh8 -->',
      '<!-- fen: not-a-valid-fen -->',
      'Still Jobava: `5. Nb5`.',
    ].join('\n');

    const preprocessed = preprocessPositionDirectives(md);
    expect(preprocessed).toContain('`<!-- pos: 1. e4 e5 -->`');
    expect(preprocessed).toContain('```markdown\n<!-- pos: 1. e4 e5 -->\n```');

    const { mentions, anchors, directiveLinks, emptyParagraphs } = parseMentionsTree(
      md,
      jobavaContext,
    );
    expect(directiveLinks).toEqual([]);
    expect(anchors).toEqual([]);
    expect(emptyParagraphs).toEqual([]);
    expect(mentions.find(m => m.text === '5. Nb5')?.fen).toBe(jobavaFen);
  });

  it('handles relative pos directives on custom-FEN replies, standalone directives after lists, unbalanced parens, and section knownArrows fallback', () => {
    // H2: reply anchored via notesFen (basePly: 0, startFen != baseFen) with relative continuation
    const benkoAfter3b5 = fenAfter(['d4', 'Nf6', 'c4', 'c5', 'd5', 'b5']);
    const customReplyContext: ProsePositionContext = {
      baseFen: benkoAfter3b5,
      basePly: 0,
      startFen: STANDARD_START_FEN,
      moves: ['e4'],
    };
    const rel = parseMentionsTree(
      ['<!-- pos: 4. cxb5 a6 -->', 'Play `5. bxa6 Bxa6`.'].join('\n'),
      customReplyContext,
    );
    expect(rel.mentions.find(m => m.text === '5. bxa6 Bxa6')?.fen).toBe(
      fenAfter(['d4', 'Nf6', 'c4', 'c5', 'd5', 'b5', 'cxb5', 'a6']),
    );

    // M1: standalone directive immediately after a list item (no blank line) applies to root scope
    const afterList = parseMentionsTree(
      [
        '- First bullet `5. Nb5`',
        '<!-- pos: 1. d4 d5 -->',
        'After this, `2. c4` is Queen Gambit.',
      ].join('\n'),
      jobavaContext,
    );
    expect(afterList.mentions.find(m => m.text === '2. c4')?.fen).toBe(fenAfter(['d4', 'd5']));

    // L3: directive text containing unbalanced `)` does not break link syntax or leak raw text
    const parens = parseMentionsTree(
      ['<!-- pos: 1) e4 e5 -->', 'Now `2. Nf3` develops.'].join('\n'),
      jobavaContext,
    );
    expect(parens.directiveLinks).toEqual([]);
    expect(parens.mentions.find(m => m.text === '2. Nf3')?.fen).toBe(fenAfter(['e4', 'e5']));

    // M3: fallback knownArrows mention inside a directive section carries the section FEN (not root)
    const sectionFen = fenAfter([
      'd4',
      'Nf6',
      'c4',
      'c5',
      'd5',
      'b5',
      'cxb5',
      'a6',
      'f3',
      'axb5',
      'e4',
    ]);
    const fallback = parseMentionsTree(
      [
        '<!-- pos: 1. d4 Nf6 2. c4 c5 3. d5 b5 4. cxb5 a6 5. f3 axb5 6. e4 -->',
        'Before playing, watch out for `Bb7` after `6...Qa5+ 7. Bd2 b4 8. Bc4 Bb7`.',
      ].join('\n'),
      jobavaContext,
    );
    const bb7 = fallback.mentions.find(m => m.text === 'Bb7');
    expect(bb7).toBeDefined();
    expect(bb7?.fen).toBe(sectionFen);
  });

  it('renders the Gauntlet debrief as heading-paired bands, per-bullet bands, and restores scope', () => {
    // Real coach reply: headings written before their directives, section 3 with no section
    // directive and a far-away inline hint on every bullet, and a closing reset.
    const replyFen = 'rnbqkb1r/pp1ppp1p/5np1/8/2PP4/8/PP3PPP/RNBQKBNR w KQkq - 0 5';
    const md = [
      '### 20/20 Blind Gauntlet Debrief',
      'You solved **all 20 lines from scratch**!',
      '',
      '#### 1. After `5...axb5` → always look for `...Qa5+!`',
      '<!-- pos: 1. d4 Nf6 2. c4 c5 3. d5 b5 4. cxb5 a6 -->',
      '- <!-- pos: 5. f3 axb5 6. e4 --> **Anti-Benko (`5. f3`):** meet `e4` with **6...Qa5+ 7. Bd2 b4**.',
      '- <!-- pos: 5. e3 axb5 6. Bxb5 --> **Move-5 `e3` Decline:** fork with **6...Qa5+ 7. Nc3 Bb7**.',
      '',
      '#### 2. Move-4 Split: Pawn defender (`...bxc4`) vs Piece move (`...b4`)',
      '<!-- pos: 1. d4 Nf6 2. c4 c5 3. d5 b5 -->',
      '- <!-- pos: 4. b3 --> **Pawn defends `c4` (`4. b3`):** snap **4...bxc4 5. bxc4 d6 6. Nc3 g6**.',
      '- <!-- pos: 4. Nc3 --> **Piece develops (`4. Nc3`):** kick with **4...b4 5. Nb1 d6**.',
      '',
      '#### 3. Pause `...g6`/`...Bg7` autopilot for active strikes & free tactics',
      '- <!-- pos: 1. d4 Nf6 2. c4 c5 3. Nf3 cxd4 4. Nxd4 --> **Move-3 `Nf3`:** strike with **4...e5 5. Nb5 d5 6. cxd5 Bc5**.',
      '- <!-- pos: 1. d4 Nf6 2. Bg5 Ne4 3. Bf4 --> **Trompowsky:** claim the center with **3...d5 4. e3 c5**.',
      '- <!-- pos: 1. d4 Nf6 2. Nc3 d5 3. Bf4 --> **Jobava:** kill it with **3...a6 4. e3 c5**.',
      '- <!-- pos: 1. d4 Nf6 2. c4 c5 3. d5 b5 4. b3 bxc4 5. bxc4 d6 6. Nc3 g6 7. Nf3 Bg7 8. e4 --> **The x-ray punish:** crush with **8...Nxe4 9. Nxe4 Bxa1**!',
      '',
      '<!-- pos: reset -->',
      '### Ready to lock this in?',
      'Say **`export pgn`**.',
    ].join('\n');

    const { tree } = parseMentionsTree(md, { baseFen: replyFen, basePly: 0 }, '4...g6');
    const top = tree.children ?? [];
    const bands = top.filter(n => n.type === 'anchorBand');

    // Exactly two heading-paired section bands; the heading is pulled inside, right after the tag.
    expect(bands).toHaveLength(2);
    expect(bands.map(b => decodeTag(b.children?.[0])).map(t => [t?.id, t?.label])).toEqual([
      ['sec-1', '4...a6'],
      ['sec-2', '3...b5'],
    ]);
    expect(bands.map(b => b.children?.[1]?.type)).toEqual(['heading', 'heading']);
    expect(textOf(bands[0]!.children![1]!)).toContain('1. After');
    expect(textOf(bands[1]!.children![1]!)).toContain('2. Move-4 Split');

    // Heading moves resolve inside their own band (the directive applies before the heading).
    const h1 = mentionsIn(bands[0]!.children![1]!);
    expect(h1.size).toBeGreaterThan(0);
    for (const m of h1.values()) expect(m.anchorId).toBe('sec-1');
    const h2 = mentionsIn(bands[1]!.children![1]!);
    expect(h2.size).toBeGreaterThan(0);
    for (const m of h2.values()) expect(m.anchorId).toBe('sec-2');

    // Section 2 permutation bullets stay under the band with a lead-in arrow.
    const s2 = mentionsIn(bands[1]!);
    expect(s2.get('4...bxc4 5. bxc4 d6 6. Nc3 g6')?.anchorId).toBe('sec-2');

    // Heading 3 closes band 2 and sits at the top level with the reply scope restored.
    const heading3 = top.find(n => n.type === 'heading' && textOf(n).includes('3. Pause'));
    expect(heading3).toBeDefined();
    expect(mentionsIn(heading3!).size).toBeGreaterThan(0);
    for (const m of mentionsIn(heading3!).values()) {
      expect(m.anchorId).toBeUndefined();
      expect(m.fen).toBe(replyFen);
    }

    // Its four bullets each become a tinted per-bullet band with the right position.
    const list3 = top[top.indexOf(heading3!) + 1]!;
    expect(list3.type).toBe('list');
    const items = list3.children ?? [];
    expect(items.map(li => li.data?.hProperties?.className)).toEqual(
      Array(4).fill('anchor-band-item'),
    );
    const nxd4Fen = fenAfter(['d4', 'Nf6', 'c4', 'c5', 'Nf3', 'cxd4', 'Nxd4']);
    const strike = mentionsIn(items[0]!).get('4...e5 5. Nb5 d5 6. cxd5 Bc5');
    expect(strike?.fen).toBe(nxd4Fen);
    expect(strike?.anchorFen).toBe(nxd4Fen);
    const tromp = mentionsIn(items[1]!).get('3...d5 4. e3 c5');
    expect(tromp?.fen).toBe(fenAfter(['d4', 'Nf6', 'Bg5', 'Ne4', 'Bf4']));

    // The reset starts no band; the closing heading is plain top-level content.
    const ready = top.find(n => n.type === 'heading' && textOf(n).includes('Ready'));
    expect(ready).toBeDefined();
  });
});
