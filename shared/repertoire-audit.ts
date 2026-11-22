/**
 * Live bridges between the human decision-order rulesets (`repertoire-rules.ts`),
 * imported PGN repertoire graphs (`repertoire.ts`), Lichess move frequencies,
 * Stockfish verdicts, and finished games.
 */
import { Chess, type PieceSymbol, type Square } from 'chess.js';
import { proposeChange, type Finding } from './consolidation.ts';
import type { Evaluation, PlayerColor, PositionEval } from './protocol.ts';
import { isMine, playMove, positionKey, type Graph } from './repertoire.ts';
import {
  REPERTOIRE_RULESETS,
  matchRulesForPosition,
  type SideRuleset,
} from './repertoire-rules.ts';
import { scoreFor, verdictOf, type Verdict } from './soundness.ts';

type Evals = Record<string, PositionEval>;
type FrequencyMap = Record<string, Record<string, number> | undefined>;

/** Big eval drop threshold (centipawns) highlighted in What-If pattern simulations. */
export const BIG_EVAL_FLIP_CP = 30;

/** Live status of one Chessbook sync checklist item against an imported repertoire graph. */
export type SyncItemAudit = {
  itemId: string;
  status: 'synced' | 'pending' | 'missing' | 'other';
  actualMoves: string[];
  path: string[];
};

/** Checks every `SyncItem` in `ruleset` against the actual positions/moves in `graph`. */
export function auditSyncChecklist(
  ruleset: SideRuleset,
  graph: Graph,
): Record<string, SyncItemAudit> {
  const result: Record<string, SyncItemAudit> = {};
  for (const item of ruleset.syncChecklist) {
    const prefix = item.moves.slice(0, item.decisionPly);
    const board = new Chess();
    let valid = true;
    for (const san of prefix) {
      try {
        board.move(san);
      } catch {
        valid = false;
        break;
      }
    }
    if (!valid) {
      result[item.id] = { itemId: item.id, status: 'missing', actualMoves: [], path: prefix };
      continue;
    }

    const key = positionKey(board.fen());
    const node = graph.nodes[key];
    if (!node || !node.moves.length) {
      result[item.id] = { itemId: item.id, status: 'missing', actualMoves: [], path: prefix };
      continue;
    }

    const actualMoves = node.moves.map(m => m.san);
    const hasTo = actualMoves.includes(item.toMove);
    const hasFrom = item.fromMove ? actualMoves.includes(item.fromMove) : false;

    const status: SyncItemAudit['status'] =
      hasTo && !hasFrom ? 'synced' : hasFrom ? 'pending' : 'other';

    result[item.id] = {
      itemId: item.id,
      status,
      actualMoves,
      path: node.path.length ? node.path : prefix,
    };
  }
  return result;
}

/** One position in a repertoire where the PGN deviates from a matched playbook rule. */
export type RuleException = {
  key: string;
  path: string[];
  actual: string[];
  recommended: string;
  reason: string;
  /** Centipawn difference of playing `recommended` instead of `actual[0]`, when evaluated. */
  deltaCp: number | null;
};

/** Live compliance of one playbook rule across every matching position in an imported PGN. */
export type RuleCompliance = {
  ruleId: string;
  followed: { key: string; path: string[]; move: string }[];
  exceptions: RuleException[];
};

/**
 * Walks every player-to-move position in `graph` and audits which positions
 * follow vs deviate from the rules in `ruleset`.
 */
