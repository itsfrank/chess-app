/** Shared types and color helpers for live multi-session interactive boards. */
import type { Square } from 'chess.js';
import { annotationPalette } from './annotation-palette.ts';
import type { Annotation, PlayerColor } from './protocol.ts';

export const STANDARD_START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const DEFAULT_AGENT_COLORS = [
  annotationPalette.blue,
  annotationPalette.green,
  annotationPalette.orange,
  annotationPalette.purple,
  annotationPalette.red,
  annotationPalette.cyan,
  annotationPalette.yellow,
] as const;

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** Resolves a palette name (e.g. "green") or `#hex` color, returning null if unrecognized. */
export function parseAgentColor(color: string): string | null {
  const trimmed = color.trim();
  const named = annotationPalette[trimmed.toLowerCase() as keyof typeof annotationPalette];
  if (named) return named;
  if (HEX_COLOR.test(trimmed)) return trimmed;
  return null;
}

export type SessionActor = 'user' | 'agent';

export type SessionArrow = Annotation & {
  label?: string;
};

export type SessionArrowInput =
  | { id?: string; from: Square; to: Square; color?: string; label?: string }
  | { id?: string; san: string; color?: string; label?: string };

export type SessionHighlight = {
  square: Square;
  color: string;
  label?: string;
};

export type SessionHighlightInput = {
  square: Square;
  color?: string;
  label?: string;
};

/** Position-bound annotations for one actor so user and agent marks never overwrite or relabel each other. */
export type ActorAnnotations = {
  fen: string;
  arrows: SessionArrow[];
  highlights: SessionHighlight[];
};

export type SessionAnnotations = {
  agent: ActorAnnotations;
  user: ActorAnnotations;
};

export type SessionLineInput = {
  id?: string;
  label: string;
  note?: string;
  color?: string;
  moves: string[];
  /**
   * Where `moves` begin. 'current' (default) continues from the mainline position at `ply`;
   * `{ ply }` continues from that mainline ply without moving the board; 'start' lists moves from
   * `session.startFen`, and the server then anchors the line where it leaves the mainline.
   */
  from?: 'current' | 'start' | { ply: number };
};

export type SessionLine = {
  id: string;
  label: string;
  note?: string;
  color: string;
  /**
   * 'start': `moves` begin at `session.startFen`. 'current': anchored at the board's ply when
   * posted. 'ply': anchored at a mainline ply, either requested with `{ ply }` or found by the
   * server as the point where a from-start line leaves the mainline.
   */
  from: 'current' | 'start' | 'ply';
  /** Position immediately before `moves[0]`, fixed when the line is created. */
  baseFen: string;
  /** Mainline half-move index corresponding to `baseFen`. */
  basePly: number;
  /** The mainline move that reached `baseFen` (e.g. `17...O-O`), absent when the line begins at the start. */
  baseLabel?: string;
  /** Canonical SAN moves from `baseFen`. Shared mainline moves of a from-start line are not repeated here. */
  moves: string[];
};

export type SessionActiveLine = {
  id: string;
  /** 0 = line base position; 1..moves.length = after that many moves in the line. */
  step: number;
};

export type SessionAnchor = {
  startFen: string;
  moves: string[];
  ply: number;
};

export type SessionEventType =
  'move' | 'undo' | 'reset' | 'state' | 'navigate' | 'annotation' | 'message' | 'quiz';

export type SessionQuizVerdict = 'correct' | 'good' | 'wrong';

export type SessionQuizOption = {
  /** Canonical SAN move. */
  san: string;
  verdict: SessionQuizVerdict;
  feedback?: string;
  /** Optional opponent auto-reply (canonical SAN) played immediately after a correct/good move. */
  reply?: string;
};

export type SessionQuizStep = {
  /** Exact FEN at this step before the user plays. */
  fen: string;
  answers: SessionQuizOption[];
  /** Optional progressive hints scoped strictly to this step. */
  hints?: string[];
  /** Number of hints revealed for this step (`0..hints.length`). */
  hintsRevealed?: number;
};

export type SessionQuizAttempt = {
  step: number;
  san: string;
  verdict: SessionQuizVerdict | 'unexpected';
  feedback?: string;
  at: string;
};

