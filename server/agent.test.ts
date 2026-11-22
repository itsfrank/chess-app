import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { STANDARD_START_FEN, type AgentState, type AgentWaitResponse } from '../shared/agent.ts';
import { AgentSession } from './agent.ts';
import { createApp } from './app.ts';

let url: string;
let session: AgentSession;
let close: () => void;

beforeAll(async () => {
  session = new AgentSession();
  const server = createApp({ lifetime: { tokens: 0, cost: 0 }, agent: session });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => {
    session.dispose();
    server.close();
    server.closeAllConnections();
  };
});

afterAll(() => {
  close();
});

beforeEach(() => {
  session.reset();
});

const post = (path: string, body?: unknown) =>
  fetch(url + path, {
    method: 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const getJson = async <T>(path: string): Promise<T> =>
  (await (await fetch(url + path)).json()) as T;

describe('/api/agent', () => {
  it('sets board position, arrows (by SAN and squares), highlights, and lines in one call', async () => {
    const res = await post('/api/agent/state', {
      moves: ['d4', 'd5'],
      orientation: 'white',
      title: 'Step 1: Move 2 vs 1...d5',
      notes: 'Compare **2. Nf3** vs **2. c4**.',
      arrows: [
        { san: 'Nf3', color: 'green', label: 'Unify (-82 decisions)' },
        { from: 'c2', to: 'c4', color: 'yellow', label: 'Current move' },
      ],
      highlights: [{ square: 'd5', color: 'orange', label: 'Target' }],
      lines: [
        {
          id: 'nf3',
          label: 'Option A: 2. Nf3',
          color: 'green',
          note: 'Transposes to Catalan/QGD',
          moves: ['2. Nf3', '2...e6', 'c4', 'Nf6'],
        },
        {
          id: 'open',
          label: 'Open line: 2...Bf5',
          color: 'orange',
          moves: ['g1f3', 'c8f5', 'c2c4'],
        },
      ],
    });
    expect(res.status).toBe(200);
    const state = (await res.json()) as AgentState;

    expect(state.moves).toEqual(['d4', 'd5']);
    expect(state.ply).toBe(2);
    expect(state.turn).toBe('white');
    expect(state.title).toBe('Step 1: Move 2 vs 1...d5');
    expect(state.arrows).toEqual([
      {
        id: 'agent-arrow-1',
        from: 'g1',
        to: 'f3',
        color: '#4ade80',
        label: 'Unify (-82 decisions)',
      },
      { id: 'agent-arrow-2', from: 'c2', to: 'c4', color: '#f5dc50', label: 'Current move' },
    ]);
    expect(state.arrowsFen).toBe(state.fen);
    expect(state.highlights).toEqual([{ square: 'd5', color: '#fb923c', label: 'Target' }]);
    expect(state.lines).toHaveLength(2);
    expect(state.lines[0].moves).toEqual(['Nf3', 'e6', 'c4', 'Nf6']);
    expect(state.lines[1].moves).toEqual(['Nf3', 'Bf5', 'c4']);
    expect(state.lines[0].baseFen).toBe(state.fen);
    expect(state.userMoves).toEqual([]);
  });

  it('supports custom FEN positions and full lines from start', async () => {
    const customFen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
    const res = await post('/api/agent/state', {
      fen: customFen,
      moves: ['Bb5'],
      lines: [
        { id: 'ruy', label: 'From start', from: 'start', moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5'] },
      ],
    });
    expect(res.status).toBe(200);
    const state = (await res.json()) as AgentState;
    expect(state.startFen).toBe(customFen);
    expect(state.moves).toEqual(['Bb5']);
    expect(state.lines[0].baseFen).toBe(STANDARD_START_FEN);
  });

  it('tracks user moves, line preview promotion, undo, and reset to anchor', async () => {
    await post('/api/agent/state', {
      moves: ['d4', 'd5'],
      lines: [{ id: 'a', label: 'Nf3 line', moves: ['Nf3', 'Bf5', 'c4'] }],
    });

    // User clicks step 2 of line "a" (after 2. Nf3 Bf5).
    const preview = (await (
      await post('/api/agent/navigate', { action: 'line', id: 'a', step: 2, actor: 'user' })
    ).json()) as AgentState;
    expect(preview.activeLine).toEqual({ id: 'a', step: 2 });
    expect(preview.shownFen).not.toBe(preview.fen);

    // User plays 3. e3 directly from the previewed line -> promotes line prefix + move!
    const moved = (await (
      await post('/api/agent/move', { from: 'e2', to: 'e3', actor: 'user' })
    ).json()) as AgentState;
    expect(moved.activeLine).toBeNull();
    expect(moved.moves).toEqual(['d4', 'd5', 'Nf3', 'Bf5', 'e3']);
    expect(moved.userMoves).toEqual(['Nf3', 'Bf5', 'e3']);
    expect(moved.events.at(-1)).toMatchObject({ actor: 'user', type: 'move', san: 'e3' });

    // Undo pops the last move.
    const undone = (await (
      await post('/api/agent/navigate', { action: 'undo', actor: 'user' })
    ).json()) as AgentState;
    expect(undone.moves).toEqual(['d4', 'd5', 'Nf3', 'Bf5']);
    expect(undone.userMoves).toEqual(['Nf3', 'Bf5']);

    // Reset returns to the agent's anchor (1. d4 d5).
    const reset = (await (
      await post('/api/agent/navigate', { action: 'reset', actor: 'user' })
    ).json()) as AgentState;
    expect(reset.moves).toEqual(['d4', 'd5']);
    expect(reset.ply).toBe(2);
    expect(reset.userMoves).toEqual([]);
  });

  it('updates arrows and lines independently without clearing the board', async () => {
    await post('/api/agent/state', { moves: ['d4', 'Nf6'] });
    const withArrows = (await (
      await post('/api/agent/arrows', { arrows: [{ san: 'c4', color: 'blue', label: 'Main' }] })
    ).json()) as AgentState;
    expect(withArrows.moves).toEqual(['d4', 'Nf6']);
    expect(withArrows.arrows).toHaveLength(1);
    expect(withArrows.arrows[0].from).toBe('c2');
    expect(withArrows.arrows[0].to).toBe('c4');

    const cleared = (await (await post('/api/agent/arrows', { clear: true })).json()) as AgentState;
    expect(cleared.arrows).toEqual([]);
    expect(cleared.moves).toEqual(['d4', 'Nf6']);

    const withLines = (await (
      await post('/api/agent/lines', {
        lines: [{ id: 'cat', label: 'Catalan', moves: ['Nf3', 'e6', 'c4', 'd5', 'g3'] }],
        activeLine: { id: 'cat', step: 3 },
      })
    ).json()) as AgentState;
    expect(withLines.lines).toHaveLength(1);
    expect(withLines.activeLine).toEqual({ id: 'cat', step: 3 });
  });

  it('rejects illegal moves, bad colors, and moves on read-only boards', async () => {
    expect((await post('/api/agent/state', { moves: ['e5'] })).status).toBe(400);
    expect(
      (await post('/api/agent/arrows', { arrows: [{ from: 'e2', to: 'e4', color: 'chartreuse' }] }))
        .status,
    ).toBe(400);
    expect(
      (await post('/api/agent/lines', { lines: [{ label: 'Bad', moves: ['Ke5'] }] })).status,
    ).toBe(400);

    await post('/api/agent/state', { interactive: false });
    expect((await post('/api/agent/move', { san: 'e4', actor: 'user' })).status).toBe(409);
    // Agent can still move on a read-only board.
    expect((await post('/api/agent/move', { san: 'e4', actor: 'agent' })).status).toBe(200);
  });

  it('supports long-polling via GET /api/agent/wait and returns user moves immediately', async () => {
    const initial = await getJson<AgentState>('/api/agent');
    const waiting = getJson<AgentWaitResponse>(
      `/api/agent/wait?since=${initial.seq}&timeout=5000&actor=user`,
    );

    // An agent move should NOT wake a wait filtered to actor=user.
    await post('/api/agent/move', { san: 'd4', actor: 'agent' });
    // Now the user replies 1...d5.
    await post('/api/agent/move', { san: 'd5', actor: 'user' });

    const result = await waiting;
    expect(result.timedOut).toBe(false);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({ actor: 'user', type: 'move', san: 'd5' });
    expect(result.state.moves).toEqual(['d4', 'd5']);

    // Immediate timeout=0 returns timedOut: true when no newer events exist.
    const empty = await getJson<AgentWaitResponse>(
      `/api/agent/wait?since=${result.state.seq}&timeout=0&actor=user`,
    );
    expect(empty.timedOut).toBe(true);
    expect(empty.events).toEqual([]);
  });

  it('streams live updates over SSE and tracks connected clients', async () => {
    const controller = new AbortController();
    const response = await fetch(`${url}/api/agent/stream`, { signal: controller.signal });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();

    const first = decoder.decode((await reader.read()).value);
    expect(first).toContain('event: state');
    expect(first).toContain('"clients":1');

    await post('/api/agent/state', { moves: ['c4'], title: 'English' });
    const second = decoder.decode((await reader.read()).value);
    expect(second).toContain('"title":"English"');
    expect(second).toContain('"moves":["c4"]');

    controller.abort();
  });
});
