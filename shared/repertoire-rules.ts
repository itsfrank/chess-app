/**
 * Structured, human-authored repertoire rulesets (White and Black) for quick
 * game-prep recall, interactive board exploration, rule quizzing, and
 * external-book (e.g. Chessbook) sync tracking.
 */
import { Chess } from 'chess.js';
import type { PlayerColor } from './protocol.ts';
import { positionKey } from './repertoire.ts';

/** An illustrative line demonstrating a rule at a specific decision ply. */
export type RuleExample = {
  id: string;
  /** Short label shown on the chip (e.g. "Slav 3…Bg4", "vs 3…b5 trap"). */
  label: string;
  /** Full SAN sequence from move 1 (includes the trigger, rule move, and follow-up). */
  moves: string[];
  /** Half-move index where the rule fires (0-based; `moves[decisionPly]` is the rule move). */
  decisionPly: number;
  /** Optional move to highlight as the old/avoided move at `decisionPly`. */
  avoid?: string;
  /** Optional short caption shown when this line is active on the board. */
  note?: string;
  /** Whether to include this example in the interactive "Quiz me" deck. */
  quiz?: boolean;
  /** Override accepted moves in quiz mode (defaults to `[moves[decisionPly]]`). */
  quizAccept?: string[];
  /** Short quiz prompt shown above the board. */
  quizPrompt?: string;
};

/** One concrete decision rule inside a section. */
export type RepertoireRule = {
  id: string;
  /** Trigger / condition (what the opponent played or the board shape). */
  trigger: string;
  /** The headline response or plan (e.g. "2. c4", "Ne5 → Qb3", "7. Qc2 → Rd1 → Nbd2 → e4"). */
  action: string;
  /** Concise explanation of why the rule works and how to follow up. */
  summary: string;
  /** Extra bullets / caveats / rules of thumb. */
  details?: string[];
  /** Search tags (openings, motifs, moves). */
  tags?: string[];
  /** Playable examples on the board. */
  examples: RuleExample[];
};

/** A stage in game-decision order (e.g. Move 2, Universal Triggers, Core Plan). */
export type RuleSection = {
  id: string;
  step: string;
  title: string;
  subtitle: string;
  rules: RepertoireRule[];
};

/** One pending/completed update to sync back to Chessbook (or another study). */
export type SyncItem = {
  id: string;
  title: string;
  /** Move sequence leading up to the position to update (plus optional follow-up). */
  moves: string[];
  /** Half-move index where the change occurs. */
  decisionPly: number;
  /** Old move being replaced (if this is a replacement rather than a verification). */
  fromMove?: string;
  /** New/verified move to have in book. */
  toMove: string;
  /** Follow-up note or rationale. */
  note: string;
  optional?: boolean;
};

/** Complete repertoire ruleset for one colour. */
export type SideRuleset = {
  side: PlayerColor;
  name: string;
  subtitle: string;
  status: 'consolidated' | 'pending';
  sections: RuleSection[];
  syncChecklist: SyncItem[];
};

/** Result of matching the current board position against the active ruleset. */
export type RuleMatch = {
  rule: RepertoireRule;
  section: RuleSection;
  /** The specific move recommended in the current position (verified legal). */
  recommendedMove?: string;
  /** An alternative/old move to avoid here (verified legal). */
  avoidMove?: string;
  /** Matched illustrative example, if any. */
  example?: RuleExample;
  /** Explanation of why this rule fired in the current position. */
  reason: string;
};

/** One interactive quiz question derived from a rule example. */
export type RuleQuizItem = {
  id: string;
  rule: RepertoireRule;
  section: RuleSection;
  example: RuleExample;
  prompt: string;
  acceptedMoves: string[];
};