export function auditRulesAgainstGraph(
  ruleset: SideRuleset,
  graph: Graph,
  evals?: Evals,
): Record<string, RuleCompliance> {
  const compliance: Record<string, RuleCompliance> = {};
  if (ruleset.side !== graph.side || ruleset.status !== 'consolidated') return compliance;

  const ensure = (ruleId: string): RuleCompliance =>
    (compliance[ruleId] ??= { ruleId, followed: [], exceptions: [] });

  for (const node of Object.values(graph.nodes)) {
    if (!isMine(graph, node) || !node.moves.length) continue;
    const matches = matchRulesForPosition(ruleset, node.path);
    const actualMoves = node.moves.map(m => m.san);

    for (const match of matches) {
      if (!match.recommendedMove) continue;
      const entry = ensure(match.rule.id);
      if (actualMoves.includes(match.recommendedMove)) {
        entry.followed.push({ key: node.key, path: node.path, move: match.recommendedMove });
      } else {
        let deltaCp: number | null = null;
        if (evals && actualMoves[0]) {
          const currentChild = node.moves[0].to;
          const afterRec = playMove(node.fen, match.recommendedMove);
          const curEval = evals[currentChild];
          const recEval = afterRec ? evals[afterRec.move.to] : undefined;
          if (curEval && recEval) {
            deltaCp =
              scoreFor(graph.side, recEval.evaluation) - scoreFor(graph.side, curEval.evaluation);
          }
        }
        entry.exceptions.push({
          key: node.key,
          path: node.path,
          actual: actualMoves,
          recommended: match.recommendedMove,
          reason: match.reason,
          deltaCp,
        });
      }
    }
  }

  for (const entry of Object.values(compliance)) {
    entry.followed.sort((a, b) => a.path.length - b.path.length);
    entry.exceptions.sort((a, b) => a.path.length - b.path.length);
  }
  return compliance;
}

/** An uncovered opponent reply above the frequency cutoff, enriched with rule + engine info. */
export type CoverageGap = {
  id: string;
  parentKey: string;
  /** Shortest/highest-reach path ending in `opponentMove` (ready to preview on board). */
  path: string[];
  opponentMove: string;
  afterKey: string;
  afterFen: string;
  /** Estimated probability of reaching this uncovered position per game (0..1). */
  reach: number;
  /** Opponent's move share from the parent position (0..1). */
  frequency: number;
  /** Rounded `1 / reach`, e.g. 98 means "~1 in 98 games". */
  gamesOneIn: number;
  ruleSuggestion: {
    move: string;
    ruleId: string;
    trigger: string;
    reason: string;
  } | null;
  evaluation: Evaluation | null;
  engineBest: string | null;
};

/**
 * Scans every opponent-to-move position in `graph` with cached Lichess frequencies
 * and surfaces missing opponent replies (or dead ends where the player has no reply)
 * whose cumulative reach meets `minReach` (default 1/300 games).
 */
