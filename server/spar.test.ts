import { describe, expect, it } from 'vitest';
import { STANDARD_START_FEN } from '../shared/session.ts';
import { glicko2Update, rankedBotElo, resolveSparColor } from '../shared/spar.ts';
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

describe('SparStore', () => {
  it('records a ranked loss by checkmate and updates the rating', () => {
    const s = store();
    const game = ranked(s);
    expect(game.botElo).toBe(1500);
    expect(game.fogOfWar).toBe(true);
    const { game: done, rating } = s.update('owner', game.id, {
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
    expect(rating.games).toBe(1);
    expect(rating.rating).toBe(done!.rating!.after!.rating);
    expect(rating.nextBotElo).toBe(rankedBotElo(rating.rating));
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
    expect(s.rating('owner').games).toBe(1);
  });

  it('stops rating a ranked game once the fallback engine plays', () => {
    const s = store();
    const game = ranked(s);
    s.update('owner', game.id, { moves: ['e4', 'e5'], engine: 'fallback' });
    const { game: done } = s.update('owner', game.id, { action: 'resign' });
    expect(done).toMatchObject({ rated: false, result: '0-1' });
    expect(done!.rating!.after).toBeUndefined();
    expect(s.rating('owner').games).toBe(0);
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
    expect(s.rating('owner').games).toBe(0);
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
});