const WHITE_RULESET: SideRuleset = {
  side: 'white',
  name: '1. d4 Catalan-ish',
  subtitle: 'Structured in the exact order decisions happen in a game.',
  status: 'consolidated',
  sections: [
    {
      id: 'move-2',
      step: '1',
      title: 'Move 2 (after 1. d4)',
      subtitle: 'Your first fork — four clean buckets covering every Black reply to 1. d4.',
      rules: [
        {
          id: 'm2-d5',
          trigger: '1…d5',
          action: '2. c4',
          summary: 'Enter Queen’s Gambit / Catalan territory right away.',
          details: [
            'Check §3 for special replies (QGA, Marshall, Albin) and §2 for early triggers.',
          ],
          tags: ['qg', 'catalan', 'slav', 'qgd', 'd5', 'c4'],
          examples: [
            {
              id: 'm2-d5-catalan',
              label: '1…d5 → 2. c4',
              moves: ['d4', 'd5', 'c4', 'e6', 'Nf3', 'Nf6', 'g3', 'Be7', 'Bg2', 'O-O', 'O-O'],
              decisionPly: 2,
              note: 'Immediate 2. c4 against 1…d5 to steer into Queen’s Gambit / Catalan structures.',
              quiz: true,
              quizPrompt: 'Black opens 1…d5. What is your Move 2 rule?',
            },
          ],
        },
        {
          id: 'm2-englund',
          trigger: '1…e5 (Englund)',
          action: '2. dxe5',
          summary: 'Accept the gambit, then play 3. Nf3 Qe7 → 4. Bg5.',
          details: [
            'Against 4…f6: 5. exf6! gxf6 6. Bf4.',
            'Against 4…Qb4+: 5. Bd2 (same …Bb4+ block rule).',
          ],
          tags: ['englund', 'gambit', 'e5', 'dxe5', 'bg5', 'bf4', 'bd2'],
          examples: [
            {
              id: 'm2-englund-accept',
              label: '2. dxe5',
              moves: ['d4', 'e5', 'dxe5', 'Nc6', 'Nf3', 'Qe7', 'Bg5', 'f6', 'exf6', 'gxf6', 'Bf4'],
              decisionPly: 2,
              note: 'Take on e5, develop Nf3, and meet 3…Qe7 with 4. Bg5.',
            },
            {
              id: 'm2-englund-bg5',
              label: '3…Qe7 → 4. Bg5',
              moves: ['d4', 'e5', 'dxe5', 'Nc6', 'Nf3', 'Qe7', 'Bg5', 'f6', 'exf6', 'gxf6', 'Bf4'],
              decisionPly: 6,
              note: 'After 3…Qe7, play 4. Bg5! If 4…f6, answer 5. exf6! gxf6 6. Bf4.',
              quiz: true,
              quizPrompt: 'Englund Gambit after 3…Qe7. What is your move?',
            },
            {
              id: 'm2-englund-qb4',
              label: '4…Qb4+ → 5. Bd2',
              moves: ['d4', 'e5', 'dxe5', 'Nc6', 'Nf3', 'Qe7', 'Bg5', 'Qb4+', 'Bd2', 'Qxb2', 'Nc3'],
              decisionPly: 8,
              note: 'Block the b4 check calmly with 5. Bd2.',
            },
          ],
        },
        {
          id: 'm2-benoni',
          trigger: '1…c5 (Benoni)',
          action: '2. d5',
          summary: 'Claim space immediately with 2. d5, then follow up with c4.',
          details: [
            'In the Modern Benoni (…e6 3. c4 exd5 4. cxd5 d6), develop 5. Nf3 (not 5. Nc3).',
          ],
          tags: ['benoni', 'c5', 'd5', 'c4', 'nf3'],
          examples: [
            {
              id: 'm2-benoni-d5',
              label: '1…c5 → 2. d5',
              moves: ['d4', 'c5', 'd5', 'e6', 'c4', 'exd5', 'cxd5', 'd6', 'Nf3'],
              decisionPly: 2,
              note: 'Push 2. d5 whenever d5 is empty against an early …c5, then follow with c4.',
              quiz: true,
              quizPrompt: 'Black plays 1…c5 (Benoni). What is your Move 2 rule?',
            },
            {
              id: 'm2-benoni-nf3',
              label: 'Modern Benoni → 5. Nf3',
              moves: ['d4', 'c5', 'd5', 'e6', 'c4', 'exd5', 'cxd5', 'd6', 'Nf3', 'Nf6', 'Nc3'],
              decisionPly: 8,
              avoid: 'Nc3',
              note: 'Develop 5. Nf3 first instead of 5. Nc3 to stay unified with your Nf3-first move orders.',
              quiz: true,
              quizPrompt: 'Modern Benoni after 4…d6. Which knight develops on move 5?',
            },
          ],
        },
        {
          id: 'm2-other',
          trigger: 'Everything else (Nf6, e6, g6, d6, c6, b6, f5, Nc6)',
          action: '2. Nf3',
          summary: 'Develop 2. Nf3 flexibly. Next move: push d5 vs early …c5, otherwise play c4.',
          details: [
            'Covers 1…Nc6 as well (2. Nf3, not 2. c4), keeping every non-d5/e5/c5 move under one default.',
          ],
          tags: ['nf6', 'e6', 'g6', 'd6', 'c6', 'b6', 'f5', 'nc6', 'nf3', 'kid', 'qid', 'dutch'],
          examples: [
            {
              id: 'm2-other-nf6',
              label: '1…Nf6 → 2. Nf3',
              moves: ['d4', 'Nf6', 'Nf3', 'g6', 'c4', 'Bg7', 'g3', 'd6', 'Bg2', 'O-O', 'O-O'],
              decisionPly: 2,
              note: 'Default 2. Nf3 against 1…Nf6, then c4 → g3 → Bg2 → O-O.',
            },
            {
              id: 'm2-other-nc6',
              label: '1…Nc6 → 2. Nf3',
              moves: ['d4', 'Nc6', 'Nf3', 'd5', 'c4', 'Bg4', 'cxd5', 'Qxd5', 'Nc3'],
              decisionPly: 2,
              avoid: 'c4',
              note: 'Even against 1…Nc6, keep the universal 2. Nf3 rule instead of 2. c4.',
              quiz: true,
              quizPrompt: 'Black plays 1…Nc6. What is your unified Move 2?',
            },
          ],
        },
      ],
    },
    {
      id: 'triggers',
      step: '2',
      title: 'Universal Tactical & Structural Triggers',
      subtitle:
        'Whenever one of these pops up before you finish castling, it overrides the default fianchetto setup.',
      rules: [
        {
          id: 'trig-early-c5',
          trigger: 'Early …c5 with d5 empty (before Bg2)',
          action: 'Push d5, then c4',
          summary: 'Grab the d5 square before Black can contest it, then clamp down with c4.',
          details: [
            'Applies before Bg2 is on the board — once you have castled in the Fianchetto KID (6…c5), keep 7. Nc3 instead so Bg2 stays open.',
          ],
          tags: ['c5', 'd5', 'c4', 'benoni', 'early', 'space'],
          examples: [
            {
              id: 'trig-early-c5-e6',
              label: '1…e6 2. Nf3 c5 → 3. d5',
              moves: ['d4', 'e6', 'Nf3', 'c5', 'd5', 'exd5', 'c4', 'd6', 'Nc3'],
              decisionPly: 4,
              avoid: 'c4',
              note: 'Push 3. d5 first while d5 is empty (rather than 3. c4), then follow up with c4.',
              quiz: true,
              quizPrompt:
                'Black plays an early 2…c5 with d5 empty (before Bg2). What overrides setup?',
            },
            {
              id: 'trig-early-c5-nf6',
              label: '1…Nf6 2. Nf3 c5 → 3. d5',
              moves: ['d4', 'Nf6', 'Nf3', 'c5', 'd5', 'e6', 'c4', 'exd5', 'cxd5', 'd6'],
              decisionPly: 4,
              note: 'Same universal rule: d5 is free before Bg2, so push 3. d5 then c4.',
            },
          ],
        },
        {
          id: 'trig-pawn-box',
          trigger: '2×2 pawn box (c4, d4 vs c5, d5)',
          action: 'Always take cxd5',
          summary: 'Resolve the four-pawn center tension immediately with cxd5.',
          details: [
            'Prevents Black from dictating the central capture and gives you clean piece play.',
          ],
          tags: ['tarrasch', 'pawn box', 'cxd5', 'c5', 'd5', 'tension'],
          examples: [
            {
              id: 'trig-pawn-box-tarrasch',
              label: 'Tarrasch …c5 → cxd5',
              moves: ['d4', 'd5', 'c4', 'e6', 'Nf3', 'c5', 'cxd5', 'exd5', 'g3', 'Nc6', 'Bg2'],
              decisionPly: 6,
              note: 'As soon as the 2×2 box (c4/d4 vs c5/d5) forms, take cxd5 right away.',
              quiz: true,
              quizPrompt: 'The 2×2 central pawn box (c4, d4 vs c5, d5) appears. What is your rule?',
            },
            {
              id: 'trig-pawn-box-2c5',
              label: '2…c5 → 3. cxd5',
              moves: ['d4', 'd5', 'c4', 'c5', 'cxd5', 'Nf6', 'Nf3', 'cxd4', 'Nxd4'],
              decisionPly: 4,
              note: 'Even on move 2 (Symmetrical Defense), resolve the 2×2 box immediately with 3. cxd5.',
            },
          ],
        },
        {
          id: 'trig-bg4',
          trigger: 'c8 bishop vacates to g4 (with Nf3 out)',
          action: 'Kick with Ne5 first → then Qb3',
          summary:
            'When the c8 bishop leaves b7 undefended by going to g4 and Nf3 is already out, kick it with Ne5 first (then Qb3 after …Bh5).',
          details: [
            'Objectively stronger than immediate Qb3 in both Slav …Bg4 lines (3…Bg4 and 4. g3 Bg4).',
          ],
          tags: ['slav', 'bg4', 'ne5', 'qb3', 'b7', 'bishop', 'kick'],
          examples: [
            {
              id: 'trig-bg4-slav3',
              label: 'Slav 3…Bg4 → 4. Ne5',
              moves: ['d4', 'd5', 'c4', 'c6', 'Nf3', 'Bg4', 'Ne5', 'Bh5', 'Qb3', 'Qb6', 'cxd5'],
              decisionPly: 6,
              note: 'Kick the g4 bishop with 4. Ne5 first, then hit b7 with 5. Qb3 after 4…Bh5.',
              quiz: true,
              quizPrompt:
                'Slav 3…Bg4 leaves b7 undefended, with Nf3 already out. What comes first?',
            },
            {
              id: 'trig-bg4-slav4',
              label: 'Slav 4. g3 Bg4 → 5. Ne5',
              moves: ['d4', 'd5', 'c4', 'c6', 'Nf3', 'Nf6', 'g3', 'Bg4', 'Ne5', 'Bf5', 'cxd5'],
              decisionPly: 8,
              avoid: 'Qb3',
              note: 'Same kick-first rule makes …Bg4 → Ne5 2-for-2 across your Slav lines.',
            },
          ],
        },
        {
          id: 'trig-bf5',
          trigger: 'c8 bishop vacates to f5 (or before Nf3)',
          action: 'Qb3 immediately',
          summary:
            'If Black’s light-squared bishop leaves b7 undefended on f5 (not kickable by Ne5), target b7 right away with Qb3.',
          details: ['Forces an awkward concession on b7 or a passive …Qb6/…Qc8 defense.'],
          tags: ['slav', 'bf5', 'qb3', 'b7', 'bishop'],
          examples: [
            {
              id: 'trig-bf5-slav3',
              label: 'Slav 3…Bf5 → 4. Qb3',
              moves: ['d4', 'd5', 'c4', 'c6', 'Nf3', 'Bf5', 'Qb3', 'Qb6', 'cxd5'],
              decisionPly: 6,
              note: 'Bishop on f5 is not kickable by Ne5, so hit b7 immediately with 4. Qb3.',
              quiz: true,
              quizPrompt:
                'Slav 3…Bf5 leaves b7 undefended (not kickable by Ne5). What is your move?',
            },
            {
              id: 'trig-bf5-slav4',
              label: 'Slav 4. g3 Bf5 → 5. Qb3',
              moves: ['d4', 'd5', 'c4', 'c6', 'Nf3', 'Nf6', 'g3', 'Bf5', 'Qb3', 'Qb6', 'c5'],
              decisionPly: 8,
              note: 'Same immediate 5. Qb3 trigger against 4…Bf5.',
            },
            {
              id: 'trig-bf5-early',
              label: '2…Bf5 → 3. Qb3',
              moves: ['d4', 'd5', 'c4', 'Bf5', 'Qb3', 'b6', 'cxd5'],
              decisionPly: 4,
              note: 'Before Nf3 is out, early …Bf5 is still met immediately by 3. Qb3.',
            },
          ],
        },
        {
          id: 'trig-bb4',
          trigger: 'Check on b4 (…Bb4+)',
          action: 'Bd2, then recapture Nbxd2',
          summary: 'Always interpose with Bd2 and recapture with the b1-knight (Nbxd2).',
          details: ['Keeps your f3-knight and Catalan structure intact without tangling pieces.'],
          tags: ['bogo', 'bb4', 'bd2', 'nbxd2', 'check', 'catalan'],
          examples: [
            {
              id: 'trig-bb4-bogo',
              label: 'Bogo …Bb4+ → Bd2',
              moves: ['d4', 'Nf6', 'Nf3', 'e6', 'c4', 'Bb4+', 'Bd2', 'Bxd2+', 'Nbxd2', 'O-O', 'g3'],
              decisionPly: 6,
              note: 'Block with 4. Bd2, then recapture 5. Nbxd2 if Black trades.',
              quiz: true,
              quizPrompt: 'Black gives check with 3…Bb4+. How do you block and recapture?',
            },
            {
              id: 'trig-bb4-catalan',
              label: 'Catalan …Bb4+ → Bd2',
              moves: [
                'd4',
                'd5',
                'c4',
                'e6',
                'Nf3',
                'Nf6',
                'g3',
                'Bb4+',
                'Bd2',
                'Bxd2+',
                'Nbxd2',
                'O-O',
                'Bg2',
              ],
              decisionPly: 8,
              note: 'Same Bd2 → Nbxd2 recipe in the Catalan check.',
            },
          ],
        },
      ],
    },
    {
      id: 'special-qg',
      step: '3',
      title: 'Special Replies to 1. d4 d5 2. c4',
      subtitle: 'Concrete responses to the three non-standard replies to the Queen’s Gambit.',
      rules: [
        {
          id: 'spec-qga',
          trigger: 'QGA (2…dxc4)',
          action: '3. e3 → 4. a4 vs 3…b5, else 4. Nf3 → 5. Bxc4',
          summary:
            'Play 3. e3 calmly. Punish 3…b5 with the 4. a4! trap; against everything else play 4. Nf3 → 5. Bxc4 (or 5. Nc3 vs 4…Be6).',
          details: [
            'Against 3…b5: 4. a4! undermines the pawn chain (4…c6 5. axb5 cxb5 6. Qf3 wins the a8 rook).',
            'Against 4…Be6 (trying to cling to c4): develop 5. Nc3 instead of 5. Bxc4.',
          ],
          tags: ['qga', 'dxc4', 'e3', 'a4', 'b5', 'trap', 'nf3', 'bxc4', 'nc3'],
          examples: [
            {
              id: 'spec-qga-e3',
              label: '2…dxc4 → 3. e3',
              moves: ['d4', 'd5', 'c4', 'dxc4', 'e3', 'Nf6', 'Nf3', 'e6', 'Bxc4'],
              decisionPly: 4,
              note: 'Quiet 3. e3 prepares Bxc4 and sets the 3…b5 4. a4! trap.',
              quiz: true,
              quizPrompt: 'Queen’s Gambit Accepted (2…dxc4). What is your move 3?',
            },
            {
              id: 'spec-qga-a4',
              label: '3…b5 trap → 4. a4!',
              moves: ['d4', 'd5', 'c4', 'dxc4', 'e3', 'b5', 'a4', 'c6', 'axb5', 'cxb5', 'Qf3'],
              decisionPly: 6,
              note: '4. a4! traps Black if they try to defend c4 with …b5 and …c6 (6. Qf3 hits a8).',
              quiz: true,
              quizPrompt: 'QGA after 3. e3 b5. How do you punish Black trying to hold the pawn?',
            },
            {
              id: 'spec-qga-be6',
              label: '4…Be6 → 5. Nc3',
              moves: ['d4', 'd5', 'c4', 'dxc4', 'e3', 'Nf6', 'Nf3', 'Be6', 'Nc3'],
              decisionPly: 8,
              note: 'When Black tries to guard c4 with 4…Be6, play 5. Nc3 instead of capturing.',
            },
          ],
        },
        {
          id: 'spec-marshall',
          trigger: 'Marshall Defense (2…Nf6)',
          action: '3. cxd5 → 4. e4 vs …Nxd5, 4. Nc3 vs …Qxd5',
          summary:
            'Punish 2…Nf6 by taking 3. cxd5 right away: claim the full center with 4. e4 against 3…Nxd5, or gain tempo with 4. Nc3 against 3…Qxd5.',
          details: ['Upgraded from 4. Nf3 → 4. e4 vs 3…Nxd5 to grab the full center immediately.'],
          tags: ['marshall', 'nf6', 'cxd5', 'e4', 'nc3', 'nxd5', 'qxd5'],
          examples: [
            {
              id: 'spec-marshall-e4',
              label: '3…Nxd5 → 4. e4',
              moves: ['d4', 'd5', 'c4', 'Nf6', 'cxd5', 'Nxd5', 'e4', 'Nf6', 'Nc3'],
              decisionPly: 6,
              avoid: 'Nf3',
              note: 'Take the full center with 4. e4 (instead of 4. Nf3) to punish 3…Nxd5.',
              quiz: true,
              quizPrompt: 'Marshall Defense after 3. cxd5 Nxd5. What is your upgraded move 4?',
            },
            {
              id: 'spec-marshall-nc3',
              label: '3…Qxd5 → 4. Nc3',
              moves: ['d4', 'd5', 'c4', 'Nf6', 'cxd5', 'Qxd5', 'Nc3', 'Qa5', 'Nf3'],
              decisionPly: 6,
              note: 'Develop with tempo against the queen using 4. Nc3.',
              quiz: true,
              quizPrompt: 'Marshall Defense after 3. cxd5 Qxd5. What is your move 4?',
            },
          ],
        },
        {
          id: 'spec-albin',
          trigger: 'Albin Countergambit (2…e5)',
          action: '3. dxe5 d4 4. a3 Nc6 5. Nf3 Bg4 6. Nbd2',
          summary:
            'Accept 3. dxe5, stop …Bb4+ with 4. a3, then build Nf3 + Nbd2 (and 7. h3 vs …Nge7).',
          details: ['4. a3 prevents the annoying …Bb4+ check and clears b4/e3 ideas cleanly.'],
          tags: ['albin', 'e5', 'dxe5', 'a3', 'nbd2', 'h3'],
          examples: [
            {
              id: 'spec-albin-a3',
              label: '3…d4 → 4. a3',
              moves: [
                'd4',
                'd5',
                'c4',
                'e5',
                'dxe5',
                'd4',
                'a3',
                'Nc6',
                'Nf3',
                'Bg4',
                'Nbd2',
                'Nge7',
                'h3',
              ],
              decisionPly: 6,
              note: 'Play 4. a3 to take away …Bb4+, then follow with 5. Nf3, 6. Nbd2, and 7. h3 vs …Nge7.',
              quiz: true,
              quizPrompt: 'Albin Countergambit after 3. dxe5 d4. What is your move 4?',
            },
            {
              id: 'spec-albin-nbd2',
              label: '5…Bg4 → 6. Nbd2 → 7. h3',
              moves: [
                'd4',
                'd5',
                'c4',
                'e5',
                'dxe5',
                'd4',
                'a3',
                'Nc6',
                'Nf3',
                'Bg4',
                'Nbd2',
                'Nge7',
                'h3',
              ],
              decisionPly: 10,
              note: 'Complete queenside coordination with 6. Nbd2, then ask the bishop the question with 7. h3.',
            },
          ],
        },
      ],
    },
    {
      id: 'fianchetto',
      step: '4',
      title: 'Core Fianchetto Plan (d4 + c4 + Nf3 + g3 + Bg2 + O-O)',
      subtitle:
        'Once none of the triggers above apply, castle with Nf3 → c4 → g3 → Bg2 → O-O, then split on one question.',
      rules: [
        {
          id: 'core-catalan',
          trigger: 'Did Black play …d5? (Catalan)',
          action: '7. Qc2 → 8. Rd1 → 9. Nbd2 → e4',
          summary:
            'Unify every Closed Catalan setup under 7. Qc2, preparing Rd1, Nbd2, and the e4 break.',
          details: [
            'Rule of thumb: never play Nc3 after Qc2 while c4/d5 tension is still on the board.',
            'If Black takes …dxc4: recapture Qxc4 (or play Nbd2 against …Bd6).',
            'If Black rushes 7…e5? (in …Bd6): punish with 8. cxd5 cxd5 9. dxe5 Nxe5 10. Nc3!.',
          ],
          tags: ['catalan', 'd5', 'qc2', 'rd1', 'nbd2', 'e4', 'bd6', 'be7', 'dxc4'],
          examples: [
            {
              id: 'core-catalan-be7',
              label: 'Closed Catalan (5…Be7) → 7. Qc2',
              moves: [
                'd4',
                'd5',
                'c4',
                'e6',
                'Nf3',
                'Nf6',
                'g3',
                'c6',
                'Bg2',
                'Be7',
                'O-O',
                'O-O',
                'Qc2',
                'Nbd7',
                'Rd1',
                'b6',
                'Nbd2',
              ],
              decisionPly: 12,
              avoid: 'Nc3',
              note: 'Black played …d5, so start the Catalan plan with 7. Qc2 (not 7. Nc3), then Rd1 → Nbd2 → e4.',
              quiz: true,
              quizPrompt:
                'Core fianchetto done and Black has …d5 (Closed Catalan vs …Be7). Move 7?',
            },
            {
              id: 'core-catalan-bd6',
              label: 'Closed Catalan (5…Bd6) → 7. Qc2',
              moves: [
                'd4',
                'd5',
                'c4',
                'e6',
                'Nf3',
                'Nf6',
                'g3',
                'c6',
                'Bg2',
                'Bd6',
                'O-O',
                'Nbd7',
                'Qc2',
                'O-O',
                'Rd1',
              ],
              decisionPly: 12,
              avoid: 'Nbd2',
              note: 'Same 7. Qc2 move order against …Bd6 so both Closed Catalans share one plan.',
            },
            {
              id: 'core-catalan-e5',
              label: 'vs rushed 7…e5? → 8. cxd5',
              moves: [
                'd4',
                'd5',
                'c4',
                'e6',
                'Nf3',
                'Nf6',
                'g3',
                'c6',
                'Bg2',
                'Bd6',
                'O-O',
                'Nbd7',
                'Qc2',
                'e5',
                'cxd5',
                'cxd5',
                'dxe5',
                'Nxe5',
                'Nc3',
              ],
              decisionPly: 14,
              note: 'Punish premature 7…e5? with 8. cxd5 cxd5 9. dxe5 Nxe5 10. Nc3! — now c4/d5 tension is gone so Nc3 shines.',
              quiz: true,
              quizPrompt: 'In the …Bd6 Closed Catalan, Black rushes 7…e5?. How do you punish it?',
            },
            {
              id: 'core-catalan-dxc4',
              label: '…dxc4 → Qxc4',
              moves: [
                'd4',
                'd5',
                'c4',
                'e6',
                'Nf3',
                'Nf6',
                'g3',
                'c6',
                'Bg2',
                'Be7',
                'O-O',
                'O-O',
                'Qc2',
                'dxc4',
                'Qxc4',
              ],
              decisionPly: 14,
              note: 'When Black takes …dxc4 against Qc2, simply recapture Qxc4 (or Nbd2 vs …Bd6).',
            },
            {
              id: 'core-catalan-bd6-dxc4',
              label: '…Bd6 & …dxc4 → Nbd2',
              moves: [
                'd4',
                'd5',
                'c4',
                'e6',
                'Nf3',
                'Nf6',
                'g3',
                'c6',
                'Bg2',
                'Bd6',
                'O-O',
                'Nbd7',
                'Qc2',
                'dxc4',
                'Nbd2',
              ],
              decisionPly: 14,
              note: 'Against …Bd6 + …dxc4, develop 8. Nbd2 to recapture with the knight and target c4 cleanly.',
            },
          ],
        },
        {
          id: 'core-non-d5',
          trigger: 'Did Black NOT play …d5? (KID / QID / Modern)',
          action: '7. Nc3 → then e4 (or Qc2)',
          summary:
            'With no …d5 pawn on the board, put the knight on its active c3 square immediately, then look for e4.',
          details: [
            'Against Fianchetto KID 6…c5: keep 7. Nc3! It keeps Bg2 open, stops 7…b5 cold, and lets you play 8. d5 Na5 (winning a tempo) or 8. dxc5 against 7…Nc6.',
            'Boundary with §2: early …c5 (before Bg2) → d5; post-O-O fianchetto (no …d5) → 7. Nc3.',
          ],
          tags: ['kid', 'qid', 'modern', 'nc3', 'e4', 'c5', 'bg2', 'fianchetto'],
          examples: [
            {
              id: 'core-kid-main',
              label: 'KID (6…Nbd7) → 7. Nc3',
              moves: [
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
                'Nbd7',
                'Nc3',
                'e5',
                'e4',
              ],
              decisionPly: 12,
              note: 'No …d5 on the board → 7. Nc3 immediately, followed by e4.',
              quiz: true,
              quizPrompt: 'Core fianchetto done and Black did NOT play …d5 (KID). Move 7?',
            },
            {
              id: 'core-kid-c5',
              label: 'KID 6…c5 → keep 7. Nc3',
              moves: [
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
                'Nc3',
                'Nc6',
                'd5',
                'Na5',
              ],
              decisionPly: 12,
              avoid: 'd5',
              note: 'Keep 7. Nc3 (not 7. d5): keeps Bg2 open, stops 7…b5, and against 7…Nc6 gives you 8. d5 Na5 or 8. dxc5.',
              quiz: true,
              quizPrompt: 'Fianchetto KID after 6…c5 (post-O-O, Bg2 is out). 7. Nc3 or 7. d5?',
            },
            {
              id: 'core-qid',
              label: 'QID (…b6) → 7. Nc3',
              moves: [
                'd4',
                'Nf6',
                'Nf3',
                'e6',
                'c4',
                'b6',
                'g3',
                'Bb7',
                'Bg2',
                'Be7',
                'O-O',
                'O-O',
                'Nc3',
                'Ne4',
                'Qc2',
              ],
              decisionPly: 12,
              note: 'No …d5 in the QID either → 7. Nc3 right away, then Qc2 / e4.',
            },
          ],
        },
      ],
    },
  ],
  syncChecklist: [
    {
      id: 'sync-marshall-e4',
      title: 'Marshall 3…Nxd5: 4. Nf3 → 4. e4',
      moves: ['d4', 'd5', 'c4', 'Nf6', 'cxd5', 'Nxd5', 'e4', 'Nf6', 'Nc3'],
      decisionPly: 6,
      fromMove: 'Nf3',
      toMove: 'e4',
      note: 'Grab the full center immediately after 3. cxd5 Nxd5.',
    },
    {
      id: 'sync-1nc6',
      title: '1. d4 Nc6: 2. c4 → 2. Nf3',
      moves: ['d4', 'Nc6', 'Nf3', 'd5', 'c4'],
      decisionPly: 2,
      fromMove: 'c4',
      toMove: 'Nf3',
      note: 'Keeps every non-d5/e5/c5 first move unified under 2. Nf3.',
    },
    {
      id: 'sync-e6-c5',
      title: '1. d4 e6 2. Nf3 c5: 3. c4 → 3. d5',
      moves: ['d4', 'e6', 'Nf3', 'c5', 'd5', 'exd5', 'c4'],
      decisionPly: 4,
      fromMove: 'c4',
      toMove: 'd5',
      note: 'Follows the early …c5 with d5 empty → push d5, then c4 rule.',
    },
    {
      id: 'sync-benoni-nf3',
      title: 'Benoni after 4…d6: 5. Nc3 → 5. Nf3',
      moves: ['d4', 'c5', 'd5', 'e6', 'c4', 'exd5', 'cxd5', 'd6', 'Nf3'],
      decisionPly: 8,
      fromMove: 'Nc3',
      toMove: 'Nf3',
      note: 'Develops Nf3 before Nc3 in the Modern Benoni.',
    },
    {
      id: 'sync-catalan-be7',
      title: 'Closed Catalan (5…Be7 6. O-O O-O): 7. Nc3 → 7. Qc2',
      moves: [
        'd4',
        'd5',
        'c4',
        'e6',
        'Nf3',
        'Nf6',
        'g3',
        'c6',
        'Bg2',
        'Be7',
        'O-O',
        'O-O',
        'Qc2',
        'Nbd7',
        'Rd1',
        'b6',
        'Nbd2',
      ],
      decisionPly: 12,
      fromMove: 'Nc3',
      toMove: 'Qc2',
      note: 'Plan: 7. Qc2 → 8. Rd1 → 9. Nbd2 → e4 (never Nc3 while c4/d5 tension remains).',
    },
    {
      id: 'sync-catalan-bd6',
      title: 'Closed Catalan (5…Bd6 6. O-O Nbd7): 7. Nbd2 → 7. Qc2',
      moves: [
        'd4',
        'd5',
        'c4',
        'e6',
        'Nf3',
        'Nf6',
        'g3',
        'c6',
        'Bg2',
        'Bd6',
        'O-O',
        'Nbd7',
        'Qc2',
        'e5',
        'cxd5',
        'cxd5',
        'dxe5',
        'Nxe5',
        'Nc3',
      ],
      decisionPly: 12,
      fromMove: 'Nbd2',
      toMove: 'Qc2',
      note: 'Plan: 7. Qc2 → 8. Rd1 → 9. Nbd2 → e4; vs 7…e5, play 8. cxd5 cxd5 9. dxe5 Nxe5 10. Nc3.',
    },
    {
      id: 'sync-englund-f6',
      title: 'Englund (3…Qe7 4. Bg5): verify 4…f6 5. exf6! gxf6 6. Bf4',
      moves: ['d4', 'e5', 'dxe5', 'Nc6', 'Nf3', 'Qe7', 'Bg5', 'f6', 'exf6', 'gxf6', 'Bf4'],
      decisionPly: 8,
      toMove: 'exf6',
      note: 'Verify 4…f6 5. exf6! gxf6 6. Bf4 is entered in Chessbook.',
    },
    {
      id: 'sync-slav-bg4',
      title: 'Slav 4. g3 Bg4: 5. Qb3 → 5. Ne5',
      moves: ['d4', 'd5', 'c4', 'c6', 'Nf3', 'Nf6', 'g3', 'Bg4', 'Ne5', 'Bf5', 'cxd5'],
      decisionPly: 8,
      fromMove: 'Qb3',
      toMove: 'Ne5',
      note: 'Makes the …Bg4 (with Nf3 out) → kick with Ne5 first rule 2-for-2.',
      optional: true,
    },
  ],
};