export function findCoverageGaps(
  graph: Graph,
  frequencies: FrequencyMap,
  reach: Record<string, number>,
  evals: Evals = {},
  options: { minReach?: number; maxResults?: number } = {},
): CoverageGap[] {
  const minReach = options.minReach ?? 1 / 300;
  const maxResults = options.maxResults ?? 60;
  const ruleset = REPERTOIRE_RULESETS[graph.side];

  // Aggregate by `afterKey` so transpositions combine their reach probabilities.
  const byAfter = new Map<
    string,
    {
      parentKey: string;
      path: string[];
      opponentMove: string;
      afterKey: string;
      afterFen: string;
      reach: number;
      bestParentReach: number;
      frequency: number;
    }
  >();

  for (const node of Object.values(graph.nodes)) {
    if (isMine(graph, node) || !node.moves.length) continue;
    const parentReach = reach[node.key] ?? 0;
    if (parentReach < minReach) continue;
    const freqMap = frequencies[node.key];
    if (!freqMap) continue;

    const coveredMoves = new Map(node.moves.map(m => [m.san, m.to]));
    for (const [san, freq] of Object.entries(freqMap)) {
      if (freq <= 0) continue;
      const edgeReach = parentReach * freq;
      if (edgeReach < minReach / 4) continue;

      const existingTarget = coveredMoves.get(san);
      // Covered only if the opponent move is in the graph AND the player has an answer there.
      if (existingTarget && (graph.nodes[existingTarget]?.moves.length ?? 0) > 0) continue;

      const played = playMove(node.fen, san);
      if (!played) continue;

      // Also skip if `played.move.to` already exists via transposition with a player answer.
      if ((graph.nodes[played.move.to]?.moves.length ?? 0) > 0) continue;

      const path = [...node.path, played.move.san];
      const existing = byAfter.get(played.move.to);
      if (existing) {
        existing.reach += edgeReach;
        if (edgeReach > existing.bestParentReach) {
          existing.parentKey = node.key;
          existing.path = path;
          existing.opponentMove = played.move.san;
          existing.bestParentReach = edgeReach;
          existing.frequency = freq;
        }
      } else {
        byAfter.set(played.move.to, {
          parentKey: node.key,
          path,
          opponentMove: played.move.san,
          afterKey: played.move.to,
          afterFen: played.fen,
          reach: edgeReach,
          bestParentReach: edgeReach,
          frequency: freq,
        });
      }
    }
  }

  const candidates = [...byAfter.values()]
    .filter(item => item.reach >= minReach)
    .sort((a, b) => b.reach - a.reach)
    .slice(0, maxResults);

  return candidates.map(item => {
    const matched =
      ruleset.status === 'consolidated'
        ? matchRulesForPosition(ruleset, item.path).find(m => m.recommendedMove)
        : undefined;
    const cached = evals[item.afterKey];
    return {
      id: `${item.parentKey}|${item.opponentMove}`,
      parentKey: item.parentKey,
      path: item.path,
      opponentMove: item.opponentMove,
      afterKey: item.afterKey,
      afterFen: item.afterFen,
      reach: item.reach,
      frequency: item.frequency,
      gamesOneIn: Math.max(1, Math.round(1 / item.reach)),
      ruleSuggestion: matched?.recommendedMove
        ? {
            move: matched.recommendedMove,
            ruleId: matched.rule.id,
            trigger: matched.rule.trigger,
            reason: matched.reason,
          }
        : null,
      evaluation: cached?.evaluation ?? null,
      engineBest: cached?.best ?? null,
    };
  });
}

/** Structural filter for testing a candidate rule hypothesis across a repertoire graph. */
export type PatternQuery = {
  /** Candidate move to test (SAN), e.g. "cxd4", "e6", "Ne5", "Nf6". */
  candidateMove: string;
  /** Optional SAN of the opponent's immediately preceding move, e.g. "d4", "Bc4", "Bg5". */
  lastOpponentMove?: string;
  /** Optional own piece/square requirement, e.g. "c5" (pawn on c5) or "Nf3" / "Bg7". */
  ownPiece?: string;
  /** Optional opponent piece/square requirement, e.g. "d4" (pawn on d4) or "Bg4". */
  oppPiece?: string;
  /** Optional SAN that the player already played earlier in the line, e.g. "e6" or "g6". */
  playedEarlier?: string;
};

/** Result for one position matched by a What-If pattern simulation. */
export type SimulatedPosition = {
  key: string;
  path: string[];
  currentMoves: string[];
  /** Canonical SAN of the tested candidate move as parsed by chess.js (e.g. "Bb5+"). */
  proposedSan: string;
  status: 'already' | 'switch';
  finding: Finding | null;
  verdict: Verdict | null;
  /** True when the candidate move drops at least `BIG_EVAL_FLIP_CP` centipawns vs current. */
  bigEvalFlip: boolean;
};

export type PatternSimulation = {
  query: PatternQuery;
  matched: number;
  alreadyPlays: number;
  wouldSwitch: number;
  totalDecisionsSaved: number;
  totalOpenLines: number;
  evalFlipCount: number;
  results: SimulatedPosition[];
};

const PIECE_TYPES = new Set<PieceSymbol>(['p', 'n', 'b', 'r', 'q', 'k']);

