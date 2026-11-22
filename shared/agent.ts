/** Shared types and color helpers for the live agent-controlled board mode. */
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

export type AgentArrow = Annotation & {
  /** Optional short caption shown in the board legend. */
  label?: string;
};

export type AgentArrowInput =
  | { id?: string; from: Square; to: Square; color?: string; label?: string }
  | { id?: string; san: string; color?: string; label?: string };

export type AgentHighlight = {
  square: Square;
  color: string;
  label?: string;
};

export type AgentHighlightInput = {
  square: Square;
  color?: string;
  label?: string;
};

export type AgentLineInput = {
  id?: string;
  label: string;
  note?: string;
  color?: string;
  moves: string[];
  /** 'current' (default) continues from the current board position; 'start' starts from move 1. */
  from?: 'current' | 'start';
};

export type AgentLine = {
  id: string;
  label: string;
  note?: string;
  color: string;
  from: 'current' | 'start';
  /** Position immediately before `moves[0]`. */
  baseFen: string;
  /** Half-move offset of `baseFen`, used for move numbering. */
  basePly: number;
  /** Canonical SAN moves. */
  moves: string[];
};

export type AgentActiveLine = {
  id: string;
  /** 0 = line base position; 1..moves.length = after that many moves in the line. */
  step: number;
};

export type AgentAnchor = {
  startFen: string;
  moves: string[];
  ply: number;
};

export type AgentActor = 'user' | 'agent';

export type AgentEvent =
  | {
      seq: number;
      at: string;
      actor: AgentActor;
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
      actor: AgentActor;
      type: 'undo' | 'reset';
      fen: string;
      moves: string[];
      ply: number;
    }
  | {
      seq: number;
      at: string;
      actor: AgentActor;
      type: 'state';
      fen: string;
      moves: string[];
      ply: number;
    }
  | {
      seq: number;
      at: string;
      actor: AgentActor;
      type: 'navigate';
      fen: string;
      ply: number;
      activeLine: AgentActiveLine | null;
    }
  | {
      seq: number;
      at: string;
      actor: AgentActor;
      type: 'arrows';
      arrows: AgentArrow[];
      highlights: AgentHighlight[];
    }
  | {
      seq: number;
      at: string;
      actor: AgentActor;
      type: 'lines';
      count: number;
    };

export type AgentState = {
  version: number;
  seq: number;
  startFen: string;
  moves: string[];
  ply: number;
  /** FEN of the main line at `ply`. */
  fen: string;
  /** FEN currently displayed on the board (equals `fen`, or the active line's FEN). */
  shownFen: string;
  /** Side to move in `shownFen`. */
  turn: PlayerColor;
  orientation: PlayerColor;
  interactive: boolean;
  title: string;
  notes: string;
  arrows: AgentArrow[];
  /** Position FEN that `arrows` and `highlights` belong to. */
  arrowsFen: string;
  highlights: AgentHighlight[];
  lines: AgentLine[];
  activeLine: AgentActiveLine | null;
  /** The last position explicitly set by the agent, used for Reset and computing `userMoves`. */
  anchor: AgentAnchor;
  /** Moves played beyond `anchor` on the main line. */
  userMoves: string[];
  /** Number of browser views currently subscribed to `/api/agent/stream`. */
  clients: number;
  updatedAt: string;
  events: AgentEvent[];
};

export type AgentStatePatch = {
  clear?: boolean;
  fen?: string;
  moves?: string[];
  ply?: number;
  orientation?: PlayerColor;
  interactive?: boolean;
  title?: string;
  notes?: string;
  arrows?: AgentArrowInput[];
  arrowsFen?: string;
  highlights?: AgentHighlightInput[];
  lines?: AgentLineInput[];
  activeLine?: { id: string; step?: number } | null;
};

export type AgentMoveRequest = {
  san?: string;
  from?: Square;
  to?: Square;
  promotion?: 'q' | 'r' | 'b' | 'n';
  moves?: string[];
  actor?: AgentActor;
};

export type AgentArrowsRequest = {
  arrows?: AgentArrowInput[];
  highlights?: AgentHighlightInput[];
  fen?: string;
  clear?: boolean;
  actor?: AgentActor;
};

export type AgentLinesRequest = {
  lines?: AgentLineInput[];
  activeLine?: { id: string; step?: number } | null;
  clear?: boolean;
  actor?: AgentActor;
};

export type AgentNavigateRequest =
  | { action: 'ply'; ply: number; actor?: AgentActor }
  | { action: 'line'; id: string | null; step?: number; actor?: AgentActor }
  | { action: 'undo'; actor?: AgentActor }
  | { action: 'reset'; actor?: AgentActor }
  | { action: 'flip'; actor?: AgentActor };

export type AgentWaitResponse = {
  timedOut: boolean;
  events: AgentEvent[];
  state: AgentState;
};