const BLACK_RULESET: SideRuleset = {
  side: 'black',
  name: 'Black Repertoire Rules',
  subtitle: 'Ready to populate once Black consolidation is finished.',
  status: 'pending',
  sections: [],
  syncChecklist: [],
};

export const REPERTOIRE_RULESETS: Record<PlayerColor, SideRuleset> = {
  white: WHITE_RULESET,
  black: BLACK_RULESET,
};

/** Checks whether `san` is legal in `game` and returns its normalized SAN, or undefined. */
function legalSan(game: Chess, san: string | undefined): string | undefined {
  if (!san) return undefined;
  try {
    return new Chess(game.fen()).move(san).san;
  } catch {
    return undefined;
  }
}

/** Finds a rule and its enclosing section by rule id. */
function findRule(
  ruleset: SideRuleset,
  ruleId: string,
): { rule: RepertoireRule; section: RuleSection } | null {
  for (const section of ruleset.sections) {
    const rule = section.rules.find(item => item.id === ruleId);
    if (rule) return { rule, section };
  }
  return null;
}

/**
 * Matches the current board state (reached via `moves`) against a side's
 * repertoire ruleset. First checks exact position matches across all rule
 * examples (transposition-aware via `positionKey`), then falls back to live
 * structural pattern detectors so arbitrary move orders still light up the
 * right rule.
 */
