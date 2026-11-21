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

  it('has consolidated white ruleset and clean pending black scaffold', () => {
    expect(REPERTOIRE_RULESETS.white.status).toBe('consolidated');
    expect(REPERTOIRE_RULESETS.white.sections).toHaveLength(4);
    expect(REPERTOIRE_RULESETS.white.syncChecklist.length).toBeGreaterThanOrEqual(7);

    expect(REPERTOIRE_RULESETS.black.status).toBe('pending');
    expect(REPERTOIRE_RULESETS.black.sections).toEqual([]);
    expect(REPERTOIRE_RULESETS.black.syncChecklist).toEqual([]);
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
    // Early ...c5 with d5 empty via 1...d6 2. Nf3 c5
    const earlyC5 = matchRulesForPosition(white, ['d4', 'd6', 'Nf3', 'c5']);
    expect(earlyC5.some(m => m.rule.id === 'trig-early-c5' && m.recommendedMove === 'd5')).toBe(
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

  it('returns empty for black while pending and for illegal move sequences', () => {
    expect(matchRulesForPosition(REPERTOIRE_RULESETS.black, ['e4'])).toEqual([]);
    expect(matchRulesForPosition(white, ['e5'])).toEqual([]);
  });
});

describe('buildRuleQuiz', () => {
  it('builds a legal quiz deck from the white ruleset', () => {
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
    expect(buildRuleQuiz(REPERTOIRE_RULESETS.black)).toEqual([]);
  });
});
