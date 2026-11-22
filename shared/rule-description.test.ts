import { describe, expect, it } from 'vitest';
import { findRules } from './consolidation.ts';
import { buildGraph } from './repertoire.ts';

function ruleFor(lines: string[], setup: string, side: 'white' | 'black') {
  const graph = buildGraph(lines.map(line => `${line} *`).join('\n'), side);
  const { rules } = findRules(graph);
  const found = rules.find(rule => rule.setup === setup);
  if (!found) {
    throw new Error(
      `No rule with setup "${setup}". Available: ${rules.map(r => r.setup).join(', ')}`,
    );
  }
  return found;
}

describe('describeRule', () => {
  it('describes a pawn setup, knight development, and unique opponent-move exception', () => {
    const rule = ruleFor(
      ['1. d4 Nf6 2. Nf3', '1. d4 e6 2. Nf3', '1. d4 g6 2. Nf3', '1. d4 d5 2. c4'],
      'd4',
      'white',
    );
    expect(rule.description).toBe(
      'With a pawn on d4, usually develop the knight to f3 (Nf3), except c4 against …d5.',
    );
  });

  it('describes fianchetto moves, fianchettoed setups, and castling kingside', () => {
    const lines = [
      '1. d4 d5 2. c4 e6 3. Nf3 Nf6 4. g3 Be7 5. Bg2 O-O 6. O-O c6 7. Nc3',
      '1. d4 d5 2. c4 e6 3. Nf3 Nf6 4. g3 c6 5. Bg2 Bd6 6. O-O Nbd7 7. Nbd2',
      '1. d4 Nf6 2. Nf3 g6 3. c4 Bg7 4. g3 O-O 5. Bg2 d6 6. O-O Nc6 7. Nc3',
    ];
    expect(ruleFor(lines, 'Nf3 c4 d4 g3', 'white').description).toBe(
      'With Nf3 and pawns on c4, d4, and g3, always fianchetto the bishop on g2 (Bg2).',
    );
    expect(ruleFor(lines, 'Bg2 Nf3 c4 d4 g3', 'white').description).toBe(
      'With fianchettoed Bg2, Nf3, and pawns on c4 and d4, always castle kingside (O-O).',
    );
    expect(ruleFor(lines, 'Bg2 Kg1 Nf3 Rf1 c4 d4 g3', 'white').description).toBe(
      'Castled kingside with fianchettoed Bg2, Nf3, and pawns on c4 and d4 — usually develop the knight to c3 (Nc3), except Nbd2 against …Nbd7.',
    );
  });

  it('describes queenside castling both as a move and as part of the setup', () => {
    const lines = [
      '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3 e5 7. Nb3 Be6 8. f3 Be7 9. Qd2 O-O 10. O-O-O Nc6 11. g4',
      '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3 e5 7. Nb3 Be6 8. f3 Be7 9. Qd2 Nbd7 10. O-O-O Rc8 11. g4',
    ];
    expect(ruleFor(lines, 'Be3 Nb3 Nc3 Qd2 e4 f3 −pawn', 'white').description).toBe(
      'With Be3, Nb3, Nc3, Qd2, pawns on e4 and f3, and the d-pawn traded, always castle queenside (O-O-O).',
    );
    expect(ruleFor(lines, 'Be3 Kc1 Nb3 Nc3 Qd2 Rd1 e4 f3 −pawn', 'white').description).toBe(
      'Castled queenside with Be3, Nb3, Nc3, Qd2, pawns on e4 and f3, and the d-pawn traded — always push g4.',
    );
  });

  it('distinguishes traded pawns from pawns off the board and handles no other pieces moved', () => {
    const traded = ruleFor(
      ['1. e4 c5 2. d4 cxd4 3. Qxd4 Nc6', '1. e4 c5 2. d4 cxd4 3. c3 dxc3 4. Nxc3 Nc6'],
      '−pawn',
      'black',
    );
    expect(traded.description).toBe(
      'With the c-pawn traded and no other pieces moved, always develop the knight to c6 (Nc6).',
    );

    const qga = ruleFor(
      [
        '1. d4 d5 2. c4 dxc4 3. e3 Nf6 4. Nf3',
        '1. d4 d5 2. c4 dxc4 3. e3 e6 4. Nf3',
        '1. d4 d5 2. c4 dxc4 3. e3 b5 4. a4',
      ],
      'd4 e3 −pawn',
      'white',
    );
    expect(qga.description).toBe(
      'With pawns on d4 and e3 and the c-pawn off the board, usually develop the knight to f3 (Nf3), except a4 against …b5.',
    );
  });

  it('identifies the missing bishop color and recapture after an opponent capture', () => {
    const rule = ruleFor(
      [
        '1. d4 d5 2. c4 e6 3. Nf3 Bb4+ 4. Bd2 Bxd2+ 5. Nbxd2',
        '1. d4 Nf6 2. Nf3 e6 3. c4 Bb4+ 4. Bd2 Bxd2+ 5. Nbxd2',
      ],
      'Nf3 c4 d4 −B',
      'white',
    );
    expect(rule.description).toBe(
      'With Nf3, pawns on c4 and d4, and the dark-squared bishop off the board, always recapture on d2 with the knight (Nbxd2) after …Bxd2+.',
    );
  });

  it('notes a displaced pawn when no pawn has been lost', () => {
    const rule = ruleFor(
      ['1. d4 e5 2. dxe5 Nc6 3. Nf3', '1. d4 e5 2. dxe5 d6 3. Nf3'],
      'e5',
      'white',
    );
    expect(rule.description).toBe(
      'With a pawn on e5 (no d-pawn), always develop the knight to f3 (Nf3).',
    );
  });

  it('describes the starting position for Black and avoids overclaiming shared triggers', () => {
    const startRule = ruleFor(['1. e4 c5', '1. c4 c5', '1. d4 Nf6'], 'starting setup', 'black');
    expect(startRule.description).toBe(
      'From the starting position, usually push c5, except Nf6 against d4.',
    );

    // 2...c5 occurs after both 1. d4 Nf6 2. Nf3 and 1. d4 e6 2. Nf3, with different White answers.
    const sharedTrigger = ruleFor(
      ['1. d4 Nf6 2. Nf3 g6 3. c4', '1. d4 Nf6 2. Nf3 c5 3. d5', '1. d4 e6 2. Nf3 c5 3. c4'],
      'Nf3 d4',
      'white',
    );
    expect(sharedTrigger.description).toBe(
      'With Nf3 and a pawn on d4, usually push c4, except d5 in 1 line.',
    );
  });

  it('uses "most often" for pluralities and summarizes 4+ exceptions concisely', () => {
    const lines = [
      '1. d4 d5 2. c4 e6 3. Nf3 Nf6 4. g3',
      '1. d4 d5 2. c4 e6 3. Nf3 c6 4. g3',
      '1. d4 d5 2. c4 e6 3. Nf3 Bb4+ 4. Bd2',
      '1. d4 d5 2. c4 e6 3. Nf3 c5 4. cxd5',
      '1. d4 d5 2. c4 c6 3. Nf3 Bf5 4. Qb3',
      '1. d4 d5 2. c4 c6 3. Nf3 Bg4 4. Ne5',
    ];
    const rule = ruleFor(lines, 'Nf3 c4 d4', 'white');
    expect(rule.description).toBe(
      'With Nf3 and pawns on c4 and d4, most often push g3, deviating in 4 lines (Bd2, cxd5, Qb3, Ne5).',
    );
  });

  it('recognizes blocking a check and stepping out of check', () => {
    const block = ruleFor(
      ['1. d4 d5 2. c4 e6 3. Nf3 Bb4+ 4. Bd2', '1. d4 Nf6 2. Nf3 e6 3. c4 Bb4+ 4. Bd2'],
      'Nf3 c4 d4',
      'white',
    );
    expect(block.description).toBe(
      'With Nf3 and pawns on c4 and d4, always block the check with Bd2 after …Bb4+.',
    );

    const step = ruleFor(
      ['1. e4 e5 2. f4 Qh4+ 3. Ke2', '1. e4 e6 2. f4 Qh4+ 3. Ke2'],
      'e4 f4',
      'white',
    );
    expect(step.description).toBe(
      'With pawns on e4 and f4, always step out of check with Ke2 after …Qh4+.',
    );
  });
});
