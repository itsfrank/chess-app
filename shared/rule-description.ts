/**
 * Builds a plain-English annotation for a repertoire rule directly from the
 * board positions and move graph: what your setup looks like (castling,
 * fianchettoes, developed pieces, pawns, and traded or missing material), what
 * the usual move does, and when the repertoire deviates from it.
 */
import { Chess, type Color, type PieceSymbol, type Square } from 'chess.js';
import type { Graph } from './repertoire.ts';

type RuleSummary = {
  total: number;
  moves: { san: string; keys: string[] }[];
};

const START = new Chess().board();
const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const PIECE_NAMES: Record<PieceSymbol, string> = {
  p: 'pawn',
  n: 'knight',
  b: 'bishop',
  r: 'rook',
  q: 'queen',
  k: 'king',
};
const START_COUNTS: Record<Exclude<PieceSymbol, 'k'>, number> = {
  p: 8,
  n: 2,
  b: 2,
  r: 2,
  q: 1,
};
const HOME_SQUARES: Record<Color, Record<Exclude<PieceSymbol, 'p'>, Set<string>>> = {
  w: {
    n: new Set(['b1', 'g1']),
    b: new Set(['c1', 'f1']),
    r: new Set(['a1', 'h1']),
    q: new Set(['d1']),
    k: new Set(['e1']),
  },
  b: {
    n: new Set(['b8', 'g8']),
    b: new Set(['c8', 'f8']),
    r: new Set(['a8', 'h8']),
    q: new Set(['d8']),
    k: new Set(['e8']),
  },
};

function joinList(items: string[], conjunction: 'and' | 'or' = 'and'): string {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} ${conjunction} ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, ${conjunction} ${items.at(-1)}`;
}

/** Whether a square is light or dark: a1 is dark (0 + 0 = 0), h1 is light (7 + 0 = 7). */
function squareColor(square: Square): 'light' | 'dark' {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  return (file + rank) % 2 === 0 ? 'dark' : 'light';
}

function countPieces(fen: string, color: Color): Record<PieceSymbol, number> {
  const counts: Record<PieceSymbol, number> = { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 };
  for (const rank of new Chess(fen).board()) {
    for (const piece of rank) {
      if (piece?.color === color) counts[piece.type]++;
    }
  }
  return counts;
}

function formatPawnFiles(files: string[]): string {
  return files.length === 1
    ? `${files[0]}-pawn`
    : `${joinList(files.map(file => `${file}-`))}pawns`;
}

function isCaptureOn(san: string, square: Square): boolean {
  return new RegExp(`x${square}(?:=[QRBN])?[+#]?$`).test(san);
}