export type SessionQuiz = {
  id: string;
  prompt: string;
  hints: string[];
  /** Base position FEN where step 0 begins. */
  baseFen: string;
  /** Short human-readable label for `baseFen`. */
  baseLabel: string;
  /** Optional starting FEN + lead-in SAN moves reaching `baseFen` so Left-arrow can step before step 0. */
  leadStartFen?: string;
  leadMoves?: string[];
  /** Side the user is solving for. */
  side: PlayerColor;
  steps: SessionQuizStep[];
  /** Canonical SAN moves played so far in the quiz (user moves + auto-replies) from `baseFen`. */
  playedMoves: string[];
  /** Full canonical main solution line (user moves + auto-replies) from `baseFen`. */
  solutionMoves: string[];
  /** Current step index (0..steps.length; equals `steps.length` once solved). */
  step: number;
  status: 'active' | 'solved' | 'revealed';
  /** Hides eval bar, eval chart, engine/explorer, and move badges while active (default true). */
  fogOfWar: boolean;
  hintsRevealed: number;
  attempts: SessionQuizAttempt[];
  solutionNote?: string;
  /**
   * Present while the set's "From move 1" mode is on: the quiz then starts at the first move of
   * its lead-in line, with `leadSteps` extra steps (`leadPlies` extra moves) prepended. Holds the
   * original base so the mode can be turned off again.
   */
  fromStart?: {
    leadSteps: number;
    leadPlies: number;
    baseFen: string;
    baseLabel: string;
    leadStartFen?: string;
    leadMoves?: string[];
  };
};

export type SessionContextLine = {
  id: string;
  baseFen: string;
  basePly: number;
  moves: string[];
};

export type SessionContextLineInput = {
  id?: string;
  moves: string[];
  /** Starting FEN for `moves`; defaults to the standard start position. */
  startFen?: string;
};

export type SessionQuizInput = {
  prompt: string;
  /** Shorthand: alternating SAN moves `[userMove1, oppReply1, userMove2, ...]` from target position. */
  solution?: string[];
  /** Optional extra graded candidate moves for step 0 when using `solution` shorthand. */
  alternatives?: Array<{
    san: string;
    verdict?: SessionQuizVerdict;
    feedback?: string;
    reply?: string;
  }>;
  /** Explicit multi-step answer specification (alternative to `solution` shorthand). */
  steps?: Array<{
    answers: Array<{
      san: string;
      verdict?: SessionQuizVerdict;
      feedback?: string;
      reply?: string;
    }>;
    /** Optional single hint shorthand for this step. */
    hint?: string;
    /** Optional progressive hints scoped strictly to this step. */
    hints?: string[];
  }>;
  hints?: string[];
  solutionNote?: string;
  /** Default true. */
  fogOfWar?: boolean;
  /** Optional explicit FEN to anchor the quiz (defaults to resulting `shownFen`). */
  fen?: string;
  /** Optional starting FEN for `moves` lead-in (defaults to standard start when `moves` is provided). */
  startFen?: string;
  /** Optional lead-in SAN moves reaching the quiz position (enables stepping back with Left arrow). */
  moves?: string[];
};

export type SessionQuizSet = {
  id: string;
  title?: string;
  /** 0-based index of the currently focused quiz inside `items`. */
  current: number;
  items: SessionQuiz[];
  /** User toggle: every quiz with a known lead-in line is played from move 1. */
  fromStart?: boolean;
};

export type SessionQuizActionRequest =
  | {
      expectedVersion: number;
      action: 'attempt';
      san?: string;
      from?: Square;
      to?: Square;
      promotion?: 'q' | 'r' | 'b' | 'n';
    }
  | { expectedVersion: number; action: 'hint' }
  | { expectedVersion: number; action: 'reveal' }
  | { expectedVersion: number; action: 'reset' }
  | { expectedVersion: number; action: 'next' }
  | { expectedVersion: number; action: 'select'; index: number }
  | { expectedVersion: number; action: 'fromStart'; enabled: boolean }
  | { expectedVersion: number; action: 'dismiss' };

export type SessionMessageDeliveryStatus = 'queued' | 'sending' | 'delivered' | 'failed';

export type SessionMessageDelivery = {
  status: SessionMessageDeliveryStatus;
  attemptedAt?: string;
  deliveredAt?: string;
  httpStatus?: number;
  error?: string;
};

export type SessionMessageProseLine = {
  label: string;
  moves: string[];
  step: number;
  baseFen?: string;
  basePly?: number;
};

export type SessionPositionRef = {
  /** Exact FEN this entry discusses. */
  fen: string;
  /** Mainline half-move index when on the mainline (or the line's basePly). */
  ply: number | null;
  /** Short human-readable label such as "Start", "6…Qa5+", or "6. Nxb5 Qa5+ · step 2". */
  label: string;
  /** Sidebar variation active when this entry was anchored, if any. */
  activeLine: SessionActiveLine | null;
  /** Inline prose line active when this entry was anchored, if any. */
  proseLine?: SessionMessageProseLine;
};

