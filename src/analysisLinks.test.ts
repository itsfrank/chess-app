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
  const pgn = encodeURIComponent('1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6');

  it('passes the whole line and opens both sites on the shown move', () => {
    const links = externalAnalysisLinks('ignored', true, {
      startFen: STANDARD_START_FEN,
      moves: NAJDORF,
      ply: 7,
    });
    expect(links.lichess).toBe(`https://lichess.org/analysis/pgn/${pgn}?color=black#7`);
    expect(links.chessCom).toBe(`https://www.chess.com/analysis?pgn=${pgn}&flip=true&move=6`);
  });

  it('opens at the start (no Chess.com move) when no move has been played yet', () => {
    const links = externalAnalysisLinks('ignored', false, {
      startFen: STANDARD_START_FEN,
      moves: NAJDORF,
      ply: 0,
    });
    expect(links.chessCom).toBe(`https://www.chess.com/analysis?pgn=${pgn}&flip=false`);
    expect(links.lichess).toMatch(/#0$/);
  });

  it('counts the Lichess ply from a custom start but Chess.com from the first move', () => {
    const links = externalAnalysisLinks('ignored', false, {
      startFen: RUY_FEN,
      moves: ['Bb5', 'a6', 'Ba4'],
      ply: 2,
    });
    expect(links.lichess).toMatch(/#6$/);
    expect(links.chessCom).toMatch(/&move=1$/);
  });

  it('falls back to the FEN when there are no moves', () => {
    const links = externalAnalysisLinks(STANDARD_START_FEN, false, {
      startFen: STANDARD_START_FEN,
      moves: [],
      ply: 0,
    });
    expect(links.lichess).toBe(
      `https://lichess.org/analysis/${STANDARD_START_FEN.replace(/ /g, '_')}?color=white`,
    );
    expect(links.chessCom).toContain('?fen=');
  });
});
