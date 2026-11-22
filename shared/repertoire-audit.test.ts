import { describe, expect, it } from 'vitest';
import type { PositionEval } from './protocol.ts';
import { buildGraph, exportGraphToPgn, formatSyncPgn, positionKey } from './repertoire.ts';
import {
  auditGameRules,
  auditRulesAgainstGraph,
  auditSyncChecklist,
  findCoverageGaps,
  simulatePattern,
  simulateSingleMove,
} from './repertoire-audit.ts';
import { REPERTOIRE_RULESETS } from './repertoire-rules.ts';
import { reachProbabilities } from './soundness.ts';

describe('PGN export & sync formatting', () => {
  it('round-trips a branching and transposed graph without losing nodes or edges', () => {
    const pgn = `
      1. d4 d5 (1... Nf6 2. Nf3 d5 3. c4 e6 4. g3)
      2. c4 e6 (2... c6 3. Nf3 Nf6 4. g3 Bg4 5. Ne5)
      3. Nf3 Nf6 4. g3 *
    `;
    const original = buildGraph(pgn, 'white');
    const exported = exportGraphToPgn(original, 'Catalan Test');
    const reimported = buildGraph(exported, 'white');

    expect(Object.keys(reimported.nodes).sort()).toEqual(Object.keys(original.nodes).sort());
    for (const [key, node] of Object.entries(original.nodes)) {
      const origMoves = node.moves.map(m => m.san).sort();
      const reimpMoves = reimported.nodes[key].moves.map(m => m.san).sort();
      expect(reimpMoves).toEqual(origMoves);
    }
  });

  it('formats a clean numbered sync PGN line', () => {
    expect(formatSyncPgn(['e4', 'c5', 'c3', 'd5'], 3, 'Nf6')).toBe('1. e4 c5 2. c3 Nf6');
    expect(
      formatSyncPgn(['d4', 'd5', 'c4', 'c6', 'Nf3', 'Nf6', 'g3', 'Bg4', 'Qb3'], 8, 'Ne5'),
    ).toBe('1. d4 d5 2. c4 c6 3. Nf3 Nf6 4. g3 Bg4 5. Ne5');
  });
});

describe('auditSyncChecklist', () => {
  it('distinguishes synced, pending, and missing items against an imported PGN', () => {
    // Synced Slav Bg4 (5. Ne5), pending 1...Nc6 (2. c4 instead of 2. Nf3), missing Benoni.
    const graph = buildGraph(
      `1. d4 d5 (1... Nc6 2. c4) 2. c4 c6 3. Nf3 Nf6 4. g3 Bg4 5. Ne5 *`,
      'white',
    );
    const audit = auditSyncChecklist(REPERTOIRE_RULESETS.white, graph);
    expect(audit['sync-slav-bg4']?.status).toBe('synced');
    expect(audit['sync-1nc6']?.status).toBe('pending');
    expect(audit['sync-1nc6']?.actualMoves).toEqual(['c4']);
    expect(audit['sync-benoni-nf3']?.status).toBe('missing');
  });
});

describe('auditRulesAgainstGraph', () => {
  it('reports followed counts and exceptions for playbook rules in a PGN', () => {
    const graph = buildGraph(`1. e4 c5 2. Nf3 (2. c3 d5) (2. d4 cxd4) 2... Nc6 *`, 'black');
    const compliance = auditRulesAgainstGraph(REPERTOIRE_RULESETS.black, graph);
    expect(compliance['b-m2-other']?.followed.length).toBe(1);
    expect(compliance['b-m2-d4']?.followed.length).toBe(1);
    // 2. c3 plays d5 instead of the locked-in rule 2...Nf6 -> flagged as exception!
    expect(compliance['b-m2-c3']?.exceptions.length).toBe(1);
    expect(compliance['b-m2-c3']?.exceptions[0].actual).toEqual(['d5']);
    expect(compliance['b-m2-c3']?.exceptions[0].recommended).toBe('Nf6');
  });
});

describe('findCoverageGaps', () => {
  it('surfaces uncovered opponent replies above cutoff with rule suggestions', () => {
    const graph = buildGraph('1. e4 c5 2. Nf3 Nc6 3. d4 cxd4 *', 'black');
    const afterC5 = Object.values(graph.nodes).find(n => n.path.join(' ') === 'e4 c5')!;
    const frequencies: Record<string, Record<string, number>> = {
      [graph.root]: { e4: 1 },
      [afterC5.key]: { Nf3: 0.7, e5: 0.02, Qh5: 0.015, a3: 0.001 },
    };
    const reach = reachProbabilities(graph, frequencies);
    const gaps = findCoverageGaps(graph, frequencies, reach, {}, { minReach: 1 / 150 });

    expect(gaps.map(g => g.opponentMove)).toEqual(['e5', 'Qh5']);
    expect(gaps[0].gamesOneIn).toBe(50);
    expect(gaps[0].ruleSuggestion?.move).toBe('Nc6');
    expect(gaps[1].ruleSuggestion?.move).toBe('e6');
  });
});