export function matchRulesForPosition(ruleset: SideRuleset, moves: readonly string[]): RuleMatch[] {
  if (!ruleset.sections.length) return [];
  const game = new Chess();
  try {
    for (const san of moves) game.move(san);
  } catch {
    return [];
  }
  const key = positionKey(game.fen());
  const matches: RuleMatch[] = [];
  const seen = new Set<string>();

  const add = (match: RuleMatch) => {
    if (seen.has(match.rule.id)) return;
    seen.add(match.rule.id);
    matches.push(match);
  };

  // 1. Exact position match (transposition-aware) against documented examples.
  for (const section of ruleset.sections) {
    for (const rule of section.rules) {
      for (const example of rule.examples) {
        const probe = new Chess();
        try {
          for (let i = 0; i < example.decisionPly; i++) probe.move(example.moves[i]);
        } catch {
          continue;
        }
        if (positionKey(probe.fen()) === key) {
          const rec = legalSan(game, example.moves[example.decisionPly]);
          const avoid = legalSan(game, example.avoid);
          add({
            rule,
            section,
            recommendedMove: rec,
            avoidMove: avoid,
            example,
            reason: example.note ?? rule.summary,
          });
          break;
        }
      }
    }
  }

  // 2. Structural detectors for White's 1. d4 Catalan-ish ruleset (only on White's turn).
  if (ruleset.side === 'white' && game.turn() === 'w') {
    const piece = (sq: string) => game.get(sq as Parameters<Chess['get']>[0]);
    const isPiece = (sq: string, type: string, color: 'w' | 'b') => {
      const p = piece(sq);
      return !!p && p.type === type && p.color === color;
    };

    // Move 2 after 1. d4 <reply>
    if (moves.length === 2 && moves[0] === 'd4') {
      const reply = moves[1];
      const bucket =
        reply === 'd5'
          ? { id: 'm2-d5', move: 'c4', reason: '1…d5 → enter Queen’s Gambit / Catalan with 2. c4.' }
          : reply === 'e5'
            ? { id: 'm2-englund', move: 'dxe5', reason: '1…e5 (Englund) → accept with 2. dxe5.' }
            : reply === 'c5'
              ? { id: 'm2-benoni', move: 'd5', reason: '1…c5 (Benoni) → push 2. d5, then c4.' }
              : {
                  id: 'm2-other',
                  move: 'Nf3',
                  reason: `1…${reply} falls in "everything else" → default 2. Nf3.`,
                };
      const found = findRule(ruleset, bucket.id);
      const rec = legalSan(game, bucket.move);
      if (found && rec) add({ ...found, recommendedMove: rec, reason: bucket.reason });
    }

    // Check on b4 (…Bb4+) -> Bd2
    if (game.inCheck() && isPiece('b4', 'b', 'b')) {
      const found = findRule(ruleset, 'trig-bb4');
      const rec = legalSan(game, 'Bd2');
      if (found && rec) {
        add({
          ...found,
          recommendedMove: rec,
          reason: 'Check on b4 (…Bb4+) → block with Bd2, then recapture Nbxd2.',
        });
      }
    }

    // 2x2 pawn box (c4, d4 vs c5, d5) -> cxd5
    if (
      isPiece('c4', 'p', 'w') &&
      isPiece('d4', 'p', 'w') &&
      isPiece('c5', 'p', 'b') &&
      isPiece('d5', 'p', 'b')
    ) {
      const found = findRule(ruleset, 'trig-pawn-box');
      const rec = legalSan(game, 'cxd5');
      if (found && rec) {
        add({
          ...found,
          recommendedMove: rec,
          reason: '2×2 pawn box (c4, d4 vs c5, d5) → resolve immediately with cxd5.',
        });
      }
    }

    // Early …c5 with d5 empty (before Bg2) -> d5
    if (
      moves.length >= 2 &&
      moves.length <= 8 &&
      isPiece('d4', 'p', 'w') &&
      isPiece('c5', 'p', 'b') &&
      !piece('d5') &&
      !isPiece('g2', 'b', 'w') &&
      !isPiece('g1', 'k', 'w')
    ) {
      const found = findRule(ruleset, 'trig-early-c5');
      const rec = legalSan(game, 'd5');
      if (found && rec) {
        add({
          ...found,
          recommendedMove: rec,
          reason: 'Early …c5 with d5 empty (before Bg2) → push d5, then c4.',
        });
      }
    }

    // c8 bishop vacated early (b7 pawn still home, c8 empty, before castling)
    if (
      moves.length >= 4 &&
      moves.length <= 10 &&
      isPiece('b7', 'p', 'b') &&
      !piece('c8') &&
      isPiece('c4', 'p', 'w') &&
      isPiece('d4', 'p', 'w') &&
      isPiece('d1', 'q', 'w') &&
      !isPiece('g1', 'k', 'w')
    ) {
      if (isPiece('g4', 'b', 'b') && isPiece('f3', 'n', 'w')) {
        const found = findRule(ruleset, 'trig-bg4');
        const rec = legalSan(game, 'Ne5');
        if (found && rec) {
          add({
            ...found,
            recommendedMove: rec,
            reason: 'Black’s c8 bishop is on g4 with Nf3 out → kick with Ne5 first, then Qb3.',
          });
        }
      } else if (isPiece('f5', 'b', 'b') || (isPiece('g4', 'b', 'b') && !isPiece('f3', 'n', 'w'))) {
        const found = findRule(ruleset, 'trig-bf5');
        const rec = legalSan(game, 'Qb3');
        if (found && rec) {
          add({
            ...found,
            recommendedMove: rec,
            reason:
              'Black’s c8 bishop vacated leaving b7 undefended → hit b7 immediately with Qb3.',
          });
        }
      }
    }

    // Core fianchetto completed (d4 + c4 + Nf3 + g3 + Bg2 + Kg1, Q still on d1, Nb1 still on b1)
    if (
      isPiece('d4', 'p', 'w') &&
      isPiece('c4', 'p', 'w') &&
      isPiece('f3', 'n', 'w') &&
      isPiece('g3', 'p', 'w') &&
      isPiece('g2', 'b', 'w') &&
      isPiece('g1', 'k', 'w') &&
      isPiece('d1', 'q', 'w') &&
      isPiece('b1', 'n', 'w')
    ) {
      if (isPiece('d5', 'p', 'b')) {
        const found = findRule(ruleset, 'core-catalan');
        const rec = legalSan(game, 'Qc2');
        if (found && rec) {
          add({
            ...found,
            recommendedMove: rec,
            avoidMove: legalSan(game, 'Nc3'),
            reason: 'Fianchetto done + Black played …d5 (Catalan) → Qc2 → Rd1 → Nbd2 → e4.',
          });
        }
      } else {
        const found = findRule(ruleset, 'core-non-d5');
        const rec = legalSan(game, 'Nc3');
        if (found && rec) {
          add({
            ...found,
            recommendedMove: rec,
            reason: 'Fianchetto done + no …d5 (KID / QID / Modern) → Nc3 immediately, then e4.',
          });
        }
      }
    }
  }

  return matches;
}

/** Collects every quiz-enabled rule example into an ordered quiz deck. */
export function buildRuleQuiz(ruleset: SideRuleset): RuleQuizItem[] {
  const items: RuleQuizItem[] = [];
  for (const section of ruleset.sections) {
    for (const rule of section.rules) {
      for (const example of rule.examples) {
        if (!example.quiz) continue;
        const primary = example.moves[example.decisionPly];
        if (!primary) continue;
        items.push({
          id: example.id,
          rule,
          section,
          example,
          prompt: example.quizPrompt ?? `${rule.trigger} — play your rule move.`,
          acceptedMoves: example.quizAccept ?? [primary],
        });
      }
    }
  }
  return items;
}
