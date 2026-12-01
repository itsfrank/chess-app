import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import { STANDARD_START_FEN } from '../shared/session.ts';
import { glicko2Update, rankedBotElo, resolveSparColor } from '../shared/spar.ts';
import {
  openingMove,
  openingReached,
  SPAR_OPENINGS,
  sparOpening,
} from '../shared/spar-openings.ts';
import { SparStore } from './spar.ts';

const FOOLS_MATE = ['f3', 'e5', 'g4', 'Qh4#'];

function store() {
  let clock = 1_000;
  return new SparStore(undefined, () => (clock += 1_000));
}

const ranked = (s: SparStore, playerColor: 'white' | 'black' | 'alternate' = 'white') =>
  s.start('owner', { mode: 'ranked', playerColor, sessionId: 's1', engine: 'maia3' }).game!;

describe('glicko2Update', () => {
  it('moves a fresh rating a long way and shrinks its RD', () => {
    const win = glicko2Update({ rating: 1500, rd: 350, volatility: 0.06 }, 1500, 1);
    expect(win.rating).toBeGreaterThan(1650);
    expect(win.rating).toBeLessThan(1700);
    expect(win.rd).toBeLessThan(300);
    const loss = glicko2Update({ rating: 1500, rd: 350, volatility: 0.06 }, 1500, 0);
    expect(1500 - loss.rating).toBeCloseTo(win.rating - 1500, 6);
  });

  it('barely moves a settled rating on an expected result', () => {
    const next = glicko2Update({ rating: 1800, rd: 50, volatility: 0.06 }, 1400, 1);
    expect(next.rating - 1800).toBeGreaterThan(0);
    expect(next.rating - 1800).toBeLessThan(3);
    expect(next.rd).toBeGreaterThanOrEqual(45);
  });
});

describe('ranked helpers', () => {
  it('rounds the bot to 25 within Maia’s band', () => {
    expect(rankedBotElo(1537)).toBe(1525);
    expect(rankedBotElo(1538)).toBe(1550);
    expect(rankedBotElo(300)).toBe(600);
    expect(rankedBotElo(3000)).toBe(2600);
  });

  it('alternates from the last ranked colour', () => {
    expect(resolveSparColor('alternate', null)).toBe('white');
    expect(resolveSparColor('alternate', 'white')).toBe('black');
    expect(resolveSparColor('black', 'black')).toBe('black');
  });
});

describe('spar openings', () => {
  it('lists five real first moves per bot colour, all legal', () => {
    for (const color of ['white', 'black'] as const) {
      const ids = SPAR_OPENINGS.filter(o => o.botColor === color);
      expect(ids.length).toBeGreaterThanOrEqual(5);
    }
    for (const opening of SPAR_OPENINGS) {
      const board = new Chess();
      for (const san of opening.line) expect(board.move(san).san).toBe(san);
      expect(opening.line.length).toBe(opening.botColor === 'white' ? 1 : 2);
    }
  });

  it('forces the bot’s move only while the game follows the line', () => {
    const d4 = sparOpening('d4');
    const sicilian = sparOpening('e4-c5');
    expect(openingMove(d4, STANDARD_START_FEN, [])).toBe('d4');
    expect(openingMove(d4, STANDARD_START_FEN, ['d4', 'Nf6'])).toBeNull();
    expect(openingMove(sicilian, STANDARD_START_FEN, ['e4'])).toBe('c5');
    expect(openingMove(sicilian, STANDARD_START_FEN, ['d4'])).toBeNull();
    expect(openingMove(sicilian, STANDARD_START_FEN, [])).toBeNull();
    expect(openingMove(d4, '8/8/8/4k3/8/8/4K3/8 w - - 0 1', [])).toBeNull();
    expect(openingReached(sicilian!, ['e4', 'c5', 'Nf3'])).toBe(true);
    expect(openingReached(sicilian!, ['d4', 'c5'])).toBe(false);
  });
});

