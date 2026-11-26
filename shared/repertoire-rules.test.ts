import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import { REPERTOIRE_RULESETS, buildRuleQuiz, matchRulesForPosition } from './repertoire-rules.ts';

describe('REPERTOIRE_RULESETS', () => {
  it('validates every move sequence, decision ply, and avoid move with chess.js', () => {
    for (const ruleset of Object.values(REPERTOIRE_RULESETS)) {
      const ruleIds = new Set<string>();
      const exampleIds = new Set<string>();

      for (const section of ruleset.sections) {
        for (const rule of section.rules) {
          expect(ruleIds.has(rule.id)).toBe(false);
          ruleIds.add(rule.id);
          expect(rule.examples.length).toBeGreaterThan(0);

          for (const example of rule.examples) {
            expect(exampleIds.has(example.id)).toBe(false);
            exampleIds.add(example.id);
            expect(example.decisionPly).toBeGreaterThanOrEqual(0);
            expect(example.decisionPly).toBeLessThan(example.moves.length);

            const board = new Chess();
            for (let ply = 0; ply < example.moves.length; ply++) {
              if (ply === example.decisionPly && example.avoid) {
                const probe = new Chess(board.fen());
                expect(() => probe.move(example.avoid!)).not.toThrow();
              }
              expect(() => board.move(example.moves[ply])).not.toThrow();
            }
          }
        }
      }

      const syncIds = new Set<string>();
      for (const item of ruleset.syncChecklist) {
        expect(syncIds.has(item.id)).toBe(false);
        syncIds.add(item.id);
        expect(item.decisionPly).toBeGreaterThanOrEqual(0);
        expect(item.decisionPly).toBeLessThan(item.moves.length);

        const board = new Chess();
        for (let ply = 0; ply < item.moves.length; ply++) {
          if (ply === item.decisionPly) {
            if (item.fromMove) {
              const probe = new Chess(board.fen());
              expect(() => probe.move(item.fromMove!)).not.toThrow();
            }
            const target = new Chess(board.fen()).move(item.toMove);
            expect(target.san).toBe(new Chess(board.fen()).move(item.moves[ply]).san);
          }
          expect(() => board.move(item.moves[ply])).not.toThrow();
        }
      }
    }
  });

  it('has consolidated white and black (1. e4) rulesets with locked-in sync checklists', () => {
    expect(REPERTOIRE_RULESETS.white.status).toBe('consolidated');
    expect(REPERTOIRE_RULESETS.white.sections).toHaveLength(4);
    expect(REPERTOIRE_RULESETS.white.syncChecklist.length).toBeGreaterThanOrEqual(7);
    const slavSync = REPERTOIRE_RULESETS.white.syncChecklist.find(i => i.id === 'sync-slav-bg4');
    expect(slavSync?.optional).toBeUndefined();

    expect(REPERTOIRE_RULESETS.black.status).toBe('consolidated');
    expect(REPERTOIRE_RULESETS.black.sections).toHaveLength(3);
    expect(REPERTOIRE_RULESETS.black.syncChecklist.length).toBeGreaterThanOrEqual(10);
  });
});

