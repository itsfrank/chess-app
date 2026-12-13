import { Chess, type Square } from 'chess.js';
export type Question = {
  key: string;
  line: string[];
  san: string;
  uci: string;
  rules: { id: string; trigger: string; reason: string }[];
  reach: number | null;
};
export type Book = {
  id: string;
  name: string;
  side: 'white' | 'black';
  version: string;
  source: string;
  questions: Question[];
};
export type Step = { line: string[]; action: 'undo' | 'reset' | 'replay' | 'reply' };
export function board(line: string[], fen?: string) {
  const game = new Chess(fen);
  for (const san of line) game.move(san);
  return game;
}
export function common(a: string[], b: string[]) {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i;
}
// Count individual plies back to the fork. Recompute from any saved frame:
// only the final move into the new question is a new opponent reply.
export function transition(from: string[], to: string[]) {
  const fork = common(from, to),
    steps: Step[] = [];
  const reset = from.length - fork > 3;
  if (reset) steps.push({ line: [], action: 'reset' });
  else
    for (let i = from.length - 1; i >= fork; i--)
      steps.push({ line: from.slice(0, i), action: 'undo' });
  for (let i = (reset ? 0 : fork) + 1; i <= to.length; i++)
    steps.push({ line: to.slice(0, i), action: i === to.length ? 'reply' : 'replay' });
  return steps;
}
export function plan(book: Book, targets: string[] | null) {
  if (!targets) return book.questions;
  const selected = new Set(targets);
  const paths = book.questions.filter(q => selected.has(q.key)).map(q => q.line);
  return book.questions.filter(q => paths.some(p => common(q.line, p) === q.line.length));
}
const pieces = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
// Refer to the theme of a trigger without copying its text (many triggers contain SAN).
function cue(trigger: string) {
  if (/pin|check|attacks?|threat/i.test(trigger))
    return 'What changed about the pressure on the board?';
  if (/pawn|box|break|push|centre|center/i.test(trigger)) return 'Look at the shape of the pawns.';
  if (/develop|fianchetto|castle|shell/i.test(trigger))
    return 'Which part of your setup is unfinished?';
  if (/bishop|knight|queen|rook/i.test(trigger))
    return 'Which piece placement makes this position different?';
  return 'What distinguishes this move order from the others?';
}
export function hints(q: Question) {
  const game = board(q.line);
  const last = game.history({ verbose: true }).at(-1);
  const answer = game.move(q.san);
  const rule = q.rules[0];
  const verb =
    answer.isKingsideCastle() || answer.isQueensideCastle()
      ? 'Bring your king to safety.'
      : answer.isCapture()
        ? 'Look for a capture.'
        : answer.piece === 'p'
          ? 'Consider a change to the pawn structure.'
          : 'Look for a piece move.';
  return [
    rule
      ? cue(rule.trigger)
      : last
        ? 'What changed on their last move?'
        : 'How do you usually claim the centre?',
    last ? 'Look at the ' + pieces[last.piece] + ' that moved to ' + last.to + '. ' + verb : verb,
    'Look at your ' + pieces[answer.piece] + ' on ' + answer.from + '.',
    (rule ? rule.trigger + ' · ' : '') + 'Aim for ' + answer.to + '.',
    q.san + ' · ' + (rule?.reason || 'This is the move in your repertoire.'),
  ];
}

export function legalMove(game: Chess, from: Square, to: Square, promotion?: string) {
  return game
    .moves({ square: from, verbose: true })
    .find(m => m.to === to && m.promotion === promotion);
}

// For a move without a written rule, explain observable changes, not inferred intent.
export function moveEffects(q: Question) {
  const before = board(q.line);
  const after = new Chess(before.fen());
  const move = after.move(q.san);
  if (move.isKingsideCastle() || move.isQueensideCastle())
    return (
      'Castling moves your king to ' +
      move.to +
      ' and brings the rook to ' +
      (move.isKingsideCastle() ? 'f' : 'd') +
      move.to[1] +
      '.'
    );
  const subject = 'Your ' + pieces[move.promotion ?? move.piece] + ' on ' + move.to;
  const effects: string[] = [];
  if (move.captured)
    effects.push(
      'You capture the ' +
        pieces[move.captured] +
        ' on ' +
        (move.isEnPassant() ? move.to[0] + move.from[1] : move.to) +
        '.',
    );
  if (after.isCheckmate()) return 'This move delivers checkmate.';
  if (after.inCheck()) effects.push('This move gives check.');
  const targets = after
    .board()
    .flat()
    .filter(
      p =>
        p &&
        p.type !== 'k' &&
        after.attackers(p.square, move.color).includes(move.to) &&
        !before.attackers(p.square, move.color).includes(move.from),
    );
  for (const enemy of [true, false]) {
    const names = targets.flatMap(p =>
      p && (p.color !== move.color) === enemy ? [pieces[p.type] + ' on ' + p.square] : [],
    );
    if (names.length)
      effects.push(
        subject +
          (enemy ? ' attacks ' : ' defends ') +
          new Intl.ListFormat('en').format(names) +
          '.',
      );
  }
  if (!effects.length) {
    const squares = (['d4', 'e4', 'd5', 'e5', 'c4', 'f4', 'c5', 'f5'] as Square[]).filter(
      s =>
        after.attackers(s, move.color).includes(move.to) &&
        !before.attackers(s, move.color).includes(move.from),
    );
    if (squares.length)
      effects.push(subject + ' now covers ' + new Intl.ListFormat('en').format(squares) + '.');
    else
      effects.push(
        'Look at the lines through ' +
          move.from +
          ' now that your ' +
          pieces[move.piece] +
          ' has moved to ' +
          move.to +
          '.',
      );
  }
  return effects.join(' ');
}