describe('SparStore', () => {
  it('records a ranked loss by checkmate and updates the rating', () => {
    const s = store();
    const game = ranked(s);
    expect(game.botElo).toBe(1500);
    expect(game.fogOfWar).toBe(true);
    const { game: done, ratings } = s.update('owner', game.id, {
      moves: FOOLS_MATE,
      engine: 'maia3',
    });
    expect(done).toMatchObject({
      status: 'finished',
      result: '0-1',
      termination: 'checkmate',
      engines: ['maia3'],
    });
    expect(done!.moveTimes).toHaveLength(4);
    expect(done!.rating!.after!.rating).toBeLessThan(1500);
    const rating = ratings.maia3;
    expect(rating.games).toBe(1);
    expect(rating.rating).toBe(done!.rating!.after!.rating);
    expect(rating.nextBotElo).toBe(rankedBotElo(rating.rating));
    expect(done!.pool).toBe('maia3');
    expect(ratings.fallback.games).toBe(0);
  });

  it('refuses takebacks and pauses in ranked, and resigning loses', () => {
    const s = store();
    const game = ranked(s);
    s.update('owner', game.id, { moves: ['e4', 'e5'] });
    expect(() => s.update('owner', game.id, { moves: ['e4'] })).toThrow(/takebacks/);
    expect(() => s.update('owner', game.id, { action: 'pause' })).toThrow(/paused/);
    // A failed request leaves the game untouched.
    expect(s.active('owner', 's1')!.moves).toEqual(['e4', 'e5']);
    const { game: resigned } = s.update('owner', game.id, { action: 'end' });
    expect(resigned).toMatchObject({ result: '0-1', termination: 'resigned' });
    expect(s.ratings('owner').maia3.games).toBe(1);
  });

  it('rates fallback-bot games in their own pool within the fallback’s 1000–2200 band', () => {
    const s = store();
    const { game } = s.start('owner', {
      mode: 'ranked',
      playerColor: 'white',
      sessionId: 's1',
      engine: 'fallback',
      lichessExplorer: true,
    });
    expect(game).toMatchObject({ pool: 'fallback', rated: true, lichessExplorer: true });
    s.update('owner', game!.id, { moves: ['e4', 'e5'], engine: 'fallback' });
    const { game: done, ratings } = s.update('owner', game!.id, { action: 'resign' });
    expect(done!.rating!.after).toBeDefined();
    expect(ratings.fallback.games).toBe(1);
    expect(ratings.maia3.games).toBe(0);
    expect(rankedBotElo(700, 'fallback')).toBe(1000);
    expect(rankedBotElo(700, 'maia3')).toBe(700);
  });

  it('upgrades a single-rating file to per-pool ratings', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spar-'));
    try {
      mkdirSync(join(dir, 'owner'));
      const old = { rating: 1420, rd: 120, volatility: 0.06, games: 7 };
      writeFileSync(
        join(dir, 'owner', 'spar.json'),
        JSON.stringify({
          version: 1,
          rating: old,
          games: [{ ...ranked(store()), status: 'finished', pool: undefined }],
        }),
      );
      const listed = new SparStore(dir).list('owner');
      expect(listed.ratings.maia3).toMatchObject({ rating: 1420, games: 7 });
      expect(listed.ratings.fallback).toMatchObject({ rating: 1500, games: 0 });
      expect(listed.games[0]!.pool).toBe('maia3');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stops rating a ranked game once the fallback engine plays', () => {
    const s = store();
    const game = ranked(s);
    s.update('owner', game.id, { moves: ['e4', 'e5'], engine: 'fallback' });
    const { game: done } = s.update('owner', game.id, { action: 'resign' });
    expect(done).toMatchObject({ rated: false, result: '0-1' });
    expect(done!.rating!.after).toBeUndefined();
    expect(s.ratings('owner').maia3.games).toBe(0);
  });

  it('abandons an open ranked game as a loss when the next one starts, and alternates colour', () => {
    const s = store();
    const first = ranked(s, 'white');
    s.update('owner', first.id, { moves: ['e4'] });
    const second = ranked(s, 'alternate');
    expect(second.playerColor).toBe('black');
    const games = s.list('owner').games;
    expect(games.map(g => g.id)).toEqual([second.id, first.id]);
    expect(games[1]).toMatchObject({ result: '0-1', termination: 'abandoned' });
    expect(second.rating!.before.rating).toBeLessThan(1500);
  });

  it('discards a game the player never moved in', () => {
    const s = store();
    const game = ranked(s, 'black');
    s.update('owner', game.id, { moves: ['e4'] });
    const { game: gone } = s.update('owner', game.id, { action: 'resign' });
    expect(gone).toBeNull();
    expect(s.list('owner').games).toEqual([]);
    expect(s.ratings('owner').maia3.games).toBe(0);
  });

  it('keeps the moves before a casual spar, counts takebacks, and leaves End undecided', () => {
    const s = store();
    const { game } = s.start('owner', {
      mode: 'casual',
      playerColor: 'black',
      botElo: 1800,
      fogOfWar: false,
      sessionId: 's2',
      startFen: STANDARD_START_FEN,
      moves: ['e4', 'c5'],
      startPly: 2,
      engine: 'maia3',
    });
    expect(game).toMatchObject({ rated: false, startPly: 2, fogOfWar: false });
    expect(() => s.update('owner', game!.id, { moves: ['d4'] })).toThrow(/before the spar/);
    s.update('owner', game!.id, { moves: ['e4', 'c5', 'Nf3', 'd6'] });
    s.update('owner', game!.id, { moves: ['e4', 'c5', 'Nf3'] });
    s.update('owner', game!.id, { action: 'pause' });
    const { game: ended } = s.update('owner', game!.id, {
      moves: ['e4', 'c5', 'Nf3', 'Nc6'],
      action: 'end',
    });
    expect(ended).toMatchObject({
      takebacks: 1,
      coachPauses: 1,
      result: '*',
      termination: 'ended',
      moveTimes: [expect.any(Number), expect.any(Number)],
    });
  });

  it('rejects a ranked game from a custom position', () => {
    const s = store();
    expect(() =>
      s.start('owner', {
        mode: 'ranked',
        playerColor: 'white',
        sessionId: 's1',
        moves: ['e4'],
        engine: 'maia3',
      }),
    ).toThrow(/initial position/);
  });

  it('records a ranked game against a chosen opening in the same pool', () => {
    const s = store();
    const { game } = s.start('owner', {
      mode: 'ranked',
      playerColor: 'alternate',
      sessionId: 's1',
      engine: 'maia3',
      opening: 'd4',
    });
    expect(game).toMatchObject({ opening: 'd4', playerColor: 'black', pool: 'maia3', rated: true });
    s.update('owner', game!.id, { moves: ['d4'] });
    s.update('owner', game!.id, { moves: ['d4', 'Nf6', 'c4'], engine: 'maia3' });
    const { game: done, ratings } = s.update('owner', game!.id, { action: 'resign' });
    expect(done).toMatchObject({ rated: true, result: '1-0' });
    expect(ratings.maia3.games).toBe(1);
  });

  it('rejects an opening that clashes with the colour or the start', () => {
    const s = store();
    const base = { mode: 'ranked', sessionId: 's1', engine: 'maia3' } as const;
    expect(() => s.start('owner', { ...base, playerColor: 'white', opening: 'd4' })).toThrow(
      /you play black/,
    );
    expect(() => s.start('owner', { ...base, playerColor: 'white', opening: 'h4' })).toThrow(
      /Unknown opening/,
    );
    expect(() =>
      s.start('owner', {
        mode: 'casual',
        botElo: 1500,
        playerColor: 'white',
        sessionId: 's1',
        engine: 'maia3',
        moves: ['e4'],
        opening: 'e4-c5',
      }),
    ).toThrow(/initial position/);
  });

  it('unrates a ranked game whose bot skipped its opening move', () => {
    const s = store();
    const { game } = s.start('owner', {
      mode: 'ranked',
      playerColor: 'white',
      sessionId: 's1',
      engine: 'maia3',
      opening: 'e4-c5',
    });
    s.update('owner', game!.id, { moves: ['e4', 'e5'] });
    expect(s.active('owner', 's1')!.rated).toBe(false);
  });

  it('keeps a game rated when the player leaves the line first', () => {
    const s = store();
    const { game } = s.start('owner', {
      mode: 'ranked',
      playerColor: 'white',
      sessionId: 's1',
      engine: 'maia3',
      opening: 'e4-c5',
    });
    s.update('owner', game!.id, { moves: ['d4', 'd5'], engine: 'maia3' });
    expect(s.active('owner', 's1')!.rated).toBe(true);
  });
});
