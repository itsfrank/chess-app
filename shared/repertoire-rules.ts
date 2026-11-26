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
          action: 'Push d5 (if …e6 guards d5 without c4, play c4 first)',
          summary:
            'Grab d5 right away — unless Black already has …e6 guarding d5 and you haven’t played c4 yet, in which case support d5 with c4 first so you can recapture cxd5.',
          details: [
            'Without …e6 (1. d4 c5 or 1. d4 Nf6 2. Nf3 c5): push d5 immediately (…Nxd5?? hangs to Qxd5).',
            'With …e6 and no c4 yet (1. d4 e6 2. Nf3 c5): play 3. c4 first (+0.21) so 3…exd5 isn’t forcing Qxd5 into tempo; follow with 4. d5 vs 3…Nf6, 4. cxd5 vs 3…d5, or 4. Nxd4 Nc6 5. g3 Nf6 6. Bg2.',
            'Once you have castled in the Fianchetto KID (6…c5 with Bg2 out): keep 7. Nc3 instead so Bg2 stays open.',
          ],
          tags: ['c5', 'd5', 'c4', 'benoni', 'early', 'space'],
          examples: [
            {
              id: 'trig-early-c5-nf6',
              label: '1…Nf6 2. Nf3 c5 → 3. d5',
              moves: ['d4', 'Nf6', 'Nf3', 'c5', 'd5', 'e6', 'c4', 'exd5', 'cxd5', 'd6'],
              decisionPly: 4,
              note: 'No …e6 pawn guarding d5 (…Nxd5?? loses to Qxd5), so push 3. d5 immediately then c4.',
              quiz: true,
              quizPrompt:
                'Black plays 1. d4 Nf6 2. Nf3 c5 (d5 empty, no …e6 pawn). What overrides setup?',
            },
            {
              id: 'trig-early-c5-benoni',
              label: '1…Nf6 2. Nf3 e6 3. c4 c5 → 4. d5',
              moves: ['d4', 'Nf6', 'Nf3', 'e6', 'c4', 'c5', 'd5', 'exd5', 'cxd5', 'd6'],
              decisionPly: 6,
              note: '…e6 guards d5, and c4 is already on the board to recapture cxd5 — push 4. d5!',
            },
            {
              id: 'trig-early-c5-e6',
              label: '1…e6 2. Nf3 c5 → 3. c4 first',
              moves: ['d4', 'e6', 'Nf3', 'c5', 'c4', 'cxd4', 'Nxd4', 'Nc6', 'g3', 'Nf6', 'Bg2'],
              decisionPly: 4,
              note: '…e6 guards d5 and c4 isn’t played yet, so support d5 with 3. c4 first (avoids 3. d5 exd5 4. Qxd5).',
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
          trigger: '…dxc4 before g3 (QGA vs Catalan split)',
          action: 'Before g3 → e3 (then a4! vs …b5 / Bxc4) · After g3 → stay Catalan',
          summary:
            'Whenever Black takes …dxc4 before you’ve played g3, enter QGA with e3 (punishing …b5 with a4! and reclaiming c4 with Bxc4). Once g3 is already played, stay Catalan (Bg2 → O-O → Qc2).',
          details: [
            'Applies to 2…dxc4, 1…Nf6 2. Nf3 d5 3. c4 dxc4, and 3. Nf3 dxc4 after 2…e6 or 2…c6 (all → e3).',
            'Against …b5: a4! undermines the pawn chain (in 2…dxc4 3. e3 b5 4. a4 c6 5. axb5 cxb5 6. Qf3 wins a8; in Slav 4. e3 b5 5. a4! is #1).',
            'Tactical bonus vs 2…Nc6 3. Nf3 dxc4: 4. d5! (+0.90) bounces the knight since Nf3 covers e5 and d5 is unguarded.',
            'Against 4…Be6 (trying to cling to c4): develop 5. Nc3 instead of 5. Bxc4.',
          ],
          tags: ['qga', 'dxc4', 'e3', 'a4', 'b5', 'trap', 'nf3', 'bxc4', 'nc3', 'catalan'],
          examples: [
            {
              id: 'spec-qga-e3',
              label: '2…dxc4 → 3. e3',
              moves: ['d4', 'd5', 'c4', 'dxc4', 'e3', 'Nf6', 'Nf3', 'e6', 'Bxc4'],
              decisionPly: 4,
              note: 'Before g3 is played, quiet 3. e3 prepares Bxc4 and sets the 3…b5 4. a4! trap.',
              quiz: true,
              quizPrompt: 'Queen’s Gambit Accepted (2…dxc4, before g3). What is your move 3?',
            },
            {
              id: 'spec-qga-e6-dxc4',
              label: '2…e6 3. Nf3 dxc4 → 4. e3',
              moves: ['d4', 'd5', 'c4', 'e6', 'Nf3', 'dxc4', 'e3', 'Nf6', 'Bxc4'],
              decisionPly: 6,
              avoid: 'g3',
              note: 'Still no g3 on the board → play 4. e3 (+0.30 vs 4. g3 +0.12) to transpose straight into your QGA lines.',
              quiz: true,
              quizPrompt:
                'After 1. d4 d5 2. c4 e6 3. Nf3 dxc4 (g3 not played yet). 4. e3 or 4. g3?',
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
      note: 'Optional consistency swap: keeping 3. c4 (+0.21) is stronger than 3. d5 (−0.13) now that the 5…Nxd4 tail is trimmed.',
      optional: true,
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
      note: 'Locked in: makes the …Bg4 (with Nf3 out) → kick with Ne5 first rule 2-for-2.',
    },
    {
      id: 'sync-e6-dxc4-e3',
      title: 'QGD 3. Nf3 dxc4: 4. g3 → 4. e3',
      moves: ['d4', 'd5', 'c4', 'e6', 'Nf3', 'dxc4', 'e3', 'Nf6', 'Bxc4'],
      decisionPly: 6,
      fromMove: 'g3',
      toMove: 'e3',
      note: 'Before g3 is played, …dxc4 → e3 (+0.30 vs +0.12) transposes directly into your QGA book.',
    },
    {
      id: 'sync-c6-dxc4-e3',
      title: 'Slav 3. Nf3 dxc4: 4. g3 → 4. e3',
      moves: ['d4', 'd5', 'c4', 'c6', 'Nf3', 'dxc4', 'e3', 'b5', 'a4'],
      decisionPly: 6,
      fromMove: 'g3',
      toMove: 'e3',
      note: 'Before g3 is played, …dxc4 → e3 (+0.38 vs +0.14) and meets 4…b5 with 5. a4! (+0.43).',
    },
  ],
};

const BLACK_RULESET: SideRuleset = {
  side: 'black',
  name: '1. e4 c5 Accelerated Dragon-ish',
  subtitle:
    'Covers 1. e4 (target: every reply ≥ 1/150 games). Non-e4 (1. d4 / 1. c4) repertoire pending.',
  status: 'consolidated',
  sections: [
    {
      id: 'b-move-2',
      step: '1',
      title: 'Move 2 (after 1. e4 c5)',
      subtitle: 'Five clean buckets covering every White move 2 reply to the Sicilian.',
      rules: [
        {
          id: 'b-m2-d4',
          trigger: '2. d4 (Smith-Morra / early d4)',
          action: '2…cxd4',
          summary: 'Always trade the c-pawn for White’s d4 pawn immediately.',
          details: [
            'Against 3. c3 (Smith-Morra): accept with 3…dxc3 4. Nxc3 Nc6 5. Nf3 g6 6. Bc4 Bg7.',
            'Against 3. Qxd4: kick the queen with 3…Nc6 (and 4…Nf6 or 4…g6 vs 4. Qe3).',
          ],
          tags: ['d4', 'cxd4', 'smith-morra', 'morra', 'qxd4'],
          examples: [
            {
              id: 'b-m2-d4-morra',
              label: '2. d4 → 2…cxd4 (Smith-Morra)',
              moves: [
                'e4',
                'c5',
                'd4',
                'cxd4',
                'c3',
                'dxc3',
                'Nxc3',
                'Nc6',
                'Nf3',
                'g6',
                'Bc4',
                'Bg7',
              ],
              decisionPly: 3,
              note: 'Always take 2…cxd4 against 2. d4; in the Smith-Morra accept 3…dxc3 and finish …g6 → …Bg7.',
              quiz: true,
              quizPrompt: 'White opens 1. e4 c5 2. d4. What is your Move 2 rule?',
            },
            {
              id: 'b-m2-d4-qxd4',
              label: '3. Qxd4 Nc6 4. Qe3 → 4…Nf6',
              moves: ['e4', 'c5', 'd4', 'cxd4', 'Qxd4', 'Nc6', 'Qe3', 'Nf6', 'Nc3', 'g6'],
              decisionPly: 7,
              note: 'Develop smoothly with 4…Nf6 (or 4…g6) against 4. Qe3.',
            },
          ],
        },
        {
          id: 'b-m2-bc4',
          trigger: '2. Bc4 (Bowdler Attack)',
          action: '2…e6 → prep …d5!',
          summary:
            'Blunt the c4 bishop immediately with 2…e6 and prepare the …d5 break with tempo.',
          details: [
            'Against 3. Nc3: play 3…Nc6 (not 3…Nf6 — transposes cleanly, saves 7 decisions; 3…d5?? blunders a pawn since White has 3 attackers on d5).',
            'Against 3. Qf3: 3…Nc6 transposes directly into your 2. Qf3 Nc6 3. Bc4 e6 line.',
            'Against 3. d4: take 3…cxd4 (or 3…d5). Against 3. d3: strike immediately with 3…d5!.',
          ],
          tags: ['bowdler', 'bc4', 'e6', 'd5', 'nc6'],
          examples: [
            {
              id: 'b-m2-bc4-e6',
              label: '2. Bc4 → 2…e6',
              moves: ['e4', 'c5', 'Bc4', 'e6', 'd3', 'd5', 'exd5', 'exd5', 'Bb3', 'Nf6'],
              decisionPly: 3,
              avoid: 'Nc6',
              note: 'Keep your Bc4 → …e6 rule: blunt the bishop right away and prepare …d5 with tempo.',
              quiz: true,
              quizPrompt: 'Bowdler Attack (1. e4 c5 2. Bc4). What is your Move 2 rule?',
            },
            {
              id: 'b-m2-bc4-nc3',
              label: '2. Bc4 e6 3. Nc3 → 3…Nc6',
              moves: ['e4', 'c5', 'Bc4', 'e6', 'Nc3', 'Nc6', 'Nf3', 'Nf6'],
              decisionPly: 5,
              avoid: 'Nf6',
              note: 'Play 3…Nc6 (not 3…Nf6) to transpose straight into your 2. Nc3 Nc6 3. Bc4 e6 lines; 3…d5?? hangs a pawn.',
              quiz: true,
              quizPrompt: 'Bowdler after 2. Bc4 e6 3. Nc3 (White has 3 attackers on d5). Move 3?',
            },
            {
              id: 'b-m2-bc4-d4',
              label: '2. Bc4 e6 3. d4 → 3…cxd4',
              moves: ['e4', 'c5', 'Bc4', 'e6', 'd4', 'cxd4', 'Qxd4', 'Nc6'],
              decisionPly: 5,
              note: 'Standard d4 → …cxd4 capture (3…d5 is also playable).',
            },
            {
              id: 'b-m2-bc4-qf3',
              label: '2. Bc4 e6 3. Qf3 → 3…Nc6',
              moves: ['e4', 'c5', 'Bc4', 'e6', 'Qf3', 'Nc6', 'c3', 'Ne5'],
              decisionPly: 5,
              note: '3…Nc6 transposes directly into your 2. Qf3 Nc6 3. Bc4 e6 line.',
            },
          ],
        },
        {
          id: 'b-m2-c3',
          trigger: '2. c3 (Alapin)',
          action: '2…Nf6 → 3. e5 Nd5 · 3. d4 / 3. Nf3 → 3…Nxe4!',
          summary: 'Attack e4 immediately with 2…Nf6, unifying both Alapins around …Nf6 → …Nd5.',
          details: [
            'Against 3. e5: hop to 3…Nd5! (c3 blocks Nc3, so your knight sits safely and …d6/…Nc6 undermine e5).',
            'Against 3. d4? or 3. Nf3?: grab the undefended e4 pawn immediately with 3…Nxe4! (−0.80 to −0.88 — Nb8 is still home so d4–d5 forks nothing).',
          ],
          tags: ['alapin', 'c3', 'nf6', 'nd5', 'nxe4', 'e5'],
          examples: [
            {
              id: 'b-m2-c3-nf6',
              label: '2. c3 → 2…Nf6 (3. e5 Nd5)',
              moves: [
                'e4',
                'c5',
                'c3',
                'Nf6',
                'e5',
                'Nd5',
                'd4',
                'cxd4',
                'cxd4',
                'd6',
                'Nf3',
                'Nc6',
              ],
              decisionPly: 3,
              avoid: 'Nc6',
              note: 'Upgraded from 2…Nc6 to 2…Nf6 (+0.13 #1 move, saves 7 decisions) — unifies both Alapins.',
              quiz: true,
              quizPrompt: 'Alapin Sicilian (1. e4 c5 2. c3). What is your upgraded Move 2?',
            },
            {
              id: 'b-m2-c3-d4-nxe4',
              label: '2. c3 Nf6 3. d4? → 3…Nxe4!',
              moves: ['e4', 'c5', 'c3', 'Nf6', 'd4', 'Nxe4', 'Nf3', 'e6'],
              decisionPly: 5,
              avoid: 'cxd4',
              note: 'The one tactical exception to d4 → …cxd4: e4 is hanging for free (−0.80) because Nb8 hasn’t moved to c6.',
              quiz: true,
              quizPrompt: 'Alapin after 2. c3 Nf6 3. d4?. Take cxd4 or punish with Nxe4?',
            },
            {
              id: 'b-m2-c3-nf3',
              label: '2. c3 Nf6 3. Nf3? → 3…Nxe4!',
              moves: ['e4', 'c5', 'c3', 'Nf6', 'Nf3', 'Nxe4', 'd4', 'e6'],
              decisionPly: 5,
              note: 'White left e4 undefended — grab it immediately with 3…Nxe4! (−0.88, Stockfish #1).',
            },
          ],
        },
        {
          id: 'b-m2-qh5',
          trigger: '2. Qh5 (Wayward Queen)',
          action: '2…e6',
          summary: 'Defend c5 with Bf8, seal f7, and threaten …Nf6 kicking the queen.',
          details: ['If White gets greedy with 3. Qxc5??, 3…Bxc5 wins the queen on the spot.'],
          tags: ['qh5', 'wayward', 'queen', 'e6'],
          examples: [
            {
              id: 'b-m2-qh5-e6',
              label: '2. Qh5 → 2…e6',
              moves: ['e4', 'c5', 'Qh5', 'e6', 'Nf3', 'Nf6', 'Qh4', 'Nc6'],
              decisionPly: 3,
              note: '2…e6 defends c5 via Bf8, blocks f7, and preps …Nf6 kicking the queen.',
              quiz: true,
              quizPrompt: 'Wayward Queen against the Sicilian (1. e4 c5 2. Qh5). Best move?',
            },
          ],
        },
        {
          id: 'b-m2-other',
          trigger: 'Everything else (Nf3, Nc3, f4, d3, c4, Qf3, e5)',
          action: '2…Nc6',
          summary:
            'Default to 2…Nc6 against every other move 2 and steer into Accelerated Dragon structures.',
          details: ['Covers the 1/130 gap 1. e4 c5 2. e5 as well (2…Nc6 −0.56).'],
          tags: ['nf3', 'nc3', 'f4', 'd3', 'c4', 'qf3', 'e5', 'nc6'],
          examples: [
            {
              id: 'b-m2-other-nf3',
              label: '2. Nf3 → 2…Nc6',
              moves: ['e4', 'c5', 'Nf3', 'Nc6', 'd4', 'cxd4', 'Nxd4', 'g6', 'Nc3', 'Bg7'],
              decisionPly: 3,
              note: 'Default 2…Nc6 heading straight into the Accelerated Dragon.',
            },
            {
              id: 'b-m2-other-e5',
              label: '2. e5 → 2…Nc6',
              moves: ['e4', 'c5', 'e5', 'Nc6', 'Nf3', 'g6'],
              decisionPly: 3,
              note: 'Attack the overextended e5 pawn right away with 2…Nc6 (−0.56).',
              quiz: true,
              quizPrompt: 'White pushes 1. e4 c5 2. e5. What is your default Move 2?',
            },
          ],
        },
      ],
    },
    {
      id: 'b-core',
      step: '2',
      title: 'Core Accelerated Dragon Setup',
      subtitle: 'Default piece shell after 2. Nf3 Nc6 / 2. Nc3 Nc6 and main Anti-Sicilians.',
      rules: [
        {
          id: 'b-core-cxd4',
          trigger: 'White plays d4 (with your pawn on c5)',
          action: 'Always …cxd4 (unless e4 hangs for free)',
          summary: 'Trade your flank c5 pawn for White’s central d4 pawn in every line.',
          details: [
            'Universal across Open Sicilian, Bowdler, Alapin, and Closed lines.',
            'Watch the difference: after 2. c3 Nf6 3. d4? take 3…Nxe4!, but after 2. Nf3 Nc6 3. c3 Nf6 4. d4 you MUST play 4…cxd4! (4…Nxe4?? 5. d5! forks c6 & e4).',
          ],
          tags: ['d4', 'cxd4', 'open sicilian', 'fork'],
          examples: [
            {
              id: 'b-core-open',
              label: 'Open Sicilian 3. d4 → 3…cxd4',
              moves: [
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
                'O-O',
              ],
              decisionPly: 5,
              note: 'Take 3…cxd4 immediately, then build …g6 → …Bg7 → …Nf6 → …O-O.',
              quiz: true,
              quizPrompt: 'Open Sicilian (1. e4 c5 2. Nf3 Nc6 3. d4). Your move?',
            },
            {
              id: 'b-core-delayed-alapin-d4',
              label: 'Delayed Alapin 4. d4 → 4…cxd4! (no fork)',
              moves: ['e4', 'c5', 'Nf3', 'Nc6', 'c3', 'Nf6', 'd4', 'cxd4', 'e5', 'Nd5'],
              decisionPly: 7,
              avoid: 'Nxe4',
              note: 'Here Nc6 is on the board, so 4…Nxe4?? runs into 5. d5! forking c6 and e4 — play 4…cxd4!.',
              quiz: true,
              quizPrompt: 'Delayed Alapin after 2. Nf3 Nc6 3. c3 Nf6 4. d4. cxd4 or Nxe4?',
            },
          ],
        },
        {
          id: 'b-core-dragon',
          trigger: 'Default Accelerated Dragon shell',
          action: '…g6 → …Bg7 → …Nf6 → …O-O → …d5!',
          summary:
            'Fianchetto the dark-squared bishop on g7, castle, and look for the freeing …d5 break.',
          details: [
            'In the Closed Sicilian with Bb5 (3. Nc3 g6 4. Bb5 Bg7 5. O-O): leap in with 5…Nd4!.',
          ],
          tags: ['dragon', 'g6', 'bg7', 'nf6', 'nd4', 'closed'],
          examples: [
            {
              id: 'b-core-dragon-shell',
              label: '4. Nxd4 → 4…g6 → …Bg7',
              moves: [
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
                'f3',
                'O-O',
              ],
              decisionPly: 7,
              note: 'Play 4…g6 immediately without …d6 — saving a full tempo for a one-move …d5 break later.',
              quiz: true,
              quizPrompt: 'Open Sicilian after 4. Nxd4. How do you enter the Accelerated Dragon?',
            },
            {
              id: 'b-core-closed-nd4',
              label: 'Closed 4. Bb5 Bg7 5. O-O → 5…Nd4!',
              moves: ['e4', 'c5', 'Nf3', 'Nc6', 'Nc3', 'g6', 'Bb5', 'Bg7', 'O-O', 'Nd4'],
              decisionPly: 9,
              avoid: 'Nf6',
              note: '5…Nd4! hits b5 and f3 immediately, seizing active piece play.',
              quiz: true,
              quizPrompt: 'Closed Sicilian after 3. Nc3 g6 4. Bb5 Bg7 5. O-O. Your move 5?',
            },
          ],
        },
        {
          id: 'b-core-rossolimo',
          trigger: 'Rossolimo (3. Bb5)',
          action: '3…g6 → 4. Bxc6 bxc6',
          summary:
            'Stay in Accelerated Dragon territory with 3…g6 and recapture toward the center with …bxc6.',
          details: ['Recapturing …bxc6 reinforces d5 and opens the b-file for …Rb8.'],
          tags: ['rossolimo', 'bb5', 'g6', 'bxc6', 'rb8'],
          examples: [
            {
              id: 'b-core-rossolimo-g6',
              label: '3. Bb5 → 3…g6',
              moves: [
                'e4',
                'c5',
                'Nf3',
                'Nc6',
                'Bb5',
                'g6',
                'Bxc6',
                'bxc6',
                'O-O',
                'Bg7',
                'c3',
                'Nf6',
                'd3',
                'O-O',
                'Bg5',
                'h6',
                'Bh4',
                'Rb8',
              ],
              decisionPly: 5,
              note: 'Meet the Rossolimo with 3…g6, then recapture …bxc6 to strengthen d5 and open the b-file.',
              quiz: true,
              quizPrompt: 'Rossolimo Sicilian (1. e4 c5 2. Nf3 Nc6 3. Bb5). What is your reply?',
            },
            {
              id: 'b-core-rossolimo-bxc6',
              label: '4. Bxc6 → 4…bxc6',
              moves: ['e4', 'c5', 'Nf3', 'Nc6', 'Bb5', 'g6', 'Bxc6', 'bxc6', 'O-O', 'Bg7'],
              decisionPly: 7,
              note: 'Always recapture toward the center with …bxc6 (same after Nxc6 in the Open Sicilian).',
            },
          ],
        },
        {
          id: 'b-core-delayed-alapin',
          trigger: 'Delayed Alapin (2. Nf3 Nc6 3. c3)',
          action: '3…Nf6 → 4. e5 Nd5',
          summary: 'Counter-attack e4 right away with 3…Nf6, welcoming 4. e5 Nd5.',
          details: ['Transposes directly with your upgraded 2. c3 Nf6 repertoire.'],
          tags: ['alapin', 'c3', 'nf6', 'nd5'],
          examples: [
            {
              id: 'b-core-delayed-alapin-nf6',
              label: '3. c3 → 3…Nf6',
              moves: [
                'e4',
                'c5',
                'Nf3',
                'Nc6',
                'c3',
                'Nf6',
                'e5',
                'Nd5',
                'd4',
                'cxd4',
                'cxd4',
                'd6',
                'Bc4',
                'e6',
              ],
              decisionPly: 5,
              note: '3…Nf6 attacks e4 and meets 4. e5 with the safe 4…Nd5 outpost.',
            },
          ],
        },
      ],
    },
    {
      id: 'b-triggers',
      step: '3',
      title: 'Universal Triggers & Middlegame Rules',
      subtitle: 'The five structural habits that govern almost every Sicilian middlegame.',
      rules: [
        {
          id: 'b-trig-bc4',
          trigger: 'White plays Bc4',
          action: '…e6 (after …g6 → …Bg7 first; Open Sicilian Dragon → …O-O)',
          summary:
            'Blunt Bc4 immediately with …e6 and prepare …d5 with tempo — except in Dragon setups where …Bg7 or …O-O comes first.',
          details: [
            'If you already played …g6 and Bf8 is still home: finish …Bg7 first (e.g. Grand Prix 4. Bc4 Bg7 — playing …e6 with g7 empty leaves serious dark-square holes).',
            'In the Open Sicilian Accelerated Dragon (…Bg7 and …Nf6 already out): simply castle 7…O-O (+0.13) instead of weakening d6 with …e6.',
            'In the Alapin after 7. Bc4 (if it comes up): meet it with 7…e6.',
          ],
          tags: ['bc4', 'e6', 'bg7', 'g6', 'o-o', 'alapin'],
          examples: [
            {
              id: 'b-trig-bc4-alapin',
              label: 'Alapin 7. Bc4 → 7…e6',
              moves: [
                'e4',
                'c5',
                'Nf3',
                'Nc6',
                'c3',
                'Nf6',
                'e5',
                'Nd5',
                'd4',
                'cxd4',
                'cxd4',
                'd6',
                'Bc4',
                'e6',
              ],
              decisionPly: 13,
              avoid: 'dxe5',
              note: 'Reinforce Nd5 and blunt Bc4 with 7…e6 (instead of 7…dxe5) — makes Bc4 → …e6 8-for-8.',
              quiz: true,
              quizPrompt: 'Alapin after 6…d6 7. Bc4. What keeps your Bc4 rule 8-for-8?',
            },
            {
              id: 'b-trig-bc4-g6',
              label: 'After …g6, 4. Bc4 → 4…Bg7 first!',
              moves: ['e4', 'c5', 'Nf3', 'Nc6', 'Nc3', 'g6', 'Bc4', 'Bg7'],
              decisionPly: 7,
              avoid: 'e6',
              note: 'You already played …g6, so finish 4…Bg7 first before considering …e6.',
              quiz: true,
              quizPrompt: 'White plays 4. Bc4, but you already played 3…g6. 4…Bg7 or 4…e6?',
            },
          ],
        },
        {
          id: 'b-trig-d5',
          trigger: 'Playable …d5 break (defenders ≥ attackers)',
          action: 'Strike with …d5! (and keep …cxd5 to fix isolated c6)',
          summary:
            'Whenever Black has at least as many defenders on d5 as White has attackers, look to push …d5!.',
          details: [
            'Core freeing theme across Bowdler, Rossolimo, and Accelerated Dragon lines.',
            'In Open Sicilian lines with …bxc6, keep 12…cxd5 (not 12…exd5) to eliminate the isolated c6 pawn and open the c-file.',
          ],
          tags: ['d5', 'break', 'cxd5', 'bowdler', 'center'],
          examples: [
            {
              id: 'b-trig-d5-bowdler',
              label: 'Bowdler 4. O-O → 4…d5!',
              moves: [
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
              ],
              decisionPly: 7,
              note: '2 defenders (e6, Qd8) vs 2 attackers (e4, Bc4) → strike 4…d5! with tempo on Bc4.',
              quiz: true,
              quizPrompt: 'Bowdler after 4. O-O (2 defenders vs 2 attackers on d5). Your break?',
            },
            {
              id: 'b-trig-d5-cxd5',
              label: 'Open Sicilian 12. exd5 → keep 12…cxd5',
              moves: [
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
                'Nxc6',
                'bxc6',
                'Bc4',
                'e6',
                'O-O',
                'Ne7',
                'Bg5',
                'h6',
                'Bh4',
                'g5',
                'Bg3',
                'd5',
                'exd5',
                'cxd5',
              ],
              decisionPly: 23,
              avoid: 'exd5',
              note: 'Keep 12…cxd5 (−0.47, +30cp better than 12…exd5): fixes the isolated c6 pawn and opens the c-file.',
              quiz: true,
              quizPrompt: 'After 11…d5 12. exd5 with an isolated c6 pawn, how do you recapture?',
            },
          ],
        },
        {
          id: 'b-trig-nf6-ne7',
          trigger: 'g8-knight after …e6 (…Nf6 vs …Ne7)',
          action: 'Bf8 still home → …Nf6 · Bf8 already out (Bg7/Bd6) → …Ne7',
          summary:
            'One-question 9-for-9 rule: never block Bf8 on f8, but once Bf8 is on g7 or d6 put the knight on e7.',
          details: [
            'Bf8 still on f8 → …Nf6 develops actively, attacks e4, and adds a defender on d5.',
            'With …Bg7 (Grand Prix / Dragon + …e6) → …Ne7 keeps the g7 diagonal wide open and dodges e5 kicks.',
            'With …Bd6 (Bowdler …d5 exd5 exd5 Bb5 Bd6) → …Ne7 backs up the pinned Nc6, blocks Re1+, and dodges Bg5.',
          ],
          tags: ['nf6', 'ne7', 'nge7', 'e6', 'bg7', 'bd6', 'knight'],
          examples: [
            {
              id: 'b-trig-nf6-home',
              label: 'Bf8 home (4. Nc3) → 4…Nf6',
              moves: ['e4', 'c5', 'Nf3', 'Nc6', 'Bc4', 'e6', 'Nc3', 'Nf6', 'd3', 'd5'],
              decisionPly: 7,
              avoid: 'Nge7',
              note: 'Bf8 is still on f8, so develop 4…Nf6 (+30cp better than 4…Nge7) and prepare …d5.',
              quiz: true,
              quizPrompt: 'After …e6 with Bf8 still on f8 (4. Nc3). Where does the g8-knight go?',
            },
            {
              id: 'b-trig-ne7-grandprix',
              label: 'Bf8 on g7 (Grand Prix) → 6…Nge7',
              moves: [
                'e4',
                'c5',
                'Nc3',
                'Nc6',
                'f4',
                'g6',
                'Nf3',
                'Bg7',
                'Bc4',
                'e6',
                'O-O',
                'Nge7',
              ],
              decisionPly: 11,
              avoid: 'Nf6',
              note: 'Bf8 is already on g7 → 6…Nge7 (−0.42 vs 6…Nf6 +1.14!) keeps Bg7 open and dodges 7. e5!.',
              quiz: true,
              quizPrompt: 'Grand Prix after …Bg7 and …e6 (Bf8 already out). 6…Nge7 or 6…Nf6?',
            },
            {
              id: 'b-trig-ne7-bd6',
              label: 'Bf8 on d6 (Bb5 pin) → 7…Ne7',
              moves: [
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
                'd3',
                'Ne7',
              ],
              decisionPly: 13,
              avoid: 'Nf6',
              note: 'Bf8 is already on d6 → 7…Ne7 (−0.51) reinforces Nc6, blocks Re1+, and dodges Bg5.',
              quiz: true,
              quizPrompt:
                'Bowdler after …Bd6 (Bf8 already out, Nc6 pinned by Bb5). 7…Ne7 or 7…Nf6?',
            },
          ],
        },
        {
          id: 'b-trig-e5-kick',
          trigger: 'White pushes e5 against …Nf6',
          action: '3-escape check: …Nd5 · …Ng4/…Ne4 · …d5!/…dxe5',
          summary:
            'The e5 kick is only scary if your knight is forced back to g8 — check these three active escapes first.',
          details: [
            '1. …Nd5 when d5 is safe (c3 blocks Nc3 in the Alapin, or c6 supports d5 after 5. Nxc6 bxc6 6. Qd4 Nf6 7. e5 Nd5).',
            '2. …Ng4 (or …Ne4 when …d5 is already played) to attack the overextended e5 pawn whenever h3 isn’t played.',
            '3. …d5! counter-striking Bc4, or …dxe5 trading the pawn off if …d6 is on the board. (In the Smith-Morra before …Nf6, 7. e5 is met by 7…Nh6.)',
          ],
          tags: ['e5', 'kick', 'nd5', 'ng4', 'ne4', 'nf6', 'nh6'],
          examples: [
            {
              id: 'b-trig-e5-nd5',
              label: 'Alapin 3. e5 → 3…Nd5!',
              moves: ['e4', 'c5', 'c3', 'Nf6', 'e5', 'Nd5', 'd4', 'cxd4'],
              decisionPly: 5,
              note: 'White’s c3 pawn blocks Nc3, turning d5 into a dream central outpost.',
              quiz: true,
              quizPrompt: 'Alapin after 2. c3 Nf6 3. e5. Where does the f6 knight go?',
            },
            {
              id: 'b-trig-e5-ng4',
              label: 'Overextended 5. e5 → 5…Ng4!',
              moves: [
                'e4',
                'c5',
                'Nf3',
                'Nc6',
                'Bc4',
                'e6',
                'Nc3',
                'Nf6',
                'e5',
                'Ng4',
                'Qe2',
                'Qc7',
              ],
              decisionPly: 9,
              note: 'Jump forward with 5…Ng4! (−0.40) attacking the overextended e5 pawn immediately.',
              quiz: true,
              quizPrompt: 'White pushes an unsupported 5. e5 against 4…Nf6. How do you punish it?',
            },
          ],
        },
        {
          id: 'b-trig-bg5',
          trigger: 'White plays Bg5 / Bh4',
          action: 'Bg5: Dragon → …h6 · …e6+…d5 → …O-O · Bh4: don’t auto-push …g5 castled',
          summary:
            'Meet Bg5 with …h6 in Dragon structures (stops Bh6) and …O-O in uncastled …e6+…d5 lines; never blindly expose a castled king with …g5.',
          details: [
            'In the Rossolimo (8. Bg5 h6 9. Bh4): keep 9…Rb8 (−0.63) instead of 9…g5 — activates on the b-file and keeps your castled king safe.',
            'Only push g6 → g5 in a Dragon when you need to break the pin for …d5 or trap Bg3.',
            'In castled non-Dragon lines (no Bg7), avoid g7 → g5: after 12. Bh4, 12…Nxd4! (−0.02) is 35cp safer than 12…g5.',
          ],
          tags: ['bg5', 'bh4', 'h6', 'g5', 'rb8', 'king safety', 'pin'],
          examples: [
            {
              id: 'b-trig-bg5-h6',
              label: 'Dragon 8. Bg5 → 8…h6',
              moves: [
                'e4',
                'c5',
                'Nf3',
                'Nc6',
                'Bb5',
                'g6',
                'Bxc6',
                'bxc6',
                'O-O',
                'Bg7',
                'c3',
                'Nf6',
                'd3',
                'O-O',
                'Bg5',
                'h6',
                'Bh4',
                'Rb8',
              ],
              decisionPly: 15,
              note: 'In Dragon structures (…g6 + Bg7), 8…h6 is always #1 — gives luft and stops Bh6.',
              quiz: true,
              quizPrompt: 'Rossolimo Dragon after 8. Bg5. How do you ask the bishop the question?',
            },
            {
              id: 'b-trig-bh4-rb8',
              label: 'Rossolimo 9. Bh4 → keep 9…Rb8',
              moves: [
                'e4',
                'c5',
                'Nf3',
                'Nc6',
                'Bb5',
                'g6',
                'Bxc6',
                'bxc6',
                'O-O',
                'Bg7',
                'c3',
                'Nf6',
                'd3',
                'O-O',
                'Bg5',
                'h6',
                'Bh4',
                'Rb8',
              ],
              decisionPly: 17,
              avoid: 'g5',
              note: 'Already castled → keep 9…Rb8 (−0.63) on the open b-file instead of exposing your king with 9…g5.',
              quiz: true,
              quizPrompt: 'Rossolimo after 8. Bg5 h6 9. Bh4 (already castled). 9…Rb8 or 9…g5?',
            },
            {
              id: 'b-trig-bg5-oo',
              label: 'Non-Dragon 8. Bg5 → 8…O-O',
              moves: [
                'e4',
                'c5',
                'Nf3',
                'Nc6',
                'Bc4',
                'e6',
                'Nc3',
                'Nf6',
                'd3',
                'd5',
                'exd5',
                'exd5',
                'Bb5',
                'Bd6',
                'Bg5',
                'O-O',
              ],
              decisionPly: 15,
              avoid: 'h6',
              note: 'Uncastled …e6+…d5 line (no …g6) → castle 8…O-O first; 8…h6 drops ~100cp.',
              quiz: true,
              quizPrompt: 'Non-Dragon Bowdler after 8. Bg5 (uncastled). 8…O-O or 8…h6?',
            },
            {
              id: 'b-trig-bh4-nxd4',
              label: 'Castled Bowdler 12. Bh4 → 12…Nxd4',
              moves: [
                'e4',
                'c5',
                'Nf3',
                'Nc6',
                'Bc4',
                'e6',
                'd4',
                'cxd4',
                'Nxd4',
                'd5',
                'exd5',
                'exd5',
                'Bb5',
                'Bd7',
                'O-O',
                'Bd6',
                'Re1+',
                'Nge7',
                'Bg5',
                'O-O',
                'Nc3',
                'h6',
                'Bh4',
                'Nxd4',
              ],
              decisionPly: 23,
              avoid: 'g5',
              note: 'No Bg7 here — pushing 12…g5 exposes your castled king; 12…Nxd4! (−0.02) is 35cp safer.',
            },
          ],
        },
      ],
    },
  ],
  syncChecklist: [
    {
      id: 'b-sync-bowdler-nc6',
      title: 'Bowdler (2. Bc4 e6 3. Nc3): 3…Nf6 → 3…Nc6',
      moves: ['e4', 'c5', 'Bc4', 'e6', 'Nc3', 'Nc6', 'Nf3', 'Nf6'],
      decisionPly: 5,
      fromMove: 'Nf6',
      toMove: 'Nc6',
      note: 'Saves 7 decisions (0 open lines) by transposing into 2. Nc3 Nc6 3. Bc4 e6 while keeping 2…e6.',
    },
    {
      id: 'b-sync-alapin-nf6',
      title: 'Alapin (2. c3): 2…Nc6 → 2…Nf6',
      moves: ['e4', 'c5', 'c3', 'Nf6', 'e5', 'Nd5', 'd4', 'cxd4', 'cxd4', 'd6'],
      decisionPly: 3,
      fromMove: 'Nc6',
      toMove: 'Nf6',
      note: 'Saves 7 decisions (+0.13 #1 move). Covers 3. e5 Nd5, 3. d4 Nxe4!, and 3. Nf3 Nxe4!.',
    },
    {
      id: 'b-sync-alapin-bc4-e6',
      title: 'Alapin (7. Bc4): 7…dxe5 → 7…e6',
      moves: [
        'e4',
        'c5',
        'Nf3',
        'Nc6',
        'c3',
        'Nf6',
        'e5',
        'Nd5',
        'd4',
        'cxd4',
        'cxd4',
        'd6',
        'Bc4',
        'e6',
      ],
      decisionPly: 13,
      fromMove: 'dxe5',
      toMove: 'e6',
      note: 'Old 7. Bc4 dxe5 branch was pruned cleanly (line now stops at 6…d6); keep 7…e6 if 7. Bc4 comes up.',
      optional: true,
    },
    {
      id: 'b-sync-gap-2e5',
      title: 'Gap (1/130) 1. e4 c5 2. e5 → 2…Nc6',
      moves: ['e4', 'c5', 'e5', 'Nc6', 'Nf3', 'g6'],
      decisionPly: 3,
      toMove: 'Nc6',
      note: 'Fits the universal Move-2 …Nc6 rule (−0.56).',
    },
    {
      id: 'b-sync-gap-2qh5',
      title: 'Gap (1/136) 1. e4 c5 2. Qh5 → 2…e6',
      moves: ['e4', 'c5', 'Qh5', 'e6', 'Nf3', 'Nf6'],
      decisionPly: 3,
      toMove: 'e6',
      note: 'Defends c5 with Bf8, seals f7, and preps …Nf6 (−0.40).',
    },
    {
      id: 'b-sync-gap-bc4-d4',
      title: 'Gap (1/124) 2. Bc4 e6 3. d4 → 3…cxd4',
      moves: ['e4', 'c5', 'Bc4', 'e6', 'd4', 'cxd4', 'Qxd4', 'Nc6'],
      decisionPly: 5,
      toMove: 'cxd4',
      note: 'Follows universal d4 → …cxd4 (−0.09); 3…d5 is also playable.',
    },
    {
      id: 'b-sync-gap-bc4-qf3',
      title: 'Gap (1/139) 2. Bc4 e6 3. Qf3 → 3…Nc6',
      moves: ['e4', 'c5', 'Bc4', 'e6', 'Qf3', 'Nc6', 'c3', 'Ne5'],
      decisionPly: 5,
      toMove: 'Nc6',
      note: 'Transposes directly into your 2. Qf3 Nc6 3. Bc4 e6 line (−0.74).',
    },
    {
      id: 'b-sync-gap-bc4-nc3-d3',
      title: 'Gap (1/145) 2. Bc4 e6 3. Nc3 Nc6 4. d3 → 4…Nf6',
      moves: ['e4', 'c5', 'Bc4', 'e6', 'Nc3', 'Nc6', 'd3', 'Nf6'],
      decisionPly: 7,
      toMove: 'Nf6',
      note: 'Transposes directly into 2. Nf3 Nc6 3. Bc4 e6 4. Nc3 Nf6 5. d3 (−0.12).',
    },
    {
      id: 'b-sync-gap-bowdler-bb3',
      title: 'Gap (1/127) 2. Nf3 Nc6 3. Bc4 e6 4. d3 d5 5. exd5 exd5 6. Bb3 → 6…Nf6',
      moves: ['e4', 'c5', 'Nf3', 'Nc6', 'Bc4', 'e6', 'd3', 'd5', 'exd5', 'exd5', 'Bb3', 'Nf6'],
      decisionPly: 11,
      toMove: 'Nf6',
      note: 'Clean development (−0.32) with Bf8 still home.',
    },
    {
      id: 'b-sync-gap-qxd4-qe3',
      title: 'Gap (1/149) 2. d4 cxd4 3. Qxd4 Nc6 4. Qe3 → 4…Nf6',
      moves: ['e4', 'c5', 'd4', 'cxd4', 'Qxd4', 'Nc6', 'Qe3', 'Nf6'],
      decisionPly: 7,
      toMove: 'Nf6',
      note: 'Develop smoothly with 4…Nf6 (−0.03; 4…g6 is also playable).',
    },
    {
      id: 'b-sync-bowdler-bh4-nxd4',
      title: 'Bowdler 12. Bh4: 12…g5 → 12…Nxd4',
      moves: [
        'e4',
        'c5',
        'Nf3',
        'Nc6',
        'Bc4',
        'e6',
        'd4',
        'cxd4',
        'Nxd4',
        'd5',
        'exd5',
        'exd5',
        'Bb5',
        'Bd7',
        'O-O',
        'Bd6',
        'Re1+',
        'Nge7',
        'Bg5',
        'O-O',
        'Nc3',
        'h6',
        'Bh4',
        'Nxd4',
      ],
      decisionPly: 23,
      fromMove: 'g5',
      toMove: 'Nxd4',
      note: 'Optional king-safety upgrade (+35cp): avoids pushing g7→g5 in front of a castled king without Bg7.',
      optional: true,
    },
  ],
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

type IndexedExample = {
  rule: RepertoireRule;
  section: RuleSection;
  example: RuleExample;
};

const exampleIndexCache = new WeakMap<SideRuleset, Map<string, IndexedExample[]>>();

/** Pre-computes `positionKey -> examples` once per ruleset so repeated audits are O(1) lookups. */
function exampleIndexFor(ruleset: SideRuleset): Map<string, IndexedExample[]> {
  const cached = exampleIndexCache.get(ruleset);
  if (cached) return cached;
  const index = new Map<string, IndexedExample[]>();
  for (const section of ruleset.sections) {
    for (const rule of section.rules) {
      for (const example of rule.examples) {
        const probe = new Chess();
        let valid = true;
        for (let i = 0; i < example.decisionPly; i++) {
          try {
            probe.move(example.moves[i]);
          } catch {
            valid = false;
            break;
          }
        }
        if (!valid) continue;
        const key = positionKey(probe.fen());
        const bucket = index.get(key);
        const entry = { rule, section, example };
        if (bucket) bucket.push(entry);
        else index.set(key, [entry]);
      }
    }
  }
  exampleIndexCache.set(ruleset, index);
  return index;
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

  // 1. Exact position match (transposition-aware) against documented examples via O(1) index.
  for (const { rule, section, example } of exampleIndexFor(ruleset).get(key) ?? []) {
    if (seen.has(rule.id)) continue;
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

    // Early …c5 with d5 empty (before Bg2): push d5, or support with c4 first if …e6 guards d5 without c4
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
      const needsC4Support = isPiece('e6', 'p', 'b') && !isPiece('c4', 'p', 'w');
      const rec = legalSan(game, needsC4Support ? 'c4' : 'd5');
      if (found && rec) {
        add({
          ...found,
          recommendedMove: rec,
          reason: needsC4Support
            ? '…e6 guards d5 and c4 isn’t played yet → support d5 with c4 first so you can recapture cxd5.'
            : 'Early …c5 with d5 empty (before Bg2) → push d5, then c4.',
        });
      }
    }

    // c8 bishop vacated early (b7 pawn still home, c8 empty, before castling or Ne5 kick)
    if (
      moves.length >= 4 &&
      moves.length <= 10 &&
      isPiece('b7', 'p', 'b') &&
      !piece('c8') &&
      isPiece('c4', 'p', 'w') &&
      isPiece('d4', 'p', 'w') &&
      isPiece('d1', 'q', 'w') &&
      !isPiece('g1', 'k', 'w') &&
      !isPiece('e5', 'n', 'w')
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

    // …dxc4 split: before g3 -> go QGA with e3 (or 4. d5! bouncing Nc6); after g3 -> stay Catalan (Bg2 / Qc2)
    if (moves.at(-1) === 'dxc4' && isPiece('c4', 'p', 'b') && isPiece('d4', 'p', 'w')) {
      const found = findRule(ruleset, 'spec-qga');
      if (found) {
        if (!isPiece('g3', 'p', 'w') && isPiece('e2', 'p', 'w')) {
          const bounceNc6 =
            isPiece('c6', 'n', 'b') &&
            isPiece('f3', 'n', 'w') &&
            !isPiece('e6', 'p', 'b') &&
            !isPiece('f6', 'n', 'b') &&
            legalSan(game, 'd5');
          const rec = bounceNc6 || legalSan(game, 'e3');
          if (rec) {
            add({
              ...found,
              recommendedMove: rec,
              avoidMove: bounceNc6 ? undefined : legalSan(game, 'g3'),
              reason: bounceNc6
                ? '…dxc4 with Nc6 out, Nf3 covering e5, and d5 unguarded → bounce Nc6 with d5!.'
                : '…dxc4 before g3 is played → enter QGA with e3 (reclaim with Bxc4, punish …b5 with a4!).',
            });
          }
        } else if (isPiece('g3', 'p', 'w')) {
          const rec = isPiece('f1', 'b', 'w')
            ? legalSan(game, 'Bg2')
            : isPiece('d1', 'q', 'w')
              ? legalSan(game, 'Qc2')
              : undefined;
          if (rec) {
            add({
              ...found,
              recommendedMove: rec,
              reason: '…dxc4 after g3 is already played → stay Catalan (Bg2 → O-O → Qc2).',
            });
          }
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

  // 3. Structural detectors for Black’s 1. e4 c5 Accelerated Dragon-ish ruleset (only on Black’s turn).
  if (ruleset.side === 'black' && game.turn() === 'b') {
    const piece = (sq: string) => game.get(sq as Parameters<Chess['get']>[0]);
    const isPiece = (sq: string, type: string, color: 'w' | 'b') => {
      const p = piece(sq);
      return !!p && p.type === type && p.color === color;
    };
    const lastWhite = moves.at(-1);

    // Move 2 after 1. e4 c5 <whiteMove>
    if (moves.length === 3 && moves[0] === 'e4' && moves[1] === 'c5' && lastWhite) {
      const bucket =
        lastWhite === 'd4'
          ? { id: 'b-m2-d4', move: 'cxd4', reason: '2. d4 → always capture 2…cxd4.' }
          : lastWhite === 'Bc4'
            ? {
                id: 'b-m2-bc4',
                move: 'e6',
                reason: '2. Bc4 (Bowdler) → blunt with 2…e6 and prepare …d5!.',
              }
            : lastWhite === 'c3'
              ? {
                  id: 'b-m2-c3',
                  move: 'Nf6',
                  reason: '2. c3 (Alapin) → attack e4 immediately with 2…Nf6.',
                }
              : lastWhite === 'Qh5'
                ? {
                    id: 'b-m2-qh5',
                    move: 'e6',
                    reason: '2. Qh5 → 2…e6 defends c5 with Bf8 and prepares …Nf6.',
                  }
                : {
                    id: 'b-m2-other',
                    move: 'Nc6',
                    reason: `2. ${lastWhite} falls in "everything else" → default 2…Nc6.`,
                  };
      const found = findRule(ruleset, bucket.id);
      const rec = legalSan(game, bucket.move);
      if (found && rec) add({ ...found, recommendedMove: rec, reason: bucket.reason });
    }

    // White just played d4 with Black’s pawn on c5 -> cxd4 (except free Nxe4 in 2. c3 Nf6 3. d4)
    if (lastWhite === 'd4' && isPiece('c5', 'p', 'b') && isPiece('d4', 'p', 'w')) {
      const freeNxe4 =
        isPiece('c3', 'p', 'w') &&
        isPiece('f6', 'n', 'b') &&
        isPiece('b8', 'n', 'b') &&
        isPiece('e4', 'p', 'w') &&
        legalSan(game, 'Nxe4');
      if (freeNxe4) {
        const found = findRule(ruleset, 'b-m2-c3');
        if (found) {
          add({
            ...found,
            recommendedMove: freeNxe4,
            avoidMove: legalSan(game, 'cxd4'),
            reason: 'Alapin 3. d4? hangs e4 for free (Nb8 still home) → punish with 3…Nxe4!.',
          });
        }
      } else {
        const found = findRule(ruleset, 'b-core-cxd4');
        const rec = legalSan(game, 'cxd4');
        if (found && rec) {
          add({
            ...found,
            recommendedMove: rec,
            reason: 'White pushed d4 against your c5 pawn → universal …cxd4 capture.',
          });
        }
      }
    }

    // White just played Bc4 -> …e6 (unless …g6 already played -> …Bg7 first, or Dragon with Bg7+Nf6 -> …O-O)
    if (lastWhite === 'Bc4' && moves.length <= 15 && isPiece('c4', 'b', 'w')) {
      const found = findRule(ruleset, 'b-trig-bc4');
      if (found) {
        if (isPiece('g6', 'p', 'b') && isPiece('f8', 'b', 'b')) {
          const rec = legalSan(game, 'Bg7');
          if (rec) {
            add({
              ...found,
              recommendedMove: rec,
              avoidMove: legalSan(game, 'e6'),
              reason: 'Bc4 appeared after …g6 → finish …Bg7 first before considering …e6.',
            });
          }
        } else if (
          isPiece('g6', 'p', 'b') &&
          isPiece('g7', 'b', 'b') &&
          isPiece('f6', 'n', 'b') &&
          isPiece('e8', 'k', 'b')
        ) {
          const rec = legalSan(game, 'O-O');
          if (rec) {
            add({
              ...found,
              recommendedMove: rec,
              reason: 'Open Sicilian Dragon (…Bg7 + …Nf6 out) vs Bc4 → castle …O-O.',
            });
          }
        } else if (isPiece('e7', 'p', 'b')) {
          const rec = legalSan(game, 'e6');
          if (rec) {
            add({
              ...found,
              recommendedMove: rec,
              reason: 'White played Bc4 → blunt it immediately with …e6.',
            });
          }
        }
      }
    }

    // White just played Bg5 -> …h6 in Dragon (…g6 + Bg7), …O-O in uncastled non-Dragon
    if (lastWhite === 'Bg5' && isPiece('g5', 'b', 'w')) {
      const found = findRule(ruleset, 'b-trig-bg5');
      if (found) {
        if (isPiece('g6', 'p', 'b') && isPiece('g7', 'b', 'b') && isPiece('h7', 'p', 'b')) {
          const rec = legalSan(game, 'h6');
          if (rec) {
            add({
              ...found,
              recommendedMove: rec,
              reason:
                'Dragon structure (…g6 + Bg7) vs Bg5 → play …h6 to protect Bg7 and gain luft.',
            });
          }
        } else if (!isPiece('g6', 'p', 'b') && isPiece('e8', 'k', 'b')) {
          const rec = legalSan(game, 'O-O');
          if (rec) {
            add({
              ...found,
              recommendedMove: rec,
              avoidMove: legalSan(game, 'h6'),
              reason: 'Non-Dragon (uncastled) vs Bg5 → castle …O-O first instead of …h6.',
            });
          }
        }
      }
    }

    // White just pushed e5 kicking Black’s f6 knight
    if (lastWhite === 'e5' && isPiece('e5', 'p', 'w') && isPiece('f6', 'n', 'b')) {
      const found = findRule(ruleset, 'b-trig-e5-kick');
      if (found) {
        if (isPiece('d6', 'p', 'b') && legalSan(game, 'dxe5')) {
          add({
            ...found,
            recommendedMove: 'dxe5',
            reason: 'Pawn on d6 vs e5 kick → trade off the overextended pawn with …dxe5.',
          });
        } else if (
          (isPiece('c3', 'p', 'w') || isPiece('c6', 'p', 'b')) &&
          !piece('d5') &&
          legalSan(game, 'Nd5')
        ) {
          add({
            ...found,
            recommendedMove: 'Nd5',
            reason: 'Safe d5 square vs e5 kick → jump into the …Nd5 central outpost.',
          });
        } else if (isPiece('d5', 'p', 'b') && !isPiece('c3', 'n', 'w') && legalSan(game, 'Ne4')) {
          add({
            ...found,
            recommendedMove: 'Ne4',
            reason: 'd5 pawn already established vs e5 kick → hop into …Ne4.',
          });
        } else if (!isPiece('h3', 'p', 'w')) {
          const rec = legalSan(game, 'Ng4');
          if (rec) {
            add({
              ...found,
              recommendedMove: rec,
              reason: 'Unsupported e5 kick (no h3) → jump forward with …Ng4! attacking e5.',
            });
          }
        }
      }
    }

    // g8-knight placement after …e6 when Bf8 is already out on g7 or d6 -> …Ne7 / …Nge7
    const playedE6 = moves.some((san, idx) => idx % 2 === 1 && san === 'e6');
    if (
      playedE6 &&
      moves.length >= 9 &&
      moves.length <= 15 &&
      lastWhite !== 'f5' &&
      lastWhite !== 'Nf4' &&
      isPiece('g8', 'n', 'b') &&
      (isPiece('g7', 'b', 'b') || isPiece('d6', 'b', 'b'))
    ) {
      const found = findRule(ruleset, 'b-trig-nf6-ne7');
      const rec = legalSan(game, 'Ne7') ?? legalSan(game, 'Nge7');
      if (found && rec) {
        add({
          ...found,
          recommendedMove: rec,
          avoidMove: legalSan(game, 'Nf6'),
          reason:
            'After …e6 with Bf8 already out (Bg7/Bd6) → develop the g8-knight to e7 to keep diagonals open and dodge e5/Bg5.',
        });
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