/** Parses comma-separated shorthand like "c4,d4" or "Nf3" into `{ type, square }[]`. */
function parsePieceSpecs(raw?: string): { type: PieceSymbol; square: Square }[] {
  if (!raw?.trim()) return [];
  const specs: { type: PieceSymbol; square: Square }[] = [];
  for (const token of raw.split(',')) {
    const clean = token.trim();
    if (!clean) continue;
    if (/^[a-h][1-8]$/.test(clean)) {
      specs.push({ type: 'p', square: clean as Square });
      continue;
    }
    const match = clean.match(/^([PNBRQKpnbrqk])([a-h][1-8])$/);
    if (!match) continue;
    const type = match[1].toLowerCase() as PieceSymbol;
    if (PIECE_TYPES.has(type)) specs.push({ type, square: match[2] as Square });
  }
  return specs;
}

/**
 * Tests a structural rule hypothesis (e.g. "whenever White plays d4 with our pawn on c5,
 * play cxd4") across every player-to-move position in `graph`.
 */
export function simulatePattern(
  graph: Graph,
  evals: Evals,
  query: PatternQuery,
): PatternSimulation {
  const candidate = query.candidateMove.trim();
  const lastOpp = query.lastOpponentMove?.trim() || '';
  const playedEarlier = query.playedEarlier?.trim() || '';
  const ownSpecs = parsePieceSpecs(query.ownPiece);
  const oppSpecs = parsePieceSpecs(query.oppPiece);
  const ownColor = graph.side === 'white' ? 'w' : 'b';
  const oppColor = ownColor === 'w' ? 'b' : 'w';

  if (!candidate) {
    return {
      query,
      matched: 0,
      alreadyPlays: 0,
      wouldSwitch: 0,
      totalDecisionsSaved: 0,
      totalOpenLines: 0,
      evalFlipCount: 0,
      results: [],
    };
  }

  const results: SimulatedPosition[] = [];
  let alreadyPlays = 0;
  let wouldSwitch = 0;
  let totalDecisionsSaved = 0;
  let totalOpenLines = 0;
  let evalFlipCount = 0;

  for (const node of Object.values(graph.nodes)) {
    if (!isMine(graph, node) || !node.moves.length) continue;
    if (lastOpp && node.path.at(-1) !== lastOpp) continue;
    if (playedEarlier) {
      const parity = graph.side === 'white' ? 0 : 1;
      const hasEarlier = node.path.some((san, idx) => idx % 2 === parity && san === playedEarlier);
      if (!hasEarlier) continue;
    }

    const board = new Chess(node.fen);
    if (
      ownSpecs.some(spec => {
        const p = board.get(spec.square);
        return !p || p.color !== ownColor || p.type !== spec.type;
      })
    ) {
      continue;
    }
    if (
      oppSpecs.some(spec => {
        const p = board.get(spec.square);
        return !p || p.color !== oppColor || p.type !== spec.type;
      })
    ) {
      continue;
    }

    // Must be a legal candidate move in this position.
    let canonicalCandidate: string;
    try {
      canonicalCandidate = board.move(candidate).san;
    } catch {
      continue;
    }

    const currentMoves = node.moves.map(m => m.san);
    if (currentMoves.includes(canonicalCandidate)) {
      alreadyPlays++;
      results.push({
        key: node.key,
        path: node.path,
        currentMoves,
        proposedSan: canonicalCandidate,
        status: 'already',
        finding: null,
        verdict: null,
        bigEvalFlip: false,
      });
      continue;
    }

    wouldSwitch++;
    const finding = proposeChange(graph, node.key, currentMoves[0], canonicalCandidate);
    const verdict = finding ? verdictOf(graph, evals, finding) : null;
    const bigEvalFlip = verdict !== null && verdict.delta <= -BIG_EVAL_FLIP_CP;
    if (bigEvalFlip) evalFlipCount++;
    if (finding) {
      totalDecisionsSaved += finding.decisionsBefore - finding.decisionsAfter;
      totalOpenLines += finding.openLines;
    }
    results.push({
      key: node.key,
      path: node.path,
      currentMoves,
      proposedSan: canonicalCandidate,
      status: 'switch',
      finding,
      verdict,
      bigEvalFlip,
    });
  }

  // Surface eval flips and switch candidates first, then already-matching lines.
  results.sort(
    (a, b) =>
      Number(b.bigEvalFlip) - Number(a.bigEvalFlip) ||
      Number(b.status === 'switch') - Number(a.status === 'switch') ||
      (a.verdict?.delta ?? 0) - (b.verdict?.delta ?? 0) ||
      a.path.length - b.path.length,
  );

  return {
    query,
    matched: results.length,
    alreadyPlays,
    wouldSwitch,
    totalDecisionsSaved,
    totalOpenLines,
    evalFlipCount,
    results,
  };
}

