import { describe, expect, it } from 'vitest';
import type { SessionState } from '../../shared/session';
import { STANDARD_START_FEN } from '../../shared/session';
import { shareStructure } from './useSession';

function makeState(overrides: Partial<SessionState> = {}): SessionState {
  const position = { fen: STANDARD_START_FEN, ply: 0, label: 'Start', activeLine: null };
  return {
    id: 'abc123',
    version: 1,
    seq: 1,
    cursor: 'g:1',
    startFen: STANDARD_START_FEN,
    moves: ['e4', 'e5'],
    ply: 2,
    fen: STANDARD_START_FEN,
    shownFen: STANDARD_START_FEN,
    turn: 'white',
    orientation: 'white',
    userSide: 'white',
    players: {},
    interactive: true,
    title: '',
    notes: '',
    notesStage: 'final',
    notesPly: null,
    notesFen: null,
    noteEntries: [
      { id: 'n1', at: '2026-01-01T00:00:01Z', markdown: 'After e4…', stage: 'final', position },
      { id: 'n2', at: '2026-01-01T00:00:02Z', markdown: 'Then e5', stage: 'final', position },
    ],
    agentStatus: null,
    messages: [],
    webhook: null,
    annotations: {
      agent: { fen: STANDARD_START_FEN, arrows: [], highlights: [] },
      user: { fen: STANDARD_START_FEN, arrows: [], highlights: [] },
    },
    lines: [
      {
        id: 'l1',
        label: 'Line',
        color: '#fff',
        from: 'current',
        baseFen: STANDARD_START_FEN,
        basePly: 0,
        moves: ['d4'],
      },
    ],
    activeLine: null,
    anchor: { startFen: STANDARD_START_FEN, moves: [], ply: 0 },
    userMoves: ['e4', 'e5'],
    quiz: null,
    quizSet: null,
    clients: 1,
    updatedAt: '2026-01-01T00:00:02Z',
    ...overrides,
  };
}

/** Same data, fresh objects — what every SSE push / HTTP response looks like. */
const roundTrip = (state: SessionState): SessionState => JSON.parse(JSON.stringify(state));

describe('shareStructure', () => {
  it('keeps unchanged replies, lines and moves from the previous snapshot', () => {
    const quiz = {
      id: 'q1',
      baseFen: STANDARD_START_FEN,
      baseLabel: 'Start',
      side: 'white' as const,
      prompt: 'Find e4',
      fogOfWar: true,
      hints: ['Center pawn'],
      hintsRevealed: 0,
      steps: [{ fen: STANDARD_START_FEN, answers: [{ san: 'e4', verdict: 'correct' as const }] }],
      step: 0,
      playedMoves: [],
      solutionMoves: ['e4'],
      attempts: [],
      status: 'active' as const,
    };
    const prev = makeState({
      quiz,
      quizSet: { id: 'qs1', title: 'Opening drill', current: 0, items: [quiz] },
    });
    const next = shareStructure(prev, { ...roundTrip(prev), version: 2, ply: 1 });
    expect(next.ply).toBe(1);
    expect(next.version).toBe(2);
    expect(next.noteEntries).toBe(prev.noteEntries);
    expect(next.lines).toBe(prev.lines);
    expect(next.moves).toBe(prev.moves);
    expect(next.annotations).toBe(prev.annotations);
    expect(next.quiz).toBe(prev.quiz);
    expect(next.quizSet).toBe(prev.quizSet);
  });

  it('replaces only the items that changed', () => {
    const prev = makeState();
    const incoming = roundTrip(prev);
    incoming.noteEntries[1]!.markdown = 'Then e5, revised';
    incoming.noteEntries.push({ ...incoming.noteEntries[0]!, id: 'n3', markdown: 'New' });
    const next = shareStructure(prev, incoming);
    expect(next.noteEntries).not.toBe(prev.noteEntries);
    expect(next.noteEntries[0]).toBe(prev.noteEntries[0]);
    expect(next.noteEntries[1]).toBe(incoming.noteEntries[1]);
    expect(next.noteEntries.map(entry => entry.markdown)).toEqual([
      'After e4…',
      'Then e5, revised',
      'New',
    ]);
  });

  it('keeps surviving items when the oldest is trimmed and indexes shift', () => {
    const prev = makeState();
    const incoming = roundTrip(prev);
    incoming.noteEntries.shift();
    incoming.noteEntries.push({ ...incoming.noteEntries[0]!, id: 'n3', markdown: 'Newest' });
    const next = shareStructure(prev, incoming);
    expect(next.noteEntries[0]).toBe(prev.noteEntries[1]);
    expect(next.noteEntries[1]).toBe(incoming.noteEntries[1]);
    expect(next.noteEntries.map(entry => entry.id)).toEqual(['n2', 'n3']);
  });

  it('does not mix data across sessions', () => {
    const prev = makeState();
    const other = roundTrip(makeState({ id: 'other1' }));
    expect(shareStructure(prev, other)).toBe(other);
  });
});
