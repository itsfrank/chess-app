import { describe, expect, it } from 'vitest';
import {
  board,
  hints,
  moveEffects,
  legalMove,
  plan,
  transition,
  type Book,
  type Question,
} from './plan';
import { validPosition } from './study';
import { DEFAULT_POSITION } from 'chess.js';
function question(path: string, san: string): Question {
  const line = path.split(' ');
  const game = board(line);
  const key = game.fen().split(' ').slice(0, 4).join(' ');
  return { line, san, key, reach: 1, uci: game.move(san).lan, rules: [] };
}
const book: Book = {
  id: 'test',
  side: 'black',
  name: 'test',
  version: 'v1',
  source: 'test',
  questions: [
    question('e4', 'c5'),
    question('e4 c5 Nf3', 'Nc6'),
    question('e4 c5 Nf3 Nc6 d4', 'cxd4'),
    question('e4 c5 Nf3 Nc6 Bb5', 'g6'),
    question('e4 c5 f4', 'Nc6'),
  ],
};
describe('drill traversal', () => {
  it('undoes a capture and the opponent move one ply at a time', () => {
    const steps = transition('e4 c5 Nf3 Nc6 d4 cxd4'.split(' '), book.questions[3].line);
    expect(steps.map(s => s.action)).toEqual(['undo', 'undo', 'reply']);
    expect(board(steps[0].line).get('d4')?.color).toBe('w');
    expect(steps[1].line.join(' ')).toBe('e4 c5 Nf3 Nc6');
    expect(steps[2].line.at(-1)).toBe('Bb5');
  });
  it('rewinds exactly three plies without resetting', () => {
    const steps = transition('e4 c5 Nf3 Nc6 d4'.split(' '), ['e4', 'c5', 'f4']);
    expect(steps.map(s => s.action)).toEqual(['undo', 'undo', 'undo', 'reply']);
  });
  it('resets after four plies and replays the shared line before the new reply', () => {
    const from = 'e4 c5 Nf3 Nc6 d4 cxd4'.split(' ');
    const to = ['e4', 'c5', 'f4'];
    const steps = transition(from, to);
    expect(steps).toEqual([
      { action: 'reset', line: [] },
      { action: 'replay', line: ['e4'] },
      { action: 'replay', line: ['e4', 'c5'] },
      { action: 'reply', line: to },
    ]);
    steps.forEach((s, i) => expect(transition(s.line, to)).toEqual(steps.slice(i + 1)));
  });
  it('retests misses including the shared lead-in exactly once', () => {
    const route = plan(
      book,
      book.questions.slice(3).map(q => q.key),
    );
    expect(route).toEqual(book.questions.filter((_, i) => i !== 2));
    let line: string[] = [];
    for (const q of route) {
      const steps = transition(line, q.line);
      expect(steps.filter(s => s.action === 'reply')).toHaveLength(1);
      expect(board(q.line).turn()).toBe('b');
      line = q.line.concat(q.san);
    }
  });
  it('needs no autoplay for a white first move', () => expect(transition([], [])).toEqual([]));
  it('rejects illegal drops without mutating the decision', () => {
    const game = board(['e4']);
    expect(legalMove(game, 'c7', 'c4')).toBeUndefined();
    expect(legalMove(game, 'c7', 'c5')?.san).toBe('c5');
    expect(game.history()).toEqual(['e4']);
  });
  it('keeps the rule and SAN out of the vague hint', () => {
    const q = {
      ...book.questions[0],
      rules: [{ id: 'test', trigger: 'Play c5', reason: 'An explanation' }],
    };
    const levels = hints(q);
    expect(levels[0]).not.toContain('c5');
    expect(levels[2]).toContain('c7');
    expect(levels[4]).toContain('An explanation');
  });
  it('rejects unsafe setup positions before engine search', () => {
    expect(validPosition(DEFAULT_POSITION)).toBe(DEFAULT_POSITION);
    expect(() => validPosition('8/8/8/8/8/8/1k6/K7 w - - 0 1')).toThrow();
    expect(() => validPosition('8/8/8/8/8/8/7k/K7 w K - 0 1')).toThrow();
  });
});

describe('post-correction feedback', () => {
  it('shows the new target when no rule is available', () => {
    expect(moveEffects(question('e4', 'c5'))).toContain('d4');
    expect(moveEffects(question('e4 c5 Nf3 Nc6 d4', 'cxd4'))).toContain('capture the pawn on d4');
    expect(moveEffects(question('e4 e5 Nf3 Nc6', 'Bb5'))).toContain('knight on c6');
  });
});