/** Tests playing any legal move `proposed` instead of the repertoire move at `key`. */
export function simulateSingleMove(
  graph: Graph,
  evals: Evals,
  key: string,
  proposed: string,
): { finding: Finding | null; verdict: Verdict | null; alreadyPlayed: boolean } {
  const node = graph.nodes[key];
  if (!node || !isMine(graph, node) || !node.moves.length) {
    return { finding: null, verdict: null, alreadyPlayed: false };
  }
  const clean = proposed.trim();
  const played = playMove(node.fen, clean);
  if (!played) return { finding: null, verdict: null, alreadyPlayed: false };
  if (node.moves.some(m => m.san === played.move.san)) {
    return { finding: null, verdict: null, alreadyPlayed: true };
  }
  const finding = proposeChange(graph, key, node.moves[0].san, played.move.san);
  const verdict = finding ? verdictOf(graph, evals, finding) : null;
  return { finding, verdict, alreadyPlayed: false };
}

/** One opening decision in a finished game checked against the user's consolidated ruleset. */
export type GameRuleCheck = {
  ply: number;
  played: string;
  recommended: string;
  avoidMove?: string;
  followed: boolean;
  ruleId: string;
  trigger: string;
  action: string;
  reason: string;
};

/**
 * Checks a finished game's opening moves (up to `maxPlies`) against the player's
 * consolidated ruleset (`WHITE_RULESET` or `BLACK_RULESET`).
 */
export function auditGameRules(
  moves: readonly string[],
  side: PlayerColor,
  maxPlies = 24,
): { followed: GameRuleCheck[]; broken: GameRuleCheck[]; checks: GameRuleCheck[] } {
  const ruleset = REPERTOIRE_RULESETS[side];
  if (ruleset.status !== 'consolidated' || !moves.length) {
    return { followed: [], broken: [], checks: [] };
  }

  const parity = side === 'white' ? 0 : 1;
  const limit = Math.min(moves.length, maxPlies);
  const checks: GameRuleCheck[] = [];

  for (let ply = parity; ply < limit; ply += 2) {
    const prefix = moves.slice(0, ply);
    const played = moves[ply];
    const matches = matchRulesForPosition(ruleset, prefix).filter(m => m.recommendedMove);
    if (!matches.length) continue;

    // Prefer a match whose recommended move matches what was played, otherwise the highest-priority match.
    const matched = matches.find(m => m.recommendedMove === played) ?? matches[0];
    const recommended = matched.recommendedMove!;
    const accepted = matched.example?.quizAccept
      ? [recommended, ...matched.example.quizAccept]
      : [recommended];
    const followed = accepted.includes(played);

    checks.push({
      ply,
      played,
      recommended,
      avoidMove: matched.avoidMove,
      followed,
      ruleId: matched.rule.id,
      trigger: matched.rule.trigger,
      action: matched.rule.action,
      reason: matched.reason,
    });
  }

  return {
    checks,
    followed: checks.filter(c => c.followed),
    broken: checks.filter(c => !c.followed),
  };
}
