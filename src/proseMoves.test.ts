import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { STANDARD_START_FEN } from '../shared/session';
import {
  BLACK_PREVIEW_COLOR,
  buildPositionSnapshots,
  parseProseMentions,
  previewMovesFromFen,
  recordKnownArrows,
  SQUARE_PREVIEW_COLOR,
  WHITE_PREVIEW_COLOR,
  type KnownReplyArrows,
  type PositionSnapshot,
  type ProsePositionContext,
} from './proseMoves';

const QGD_FEN = 'rnbqkbnr/ppp2ppp/4p3/3p4/2PP4/8/PP2PPPP/RNBQKBNR w KQkq - 0 3';
const EXCHANGE_FEN = 'r1bq1rk1/pp2bppp/2np1n2/4p3/2PPP3/2N2N2/PP2BPPP/R1BQ1RK1 w - - 2 7';
const SCHOLARS_BASE_FEN = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';

describe('parseProseMentions', () => {
  it('parses separate single moves without merging "and" alternatives', () => {
    const mentions = parseProseMentions('Compare 3. Nc3 and 3. Nf3 here.', QGD_FEN);
    expect(mentions).toHaveLength(2);
    expect(mentions[0]).toMatchObject({
      kind: 'move',
      raw: '3. Nc3',
      moves: ['Nc3'],
      clickable: false,
      arrows: [{ from: 'b1', to: 'c3', color: WHITE_PREVIEW_COLOR, side: 'white', san: 'Nc3' }],
    });
    expect(mentions[1]).toMatchObject({
      kind: 'move',
      raw: '3. Nf3',
      moves: ['Nf3'],
      clickable: false,
      arrows: [{ from: 'g1', to: 'f3', color: WHITE_PREVIEW_COLOR, side: 'white', san: 'Nf3' }],
    });
  });

  it('recognizes opponent moves even when it is the other side to move', () => {
    const mentions = parseProseMentions('Watch out for ...Nf6 or ...Bb4+.', QGD_FEN);
    expect(mentions).toHaveLength(2);
    expect(mentions[0]).toMatchObject({
      kind: 'move',
      raw: '...Nf6',
      arrows: [{ from: 'g8', to: 'f6', color: BLACK_PREVIEW_COLOR, side: 'black' }],
    });
    expect(mentions[1]).toMatchObject({
      kind: 'move',
      raw: '...Bb4+',
      arrows: [{ from: 'f8', to: 'b4', color: BLACK_PREVIEW_COLOR, side: 'black' }],
    });
  });

  it('parses two-player alternating lines with per-player colors and clickable exploration', () => {
    const mentions = parseProseMentions(
      'Main line is 7. dxe5 dxe5 8. Qxd8 Rxd8 9. Bg5 Re8.',
      EXCHANGE_FEN,
    );
    expect(mentions).toHaveLength(1);
    const line = mentions[0]!;
    expect(line.kind).toBe('line');
    expect(line.clickable).toBe(true);
    expect(line.moves).toEqual(['dxe5', 'dxe5', 'Qxd8', 'Rxd8', 'Bg5', 'Re8']);
    expect(line.arrows.map(a => a.color)).toEqual([
      WHITE_PREVIEW_COLOR,
      BLACK_PREVIEW_COLOR,
      WHITE_PREVIEW_COLOR,
      BLACK_PREVIEW_COLOR,
      WHITE_PREVIEW_COLOR,
      BLACK_PREVIEW_COLOR,
    ]);
    expect(line.arrows.map(a => a.step)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('parses same-side multi-move plans with arrow syntax in one color', () => {
    const mentions = parseProseMentions(
      'White threatens Bc4 → Qh5 → Qxf7# if Black sleeps.',
      SCHOLARS_BASE_FEN,
    );
    expect(mentions).toHaveLength(1);
    const plan = mentions[0]!;
    expect(plan.kind).toBe('plan');
    expect(plan.clickable).toBe(false);
    expect(plan.moves).toEqual(['Bc4', 'Qh5', 'Qxf7#']);
    expect(plan.arrows.map(a => `${a.from}-${a.to}`)).toEqual(['f1-c4', 'd1-h5', 'h5-f7']);
    expect(new Set(plan.arrows.map(a => a.color))).toEqual(new Set([WHITE_PREVIEW_COLOR]));
    expect(plan.arrows.map(a => a.step)).toEqual([1, 2, 3]);
  });

  it('parses Black same-side multi-move comma plans while highlighting square references like "d4 square"', () => {
    const afterQueensOff = 'r2r2k1/ppp1bppp/5n2/4p3/2P1P3/2N2N2/PP2BPPP/R1B2RK1 w - - 0 9';
    const mentions = parseProseMentions(
      'Fight for the weak d4 square and activate your pieces (...Re8, ...c6, ...Nd7).',
      afterQueensOff,
    );
    expect(mentions).toHaveLength(2);
    expect(mentions[0]).toMatchObject({
      kind: 'square',
      raw: 'd4',
      arrows: [],
      highlights: [{ square: 'd4', color: SQUARE_PREVIEW_COLOR }],
      clickable: false,
    });
    const plan = mentions[1]!;
    expect(plan.kind).toBe('plan');
    expect(plan.clickable).toBe(false);
    expect(plan.moves).toEqual(['Re8', 'c6', 'Nd7']);
    expect(new Set(plan.arrows.map(a => a.color))).toEqual(new Set([BLACK_PREVIEW_COLOR]));
    expect(plan.arrows.map(a => a.step)).toEqual([1, 2, 3]);
  });

  it('does not merge comma-or alternative lists into a plan', () => {
    const mentions = parseProseMentions('Try Nc3, Nf3, or e3 here.', QGD_FEN);
    expect(mentions.map(m => m.kind)).toEqual(['move', 'move', 'move']);
    expect(mentions.map(m => m.moves)).toEqual([['Nc3'], ['Nf3'], ['e3']]);
  });

  it('resolves contextual follow-ups, earlier plies, sidebar lines, + plans, 0-0 castling, and square mentions', () => {
    const benkoPly9Fen = 'rnbqkb1r/3ppppp/P4n2/2pP4/8/8/PP2PPPP/RNBQKBNR b KQkq - 0 5';
    const context: ProsePositionContext = {
      baseFen: benkoPly9Fen,
      basePly: 9,
      startFen: STANDARD_START_FEN,
      moves: ['d4', 'Nf6', 'c4', 'c5', 'd5', 'b5', 'cxb5', 'a6', 'bxa6', 'Bxa6', 'Nc3', 'd6', 'e4'],
      lines: [
        {
          id: 'benko-nd2',
          baseFen: benkoPly9Fen,
          basePly: 9,
          moves: ['Bxa6', 'Nc3', 'd6', 'Nf3', 'g6', 'Nd2', 'Bg7', 'e4', 'Bxf1', 'Nxf1', 'O-O'],
        },
        {
          id: 'benko-f4',
          baseFen: benkoPly9Fen,
          basePly: 9,
          moves: ['Bxa6', 'Nc3', 'd6', 'f4', 'g6', 'Nf3', 'Bg7', 'e4', 'Bxf1', 'Rxf1', 'O-O'],
        },
      ],
    };
    const snapshots = buildPositionSnapshots(context);

    // 1. Follow-up two-player line after an earlier move in the same sentence is clickable with prefix
    const recent1: PositionSnapshot[] = [];
    const m1a = parseProseMentions('5...g6', context, recent1, snapshots);
    expect(m1a[0]?.moves).toEqual(['g6']);
    const m1b = parseProseMentions('6. e4 Bxa6 7. Bxa6 Nxa6 8. e5!', context, recent1, snapshots);
    expect(m1b).toHaveLength(1);
    expect(m1b[0]).toMatchObject({
      kind: 'line',
      clickable: true,
      moves: ['e4', 'Bxa6', 'Bxa6', 'Nxa6', 'e5'],
      explore: {
        baseFen: benkoPly9Fen,
        basePly: 9,
        moves: ['g6', 'e4', 'Bxa6', 'Bxa6', 'Nxa6', 'e5'],
        startStep: 2,
      },
    });

    // 2. Sideline D full line including Bxf1, Rxf1, and 0-0 does not truncate after 9. e4
    const recentD: PositionSnapshot[] = [];
    parseProseMentions('7. f4', context, recentD, snapshots);
    const lineD = parseProseMentions(
      '7...g6 8. Nf3 Bg7 9. e4 Bxf1 10. Rxf1 0-0',
      context,
      recentD,
      snapshots,
    );
    expect(lineD).toHaveLength(1);
    expect(lineD[0]).toMatchObject({
      kind: 'line',
      clickable: true,
      moves: ['g6', 'Nf3', 'Bg7', 'e4', 'Bxf1', 'Rxf1', 'O-O'],
      explore: { lineId: 'benko-f4', startStep: 5 },
    });

    // 3. Sideline C Nxf1 resolves inside benko-nd2
    const recentC: PositionSnapshot[] = [];
    parseProseMentions('8. Nd2', context, recentC, snapshots);
    const nxf1 = parseProseMentions('Nxf1', context, recentC, snapshots);
    expect(nxf1).toHaveLength(1);
    expect(nxf1[0]?.arrows).toEqual([
      { from: 'd2', to: 'f1', color: WHITE_PREVIEW_COLOR, side: 'white', san: 'Nxf1', piece: 'n' },
    ]);

    // 4. Move-5 declines (5. b6 at ply 8 before 5. bxa6) all resolve cleanly
    const declines = parseProseMentions('5. Nc3, 5. b6, 5. e3', context, [], snapshots);
    expect(declines.map(d => d.moves)).toEqual([['Nc3'], ['b6'], ['e3']]);
    expect(declines[1]?.arrows).toEqual([
      { from: 'b5', to: 'b6', color: WHITE_PREVIEW_COLOR, side: 'white', san: 'b6', piece: 'p' },
    ]);

    // 5. "+" connector joins same-side plan ("7. Nf3 + 8. g3")
    const plusPlan = parseProseMentions('7. Nf3 + 8. g3', context, [], snapshots);
    expect(plusPlan).toHaveLength(1);
    expect(plusPlan[0]).toMatchObject({
      kind: 'plan',
      moves: ['Nf3', 'g3'],
    });

    // 6. Tight hyphen joins same-side pawn push / maneuver ("e4-e5" after 6...d6 is a 2-move White plan)
    const recentPush: PositionSnapshot[] = [];
    parseProseMentions('6. Nc3', context, recentPush, snapshots);
    parseProseMentions('6...d6', context, recentPush, snapshots);
    const pushPlan = parseProseMentions('kills e4-e5 forever', context, recentPush, snapshots);
    expect(pushPlan).toHaveLength(1);
    expect(pushPlan[0]).toMatchObject({
      kind: 'plan',
      raw: 'e4-e5',
      moves: ['e4', 'e5'],
      clickable: false,
      arrows: [
        { from: 'e2', to: 'e4', color: WHITE_PREVIEW_COLOR, side: 'white', san: 'e4', step: 1 },
        { from: 'e4', to: 'e5', color: WHITE_PREVIEW_COLOR, side: 'white', san: 'e5', step: 2 },
      ],
    });

    // 7. Square mentions ("eyeing d3 and c4!", "b2/a2 pawns", "a6-bishop") highlight squares, not pawn moves;
    //    explicit move verbs ("White plays e4") still resolve as pawn moves.
    const eyeingInline = parseProseMentions('eyeing d3 and c4!', context, [], snapshots);
    expect(eyeingInline.map(m => ({ kind: m.kind, raw: m.raw, highlights: m.highlights }))).toEqual(
      [
        { kind: 'square', raw: 'd3', highlights: [{ square: 'd3', color: SQUARE_PREVIEW_COLOR }] },
        { kind: 'square', raw: 'c4', highlights: [{ square: 'c4', color: SQUARE_PREVIEW_COLOR }] },
      ],
    );

    const eyeingD3 = parseProseMentions('d3', context, [], snapshots, {
      before: 'eyeing ',
      after: ' and c4!',
    });
    const eyeingC4 = parseProseMentions('c4', context, [], snapshots, {
      before: 'eyeing d3 and ',
      after: '!',
    });
    expect(eyeingD3[0]).toMatchObject({
      kind: 'square',
      arrows: [],
      highlights: [{ square: 'd3', color: SQUARE_PREVIEW_COLOR }],
    });
    expect(eyeingC4[0]).toMatchObject({
      kind: 'square',
      arrows: [],
      highlights: [{ square: 'c4', color: SQUARE_PREVIEW_COLOR }],
    });

    const pawnsB2 = parseProseMentions('b2', context, [], snapshots, {
      before: "White's ",
      after: '/a2 pawns',
    });
    const pawnsA2 = parseProseMentions('a2', context, [], snapshots, {
      before: "White's b2/",
      after: ' pawns',
    });
    const bishopA6 = parseProseMentions('a6', context, [], snapshots, {
      before: 'since your ',
      after: '-bishop stays on the board.',
    });
    expect(pawnsB2[0]).toMatchObject({
      kind: 'square',
      highlights: [{ square: 'b2', color: SQUARE_PREVIEW_COLOR }],
    });
    expect(pawnsA2[0]).toMatchObject({
      kind: 'square',
      highlights: [{ square: 'a2', color: SQUARE_PREVIEW_COLOR }],
    });
    expect(bishopA6[0]).toMatchObject({
      kind: 'square',
      highlights: [{ square: 'a6', color: SQUARE_PREVIEW_COLOR }],
    });

    // Bare coordinates illegal as pawn pushes at anchor (e.g. `d4` was played on move 1, `b5` on
    // move 3, neither is a legal pawn push at ply 9) resolve as square highlights instead of
    // hunting backward to unrelated earlier plies.
    const bareD4 = parseProseMentions('d4', context, [], snapshots);
    const bareB5 = parseProseMentions('b5', context, [], snapshots);
    expect(bareD4[0]).toMatchObject({
      kind: 'square',
      arrows: [],
      highlights: [{ square: 'd4', color: SQUARE_PREVIEW_COLOR }],
    });
    expect(bareB5[0]).toMatchObject({
      kind: 'square',
      arrows: [],
      highlights: [{ square: 'b5', color: SQUARE_PREVIEW_COLOR }],
    });

    const playsE4 = parseProseMentions('e4', context, [], snapshots, {
      before: 'The instant White plays ',
      after: ', snap off ...Bxf1',
    });
    expect(playsE4[0]).toMatchObject({
      kind: 'move',
      moves: ['e4'],
      arrows: [{ from: 'e2', to: 'e4', color: WHITE_PREVIEW_COLOR, side: 'white', san: 'e4' }],
    });
  });

  it('resolves loose notation exactly as chess.js does', () => {
    // Both sides can castle either way; knights on c3/f3, bishops facing off on c4/e6.
    const fen = 'r3k2r/pppq1ppp/2npbn2/2b1p3/2B1P3/2NPBN2/PPPQ1PPP/R3K2R w KQkq - 4 8';
    const expectations: [token: string, san: string | null][] = [
      ['0-0', 'O-O'],
      ['0-0-0', 'O-O-O'],
      ['e1g1', 'O-O'], // long algebraic castling
      ['Ncd5', 'Nd5'], // over-disambiguated
      ['Be6', 'Bxe6'], // capture written without the x
      ['Bf7', null], // blocked
      ['Qh8', null],
      ['Nge2', null], // no knight on g1
    ];
    for (const [token, san] of expectations) {
      let viaChessJs: string | null;
      try {
        viaChessJs = new Chess(fen).move(token).san;
      } catch {
        viaChessJs = null;
      }
      expect(viaChessJs, token).toBe(san);
      const mentions = parseProseMentions(`Consider ${token} here.`, fen);
      expect(mentions.map(m => m.moves[0] ?? null)[0] ?? null, token).toBe(san);
    }
  });

  it('returns identical results when the same prose is parsed again (cached moves)', () => {
    const context: ProsePositionContext = {
      baseFen: EXCHANGE_FEN,
      basePly: 12,
      lines: [
        {
          id: 'a',
          baseFen: EXCHANGE_FEN,
          basePly: 12,
          moves: ['dxe5', 'dxe5', 'Qxd8', 'Rxd8', 'Bg5', 'Re8', 'Nd5'],
        },
      ],
    };
    const text = 'Main line is 7. dxe5 dxe5 8. Qxd8 Rxd8 9. Bg5 Re8, eyeing d5; or 7. d5 Nb8.';
    const first = parseProseMentions(text, context, [], buildPositionSnapshots(context));
    const second = parseProseMentions(text, context, [], buildPositionSnapshots(context));
    expect(second).toEqual(first);
    expect(first.find(m => m.kind === 'line')?.explore?.lineId).toBe('a');
  });

  it('builds single-move and multi-move two-player preview arrows from a FEN prefix', () => {
    const single = previewMovesFromFen(EXCHANGE_FEN, ['dxe5']);
    expect(single).toEqual([
      { from: 'd4', to: 'e5', color: WHITE_PREVIEW_COLOR, side: 'white', san: 'dxe5', piece: 'p' },
    ]);

    const prefix = previewMovesFromFen(EXCHANGE_FEN, ['dxe5', 'dxe5', 'Qxd8', 'Rxd8', 'Bg5']);
    expect(prefix).toHaveLength(5);
    expect(prefix.map(a => a.color)).toEqual([
      WHITE_PREVIEW_COLOR,
      BLACK_PREVIEW_COLOR,
      WHITE_PREVIEW_COLOR,
      BLACK_PREVIEW_COLOR,
      WHITE_PREVIEW_COLOR,
    ]);
    expect(prefix.map(a => a.step)).toEqual([1, 2, 3, 4, 5]);
    expect(prefix.map(a => a.piece)).toEqual(['p', 'p', 'q', 'r', 'b']);
  });

  it('resolves blocked/hypothetical piece moves via reply-wide knownArrows without step badges', () => {
    const game = new Chess();
    for (const san of [
      'd4',
      'Nf6',
      'c4',
      'c5',
      'd5',
      'b5',
      'b3',
      'bxc4',
      'bxc4',
      'g6',
      'Nc3',
      'Bg7',
      'Nf3',
      'd6',
    ]) {
      game.move(san);
    }
    const baseFen = game.fen(); // White to move on move 8 (c1 bishop still blocks d1-a1)
    const context: ProsePositionContext = { baseFen, basePly: 14 };
    const snapshots = buildPositionSnapshots(context);
    const known: KnownReplyArrows = new Map();

    // Legally resolve "8. Bf4 Nxd5 9. Nxd5 Bxa1 10. Qxa1!"
    const lineMentions = parseProseMentions(
      '8. Bf4 Nxd5 9. Nxd5 Bxa1 10. Qxa1!',
      context,
      [],
      snapshots,
      undefined,
      known,
    );
    expect(lineMentions).toHaveLength(1);
    recordKnownArrows(known, lineMentions);

    // Blocked standalone "Qxa1" mentions now resolve cleanly as White Qd1 -> a1 without step badge
    const blocked = parseProseMentions(
      "Because White's c1 bishop is still home blocking Qxa1, check Qxa1 before taking!",
      context,
      [],
      snapshots,
      undefined,
      known,
    );
    const qxa1Mentions = blocked.filter(m => m.raw === 'Qxa1');
    expect(qxa1Mentions).toHaveLength(2);
    for (const m of qxa1Mentions) {
      expect(m).toMatchObject({
        kind: 'move',
        moves: ['Qxa1'],
        clickable: false,
        arrows: [
          {
            from: 'd1',
            to: 'a1',
            color: WHITE_PREVIEW_COLOR,
            side: 'white',
            san: 'Qxa1',
            piece: 'q',
          },
        ],
      });
      expect(m.arrows[0]?.step).toBeUndefined();
    }
  });

  it('resolves multi-opening post-quiz debrief lines via retained quizContextLines with exact origin FENs', () => {
    // Anchor board is an unrelated 3. e3 sideline (4...g6), while quizContextLines hold Benko lines.
    const anchor = new Chess();
    for (const san of ['d4', 'Nf6', 'c4', 'c5', 'e3', 'cxd4', 'exd4', 'g6']) anchor.move(san);
    const startFen = new Chess().fen();

    const f3Benko = new Chess();
    for (const san of ['d4', 'Nf6', 'c4', 'c5', 'd5', 'b5', 'cxb5', 'a6']) f3Benko.move(san);
    const beforeF3Fen = f3Benko.fen();

    const context: ProsePositionContext = {
      baseFen: anchor.fen(),
      basePly: 8,
      startFen,
      moves: ['d4', 'Nf6', 'c4', 'c5', 'e3', 'cxd4', 'exd4', 'g6'],
      lines: [
        {
          id: 'quizctx-f3',
          baseFen: startFen,
          basePly: 0,
          moves: [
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
            'Qa5+',
            'Bd2',
            'b4',
          ],
        },
        {
          id: 'quizctx-b3',
          baseFen: startFen,
          basePly: 0,
          moves: ['d4', 'Nf6', 'c4', 'c5', 'd5', 'b5', 'b3', 'bxc4', 'bxc4'],
        },
      ],
    };
    const snapshots = buildPositionSnapshots(context);
    const recent: ReturnType<typeof buildPositionSnapshots> = [];

    const line1 = parseProseMentions('5. f3 axb5 6. e4', context, recent, snapshots);
    expect(line1).toHaveLength(1);
    expect(line1[0]).toMatchObject({
      kind: 'line',
      moves: ['f3', 'axb5', 'e4'],
      fen: beforeF3Fen,
      clickable: true,
    });

    const followUp = parseProseMentions('6...Qa5+! 7. Bd2 b4!', context, recent, snapshots);
    expect(followUp).toHaveLength(1);
    expect(followUp[0]).toMatchObject({
      kind: 'line',
      moves: ['Qa5+', 'Bd2', 'b4'],
      clickable: true,
    });
    expect(followUp[0]!.fen).not.toBe(anchor.fen());

    const move4Split = parseProseMentions('4...bxc4!', context, [], snapshots);
    expect(move4Split).toHaveLength(1);
    expect(move4Split[0]).toMatchObject({
      kind: 'move',
      moves: ['bxc4'],
      clickable: true,
    });
    expect(move4Split[0]!.fen).not.toBe(anchor.fen());
  });
});
