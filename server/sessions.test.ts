import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HttpError } from './http.ts';
import { SessionManager } from './sessions.ts';

const CUSTOM_FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';

describe('SessionManager', () => {
  it('isolates sessions per user and enforces hard cap without silent eviction', () => {
    const manager = new SessionManager({ maxSessionsPerUser: 2 });
    const s1 = manager.create('u1', { title: 'One' });
    manager.create('u1', { title: 'Two' });
    expect(() => manager.create('u1')).toThrow(/Session limit/);

    expect(() => manager.get('u2', s1.id)).toThrow(/not found/i);
    expect(manager.list('u2')).toEqual([]);
    expect(manager.list('u1')).toHaveLength(2);
  });

  it('requires expectedVersion and leaves state untouched on illegal moves or persist errors', () => {
    let failWrites = false;
    const dir = mkdtempSync(join(tmpdir(), 'chess-sessions-'));
    try {
      const manager = new SessionManager({
        usersDir: dir,
        persist: (file, content) => {
          if (failWrites) throw new Error('disk full');
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, content);
        },
      });
      const created = manager.create('u1');
      const s2 = manager.playMove('u1', created.id, { expectedVersion: 1, san: 'e4' }, 'user');
      expect(s2.version).toBe(2);
      expect(s2.moves).toEqual(['e4']);

      // Stale expectedVersion -> 409 with latest state
      try {
        manager.playMove('u1', created.id, { expectedVersion: 1, san: 'e5' }, 'user');
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(HttpError);
        expect((err as HttpError).status).toBe(409);
        expect((err as HttpError).code).toBe('VERSION_CONFLICT');
        expect((err as HttpError).extra?.state).toMatchObject({ version: 2, moves: ['e4'] });
      }

      // Illegal move inside a batch must not mutate history or version
      expect(() =>
        manager.playMove(
          'u1',
          created.id,
          { expectedVersion: 2, moves: ['e5', 'Qh5', 'Ke7', 'Qxe5#', 'a6'] },
          'user',
        ),
      ).toThrow(/Illegal move/);
      expect(manager.get('u1', created.id)).toMatchObject({ version: 2, seq: 1, moves: ['e4'] });

      // Failed persist must not mutate memory, version, or seq
      failWrites = true;
      expect(() =>
        manager.playMove('u1', created.id, { expectedVersion: 2, san: 'e5' }, 'user'),
      ).toThrow(/disk full/);
      expect(manager.get('u1', created.id)).toMatchObject({ version: 2, seq: 1, moves: ['e4'] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps per-actor annotations bound to their own FEN without cross-actor relabeling', () => {
    const manager = new SessionManager();
    const s1 = manager.create('u1');

    // User annotates starting position
    const s2 = manager.setState(
      'u1',
      s1.id,
      {
        expectedVersion: s1.version,
        arrows: [{ from: 'e2', to: 'e4', color: 'green' }],
        highlights: [{ square: 'e4', color: 'yellow' }],
      },
      'user',
    );
    expect(s2.annotations.user.fen).toBe(s1.shownFen);
    expect(s2.annotations.user.arrows).toHaveLength(1);

    // Move to a new position, then agent writes its own annotations there
    const s3 = manager.playMove('u1', s1.id, { expectedVersion: s2.version, san: 'd4' }, 'agent');
    const s4 = manager.setState(
      'u1',
      s1.id,
      {
        expectedVersion: s3.version,
        arrows: [{ san: 'd5', color: 'blue', label: 'Classical' }],
      },
      'agent',
    );

    expect(s4.annotations.agent.fen).toBe(s3.shownFen);
    expect(s4.annotations.agent.arrows[0].from).toBe('d7');
    // User marks remain intact and still bound to the starting FEN (not relabeled to d4 FEN!)
    expect(s4.annotations.user.fen).toBe(s1.shownFen);
    expect(s4.annotations.user.arrows[0].from).toBe('e2');
  });

  it('anchors custom-FEN lines properly, supports explicit branching/rebasing, and preserves browsing ply on tip append', () => {
    const manager = new SessionManager();
    const s1 = manager.create('u1');

    // Import PGN with custom starting FEN + 2 sidebar lines (one from start, one from current)
    const pgn = `[SetUp "1"]\n[FEN "${CUSTOM_FEN}"]\n\n3. Bb5 a6`;
    const s2 = manager.setState(
      'u1',
      s1.id,
      {
        expectedVersion: s1.version,
        pgn,
        lines: [
          { id: 'from-start', label: '3. Bc4', from: 'start', moves: ['Bc4', 'Bc5'] },
          { id: 'from-cur', label: '4. Ba4', from: 'current', moves: ['Ba4', 'Nf6'] },
        ],
      },
      'agent',
    );
    expect(s2.startFen).toBe(CUSTOM_FEN);
    expect(s2.moves).toEqual(['Bb5', 'a6']);
    expect(s2.lines[0].baseFen).toBe(CUSTOM_FEN);
    expect(s2.lines[0].basePly).toBe(0);
    expect(s2.lines[1].basePly).toBe(2);

    // User steps back to ply 1; agent can append to tip via atPly === moves.length without truncating or moving user's ply
    const s3 = manager.navigate(
      'u1',
      s1.id,
      { expectedVersion: s2.version, action: 'ply', ply: 1 },
      'user',
    );
    expect(() =>
      manager.playMove('u1', s1.id, { expectedVersion: s3.version, san: 'Ba4' }, 'agent'),
    ).toThrow(/branch: true/);

    const s4 = manager.playMove(
      'u1',
      s1.id,
      { expectedVersion: s3.version, atPly: 2, san: 'Ba4' },
      'agent',
    );
    expect(s4.moves).toEqual(['Bb5', 'a6', 'Ba4']);
    expect(s4.ply).toBe(1); // User's browsing ply preserved!

    // User previews 'from-start' line and explicitly branches after step 1 (3. Bc4 Nf6)
    const s5 = manager.navigate(
      'u1',
      s1.id,
      { expectedVersion: s4.version, action: 'line', id: 'from-start', step: 1 },
      'user',
    );
    const s6 = manager.playMove(
      'u1',
      s1.id,
      { expectedVersion: s5.version, san: 'Nf6', branch: true },
      'user',
    );
    expect(s6.startFen).toBe(CUSTOM_FEN);
    expect(s6.moves).toEqual(['Bc4', 'Nf6']);
    expect(s6.activeLine).toBeNull();
  });

  it('resets cursors across restarts (even at exact last seq) and advances nextCursor past filtered events', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chess-cursor-'));
    try {
      const m1 = new SessionManager({ usersDir: dir, maxEventsRetained: 3 });
      const s = m1.create('u1');
      const s2 = m1.playMove('u1', s.id, { expectedVersion: s.version, san: 'e4' }, 'agent');

      // Filtering for actor=user sees 0 events, yet nextCursor advances to s2.cursor
      const filtered = await m1.readOrWaitEvents('u1', s.id, {
        since: `${m1.serverGen}:0`,
        waitMs: 0,
        actor: 'user',
        types: null,
      });
      expect(filtered.cursorReset).toBe(false);
      expect(filtered.events).toEqual([]);
      expect(filtered.nextCursor).toBe(s2.cursor);

      // Simulate server restart: new SessionManager gets a fresh serverGen
      const m2 = new SessionManager({ usersDir: dir });
      const afterRestart = await m2.readOrWaitEvents('u1', s.id, {
        since: s2.cursor,
        waitMs: 0,
        actor: 'any',
        types: null,
      });
      expect(afterRestart.cursorReset).toBe(true);
      expect(afterRestart.state.moves).toEqual(['e4']);
      expect(afterRestart.nextCursor).toBe(`${m2.serverGen}:0`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('preserves custom startFen when updating moves alone and skips corrupt session files on load', () => {
    const dir = mkdtempSync(join(tmpdir(), 'chess-corrupt-'));
    try {
      const m1 = new SessionManager({ usersDir: dir });
      const s = m1.create('u1');
      const s2 = m1.setState('u1', s.id, { expectedVersion: s.version, fen: CUSTOM_FEN }, 'user');
      // Replacing moves without fen must keep CUSTOM_FEN rather than resetting to standard startpos
      const s3 = m1.setState(
        'u1',
        s.id,
        { expectedVersion: s2.version, moves: ['Bb5', 'a6'] },
        'agent',
      );
      expect(s3.startFen).toBe(CUSTOM_FEN);
      expect(s3.moves).toEqual(['Bb5', 'a6']);
      expect(s3.userSide).toBe('white');

      const flipped = m1.navigate(
        'u1',
        s.id,
        { expectedVersion: s3.version, action: 'flip' },
        'user',
      );
      expect(flipped.orientation).toBe('black');
      expect(flipped.userSide).toBe('black');

      // Write a corrupt persisted session file alongside the valid one
      const corruptFile = join(dir, 'u1', 'sessions', 'bad12345.json');
      writeFileSync(
        corruptFile,
        JSON.stringify({
          id: 'bad12345',
          ownerId: 'u1',
          startFen: 'invalid-fen',
          moves: [],
          ply: 0,
        }),
      );
      const m2 = new SessionManager({ usersDir: dir });
      expect(m2.list('u1').map(item => item.id)).toEqual([s.id]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('extracts player names from PGN headers and persists explicit players', () => {
    const dir = mkdtempSync(join(tmpdir(), 'chess-players-'));
    try {
      const m1 = new SessionManager({ usersDir: dir });
      const s = m1.create('u1');
      expect(s.players).toEqual({});

      const fromPgn = m1.setState(
        'u1',
        s.id,
        {
          expectedVersion: s.version,
          pgn: '[White "OneSmolBoi"]\n[Black "BetterWhenCrispy"]\n\n1. d4 d5 2. c4 e6',
        },
        'user',
      );
      expect(fromPgn.players).toEqual({ white: 'OneSmolBoi', black: 'BetterWhenCrispy' });

      // Reload from disk to verify persistence
      const m2 = new SessionManager({ usersDir: dir });
      expect(m2.get('u1', s.id).players).toEqual({
        white: 'OneSmolBoi',
        black: 'BetterWhenCrispy',
      });

      // Loading a raw FEN resets players unless explicitly provided
      const fromFen = m2.setState(
        'u1',
        s.id,
        { expectedVersion: fromPgn.version, fen: CUSTOM_FEN },
        'user',
      );
      expect(fromFen.players).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports progressive agentStatus, preliminary/appendNotes, non-yanking notesPly, and TTL expiry', async () => {
    const manager = new SessionManager({ agentStatusTtlMs: 40 });
    try {
      const s = manager.create('u1');
      const s2 = manager.setState(
        'u1',
        s.id,
        { expectedVersion: s.version, moves: ['d4', 'd5', 'c4', 'e6'] },
        'user',
      );
      // User steps back to ply 2 while agent is analyzing ply 4
      const s3 = manager.navigate(
        'u1',
        s.id,
        { expectedVersion: s2.version, action: 'ply', ply: 2 },
        'user',
      );
      expect(s3.ply).toBe(2);

      // Phase 1: Agent posts quick preliminary take for ply 4 without yanking user from ply 2
      const draft = manager.setState(
        'u1',
        s.id,
        {
          expectedVersion: s3.version,
          notes: 'Quick take: **3. Nc3** is the main test.',
          notesPly: 4,
          agentStatus: 'Checking 3. Nc3 vs 3. Nf3 with Stockfish…',
        },
        'agent',
      );
      expect(draft.ply).toBe(2);
      expect(draft.notesPly).toBe(4);
      expect(draft.notesFen).toBe(s2.fen);
      expect(draft.notesStage).toBe('preliminary');
      expect(draft.agentStatus).toMatchObject({
        state: 'working',
        message: 'Checking 3. Nc3 vs 3. Nf3 with Stockfish…',
      });

      // Phase 2: Agent appends verified breakdown; agentStatus auto-clears and notesStage becomes final
      const final = manager.setState(
        'u1',
        s.id,
        {
          expectedVersion: draft.version,
          appendNotes: 'Stockfish confirms 3. Nc3 Nf6 4. Bg5 Be7 is best.',
        },
        'agent',
      );
      expect(final.ply).toBe(2);
      expect(final.notesPly).toBe(4);
      expect(final.notesFen).toBe(s2.fen);
      expect(final.notesStage).toBe('final');
      expect(final.agentStatus).toBeNull();
      expect(final.notes).toBe(
        'Quick take: **3. Nc3** is the main test.\n\nStockfish confirms 3. Nc3 Nf6 4. Bg5 Be7 is best.',
      );

      // Verify notes + appendNotes together is rejected
      expect(() =>
        manager.setState(
          'u1',
          s.id,
          { expectedVersion: final.version, notes: 'a', appendNotes: 'b' },
          'agent',
        ),
      ).toThrow(/Provide notes OR appendNotes/);

      // Verify working status auto-expires if agent never clears it
      const working = manager.setState(
        'u1',
        s.id,
        { expectedVersion: final.version, agentStatus: { state: 'working', message: 'Digging…' } },
        'agent',
      );
      expect(working.agentStatus?.state).toBe('working');
      await new Promise(resolve => setTimeout(resolve, 60));
      expect(manager.get('u1', s.id).agentStatus).toBeNull();
    } finally {
      manager.dispose();
    }
  });

  it('records messages with board context, wakes /events waiters, delivers & retries webhooks without leaking secrets', async () => {
    const deliveries: Array<{ url: string; secret?: string; text: string; arrows: number }> = [];
    let shouldFail = true;
    const manager = new SessionManager({
      allowLoopbackWebhooks: true,
      webhookDeliver: async (target, payload) => {
        deliveries.push({
          url: target.url,
          secret: target.secret,
          text: payload.message.text,
          arrows: payload.message.userArrows.length,
        });
        if (shouldFail) return { ok: false, httpStatus: 503, error: 'Webhook returned HTTP 503' };
        return { ok: true, httpStatus: 200 };
      },
    });

    try {
      const s = manager.create('u1');
      manager.setState(
        'u1',
        s.id,
        {
          expectedVersion: s.version,
          moves: ['d4', 'd5', 'c4'],
          arrows: [{ san: 'e6', color: 'green' }],
        },
        'user',
      );

      // Register webhook (simulating agent self-registration)
      const withHook = manager.setWebhook('u1', s.id, {
        url: 'https://connect.t3.code/wh/mysecretbearertoken9f2a',
        secret: 'hmac-secret-123',
        label: 'T3 Code',
      });
      expect(withHook.webhook).toMatchObject({
        configured: true,
        label: 'T3 Code',
        urlPreview: 'https://connect.t3.code/wh/…9f2a',
        hasSecret: true,
      });
      // Secret & raw URL token are never serialized on SessionState
      const rawJson = JSON.stringify(withHook);
      expect(rawJson).not.toContain('hmac-secret-123');
      expect(rawJson).not.toContain('mysecretbearertoken');

      // Start an events waiter for message events
      const waitPromise = manager.readOrWaitEvents('u1', s.id, {
        since: withHook.cursor,
        waitMs: 5000,
        actor: 'user',
        types: new Set(['message']),
      });

      // User sends message with a cited excerpt (first webhook attempt fails with 503)
      const afterMsg = manager.sendMessage(
        'u1',
        s.id,
        {
          expectedVersion: withHook.version,
          text: 'Why not 2...e6 here?',
          citations: ['Play 2...e6 to reinforce d5'],
        },
        'user',
      );
      expect(afterMsg.messages).toHaveLength(1);
      expect(afterMsg.messages[0]).toMatchObject({
        text: 'Why not 2...e6 here?',
        citations: ['Play 2...e6 to reinforce d5'],
        context: {
          ply: 3,
          positionLabel: '2. c4',
          userArrows: [{ from: 'e7', to: 'e6' }],
        },
        delivery: { status: 'sending' },
      });

      const waited = await waitPromise;
      expect(waited.timedOut).toBe(false);
      expect(waited.events).toHaveLength(1);
      expect(waited.events[0]?.type).toBe('message');

      // Let async delivery settle to failed state
      await new Promise(resolve => setTimeout(resolve, 20));
      const failedState = manager.get('u1', s.id);
      expect(failedState.messages[0]?.delivery).toMatchObject({
        status: 'failed',
        httpStatus: 503,
      });
      expect(failedState.webhook?.lastStatus).toBe('failed');

      // Retry delivery succeeds
      shouldFail = false;
      manager.retryMessageDelivery('u1', s.id, afterMsg.messages[0]!.id);
      await new Promise(resolve => setTimeout(resolve, 20));
      const deliveredState = manager.get('u1', s.id);
      expect(deliveredState.messages[0]?.delivery).toMatchObject({
        status: 'delivered',
        httpStatus: 200,
      });
      expect(deliveredState.webhook?.lastStatus).toBe('delivered');
      expect(deliveries).toHaveLength(2);
      expect(deliveries[1]).toMatchObject({
        secret: 'hmac-secret-123',
        text: 'Why not 2...e6 here?',
        arrows: 1,
      });

      // Clearing board clears messages while keeping webhook connected
      const cleared = manager.setState(
        'u1',
        s.id,
        { expectedVersion: deliveredState.version, clear: true },
        'user',
      );
      expect(cleared.messages).toEqual([]);
      expect(cleared.webhook?.configured).toBe(true);

      // Disconnect webhook
      const disconnected = manager.deleteWebhook('u1', s.id);
      expect(disconnected.webhook).toBeNull();
    } finally {
      manager.dispose();
    }
  });

  it('tracks chronological per-reply noteEntries with independent base positions', () => {
    const manager = new SessionManager();
    const s = manager.create('u1');
    const s2 = manager.setState(
      'u1',
      s.id,
      {
        expectedVersion: s.version,
        moves: ['d4', 'Nf6', 'c4', 'c5', 'd5', 'b5', 'cxb5', 'a6', 'bxa6'],
        notes: 'Initial overview of the Benko Gambit after 5. bxa6.',
        lines: [
          {
            id: 'nxb5',
            label: '6. Nxb5 Qa5+',
            moves: ['Bxa6', 'Nc3', 'g6', 'e4', 'Bxf1', 'Kxf1'],
          },
        ],
      },
      'agent',
    );
    expect(s2.noteEntries).toHaveLength(1);
    expect(s2.noteEntries[0]).toMatchObject({
      markdown: 'Initial overview of the Benko Gambit after 5. bxa6.',
      position: { ply: 9, label: '5. bxa6', activeLine: null },
    });

    // User steps into sidebar line and asks a question from there
    const s3 = manager.navigate(
      'u1',
      s.id,
      { expectedVersion: s2.version, action: 'line', id: 'nxb5', step: 2 },
      'user',
    );
    const s4 = manager.sendMessage(
      'u1',
      s.id,
      { expectedVersion: s3.version, text: 'Wait, what about Nc3 here?' },
      'user',
    );
    // User browses back to ply 4 while agent is thinking
    const s5 = manager.navigate(
      'u1',
      s.id,
      { expectedVersion: s4.version, action: 'ply', ply: 4 },
      'user',
    );

    // Agent replies via appendNotes with a leading --- divider; reply anchors to user's asked position
    const s6 = manager.setState(
      'u1',
      s.id,
      {
        expectedVersion: s5.version,
        appendNotes: '---\n\n**Great catch!** In this line Nc3 is key.',
      },
      'agent',
    );
    expect(s6.noteEntries).toHaveLength(2);
    expect(s6.noteEntries[1]!.markdown).toBe('**Great catch!** In this line Nc3 is key.');
    expect(s6.noteEntries[1]!.position).toMatchObject({
      fen: s3.shownFen,
      activeLine: { id: 'nxb5', step: 2 },
      label: '6. Nxb5 Qa5+ · 6. Nc3',
    });
    // Reply timestamp strictly follows the user message that prompted it
    expect(s6.noteEntries[1]!.at > s4.messages[0]!.at).toBe(true);
    // Entry 0 keeps its own original base position intact
    expect(s6.noteEntries[0]!.position).toMatchObject({
      ply: 9,
      label: '5. bxa6',
      activeLine: null,
    });
  });

  it('supports multi-step Fog-of-War quizzes with hints, tailored feedback, auto-replies, and reveal/dismiss', () => {
    const manager = new SessionManager();
    const s = manager.create('u1');
    // Benko 6. Nxb5 Qa5+ after White blunders 8. e4??
    const s2 = manager.setState(
      'u1',
      s.id,
      {
        expectedVersion: s.version,
        orientation: 'black',
        moves: [
          'd4',
          'Nf6',
          'c4',
          'c5',
          'd5',
          'b5',
          'cxb5',
          'a6',
          'Nc3',
          'axb5',
          'Nxb5',
          'Qa5+',
          'Nc3',
          'd6',
          'e4',
        ],
        quiz: {
          prompt: 'White just blundered 8. e4?? — punish the pin on c3!',
          solution: ['Nxe4', 'Bd2', 'Nxd2', 'Qxd2'],
          alternatives: [
            { san: 'g6', verdict: 'wrong', feedback: 'Too slow — lets White unpin with 9. Bd2.' },
          ],
          hints: ['Look at the c3 knight on the e1-a5 diagonal.'],
          solutionNote: '8...Nxe4! wins a clean pawn because Nc3 is pinned to Ke1.',
        },
      },
      'agent',
    );
    expect(s2.quiz).toMatchObject({
      status: 'active',
      side: 'black',
      fogOfWar: true,
      step: 0,
      solutionMoves: ['Nxe4', 'Bd2', 'Nxd2', 'Qxd2'],
    });

    // Request a hint
    const s3 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s2.version, action: 'hint' },
      'user',
    );
    expect(s3.quiz?.hintsRevealed).toBe(1);

    // Wrong pre-listed move returns tailored feedback and stays on step 0
    const s4 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s3.version, action: 'attempt', san: 'g6' },
      'user',
    );
    expect(s4.quiz?.step).toBe(0);
    expect(s4.quiz?.attempts[0]).toMatchObject({
      san: 'g6',
      verdict: 'wrong',
      feedback: 'Too slow — lets White unpin with 9. Bd2.',
    });

    // Unexpected legal move is recorded without advancing
    const s5 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s4.version, action: 'attempt', san: 'e6' },
      'user',
    );
    expect(s5.quiz?.step).toBe(0);
    expect(s5.quiz?.attempts[1]).toMatchObject({ san: 'e6', verdict: 'unexpected' });

    // Correct first move plays Nxe4 + opponent auto-reply Bd2 and advances to step 1
    const s6 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s5.version, action: 'attempt', san: 'Nxe4' },
      'user',
    );
    expect(s6.quiz?.step).toBe(1);
    expect(s6.quiz?.status).toBe('active');
    expect(s6.quiz?.playedMoves).toEqual(['Nxe4', 'Bd2']);

    // Correct second move solves the quiz (preserving fogOfWar config for Try Again)
    const s7 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s6.version, action: 'attempt', san: 'Nxd2' },
      'user',
    );
    expect(s7.quiz?.status).toBe('solved');
    expect(s7.quiz?.fogOfWar).toBe(true);
    expect(s7.quiz?.playedMoves).toEqual(['Nxe4', 'Bd2', 'Nxd2', 'Qxd2']);

    // Resetting restores active status, Fog of War, and clears hints/attempts
    const s7Reset = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s7.version, action: 'reset' },
      'user',
    );
    expect(s7Reset.quiz).toMatchObject({
      status: 'active',
      fogOfWar: true,
      step: 0,
      hintsRevealed: 0,
      playedMoves: [],
      attempts: [],
    });

    // Dismiss clears quiz cleanly without touching mainline moves
    const s8 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s7Reset.version, action: 'dismiss' },
      'user',
    );
    expect(s8.quiz).toBeNull();
    expect(s8.moves).toHaveLength(15);
  });

  it('commits moves cleanly from a jumped historical baseFen even after mainline diverged', () => {
    const manager = new SessionManager();
    const s = manager.create('u1');
    // Mainline anchored at 1. d4 Nf6 2. c4 c5 3. d5 b5
    const s2 = manager.setState(
      'u1',
      s.id,
      {
        expectedVersion: s.version,
        moves: ['d4', 'Nf6', 'c4', 'c5', 'd5', 'b5'],
      },
      'agent',
    );
    // Suppose a reply was anchored at a custom Move-8 Black FEN where 8...Nxe4 is legal
    const move8BlackFen = 'rnbqk2r/p3ppbp/3p1np1/1ppP4/2P1P3/1PN5/P4PPP/R1BQKBNR b KQkq - 0 8';

    // User plays a move from that jumped custom FEN while mainline is still at ply 6 (White to move)
    const afterCustom = manager.playMove(
      'u1',
      s.id,
      {
        expectedVersion: s2.version,
        moves: ['Nxe4'],
        branch: true,
        atPly: s2.ply,
        baseFen: move8BlackFen,
      },
      'user',
    );
    expect(afterCustom.startFen).toBe(move8BlackFen);
    expect(afterCustom.moves).toEqual(['Nxe4']);
    expect(afterCustom.ply).toBe(1);
    expect(afterCustom.turn).toBe('white');
    // Original anchor is preserved so Reset returns to the agent's anchor
    expect(afterCustom.anchor.moves).toEqual(['d4', 'Nf6', 'c4', 'c5', 'd5', 'b5']);

    // Playing from a baseFen that matches an anchor ply restores the anchor move prefix
    const afterAnchorBranch = manager.playMove(
      'u1',
      s.id,
      {
        expectedVersion: afterCustom.version,
        moves: ['Nf3'],
        branch: true,
        atPly: 0,
        baseFen: s2.fen,
      },
      'user',
    );
    expect(afterAnchorBranch.startFen).toBe(s2.startFen);
    expect(afterAnchorBranch.moves).toEqual(['d4', 'Nf6', 'c4', 'c5', 'd5', 'b5', 'Nf3']);
    expect(afterAnchorBranch.ply).toBe(7);
  });
});