describe('matchRulesForPosition', () => {
  const white = REPERTOIRE_RULESETS.white;

  it('matches Move 2 buckets including arbitrary other replies', () => {
    expect(matchRulesForPosition(white, ['d4', 'd5'])[0]?.recommendedMove).toBe('c4');
    expect(matchRulesForPosition(white, ['d4', 'e5'])[0]?.recommendedMove).toBe('dxe5');
    expect(matchRulesForPosition(white, ['d4', 'c5'])[0]?.recommendedMove).toBe('d5');
    expect(matchRulesForPosition(white, ['d4', 'f5'])[0]?.recommendedMove).toBe('Nf3');
    expect(matchRulesForPosition(white, ['d4', 'b6'])[0]?.recommendedMove).toBe('Nf3');
    expect(matchRulesForPosition(white, ['d4', 'Nc6'])[0]?.recommendedMove).toBe('Nf3');
  });

  it('detects structural triggers across non-hardcoded move orders', () => {
    // Early ...c5 with d5 empty: d5 when ...e6 isn't guarding d5 (or c4 is already out), else c4 first
    const earlyC5 = matchRulesForPosition(white, ['d4', 'd6', 'Nf3', 'c5']);
    expect(earlyC5.some(m => m.rule.id === 'trig-early-c5' && m.recommendedMove === 'd5')).toBe(
      true,
    );
    const e6C5 = matchRulesForPosition(white, ['d4', 'e6', 'Nf3', 'c5']);
    expect(e6C5.some(m => m.rule.id === 'trig-early-c5' && m.recommendedMove === 'c4')).toBe(true);
    const e6WithC4 = matchRulesForPosition(white, ['d4', 'Nf6', 'Nf3', 'e6', 'c4', 'c5']);
    expect(e6WithC4.some(m => m.rule.id === 'trig-early-c5' && m.recommendedMove === 'd5')).toBe(
      true,
    );

    // 2x2 pawn box via 1. d4 d5 2. c4 e6 3. Nf3 c5
    const box = matchRulesForPosition(white, ['d4', 'd5', 'c4', 'e6', 'Nf3', 'c5']);
    expect(box.some(m => m.rule.id === 'trig-pawn-box' && m.recommendedMove === 'cxd5')).toBe(true);

    // Slav ...Bg4 with Nf3 out -> Ne5 first
    const bg4 = matchRulesForPosition(white, ['d4', 'd5', 'c4', 'c6', 'Nf3', 'Bg4']);
    expect(bg4[0]?.rule.id).toBe('trig-bg4');
    expect(bg4[0]?.recommendedMove).toBe('Ne5');

    // Slav ...Bf5 -> Qb3 immediately
    const bf5 = matchRulesForPosition(white, ['d4', 'd5', 'c4', 'c6', 'Nf3', 'Bf5']);
    expect(bf5[0]?.rule.id).toBe('trig-bf5');
    expect(bf5[0]?.recommendedMove).toBe('Qb3');

    // Check on b4 -> Bd2
    const checkB4 = matchRulesForPosition(white, ['d4', 'Nf6', 'Nf3', 'e6', 'c4', 'Bb4+']);
    expect(checkB4[0]?.rule.id).toBe('trig-bb4');
    expect(checkB4[0]?.recommendedMove).toBe('Bd2');

    // ...dxc4 QGA vs Catalan split: before g3 -> e3 (or d5 vs Nc6), after g3 -> stay Catalan (Bg2 / Qc2)
    const dxc4Slav = matchRulesForPosition(white, ['d4', 'd5', 'c4', 'c6', 'Nf3', 'dxc4']);
    expect(dxc4Slav.some(m => m.rule.id === 'spec-qga' && m.recommendedMove === 'e3')).toBe(true);
    const dxc4Nc6 = matchRulesForPosition(white, ['d4', 'd5', 'c4', 'Nc6', 'Nf3', 'dxc4']);
    expect(dxc4Nc6.some(m => m.rule.id === 'spec-qga' && m.recommendedMove === 'd5')).toBe(true);
    const dxc4AfterG3 = matchRulesForPosition(white, [
      'd4',
      'd5',
      'c4',
      'e6',
      'Nf3',
      'Nf6',
      'g3',
      'dxc4',
    ]);
    expect(dxc4AfterG3.some(m => m.rule.id === 'spec-qga' && m.recommendedMove === 'Bg2')).toBe(
      true,
    );
  });

  it('splits the core fianchetto correctly on whether Black played ...d5', () => {
    // Novel move order reaching Catalan with ...d5
    const catalan = matchRulesForPosition(white, [
      'd4',
      'Nf6',
      'Nf3',
      'd5',
      'c4',
      'e6',
      'g3',
      'Be7',
      'Bg2',
      'O-O',
      'O-O',
      'Nbd7',
    ]);
    expect(catalan.some(m => m.rule.id === 'core-catalan' && m.recommendedMove === 'Qc2')).toBe(
      true,
    );

    // KID 6...c5 keeps 7. Nc3 (does NOT trigger early ...c5 -> d5 because Bg2 and O-O are done)
    const kidC5 = matchRulesForPosition(white, [
      'd4',
      'Nf6',
      'Nf3',
      'g6',
      'c4',
      'Bg7',
      'g3',
      'd6',
      'Bg2',
      'O-O',
      'O-O',
      'c5',
    ]);
    expect(kidC5[0]?.rule.id).toBe('core-non-d5');
    expect(kidC5[0]?.recommendedMove).toBe('Nc3');
    expect(kidC5.some(m => m.rule.id === 'trig-early-c5')).toBe(false);
  });

  it('matches Black Move 2 buckets and structural triggers across non-hardcoded move orders', () => {
    const black = REPERTOIRE_RULESETS.black;

    // Move 2 buckets after 1. e4 c5
    expect(matchRulesForPosition(black, ['e4', 'c5', 'd4'])[0]?.recommendedMove).toBe('cxd4');
    expect(matchRulesForPosition(black, ['e4', 'c5', 'Bc4'])[0]?.recommendedMove).toBe('e6');
    expect(matchRulesForPosition(black, ['e4', 'c5', 'c3'])[0]?.recommendedMove).toBe('Nf6');
    expect(matchRulesForPosition(black, ['e4', 'c5', 'Qh5'])[0]?.recommendedMove).toBe('e6');
    expect(matchRulesForPosition(black, ['e4', 'c5', 'f4'])[0]?.recommendedMove).toBe('Nc6');
    expect(matchRulesForPosition(black, ['e4', 'c5', 'e5'])[0]?.recommendedMove).toBe('Nc6');

    // Alapin 2. c3 Nf6 3. d4? and 3. Nf3? -> free pawn Nxe4!
    const freePawn = matchRulesForPosition(black, ['e4', 'c5', 'c3', 'Nf6', 'd4']);
    expect(freePawn[0]?.recommendedMove).toBe('Nxe4');
    expect(freePawn[0]?.avoidMove).toBe('cxd4');
    const freePawnNf3 = matchRulesForPosition(black, ['e4', 'c5', 'c3', 'Nf6', 'Nf3']);
    expect(freePawnNf3[0]?.recommendedMove).toBe('Nxe4');

    // Delayed Alapin 2. Nf3 Nc6 3. c3 Nf6 4. d4 -> cxd4! (not Nxe4??)
    const delayedD4 = matchRulesForPosition(black, ['e4', 'c5', 'Nf3', 'Nc6', 'c3', 'Nf6', 'd4']);
    expect(delayedD4[0]?.recommendedMove).toBe('cxd4');
    expect(delayedD4[0]?.avoidMove).toBe('Nxe4');

    // Bc4 -> ...e6 normally, ...Bg7 first after ...g6, and ...O-O in Open Sicilian Dragon
    const bc4Novel = matchRulesForPosition(black, ['e4', 'c5', 'Nc3', 'Nc6', 'Bc4']);
    expect(bc4Novel.some(m => m.rule.id === 'b-trig-bc4' && m.recommendedMove === 'e6')).toBe(true);
    const bc4AfterG6 = matchRulesForPosition(black, ['e4', 'c5', 'Nc3', 'Nc6', 'Nf3', 'g6', 'Bc4']);
    expect(bc4AfterG6.some(m => m.rule.id === 'b-trig-bc4' && m.recommendedMove === 'Bg7')).toBe(
      true,
    );
    const bc4Dragon = matchRulesForPosition(black, [
      'e4',
      'c5',
      'Nf3',
      'Nc6',
      'd4',
      'cxd4',
      'Nxd4',
      'g6',
      'Nc3',
      'Bg7',
      'Be3',
      'Nf6',
      'Bc4',
    ]);
    expect(bc4Dragon.some(m => m.rule.id === 'b-trig-bc4' && m.recommendedMove === 'O-O')).toBe(
      true,
    );

    // e5 kick escapes: Nd5 in Alapin, Ng4 against unsupported e5
    const e5Nd5 = matchRulesForPosition(black, ['e4', 'c5', 'c3', 'Nf6', 'e5']);
    expect(e5Nd5.some(m => m.rule.id === 'b-trig-e5-kick' && m.recommendedMove === 'Nd5')).toBe(
      true,
    );
    const e5Ng4 = matchRulesForPosition(black, [
      'e4',
      'c5',
      'Nf3',
      'Nc6',
      'Bc4',
      'e6',
      'Nc3',
      'Nf6',
      'e5',
    ]);
    expect(e5Ng4.some(m => m.rule.id === 'b-trig-e5-kick' && m.recommendedMove === 'Ng4')).toBe(
      true,
    );

    // After ...e6 with Bf8 already out on g7 or d6 -> Nge7 / Ne7
    const ne7Novel = matchRulesForPosition(black, [
      'e4',
      'c5',
      'Nf3',
      'Nc6',
      'Bc4',
      'e6',
      'O-O',
      'd5',
      'exd5',
      'exd5',
      'Bb5',
      'Bd6',
      'Nc3',
    ]);
    expect(ne7Novel.some(m => m.rule.id === 'b-trig-nf6-ne7' && m.recommendedMove === 'Ne7')).toBe(
      true,
    );
    const nge7Novel = matchRulesForPosition(black, [
      'e4',
      'c5',
      'Nf3',
      'Nc6',
      'Bc4',
      'e6',
      'O-O',
      'd5',
      'exd5',
      'exd5',
      'Bb3',
      'Bd6',
      'Nc3',
    ]);
    expect(
      nge7Novel.some(m => m.rule.id === 'b-trig-nf6-ne7' && m.recommendedMove === 'Nge7'),
    ).toBe(true);

    // Illegal move sequences still return empty
    expect(matchRulesForPosition(white, ['e5'])).toEqual([]);
    expect(matchRulesForPosition(black, ['e5'])).toEqual([]);
  });
});

describe('buildRuleQuiz', () => {
  it('builds legal quiz decks from both white and black rulesets', () => {
    const deck = buildRuleQuiz(REPERTOIRE_RULESETS.white);
    expect(deck.length).toBeGreaterThanOrEqual(12);
    for (const item of deck) {
      const board = new Chess();
      for (let i = 0; i < item.example.decisionPly; i++) board.move(item.example.moves[i]);
      expect(item.acceptedMoves.length).toBeGreaterThan(0);
      for (const san of item.acceptedMoves) {
        expect(() => new Chess(board.fen()).move(san)).not.toThrow();
      }
    }
    const blackDeck = buildRuleQuiz(REPERTOIRE_RULESETS.black);
    expect(blackDeck.length).toBeGreaterThanOrEqual(15);
    for (const item of blackDeck) {
      const board = new Chess();
      for (let i = 0; i < item.example.decisionPly; i++) board.move(item.example.moves[i]);
      expect(item.acceptedMoves.length).toBeGreaterThan(0);
      for (const san of item.acceptedMoves) {
        expect(() => new Chess(board.fen()).move(san)).not.toThrow();
      }
    }
  });
});