export type SessionNoteEntry = {
  id: string;
  at: string;
  markdown: string;
  stage: NotesStage;
  position: SessionPositionRef;
  /** Optional ID of the user message this entry replies to. */
  replyToMessageId?: string;
};

export type SessionMessageContext = {
  shownFen: string;
  ply: number;
  positionLabel: string;
  activeLine: SessionActiveLine | null;
  proseLine?: SessionMessageProseLine;
  userMoves: string[];
  userArrows: SessionArrow[];
  userHighlights: SessionHighlight[];
};

export type SessionMessage = {
  id: string;
  at: string;
  actor: SessionActor;
  text: string;
  /** Optional text excerpts highlighted/cited by the user from the sidebar notes. */
  citations?: string[];
  context: SessionMessageContext;
  delivery: SessionMessageDelivery;
};

export type SessionWebhookSummary = {
  configured: true;
  label: string;
  /** Redacted target URL (scheme + host + masked path) so embedded URL tokens are never exposed. */
  urlPreview: string;
  hasSecret: boolean;
  registeredAt: string;
  lastStatus?: 'delivered' | 'failed';
  lastHttpStatus?: number;
  lastDeliveredAt?: string;
  lastError?: string;
};

export type SessionEvent =
  | {
      seq: number;
      at: string;
      actor: SessionActor;
      type: 'move';
      san: string;
      from: Square;
      to: Square;
      fen: string;
      moves: string[];
      ply: number;
    }
  | {
      seq: number;
      at: string;
      actor: SessionActor;
      type: 'undo' | 'reset';
      fen: string;
      moves: string[];
      ply: number;
    }
  | {
      seq: number;
      at: string;
      actor: SessionActor;
      type: 'state';
      fen: string;
      moves: string[];
      ply: number;
    }
  | {
      seq: number;
      at: string;
      actor: SessionActor;
      type: 'navigate';
      fen: string;
      ply: number;
      activeLine: SessionActiveLine | null;
    }
  | {
      seq: number;
      at: string;
      actor: SessionActor;
      type: 'annotation';
      fen: string;
      arrows: SessionArrow[];
      highlights: SessionHighlight[];
    }
  | {
      seq: number;
      at: string;
      actor: SessionActor;
      type: 'message';
      message: SessionMessage;
    }
  | {
      seq: number;
      at: string;
      actor: SessionActor;
      type: 'quiz';
      quizId: string;
      action: 'attempt' | 'hint' | 'reveal' | 'reset' | 'next' | 'select' | 'dismiss' | 'fromStart';
      san?: string;
      verdict?: SessionQuizVerdict | 'unexpected';
      status?: 'active' | 'solved' | 'revealed' | 'dismissed';
      index?: number;
    };

export type SessionSummary = {
  id: string;
  title: string;
  fen: string;
  moveCount: number;
  updatedAt: string;
  clients: number;
};

export type SessionPlayers = {
  white?: string;
  black?: string;
};

export type NotesStage = 'preliminary' | 'final';

export type AgentStatus = {
  state: 'working' | 'idle';
  message?: string;
  updatedAt: string;
};

export type AgentStatusInput = string | { state: 'working' | 'idle'; message?: string } | null;

export type SessionState = {
  id: string;
  version: number;
  seq: number;
  /** Restart-safe event cursor `<serverGen>:<seq>`. */
  cursor: string;
  startFen: string;
  moves: string[];
  ply: number;
  /** Mainline FEN at `ply`. */
  fen: string;
  /** Currently displayed FEN (mainline `fen`, or active sidebar line's FEN). */
  shownFen: string;
  /** Side to move in `shownFen`. */
  turn: PlayerColor;
  orientation: PlayerColor;
  /** The side facing the user (matches `orientation`); agents should treat this as the user's side. */
  userSide: PlayerColor;
  /** Optional player names for White and Black (e.g. from Chess.com or PGN headers). */
  players: SessionPlayers;
  interactive: boolean;
  title: string;
  notes: string;
  /** Whether current notes are an early quick take or verified final output. */
  notesStage: NotesStage;
  /** Mainline ply that `notes` describe, if targeted to a specific move in the game. */
  notesPly: number | null;
  /** Exact FEN that `notes` describe, used for hoverable mentions and jump-to-position hints. */
  notesFen: string | null;
  /** Structured per-reply coaching entries, each anchored to its own base position (oldest first). */
  noteEntries: SessionNoteEntry[];
  /** Active or recently solved/revealed Fog-of-War quiz challenge (current item of `quizSet`), if any. */
  quiz: SessionQuiz | null;
  /** Full multi-quiz deck when one or more quizzes are queued in this session. */
  quizSet: SessionQuizSet | null;
  /** Recent quiz lines retained after dismiss so debrief prose moves still resolve and jump cleanly. */
  quizContextLines?: SessionContextLine[];
  /** Hidden parser-context lines supplied via `POST /state` without cluttering the sidebar `Lines` list. */
  contextLines?: SessionContextLine[];
  /** Ephemeral live status while an external agent is actively analyzing (auto-expires if not cleared). */
  agentStatus: AgentStatus | null;
  /** Recent user→agent messages sent from the UI (chronological, oldest first). */
  messages: SessionMessage[];
  /** Sanitized summary of the per-session outbound webhook, if an agent registered one. */
  webhook: SessionWebhookSummary | null;
  annotations: SessionAnnotations;
  lines: SessionLine[];
  activeLine: SessionActiveLine | null;
  /** Anchor position used for Reset and computing `userMoves`. */
  anchor: SessionAnchor;
  /** Mainline moves played beyond `anchor`. */
  userMoves: string[];
  /** Number of active browser SSE connections on this session. */
  clients: number;
  updatedAt: string;
  /** Included only when requested via `?include=events`. */
  events?: SessionEvent[];
};

