import { describe, expect, it } from 'vitest';
import { STANDARD_START_FEN } from '../shared/session';
import { externalAnalysisLinks, pathToPgn, withMainlinePrefix } from './analysisLinks';
import { replayFrom } from './chess';

const NAJDORF = ['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'a6'];
const RUY_FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';

describe('pathToPgn', () => {
  it('numbers moves from the standard start without placeholder headers', () => {
    expect(pathToPgn({ startFen: STANDARD_START_FEN, moves: NAJDORF.slice(0, 5) })).toBe(
      '1. e4 c5 2. Nf3 d6 3. d4',
    );
  });

  it('adds SetUp/FEN headers and Black move numbers for a custom start', () => {
    const blackToMove = replayFrom(RUY_FEN, ['Bb5']).fen();
    expect(pathToPgn({ startFen: blackToMove, moves: ['a6', 'Ba4'] })).toBe(
      `[SetUp "1"]\n[FEN "${blackToMove}"]\n\n3... a6 4. Ba4`,
    );
  });

  it('rejects illegal moves', () => {
    expect(pathToPgn({ startFen: STANDARD_START_FEN, moves: ['e5'] })).toBeNull();
  });
});

describe('withMainlinePrefix', () => {
  const mainline = { startFen: STANDARD_START_FEN, moves: NAJDORF };

  it('prepends the mainline moves that reach a line base', () => {
    const base = replayFrom(STANDARD_START_FEN, NAJDORF.slice(0, 9)).fen();
    expect(withMainlinePrefix(base, ['e5'], mainline)).toEqual({
      startFen: STANDARD_START_FEN,
      moves: [...NAJDORF.slice(0, 9), 'e5'],
    });
  });

  it('keeps an off-mainline line as-is', () => {
    expect(withMainlinePrefix(RUY_FEN, ['Bb5'], mainline)).toEqual({
      startFen: RUY_FEN,
      moves: ['Bb5'],
    });
  });
});

describe('externalAnalysisLinks', () => {
  it('passes the whole line and jumps Lichess to the last move', () => {
    const links = externalAnalysisLinks('ignored', true, {
      startFen: STANDARD_START_FEN,
      moves: NAJDORF,
    });
    const pgn = encodeURIComponent('1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6');
    expect(links.lichess).toBe(`https://lichess.org/analysis/pgn/${pgn}?color=black#10`);
    expect(links.chessCom).toBe(`https://www.chess.com/analysis?pgn=${pgn}&flip=true`);
  });

  it('counts the Lichess ply from a custom start position', () => {
    expect(
      externalAnalysisLinks('ignored', false, { startFen: RUY_FEN, moves: ['Bb5', 'a6'] }).lichess,
    ).toMatch(/#6$/);
  });

  it('falls back to the FEN when there are no moves', () => {
    const links = externalAnalysisLinks(STANDARD_START_FEN, false, {
      startFen: STANDARD_START_FEN,
      moves: [],
    });
    expect(links.lichess).toBe(
      `https://lichess.org/analysis/${STANDARD_START_FEN.replace(/ /g, '_')}?color=white`,
    );
    expect(links.chessCom).toContain('?fen=');
  });
});
