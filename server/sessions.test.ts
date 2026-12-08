import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HttpError } from './http.ts';
import { SessionManager } from './sessions.ts';

const CUSTOM_FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';

describe('SessionManager', () => {
  it('isolates sessions per user', () => {
    const manager = new SessionManager({ maxSessionsPerUser: 2 });
    const s1 = manager.create('u1', { title: 'One' });
    expect(() => manager.get('u2', s1.id)).toThrow(/not found/i);
    expect(manager.list('u2')).toEqual([]);
    expect(manager.list('u1')).toHaveLength(1);
  });

  it('deletes the least recently changed idle session at the limit', async () => {
    const manager = new SessionManager({ maxSessionsPerUser: 2 });
    const tick = () => new Promise(resolve => setTimeout(resolve, 5));
    const one = manager.create('u1', { title: 'One' });
    await tick();
    const two = manager.create('u1', { title: 'Two' });
    await tick();
    // Changing One makes Two the least recently used.
    manager.playMove('u1', one.id, { expectedVersion: 1, san: 'e4' }, 'user');
    await tick();
    const three = manager.create('u1', { title: 'Three' });
    expect(manager.list('u1').map(s => s.id)).toEqual([three.id, one.id]);
    expect(() => manager.get('u1', two.id)).toThrow(/not found/i);
    // Other users' sessions are never touched.
    manager.create('u2');
    expect(manager.list('u1')).toHaveLength(2);
  });

  it('never deletes a session that is open, and refuses when all of them are', () => {
    const manager = new SessionManager({ maxSessionsPerUser: 2 });
    const one = manager.create('u1', { title: 'One' });
    const two = manager.create('u1', { title: 'Two' });
    const close1 = manager.subscribe('u1', one.id, { send: () => {}, close: () => {} });
    manager.create('u1', { title: 'Three' });
    expect(() => manager.get('u1', two.id)).toThrow(/not found/i);
    expect(manager.get('u1', one.id).id).toBe(one.id);
    const three = manager.list('u1').find(s => s.title === 'Three')!;
    const close3 = manager.subscribe('u1', three.id, { send: () => {}, close: () => {} });
    expect(() => manager.create('u1')).toThrow(/Session limit/);
    close1();
    close3();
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
            {
              san: 'Nbd7',
              verdict: 'good',
              feedback: 'Playable development, but you can win material right away!',
            },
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

    // Good (playable alternative) move records positive feedback without solving or advancing
    const s5Good = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s5.version, action: 'attempt', san: 'Nbd7' },
      'user',
    );
    expect(s5Good.quiz?.step).toBe(0);
    expect(s5Good.quiz?.status).toBe('active');
    expect(s5Good.quiz?.playedMoves).toEqual([]);
    expect(s5Good.quiz?.attempts[2]).toMatchObject({
      san: 'Nbd7',
      verdict: 'good',
      feedback: 'Playable development, but you can win material right away!',
    });

    // Correct first move plays Nxe4 + opponent auto-reply Bd2 and advances to step 1
    const s6 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s5Good.version, action: 'attempt', san: 'Nxe4' },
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
    expect(s8.quizSet).toBeNull();
    expect(s8.moves).toHaveLength(15);
  });

  it('toggles "From move 1" across a quiz set and restores the original quizzes', () => {
    const manager = new SessionManager();
    const s = manager.create('u1');
    const s2 = manager.setState(
      'u1',
      s.id,
      {
        expectedVersion: s.version,
        quizzes: [
          {
            prompt: 'Punish 3. Nxe5?',
            moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Nxe5'],
            solution: ['Nxe5'],
          },
          {
            prompt: 'Strike the center in the Sicilian',
            moves: ['e4', 'c5', 'Nf3', 'd6'],
            solution: ['d4', 'cxd4', 'Nxd4'],
          },
        ],
      },
      'agent',
    );
    const solved = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s2.version, action: 'attempt', san: 'Nxe5' },
      'user',
    );
    expect(solved.quiz?.status).toBe('solved');

    const on = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: solved.version, action: 'fromStart', enabled: true },
      'user',
    );
    expect(on.quizSet?.fromStart).toBe(true);
    // Black quiz: White's 1. e4 stays as the lead-in; Black plays 1...e5 and 2...Nc6 first.
    const black = on.quizSet!.items[0]!;
    expect(black.status).toBe('solved');
    expect(black.baseLabel).toBe('After 1. e4');
    expect(black.leadMoves).toEqual(['e4']);
    expect(black.steps.map(step => step.answers[0]!.san)).toEqual(['e5', 'Nc6', 'Nxe5']);
    expect(black.solutionMoves).toEqual(['e5', 'Nf3', 'Nc6', 'Nxe5', 'Nxe5']);
    expect(black.playedMoves).toEqual(['e5', 'Nf3', 'Nc6', 'Nxe5', 'Nxe5']);
    expect(black.step).toBe(3);
    expect(black.attempts[0]).toMatchObject({ step: 2, san: 'Nxe5' });
    // White quiz starts at the initial position.
    const white = on.quizSet!.items[1]!;
    expect(white.baseLabel).toBe('Start');
    expect(white.leadMoves).toBeUndefined();
    expect(white.steps.map(step => step.answers[0]!.san)).toEqual(['e4', 'Nf3', 'd4', 'Nxd4']);

    const selected = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: on.version, action: 'select', index: 1 },
      'user',
    );
    const e4 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: selected.version, action: 'attempt', san: 'e4' },
      'user',
    );
    expect(e4.quiz?.playedMoves).toEqual(['e4', 'c5']);
    expect(e4.quiz?.step).toBe(1);

    const off = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: e4.version, action: 'fromStart', enabled: false },
      'user',
    );
    expect(off.quizSet?.fromStart).toBeUndefined();
    const restoredBlack = off.quizSet!.items[0]!;
    expect(restoredBlack).toMatchObject({
      status: 'solved',
      baseLabel: 'After 3. Nxe5',
      leadMoves: ['e4', 'e5', 'Nf3', 'Nc6', 'Nxe5'],
      solutionMoves: ['Nxe5'],
      playedMoves: ['Nxe5'],
      step: 1,
    });
    expect(restoredBlack.fromStart).toBeUndefined();
    expect(restoredBlack.attempts[0]).toMatchObject({ step: 0, san: 'Nxe5' });
    // The unfinished quiz restarts at its original position.
    expect(off.quiz).toMatchObject({
      status: 'active',
      step: 0,
      playedMoves: [],
      solutionMoves: ['d4', 'cxd4', 'Nxd4'],
      baseLabel: 'After 2...d6',
    });
    expect(off.quiz?.steps).toHaveLength(2);
  });

  it('supports multi-quiz decks with lead-in moves, next/select navigation, and mid-drill coach replies', () => {
    const manager = new SessionManager();
    const s = manager.create('u1');

    const s2 = manager.setState(
      'u1',
      s.id,
      {
        expectedVersion: s.version,
        quizTitle: 'Opening tactics',
        quizzes: [
          {
            prompt: 'Punish 3. Nxe5?',
            moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Nxe5'],
            solution: ['Nxe5'],
            hints: ['Just recapture!'],
            fogOfWar: true,
          },
          {
            prompt: 'Develop with tempo against the queen',
            moves: ['e4', 'e5', 'Qh5'],
            solution: ['Nc6'],
            fogOfWar: true,
          },
          {
            prompt: 'Strike the center in the Sicilian',
            moves: ['e4', 'c5', 'Nf3', 'd6'],
            solution: ['d4', 'cxd4', 'Nxd4'],
            fogOfWar: true,
          },
        ],
      },
      'agent',
    );

    expect(s2.quizSet).toMatchObject({
      title: 'Opening tactics',
      current: 0,
    });
    expect(s2.quizSet?.items).toHaveLength(3);
    expect(s2.quiz?.prompt).toBe('Punish 3. Nxe5?');
    expect(s2.quiz?.leadMoves).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Nxe5']);
    expect(s2.quiz?.baseLabel).toBe('After 3. Nxe5');

    // Solve quiz 1
    const s3 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s2.version, action: 'attempt', san: 'Nxe5' },
      'user',
    );
    expect(s3.quiz?.status).toBe('solved');
    expect(s3.quizSet?.items[0]?.status).toBe('solved');

    // Advance to quiz 2 via 'next'
    const s4 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s3.version, action: 'next' },
      'user',
    );
    expect(s4.quizSet?.current).toBe(1);
    expect(s4.quiz?.prompt).toBe('Develop with tempo against the queen');
    expect(s4.quiz?.leadMoves).toEqual(['e4', 'e5', 'Qh5']);

    // Mid-drill coach reply (omitting quiz/quizzes) preserves the remaining queue intact
    const s5 = manager.setState(
      'u1',
      s.id,
      {
        expectedVersion: s4.version,
        notes: 'Good question — 2...g6? runs into 3. Qxe5+ winning the rook!',
      },
      'agent',
    );
    expect(s5.quizSet?.current).toBe(1);
    expect(s5.quizSet?.items).toHaveLength(3);
    expect(s5.quizSet?.items[0]?.status).toBe('solved');
    expect(s5.quiz?.status).toBe('active');

    // Jump back to review quiz 1 via 'select'
    const s6 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s5.version, action: 'select', index: 0 },
      'user',
    );
    expect(s6.quizSet?.current).toBe(0);
    expect(s6.quiz?.status).toBe('solved');

    // Calling 'next' from solved quiz 1 jumps to next active quiz (index 1)
    const s7 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s6.version, action: 'next' },
      'user',
    );
    expect(s7.quizSet?.current).toBe(1);

    // Reveal quiz 2 and advance to quiz 3
    const s8 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s7.version, action: 'reveal' },
      'user',
    );
    expect(s8.quiz?.status).toBe('revealed');
    const s9 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s8.version, action: 'next' },
      'user',
    );
    expect(s9.quizSet?.current).toBe(2);
    expect(s9.quiz?.prompt).toBe('Strike the center in the Sicilian');

    // Dismiss clears the whole set while retaining quizContextLines for post-quiz debrief hovering
    const s10 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s9.version, action: 'dismiss' },
      'user',
    );
    expect(s10.quiz).toBeNull();
    expect(s10.quizSet).toBeNull();
    expect(s10.quizContextLines).toHaveLength(3);
    expect(s10.quizContextLines?.[0]?.moves).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Nxe5', 'Nxe5']);
    expect(s10.quizContextLines?.[2]?.moves).toEqual([
      'e4',
      'c5',
      'Nf3',
      'd6',
      'd4',
      'cxd4',
      'Nxd4',
    ]);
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

  it('anchors sidebar lines where they leave the game instead of at move 1', () => {
    const manager = new SessionManager();
    const s = manager.create('u1');
    const game =
      'd4 e6 Nf3 d5 c4 c5 cxd5 exd5 g3 Nf6 Bg2 Bg4 Ne5 Bh5 O-O Bd6 Qa4+ Nbd7 Nxd7 Qxd7 Qxd7+ Nxd7 Bxd5 Rb8 dxc5 Bxc5 Nc3 Bb4 Bf4 Rd8 Bxb7 Bxc3 bxc3 O-O e3 Nb6 Bc7 Rd7 Bxb6 Rxb7'.split(
        ' ',
      );
    const s2 = manager.setState(
      'u1',
      s.id,
      {
        expectedVersion: s.version,
        moves: game,
        lines: [
          // Follows the game for 34 plies, then branches.
          {
            id: 'bc7',
            label: '18. Bc7 while d7 is occupied',
            from: 'start',
            moves: [...game.slice(0, 34), 'Bc7', 'Rde8', 'Bd6', 'Rxe2', 'Bxf8', 'Kxf8', 'Rfe1'],
          },
          {
            id: 'qa4',
            label: 'After 7...Bh5 · 8. Qa4+ immediately',
            from: 'start',
            moves: [...game.slice(0, 14), 'Qa4+', 'Nc6', 'Nc3', 'Qd6', 'Bg5'],
          },
          // Only repeats game moves: no branch point, so the tail is kept.
          { id: 'game', label: 'Game · 19...Rd7', from: 'start', moves: game },
          // Explicit anchor, without moving the board.
          { id: 'at-ply', label: '18. Bc7', from: { ply: 34 }, moves: ['Bc7', 'Rde8'] },
          // Shares nothing with the game: stays a from-start line.
          { id: 'other', label: '1. e4', from: 'start', moves: ['e4', 'e5'] },
          { id: 'tip', label: '21. Bd4', moves: ['Bd4'] },
        ],
      },
      'agent',
    );
    const byId = Object.fromEntries(s2.lines.map(line => [line.id, line]));

    expect(byId.bc7).toMatchObject({ from: 'ply', basePly: 34, baseLabel: '17...O-O' });
    expect(byId.bc7.moves).toEqual(['Bc7', 'Rde8', 'Bd6', 'Rxe2', 'Bxf8', 'Kxf8', 'Rfe1']);
    expect(byId.qa4).toMatchObject({ from: 'ply', basePly: 14, baseLabel: '7...Bh5' });
    expect(byId.qa4.moves).toEqual(['Qa4+', 'Nc6', 'Nc3', 'Qd6', 'Bg5']);
    expect(byId.game).toMatchObject({ from: 'ply', basePly: 36, baseLabel: '18...Nb6' });
    expect(byId.game.moves).toEqual(['Bc7', 'Rd7', 'Bxb6', 'Rxb7']);
    expect(byId['at-ply']).toMatchObject({ from: 'ply', basePly: 34, baseLabel: '17...O-O' });
    expect(byId['at-ply'].baseFen).toBe(byId.bc7.baseFen);
    expect(byId.other).toMatchObject({ from: 'start', basePly: 0, moves: ['e4', 'e5'] });
    expect(byId.other.baseLabel).toBeUndefined();
    expect(byId.tip).toMatchObject({ from: 'current', basePly: 40, baseLabel: '20...Rxb7' });

    // Posting lines never moves the board.
    expect(s2.ply).toBe(40);

    // Step 0 of an anchored line shows its base position; playing on from it rejoins the game there.
    const atBase = manager.setState(
      'u1',
      s.id,
      { expectedVersion: s2.version, activeLine: { id: 'bc7', step: 0 } },
      'user',
    );
    expect(atBase.shownFen).toBe(byId.bc7.baseFen);
    const stepped = manager.setState(
      'u1',
      s.id,
      { expectedVersion: atBase.version, activeLine: { id: 'bc7', step: 1 } },
      'user',
    );
    const branched = manager.playMove(
      'u1',
      s.id,
      { expectedVersion: stepped.version, san: 'Rde8', branch: true },
      'user',
    );
    expect(branched.moves).toEqual([...game.slice(0, 34), 'Bc7', 'Rde8']);

    for (const from of [{ ply: 41 }, { ply: -1 }, { ply: 1.5 }, {}, 'middle', 3]) {
      expect(() =>
        manager.setState(
          'u1',
          s.id,
          { expectedVersion: branched.version, lines: [{ label: 'x', from, moves: ['e4'] }] },
          'agent',
        ),
      ).toThrow(/line\.from/);
    }
  });

  it('prevents coach reply position drift when the user branches the mainline while waiting', () => {
    const manager = new SessionManager();
    const s = manager.create('u1');

    // Coach sets up 1. d4 Nf6 2. c4 c5 with sidebar lines for 3. Nf3 and 3. Nc3
    const s2 = manager.setState(
      'u1',
      s.id,
      {
        expectedVersion: s.version,
        moves: ['d4', 'Nf6', 'c4', 'c5'],
        lines: [
          {
            id: 'nf3-line',
            label: '3. Nf3 cxd4 4. Nxd4 e5!',
            moves: ['Nf3', 'cxd4', 'Nxd4', 'e5'],
          },
          {
            id: 'nc3-line',
            label: '3. Nc3 cxd4 4. Qxd4 Nc6!',
            moves: ['Nc3', 'cxd4', 'Qxd4', 'Nc6'],
          },
        ],
      },
      'agent',
    );

    // User plays 3. Nf3 cxd4 4. Nxd4 on the mainline (ply 7) and asks about 4...Nc6
    const afterNf3 = manager.playMove(
      'u1',
      s.id,
      { expectedVersion: s2.version, moves: ['Nf3', 'cxd4', 'Nxd4'] },
      'user',
    );
    const nxd4Fen = afterNf3.shownFen;
    const afterMsg = manager.sendMessage(
      'u1',
      s.id,
      { expectedVersion: afterNf3.version, text: 'Is 4...Nc6 good here?' },
      'user',
    );
    const msgId = afterMsg.messages[0]!.id;
    expect(afterMsg.messages[0]!.context.ply).toBe(7);
    expect(afterMsg.messages[0]!.context.positionLabel).toBe('4. Nxd4');

    // While waiting for coach, user jumps back to ply 4 and branches into 3. Nc3 cxd4 4. Qxd4 (also ply 7!)
    const atPly4 = manager.navigate(
      'u1',
      s.id,
      { expectedVersion: afterMsg.version, action: 'ply', ply: 4 },
      'user',
    );
    const afterNc3 = manager.playMove(
      'u1',
      s.id,
      { expectedVersion: atPly4.version, moves: ['Nc3', 'cxd4', 'Qxd4'], branch: true },
      'user',
    );
    expect(afterNc3.ply).toBe(7);
    expect(afterNc3.shownFen).not.toBe(nxd4Fen);

    // 1) Legacy agent passing notesPly: 7 still stays anchored to 4. Nxd4 (drift guard!)
    const replyViaPly = manager.setState(
      'u1',
      s.id,
      {
        expectedVersion: afterNc3.version,
        notes: 'Yes, 4...Nc6 transposes cleanly to your Accelerated Dragon!',
        notesStage: 'preliminary',
        notesPly: 7,
      },
      'agent',
    );
    const entry1 = replyViaPly.noteEntries[replyViaPly.noteEntries.length - 1]!;
    expect(entry1.position.fen).toBe(nxd4Fen);
    expect(entry1.position.label).toBe('4. Nxd4');
    expect(entry1.position.activeLine).toEqual({ id: 'nf3-line', step: 3 });

    // 2) Revising preliminary notes with final `notes` (without notesPly/notesFen) preserves the anchor
    const replyFinal = manager.setState(
      'u1',
      s.id,
      {
        expectedVersion: replyViaPly.version,
        notes: 'Verified: 4...Nc6 5. Nc3 g6 lands directly in your Maroczy Bind.',
        notesStage: 'final',
      },
      'agent',
    );
    const entryFinal = replyFinal.noteEntries[replyFinal.noteEntries.length - 1]!;
    expect(entryFinal.position.fen).toBe(nxd4Fen);
    expect(entryFinal.position.label).toBe('4. Nxd4');

    // 3) Explicit replyToMessageId anchors directly to that message even after another user message
    const afterMsg2 = manager.sendMessage(
      'u1',
      s.id,
      { expectedVersion: replyFinal.version, text: 'What about 4. Qxd4?' },
      'user',
    );
    const replyExplicit = manager.setState(
      'u1',
      s.id,
      {
        expectedVersion: afterMsg2.version,
        replyToMessageId: msgId,
        notes: 'Extra note about your earlier 4. Nxd4 question.',
      },
      'agent',
    );
    const entryExplicit = replyExplicit.noteEntries[replyExplicit.noteEntries.length - 1]!;
    expect(entryExplicit.replyToMessageId).toBe(msgId);
    expect(entryExplicit.position.fen).toBe(nxd4Fen);
    expect(entryExplicit.position.label).toBe('4. Nxd4');
    expect(entryExplicit.position.activeLine).toEqual({ id: 'nf3-line', step: 3 });

    // 4) Explicit notesFen resolves to the matching message/sidebar line label instead of generic Move 4
    const replyViaFen = manager.setState(
      'u1',
      s.id,
      {
        expectedVersion: replyExplicit.version,
        notesFen: nxd4Fen,
        appendNotes: 'One more nuance after 4. Nxd4.',
      },
      'agent',
    );
    const entryViaFen = replyViaFen.noteEntries[replyViaFen.noteEntries.length - 1]!;
    expect(entryViaFen.position.fen).toBe(nxd4Fen);
    expect(entryViaFen.position.label).toBe('4. Nxd4');
    expect(entryViaFen.position.activeLine).toEqual({ id: 'nf3-line', step: 3 });
  });

  it('scopes quiz hints per step without spoiling future moves and auto-maps 1-to-1 top-level hints', () => {
    const manager = new SessionManager();
    const s = manager.create('u1');

    // Explicit per-step hints on a 2-step quiz
    const s2 = manager.setState(
      'u1',
      s.id,
      {
        expectedVersion: s.version,
        quiz: {
          prompt: 'Play the 2-move central sequence',
          moves: ['d4', 'Nf6', 'c4'],
          steps: [
            {
              answers: [{ san: 'c5', verdict: 'correct', reply: 'd5' }],
              hints: ['Strike the center on the c-file.', 'Push c7-c5!'],
            },
            {
              answers: [{ san: 'b5', verdict: 'correct' }],
              hint: 'Launch the Benko wing gambit!',
            },
          ],
        },
      },
      'agent',
    );

    expect(s2.quiz?.steps[0]?.hints).toEqual(['Strike the center on the c-file.', 'Push c7-c5!']);
    expect(s2.quiz?.steps[0]?.hintsRevealed).toBe(0);
    expect(s2.quiz?.steps[1]?.hints).toEqual(['Launch the Benko wing gambit!']);
    expect(s2.quiz?.steps[1]?.hintsRevealed).toBe(0);

    // Solve step 0 without using any hints
    const s3 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s2.version, action: 'attempt', san: 'c5' },
      'user',
    );
    expect(s3.quiz?.step).toBe(1);

    // Ask for a hint on step 1 — reveals step 1's hint directly, leaving step 0 untouched
    const s4 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s3.version, action: 'hint' },
      'user',
    );
    expect(s4.quiz?.steps[0]?.hintsRevealed).toBe(0);
    expect(s4.quiz?.steps[1]?.hintsRevealed).toBe(1);
    expect(s4.quiz?.hintsRevealed).toBe(1);

    // Asking for another hint on step 1 does NOT leak or exceed step 1's hints
    const s5 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s4.version, action: 'hint' },
      'user',
    );
    expect(s5.quiz?.steps[1]?.hintsRevealed).toBe(1);
    expect(s5.quiz?.hintsRevealed).toBe(1);

    // Reset clears per-step hintsRevealed too
    const s6 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s5.version, action: 'reset' },
      'user',
    );
    expect(s6.quiz?.hintsRevealed).toBe(0);
    expect(s6.quiz?.steps[0]?.hintsRevealed).toBe(0);
    expect(s6.quiz?.steps[1]?.hintsRevealed).toBe(0);

    // Shorthand `solution` + top-level `hints` (1 per step) auto-maps 1-to-1 to steps
    const s7 = manager.setState(
      'u1',
      s.id,
      {
        expectedVersion: s6.version,
        quiz: {
          prompt: 'Auto-mapped hints test',
          moves: ['d4', 'Nf6', 'c4'],
          solution: ['c5', 'd5', 'b5'],
          hints: ['First move hint', 'Second move hint'],
        },
      },
      'agent',
    );
    expect(s7.quiz?.steps[0]?.hints).toEqual(['First move hint']);
    expect(s7.quiz?.steps[1]?.hints).toEqual(['Second move hint']);

    // Clicking hint twice on step 0 cannot spoil step 1's hint
    const s8 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s7.version, action: 'hint' },
      'user',
    );
    const s9 = manager.quizAction(
      'u1',
      s.id,
      { expectedVersion: s8.version, action: 'hint' },
      'user',
    );
    expect(s9.quiz?.steps[0]?.hintsRevealed).toBe(1);
    expect(s9.quiz?.steps[1]?.hintsRevealed).toBe(0);
  });

  it('persists, validates, and clears hidden contextLines without cluttering sidebar lines', () => {
    const manager = new SessionManager();
    const s = manager.create('u1', { title: 'Multi-opening debrief' });

    const s2 = manager.setState(
      'u1',
      s.id,
      {
        expectedVersion: s.version,
        contextLines: [
          { id: 'benko-f3', moves: ['d4', 'Nf6', 'c4', 'c5', 'd5', 'b5', 'cxb5', 'a6', 'f3'] },
          { startFen: CUSTOM_FEN, moves: ['Bb5', 'a6'] },
        ],
      },
      'agent',
    );
    expect(s2.lines).toEqual([]);
    expect(s2.contextLines).toHaveLength(2);
    expect(s2.contextLines?.[0]).toMatchObject({
      id: 'benko-f3',
      basePly: 0,
      moves: ['d4', 'Nf6', 'c4', 'c5', 'd5', 'b5', 'cxb5', 'a6', 'f3'],
    });
    expect(s2.contextLines?.[1]).toMatchObject({
      id: 'ctx-2',
      baseFen: CUSTOM_FEN,
      basePly: 0,
      moves: ['Bb5', 'a6'],
    });

    // Preserved across unrelated state updates
    const s3 = manager.setState(
      'u1',
      s.id,
      { expectedVersion: s2.version, notes: 'Debrief notes' },
      'agent',
    );
    expect(s3.contextLines).toHaveLength(2);

    // Rejects illegal moves and empty arrays
    expect(() =>
      manager.setState(
        'u1',
        s.id,
        { expectedVersion: s3.version, contextLines: [{ moves: ['Qxh8'] }] },
        'agent',
      ),
    ).toThrow(/Illegal move/);
    expect(() =>
      manager.setState(
        'u1',
        s.id,
        { expectedVersion: s3.version, contextLines: [{ moves: [] }] },
        'agent',
      ),
    ).toThrow(/at least one move/);

    // Cleared explicitly via contextLines: null
    const s4 = manager.setState(
      'u1',
      s.id,
      { expectedVersion: s3.version, contextLines: null },
      'agent',
    );
    expect(s4.contextLines).toBeUndefined();

    // Playing from a section-anchored baseFen with atPly > prev.moves.length succeeds instead of 400
    const s5 = manager.playMove(
      'u1',
      s.id,
      {
        expectedVersion: s4.version,
        moves: ['Bb5', 'a6'],
        branch: true,
        atPly: 8,
        baseFen: CUSTOM_FEN,
      },
      'user',
    );
    expect(s5.startFen).toBe(CUSTOM_FEN);
    expect(s5.moves).toEqual(['Bb5', 'a6']);
  });
});