export type SessionStatePatch = {
  expectedVersion: number;
  clear?: boolean;
  fen?: string;
  pgn?: string;
  moves?: string[];
  ply?: number;
  orientation?: PlayerColor;
  players?: SessionPlayers | null;
  interactive?: boolean;
  title?: string;
  notes?: string;
  /** Appends a Markdown section to existing `notes` without replacing what the user is reading. */
  appendNotes?: string;
  notesStage?: NotesStage;
  /** Target mainline ply for `notes` (does not move the user's board view). */
  notesPly?: number | null;
  /** Explicit target FEN for `notes` / `appendNotes` (e.g. a sidebar or prose variation position). */
  notesFen?: string | null;
  /** Anchors `notes` / `appendNotes` to a specific user message's immutable board snapshot. */
  replyToMessageId?: string | null;
  /** Starts or replaces an interactive Fog-of-War quiz challenge, or pass `null` to clear. */
  quiz?: SessionQuizInput | null;
  /** Starts or replaces a multi-quiz Fog-of-War drill (up to 20 quizzes), or pass `null` to clear. */
  quizzes?: SessionQuizInput[] | null;
  /** Optional title for a multi-quiz drill sent via `quizzes`. */
  quizTitle?: string;
  /** Live agent progress indicator: string shorthand, `{ state, message? }`, or `null` to clear. */
  agentStatus?: AgentStatusInput;
  arrows?: SessionArrowInput[];
  highlights?: SessionHighlightInput[];
  /** Target position for `arrows`/`highlights`; defaults to the resulting `shownFen`. */
  arrowsFen?: string;
  /** 'mine' (default) updates only the caller's annotation bucket; 'all' clears both buckets first. */
  annotationScope?: 'mine' | 'all';
  lines?: SessionLineInput[];
  /** Hidden parser-context lines (not shown in sidebar `Lines`), or `null` to clear. */
  contextLines?: SessionContextLineInput[] | null;
  activeLine?: { id: string; step?: number } | null;
};

export type SessionMoveRequest = {
  expectedVersion: number;
  san?: string;
  from?: Square;
  to?: Square;
  promotion?: 'q' | 'r' | 'b' | 'n';
  moves?: string[];
  /** Required when committing a move from earlier history or a sidebar line preview. */
  branch?: boolean;
  /** Optional mainline ply target; `atPly === moves.length` appends to tip without truncating browsing view. */
  atPly?: number;
  /** Optional base FEN when committing moves from a jumped historical reply or custom-FEN preview. */
  baseFen?: string;
};

export type SessionNavigateRequest =
  | { expectedVersion: number; action: 'ply'; ply: number }
  | { expectedVersion: number; action: 'line'; id: string | null; step?: number }
  | { expectedVersion: number; action: 'undo' }
  | { expectedVersion: number; action: 'reset' }
  | { expectedVersion: number; action: 'flip' };

export type SessionMessageRequest = {
  expectedVersion: number;
  text: string;
  /** Optional text excerpts highlighted/cited by the user from the sidebar notes. */
  citations?: string[];
  /** Optional prose-line context when the user is stepping through an inline notes variation. */
  proseLine?: SessionMessageProseLine & { shownFen: string };
};

export type SessionWebhookRequest = {
  expectedVersion?: number;
  url: string;
  secret?: string;
  label?: string;
};

export type SessionEventsResponse = {
  timedOut: boolean;
  cursorReset: boolean;
  cursor: string;
  nextCursor: string;
  events: SessionEvent[];
  state: SessionState;
};