describe('simulatePattern & simulateSingleMove', () => {
  it('tests a candidate pattern across the PGN and flags big eval flips', () => {
    const graph = buildGraph(`1. e4 c5 2. d4 (2. c3 Nf6 3. d4 Nxe4) 2... cxd4 *`, 'black');
    const afterAlapinD4 = Object.values(graph.nodes).find(
      n => n.path.join(' ') === 'e4 c5 c3 Nf6 d4',
    )!;
    const nxe4Child = afterAlapinD4.moves.find(m => m.san === 'Nxe4')!.to;
    // Construct after-cxd4 key in the Alapin position to test the -80cp flip!
    const afterCxd4Graph = buildGraph('1. e4 c5 2. c3 Nf6 3. d4 cxd4 *', 'black');
    const cxd4Key = positionKey(
      Object.values(afterCxd4Graph.nodes).find(n => n.path.join(' ') === 'e4 c5 c3 Nf6 d4 cxd4')!
        .fen,
    );
    const evals: Record<string, PositionEval> = {
      // From White's perspective: -80cp means Black is +0.80 after Nxe4; +0cp means equal after cxd4.
      [nxe4Child]: { evaluation: { type: 'cp', value: -80 }, best: null, depth: 18 },
      [cxd4Key]: { evaluation: { type: 'cp', value: 0 }, best: null, depth: 18 },
    };

    const sim = simulatePattern(graph, evals, {
      candidateMove: 'cxd4',
      lastOpponentMove: 'd4',
      ownPiece: 'c5',
    });
    expect(sim.matched).toBe(2);
    expect(sim.alreadyPlays).toBe(1);
    expect(sim.wouldSwitch).toBe(1);
    expect(sim.evalFlipCount).toBe(1);
    expect(sim.results[0].bigEvalFlip).toBe(true);
    expect(sim.results[0].verdict?.delta).toBe(-80);

    const single = simulateSingleMove(graph, evals, afterAlapinD4.key, 'cxd4');
    expect(single.alreadyPlayed).toBe(false);
    expect(single.verdict?.delta).toBe(-80);

    // Canonical SAN (e.g. typing Bb5 when it gives check Bb5+) and comma-separated piece specs.
    const boxGraph = buildGraph('1. d4 d5 2. c4 c5 3. Nf3 *', 'white');
    const boxSim = simulatePattern(
      boxGraph,
      {},
      {
        candidateMove: 'cxd5',
        ownPiece: 'c4,d4',
        oppPiece: 'c5,d5',
      },
    );
    expect(boxSim.matched).toBe(1);
    expect(boxSim.results[0].proposedSan).toBe('cxd5');

    const checkGraph = buildGraph('1. e4 e6 2. d4 d5 3. exd5 exd5 4. Nf3 *', 'white');
    const checkSim = simulatePattern(
      checkGraph,
      {},
      { candidateMove: 'Bb5', lastOpponentMove: 'exd5' },
    );
    expect(checkSim.matched).toBe(1);
    expect(checkSim.results[0].proposedSan).toBe('Bb5+');
  });
});

describe('auditGameRules', () => {
  it('identifies followed and broken playbook rules in finished games', () => {
    // White Catalan game: follows 2. c4, breaks Catalan rule by playing 7. Nc3 instead of 7. Qc2.
    const whiteMoves = [
      'd4',
      'd5',
      'c4',
      'e6',
      'Nf3',
      'Nf6',
      'g3',
      'Be7',
      'Bg2',
      'O-O',
      'O-O',
      'c6',
      'Nc3',
    ];
    const whiteAudit = auditGameRules(whiteMoves, 'white');
    expect(whiteAudit.followed.some(c => c.ruleId === 'm2-d5')).toBe(true);
    expect(
      whiteAudit.broken.some(c => c.ruleId === 'core-catalan' && c.recommended === 'Qc2'),
    ).toBe(true);

    // Black Sicilian game: follows 2...Nf6 vs Alapin, then punishes 3. d4? with 3...Nxe4!
    const blackGood = auditGameRules(['e4', 'c5', 'c3', 'Nf6', 'd4', 'Nxe4'], 'black');
    expect(blackGood.broken).toEqual([]);
    expect(blackGood.followed.length).toBe(2);
  });
});