/** A readable single-sentence description of a rule's setup, usual move, and exceptions. */
export function describeRule(graph: Graph, rule: RuleSummary): string {
  if (!rule.moves.length || !rule.moves[0].keys.length) return '';

  const color: Color = graph.side === 'white' ? 'w' : 'b';
  const oppColor: Color = color === 'w' ? 'b' : 'w';
  const formatOpp = (san: string) => (graph.side === 'white' ? `…${san}` : san);
  const lastMoveOf = (key: string) => graph.nodes[key]?.path.at(-1) ?? null;

  const allKeys = [...new Set(rule.moves.flatMap(move => move.keys))];
  const sampleFen = graph.nodes[allKeys[0]].fen;
  const board = new Chess(sampleFen).board();

  const ownBySquare = new Map<string, PieceSymbol>();
  const ownPawns: Square[] = [];
  const ownBishops: Square[] = [];
  const ownCounts: Record<PieceSymbol, number> = { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 };

  board.forEach(rank =>
    rank.forEach(piece => {
      if (piece?.color !== color) return;
      ownBySquare.set(piece.square, piece.type);
      ownCounts[piece.type]++;
      if (piece.type === 'p') ownPawns.push(piece.square);
      if (piece.type === 'b') ownBishops.push(piece.square);
    }),
  );

  // An opponent piece/pawn counts as traded only if the opponent is also down at least as many in every line.
  const oppCountsAll = allKeys.map(key => countPieces(graph.nodes[key].fen, oppColor));
  const oppAlsoDown = (type: Exclude<PieceSymbol, 'k'>, lost: number) =>
    oppCountsAll.every(counts => START_COUNTS[type] - counts[type] >= lost);

  const backRank = color === 'w' ? '1' : '8';
  const consumed = new Set<string>();
  let castled: 'kingside' | 'queenside' | null = null;
  if (ownBySquare.get(`g${backRank}`) === 'k' && ownBySquare.get(`f${backRank}`) === 'r') {
    castled = 'kingside';
    consumed.add(`g${backRank}`);
    consumed.add(`f${backRank}`);
  } else if (ownBySquare.get(`c${backRank}`) === 'k' && ownBySquare.get(`d${backRank}`) === 'r') {
    castled = 'queenside';
    consumed.add(`c${backRank}`);
    consumed.add(`d${backRank}`);
  }

  const fianchettoRank = color === 'w' ? '2' : '7';
  const fianchettoPawnRank = color === 'w' ? '3' : '6';
  const fianchettos: string[] = [];
  for (const file of ['b', 'g'] as const) {
    const bishopSquare = `${file}${fianchettoRank}`;
    const pawnSquare = `${file}${fianchettoPawnRank}`;
    if (ownBySquare.get(bishopSquare) === 'b' && ownBySquare.get(pawnSquare) === 'p') {
      fianchettos.push(`B${bishopSquare}`);
      consumed.add(bishopSquare);
      consumed.add(pawnSquare);
    }
  }

  const movedPieces: string[] = [];
  const movedPawns: string[] = [];
  board.forEach((rank, r) =>
    rank.forEach((piece, f) => {
      if (piece?.color !== color || consumed.has(piece.square)) return;
      const home = START[r][f];
      if (home?.color === color && home.type === piece.type) return;
      if (piece.type === 'p') movedPawns.push(piece.square);
      else movedPieces.push(piece.type.toUpperCase() + piece.square);
    }),
  );
  movedPieces.sort();
  movedPawns.sort();

  const lostPawns = Math.max(0, START_COUNTS.p - ownCounts.p);
  const filesWithPawn = new Set(ownPawns.map(square => square[0]));
  const emptyPawnFiles = FILES.filter(file => !filesWithPawn.has(file));

  const missingTraded: string[] = [];
  const missingOff: string[] = [];
  const recordMissing = (label: string, traded: boolean) =>
    (traded ? missingTraded : missingOff).push(label);

  if (ownCounts.q < 1) recordMissing('the queen', oppAlsoDown('q', 1));
  if (ownCounts.r < 2) {
    const lost = 2 - ownCounts.r;
    recordMissing(lost === 2 ? 'both rooks' : 'a rook', oppAlsoDown('r', lost));
  }
  if (ownCounts.b < 2) {
    const lost = 2 - ownCounts.b;
    let label = lost === 2 ? 'both bishops' : 'a bishop';
    if (lost === 1 && ownBishops.length === 1) {
      label =
        squareColor(ownBishops[0]) === 'dark'
          ? 'the light-squared bishop'
          : 'the dark-squared bishop';
    }
    recordMissing(label, oppAlsoDown('b', lost));
  }
  if (ownCounts.n < 2) {
    const lost = 2 - ownCounts.n;
    recordMissing(lost === 2 ? 'both knights' : 'a knight', oppAlsoDown('n', lost));
  }
  if (lostPawns > 0) {
    const label =
      emptyPawnFiles.length === lostPawns
        ? `the ${formatPawnFiles(emptyPawnFiles)}`
        : lostPawns === 1
          ? 'a pawn'
          : `${lostPawns} pawns`;
    recordMissing(label, oppAlsoDown('p', lostPawns));
  }

  const missingPhrases: string[] = [];
  if (missingTraded.length) missingPhrases.push(`${joinList(missingTraded)} traded`);
  if (missingOff.length) missingPhrases.push(`${joinList(missingOff)} off the board`);

  const details: string[] = [];
  if (fianchettos.length) details.push(`fianchettoed ${joinList(fianchettos)}`);
  details.push(...movedPieces);
  if (movedPawns.length) {
    let pawnPhrase =
      movedPawns.length === 1 ? `a pawn on ${movedPawns[0]}` : `pawns on ${joinList(movedPawns)}`;
    if (lostPawns === 0 && emptyPawnFiles.length > 0) {
      pawnPhrase += ` (no ${formatPawnFiles(emptyPawnFiles)})`;
    }
    details.push(pawnPhrase);
  }
  details.push(...missingPhrases);

  let setupClause: string;
  if (!castled && !details.length) {
    setupClause = 'From the starting position';
  } else if (!castled && !fianchettos.length && !movedPieces.length && !movedPawns.length) {
    setupClause = `With ${joinList(missingPhrases)} and no other pieces moved`;
  } else if (castled) {
    setupClause = details.length
      ? `Castled ${castled} with ${joinList(details)}`
      : `After castling ${castled}`;
  } else {
    setupClause = `With ${joinList(details)}`;
  }

  const [usual, ...exceptions] = rule.moves;
  const adverb =
    usual.keys.length === rule.total
      ? 'always'
      : usual.keys.length * 2 > rule.total
        ? 'usually'
        : 'most often';

  const move = new Chess(graph.nodes[usual.keys[0]].fen).move(usual.san);
  const allInCheck = usual.keys.every(key => new Chess(graph.nodes[key].fen).inCheck());
  const allRecapture =
    move.isCapture() &&
    usual.keys.every(key => {
      const prev = lastMoveOf(key);
      return prev !== null && isCaptureOn(prev, move.to);
    });
  const fromHome = move.piece !== 'p' && HOME_SQUARES[color][move.piece].has(move.from);
  const isFianchettoMove =
    move.piece === 'b' &&
    fromHome &&
    ((move.to === `g${fianchettoRank}` && ownBySquare.get(`g${fianchettoPawnRank}`) === 'p') ||
      (move.to === `b${fianchettoRank}` && ownBySquare.get(`b${fianchettoPawnRank}`) === 'p'));

  const pieceName = PIECE_NAMES[move.piece];
  let action: string;
  if (move.isKingsideCastle()) action = 'castle kingside (O-O)';
  else if (move.isQueensideCastle()) action = 'castle queenside (O-O-O)';
  else if (move.isPromotion()) action = `promote on ${move.to} (${usual.san})`;
  else if (allRecapture) {
    action =
      move.piece === 'p'
        ? `recapture on ${move.to} (${usual.san})`
        : `recapture on ${move.to} with the ${pieceName} (${usual.san})`;
  } else if (move.isCapture()) {
    action =
      move.piece === 'p'
        ? `capture on ${move.to} (${usual.san})`
        : `capture on ${move.to} with the ${pieceName} (${usual.san})`;
  } else if (allInCheck && move.piece === 'k') {
    action = `step out of check with ${usual.san}`;
  } else if (allInCheck) {
    action = `block the check with ${usual.san}`;
  } else if (isFianchettoMove) {
    action = `fianchetto the bishop on ${move.to} (${usual.san})`;
  } else if (move.piece === 'p') {
    action = `push ${usual.san}`;
  } else if ((move.piece === 'n' || move.piece === 'b') && fromHome) {
    action = `develop the ${pieceName} to ${move.to} (${usual.san})`;
  } else if (move.piece === 'q' && fromHome) {
    action = `bring the queen to ${move.to} (${usual.san})`;
  } else {
    action = `play ${usual.san}`;
  }

  // If every line of an exception-free rule follows the same opponent move, name it.
  let afterOpp = '';
  if (!exceptions.length) {
    const oppMoves = [...new Set(allKeys.map(lastMoveOf).filter((m): m is string => m !== null))];
    if (oppMoves.length === 1 && allKeys.every(key => lastMoveOf(key) === oppMoves[0])) {
      const oppSan = oppMoves[0];
      const sameSan = oppSan.replace(/[+#]$/, '') === usual.san.replace(/[+#]$/, '');
      if (!(allRecapture && sameSan)) afterOpp = ` after ${formatOpp(oppSan)}`;
    }
  }

  let exceptionClause = '';
  if (exceptions.length) {
    const usualOpp = new Set(usual.keys.map(lastMoveOf).filter((m): m is string => m !== null));
    const exceptionOpps = exceptions.map(exception => [
      ...new Set(exception.keys.map(lastMoveOf).filter((m): m is string => m !== null)),
    ]);
    const clauses = exceptions.map((exception, index) => {
      const opps = exceptionOpps[index];
      const otherOpps = new Set(exceptionOpps.flatMap((list, j) => (j === index ? [] : list)));
      const uniqueTrigger =
        opps.length > 0 &&
        opps.length <= 2 &&
        opps.every(opp => !usualOpp.has(opp) && !otherOpps.has(opp));
      return {
        uniqueTrigger,
        text: uniqueTrigger
          ? `${exception.san} against ${joinList(opps.map(formatOpp), 'or')}`
          : `${exception.san} in ${exception.keys.length} ${exception.keys.length === 1 ? 'line' : 'lines'}`,
      };
    });

    if (
      exceptions.length <= 2 ||
      (exceptions.length === 3 && clauses.every(clause => clause.uniqueTrigger))
    ) {
      exceptionClause = `, except ${joinList(clauses.map(clause => clause.text))}`;
    } else {
      const exceptionLines = rule.total - usual.keys.length;
      const shown = exceptions.slice(0, 5).map(exception => exception.san);
      const more = exceptions.length > 5 ? `, +${exceptions.length - 5} more` : '';
      exceptionClause = `, deviating in ${exceptionLines} lines (${shown.join(', ')}${more})`;
    }
  }

  const separator = castled && details.length ? ' — ' : ', ';
  return `${setupClause}${separator}${adverb} ${action}${afterOpp}${exceptionClause}.`;
}
