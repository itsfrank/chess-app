import { Chess, type Move, type Square } from 'chess.js';
import {
  DEFAULT_AGENT_COLORS,
  parseAgentColor,
  STANDARD_START_FEN,
  type AgentActiveLine,
  type AgentActor,
  type AgentAnchor,
  type AgentArrow,
  type AgentEvent,
  type AgentHighlight,
  type AgentLine,
  type AgentState,
  type AgentWaitResponse,
} from '../shared/agent.ts';
import { annotationPalette, maxAnnotations } from '../shared/annotation-palette.ts';
import type { PlayerColor } from '../shared/protocol.ts';
import { stripMoveNumber } from '../shared/san.ts';
import { HttpError } from './http.ts';

const SQUARE = /^[a-h][1-8]$/;
const UCI = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/;
const MAX_EVENTS = 200;
const MAX_HIGHLIGHTS = 32;
const MAX_LINES = 24;
const MAX_WAIT_MS = 120_000;
const DEFAULT_WAIT_MS = 30_000;

type Listener = (state: AgentState) => void;
type Waiter = {
  since: number;
  actor: AgentActor | 'any';
  resolve: (timedOut: boolean) => void;
};

/**
 * In-memory live board session shared between the browser's Agent screen and
 * external agents over `/api/agent/*`.
 */
export class AgentSession {
  private version = 0;
  private seq = 0;
  private startFen = STANDARD_START_FEN;
  private moves: string[] = [];
  private ply = 0;
  private orientation: PlayerColor = 'white';
  private interactive = true;
  private title = '';
  private notes = '';
  private arrows: AgentArrow[] = [];
  private arrowsFen = STANDARD_START_FEN;
  private highlights: AgentHighlight[] = [];
  private lines: AgentLine[] = [];
  private activeLine: AgentActiveLine | null = null;
  private anchor: AgentAnchor = { startFen: STANDARD_START_FEN, moves: [], ply: 0 };
  private updatedAt = new Date().toISOString();
  private events: AgentEvent[] = [];
  private readonly listeners = new Set<Listener>();
  private readonly waiters = new Set<Waiter>();

  /** Full snapshot of the live session. */
  snapshot(): AgentState {
    const mainGame = replayStrict(this.startFen, this.moves.slice(0, this.ply));
    const fen = mainGame.fen();
    const shownGame = this.shownGame(mainGame);
    const shownFen = shownGame.fen();
    return {
      version: this.version,
      seq: this.seq,
      startFen: this.startFen,
      moves: [...this.moves],
      ply: this.ply,
      fen,
      shownFen,
      turn: shownGame.turn() === 'w' ? 'white' : 'black',
      orientation: this.orientation,
      interactive: this.interactive,
      title: this.title,
      notes: this.notes,
      arrows: this.arrows.map(arrow => ({ ...arrow })),
      arrowsFen: this.arrowsFen,
      highlights: this.highlights.map(highlight => ({ ...highlight })),
      lines: this.lines.map(line => ({ ...line, moves: [...line.moves] })),
      activeLine: this.activeLine ? { ...this.activeLine } : null,
      anchor: {
        startFen: this.anchor.startFen,
        moves: [...this.anchor.moves],
        ply: this.anchor.ply,
      },
      userMoves: this.computeUserMoves(),
      clients: this.listeners.size,
      updatedAt: this.updatedAt,
      events: [...this.events],
    };
  }

  /** Updates any combination of board position, orientation, notes, arrows, highlights, and lines. */
  setState(raw: unknown, actor: AgentActor = 'agent'): AgentState {
    const body = asRecord(raw, 'State update must be a JSON object');
    const clear = body.clear === true;
    const positionChanging = clear || body.fen !== undefined || body.moves !== undefined;

    let nextStartFen = clear ? STANDARD_START_FEN : this.startFen;
    let nextMoves = clear ? [] : [...this.moves];
    let nextPly = clear ? 0 : this.ply;
    let nextOrientation = clear ? 'white' : this.orientation;
    let nextInteractive = clear ? true : this.interactive;
    let nextTitle = clear ? '' : this.title;
    let nextNotes = clear ? '' : this.notes;
    let nextArrows = positionChanging ? [] : [...this.arrows];
    let nextHighlights = positionChanging ? [] : [...this.highlights];
    let nextLines = positionChanging ? [] : [...this.lines];
    let nextActiveLine = positionChanging ? null : this.activeLine;

    if (body.fen !== undefined) {
      nextStartFen = parseFen(body.fen);
      nextMoves = [];
      nextPly = 0;
    } else if (body.moves !== undefined) {
      nextStartFen = STANDARD_START_FEN;
    }

    if (body.moves !== undefined) {
      nextMoves = parseMoveList(nextStartFen, body.moves, 'moves');
      nextPly = nextMoves.length;
    }

    if (body.ply !== undefined) {
      nextPly = parsePly(body.ply, nextMoves.length);
      if (body.activeLine === undefined) nextActiveLine = null;
    }

    if (body.orientation !== undefined) {
      nextOrientation = parseColor(body.orientation, 'orientation');
    }
    if (body.interactive !== undefined) {
      if (typeof body.interactive !== 'boolean') {
        throw new HttpError(400, 'interactive must be a boolean');
      }
      nextInteractive = body.interactive;
    }
    if (body.title !== undefined) {
      if (typeof body.title !== 'string') throw new HttpError(400, 'title must be a string');
      nextTitle = body.title;
    }
    if (body.notes !== undefined) {
      if (typeof body.notes !== 'string') throw new HttpError(400, 'notes must be a string');
      nextNotes = body.notes;
    }

    const mainFen = replayStrict(nextStartFen, nextMoves.slice(0, nextPly)).fen();

    if (body.lines !== undefined) {
      nextLines = parseLines(body.lines, mainFen, nextPly);
      if (body.activeLine === undefined) nextActiveLine = null;
    }

    if (body.activeLine !== undefined) {
      nextActiveLine = parseActiveLine(body.activeLine, nextLines);
    }

    const shownFen = resolveShownFen(mainFen, nextLines, nextActiveLine);
    let nextArrowsFen = positionChanging ? shownFen : this.arrowsFen;

    if (body.arrowsFen !== undefined) {
      nextArrowsFen = parseFen(body.arrowsFen);
    }
    if (body.arrows !== undefined) {
      if (body.arrowsFen === undefined) nextArrowsFen = shownFen;
      nextArrows = parseArrows(body.arrows, nextArrowsFen);
    }
    if (body.highlights !== undefined) {
      if (body.arrowsFen === undefined && body.arrows === undefined) nextArrowsFen = shownFen;
      nextHighlights = parseHighlights(body.highlights);
    }

    this.startFen = nextStartFen;
    this.moves = nextMoves;
    this.ply = nextPly;
    this.orientation = nextOrientation;
    this.interactive = nextInteractive;
    this.title = nextTitle;
    this.notes = nextNotes;
    this.arrows = nextArrows;
    this.arrowsFen = nextArrowsFen;
    this.highlights = nextHighlights;
    this.lines = nextLines;
    this.activeLine = nextActiveLine;

    if (positionChanging || body.ply !== undefined) {
      this.anchor = { startFen: this.startFen, moves: [...this.moves], ply: this.ply };
    }

    this.commit({
      actor,
      type: 'state',
      fen: mainFen,
      moves: [...this.moves],
      ply: this.ply,
    });
    return this.snapshot();
  }

  /** Plays one or more legal moves from the currently displayed position. */
  playMove(raw: unknown): AgentState {
    const body = asRecord(raw, 'Move payload must be a JSON object');
    const actor = parseActor(body.actor, 'agent');
    if (actor === 'user' && !this.interactive) {
      throw new HttpError(409, 'Board is currently read-only');
    }

    // If playing while previewing a line, promote the line prefix so exploration continues naturally.
    if (this.activeLine) {
      const line = this.lines.find(item => item.id === this.activeLine!.id);
      if (line) {
        const prefix = line.moves.slice(0, this.activeLine.step);
        const mainFen = replayStrict(this.startFen, this.moves.slice(0, this.ply)).fen();
        if (line.from === 'current' && line.baseFen === mainFen) {
          this.moves = [...this.moves.slice(0, this.ply), ...prefix];
          this.ply = this.moves.length;
        } else {
          this.startFen = line.baseFen;
          this.moves = [...prefix];
          this.ply = this.moves.length;
        }
      }
      this.activeLine = null;
    } else if (this.ply < this.moves.length) {
      this.moves = this.moves.slice(0, this.ply);
    }

    const game = replayStrict(this.startFen, this.moves);
    const played: Move[] = [];

    if (body.moves !== undefined) {
      if (!Array.isArray(body.moves) || body.moves.length === 0) {
        throw new HttpError(400, 'moves must be a non-empty array of SAN/UCI strings');
      }
      for (const token of body.moves) {
        if (typeof token !== 'string') throw new HttpError(400, 'Each move must be a string');
        played.push(applyMoveToken(game, token));
      }
    } else if (body.san !== undefined) {
      if (typeof body.san !== 'string') throw new HttpError(400, 'san must be a string');
      played.push(applyMoveToken(game, body.san));
    } else if (body.from !== undefined || body.to !== undefined) {
      const from = parseSquare(body.from, 'from');
      const to = parseSquare(body.to, 'to');
      const promotion = parsePromotion(body.promotion);
      try {
        played.push(game.move({ from, to, promotion }));
      } catch {
        throw new HttpError(400, `Illegal move: ${from}${to}${promotion ?? ''}`);
      }
    } else {
      throw new HttpError(400, 'Provide san, moves, or from/to');
    }

    for (const move of played) {
      this.moves.push(move.san);
      this.ply = this.moves.length;
      this.pushEvent({
        actor,
        type: 'move',
        san: move.san,
        from: move.from,
        to: move.to,
        fen: move.after,
        moves: [...this.moves],
        ply: this.ply,
      });
    }

    if (actor === 'agent') {
      this.anchor = { startFen: this.startFen, moves: [...this.moves], ply: this.ply };
    }

    this.version++;
    this.updatedAt = new Date().toISOString();
    this.notify();
    return this.snapshot();
  }

  /** Replaces or clears arrows and highlights for the currently displayed position. */
  setArrows(raw: unknown): AgentState {
    const body = asRecord(raw, 'Arrows payload must be a JSON object');
    const actor = parseActor(body.actor, 'agent');
    const currentShown = this.snapshot().shownFen;
    const targetFen = body.fen !== undefined ? parseFen(body.fen) : currentShown;

    if (body.clear === true) {
      this.arrows = [];
      this.highlights = [];
      this.arrowsFen = targetFen;
    } else {
      this.arrowsFen = targetFen;
      if (body.arrows !== undefined) this.arrows = parseArrows(body.arrows, targetFen);
      if (body.highlights !== undefined) this.highlights = parseHighlights(body.highlights);
    }

    this.commit({
      actor,
      type: 'arrows',
      arrows: this.arrows.map(arrow => ({ ...arrow })),
      highlights: this.highlights.map(highlight => ({ ...highlight })),
    });
    return this.snapshot();
  }

  /** Replaces or clears the variation lines shown beside the board. */
  setLines(raw: unknown): AgentState {
    const body = asRecord(raw, 'Lines payload must be a JSON object');
    const actor = parseActor(body.actor, 'agent');
    const mainFen = replayStrict(this.startFen, this.moves.slice(0, this.ply)).fen();

    if (body.clear === true) {
      this.lines = [];
      this.activeLine = null;
    } else {
      if (body.lines !== undefined) {
        this.lines = parseLines(body.lines, mainFen, this.ply);
        if (body.activeLine === undefined) this.activeLine = null;
      }
      if (body.activeLine !== undefined) {
        this.activeLine = parseActiveLine(body.activeLine, this.lines);
      }
    }

    this.commit({
      actor,
      type: 'lines',
      count: this.lines.length,
    });
    return this.snapshot();
  }

  /** Handles ply stepping, line selection, undo, reset to anchor, and orientation flip. */
  navigate(raw: unknown): AgentState {
    const body = asRecord(raw, 'Navigation payload must be a JSON object');
    const actor = parseActor(body.actor, 'user');
    const action = body.action;

    if (action === 'ply') {
      this.ply = parsePly(body.ply, this.moves.length);
      this.activeLine = null;
      const fen = replayStrict(this.startFen, this.moves.slice(0, this.ply)).fen();
      this.commit({ actor, type: 'navigate', fen, ply: this.ply, activeLine: null });
      return this.snapshot();
    }

    if (action === 'line') {
      if (body.id === null || body.id === undefined) {
        this.activeLine = null;
      } else {
        this.activeLine = parseActiveLine({ id: body.id, step: body.step }, this.lines);
      }
      const snap = this.snapshot();
      this.commit({
        actor,
        type: 'navigate',
        fen: snap.shownFen,
        ply: this.ply,
        activeLine: this.activeLine ? { ...this.activeLine } : null,
      });
      return this.snapshot();
    }

    if (action === 'undo') {
      if (this.activeLine) {
        this.activeLine =
          this.activeLine.step > 1
            ? { id: this.activeLine.id, step: this.activeLine.step - 1 }
            : null;
      } else if (this.ply > 0) {
        this.moves = this.moves.slice(0, this.ply - 1);
        this.ply = this.moves.length;
      }
      const fen = replayStrict(this.startFen, this.moves.slice(0, this.ply)).fen();
      this.commit({ actor, type: 'undo', fen, moves: [...this.moves], ply: this.ply });
      return this.snapshot();
    }

    if (action === 'reset') {
      this.startFen = this.anchor.startFen;
      this.moves = [...this.anchor.moves];
      this.ply = this.anchor.ply;
      this.activeLine = null;
      const fen = replayStrict(this.startFen, this.moves.slice(0, this.ply)).fen();
      this.commit({ actor, type: 'reset', fen, moves: [...this.moves], ply: this.ply });
      return this.snapshot();
    }

    if (action === 'flip') {
      this.orientation = this.orientation === 'white' ? 'black' : 'white';
      const snap = this.snapshot();
      this.commit({
        actor,
        type: 'navigate',
        fen: snap.shownFen,
        ply: this.ply,
        activeLine: this.activeLine ? { ...this.activeLine } : null,
      });
      return this.snapshot();
    }

    throw new HttpError(400, 'Unknown navigation action');
  }

  /** Resets the entire session back to an empty starting board. */
  reset(actor: AgentActor = 'agent'): AgentState {
    return this.setState({ clear: true }, actor);
  }

  /** Events strictly after `since`, optionally filtered by actor. */
  eventsSince(since: number, actor: AgentActor | 'any' = 'any'): AgentEvent[] {
    return this.events.filter(
      event => event.seq > since && (actor === 'any' || event.actor === actor),
    );
  }

  /**
   * Long-polls until an event newer than `since` arrives for `actor`, or `timeoutMs` expires.
   */
  waitForEvent(
    since: number,
    timeoutMs = DEFAULT_WAIT_MS,
    actor: AgentActor | 'any' = 'user',
    signal?: AbortSignal,
  ): Promise<AgentWaitResponse> {
    const existing = this.eventsSince(since, actor);
    if (existing.length > 0) {
      return Promise.resolve({ timedOut: false, events: existing, state: this.snapshot() });
    }
    const clamped = Math.max(0, Math.min(MAX_WAIT_MS, Math.round(timeoutMs)));
    if (clamped === 0 || signal?.aborted) {
      return Promise.resolve({ timedOut: true, events: [], state: this.snapshot() });
    }

    return new Promise(resolve => {
      const done = (timedOut: boolean) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.waiters.delete(waiter);
        resolve({ timedOut, events: this.eventsSince(since, actor), state: this.snapshot() });
      };
      const waiter: Waiter = { since, actor, resolve: done };
      const onAbort = () => done(true);
      const timer = setTimeout(() => done(true), clamped);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiters.add(waiter);
    });
  }

  /** Subscribes a live browser client and returns its unsubscribe callback. */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Releases any pending long-poll waiters during server shutdown. */
  dispose() {
    for (const waiter of [...this.waiters]) waiter.resolve(true);
    this.waiters.clear();
    this.listeners.clear();
  }

  private shownGame(mainGame: Chess): Chess {
    if (!this.activeLine) return mainGame;
    const line = this.lines.find(item => item.id === this.activeLine!.id);
    if (!line) return mainGame;
    return replayStrict(line.baseFen, line.moves.slice(0, this.activeLine.step));
  }

  private computeUserMoves(): string[] {
    if (this.startFen !== this.anchor.startFen) return [...this.moves];
    const anchorPrefix = this.anchor.moves.slice(0, this.anchor.ply);
    let common = 0;
    while (
      common < anchorPrefix.length &&
      common < this.moves.length &&
      anchorPrefix[common] === this.moves[common]
    ) {
      common++;
    }
    // If moves is just a prefix of anchor.moves (user stepped back without branching), no user moves.
    if (common === this.moves.length) return [];
    return this.moves.slice(common);
  }

  private pushEvent(event: DistributiveOmit<AgentEvent, 'seq' | 'at'>) {
    const full = { ...event, seq: ++this.seq, at: new Date().toISOString() } as AgentEvent;
    this.events.push(full);
    if (this.events.length > MAX_EVENTS) {
      this.events.splice(0, this.events.length - MAX_EVENTS);
    }
  }

  private commit(event: DistributiveOmit<AgentEvent, 'seq' | 'at'>) {
    this.pushEvent(event);
    this.version++;
    this.updatedAt = new Date().toISOString();
    this.notify();
  }

  private notify() {
    const state = this.snapshot();
    for (const listener of this.listeners) {
      try {
        listener(state);
      } catch {
        // Ignore broken client writers; their stream close handler will unsubscribe them.
      }
    }
    for (const waiter of [...this.waiters]) {
      if (this.eventsSince(waiter.since, waiter.actor).length > 0) {
        waiter.resolve(false);
      }
    }
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, message);
  }
  return value as Record<string, unknown>;
}

function parseFen(value: unknown): string {
  if (typeof value !== 'string') throw new HttpError(400, 'Invalid FEN');
  try {
    return new Chess(value).fen();
  } catch {
    throw new HttpError(400, `Invalid FEN: ${value}`);
  }
}

function parseColor(value: unknown, field: string): PlayerColor {
  if (value === 'white' || value === 'black') return value;
  throw new HttpError(400, `${field} must be "white" or "black"`);
}

function parseActor(value: unknown, fallback: AgentActor): AgentActor {
  if (value === undefined) return fallback;
  if (value === 'user' || value === 'agent') return value;
  throw new HttpError(400, 'actor must be "user" or "agent"');
}

function parseSquare(value: unknown, field: string): Square {
  if (typeof value === 'string' && SQUARE.test(value)) return value as Square;
  throw new HttpError(400, `Invalid ${field} square`);
}

function parsePromotion(value: unknown): 'q' | 'r' | 'b' | 'n' | undefined {
  if (value === undefined) return undefined;
  if (value === 'q' || value === 'r' || value === 'b' || value === 'n') return value;
  throw new HttpError(400, 'Invalid promotion piece');
}

function parsePly(value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
    throw new HttpError(400, `ply must be an integer between 0 and ${max}`);
  }
  return value;
}

function applyMoveToken(game: Chess, rawToken: string): Move {
  const token = stripMoveNumber(rawToken);
  if (!token) throw new HttpError(400, `Empty move token: "${rawToken}"`);
  try {
    return game.move(token);
  } catch {
    const uci = UCI.exec(token);
    if (uci) {
      try {
        return game.move({
          from: uci[1] as Square,
          to: uci[2] as Square,
          promotion: uci[3] as 'q' | 'r' | 'b' | 'n' | undefined,
        });
      } catch {
        // Fall through to error below.
      }
    }
    throw new HttpError(400, `Illegal move "${rawToken}" in position ${game.fen()}`);
  }
}

function parseMoveList(startFen: string, value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new HttpError(400, `${field} must be an array of SAN moves`);
  const game = new Chess(startFen);
  const canonical: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') throw new HttpError(400, `Every entry in ${field} must be text`);
    canonical.push(applyMoveToken(game, item).san);
  }
  return canonical;
}

function replayStrict(startFen: string, moves: readonly string[]): Chess {
  const game = new Chess(startFen);
  for (const san of moves) game.move(san);
  return game;
}

function resolveColorOrThrow(value: unknown, fallback: string, field: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== 'string') throw new HttpError(400, `${field} must be a color string`);
  const parsed = parseAgentColor(value);
  if (!parsed) throw new HttpError(400, `Unknown ${field}: ${value}`);
  return parsed;
}

function parseArrows(value: unknown, fen: string): AgentArrow[] {
  if (!Array.isArray(value)) throw new HttpError(400, 'arrows must be an array');
  if (value.length > maxAnnotations) {
    throw new HttpError(400, `At most ${maxAnnotations} arrows are allowed`);
  }
  const seen = new Set<string>();
  return value.map((item, index) => {
    const entry = asRecord(item, `Arrow #${index + 1} must be an object`);
    const color = resolveColorOrThrow(
      entry.color,
      DEFAULT_AGENT_COLORS[index % DEFAULT_AGENT_COLORS.length],
      'arrow color',
    );
    const label = entry.label === undefined ? undefined : String(entry.label);
    const rawId =
      typeof entry.id === 'string' && entry.id.trim()
        ? entry.id.trim()
        : `agent-arrow-${index + 1}`;
    const id = seen.has(rawId) ? `${rawId}-${index + 1}` : rawId;
    seen.add(id);

    if (typeof entry.san === 'string') {
      const game = new Chess(fen);
      const move = applyMoveToken(game, entry.san);
      return { id, from: move.from, to: move.to, color, ...(label ? { label } : {}) };
    }
    const from = parseSquare(entry.from, 'arrow.from');
    const to = parseSquare(entry.to, 'arrow.to');
    if (from === to) throw new HttpError(400, `Arrow ${from}→${to} must connect two squares`);
    return { id, from, to, color, ...(label ? { label } : {}) };
  });
}

function parseHighlights(value: unknown): AgentHighlight[] {
  if (!Array.isArray(value)) throw new HttpError(400, 'highlights must be an array');
  if (value.length > MAX_HIGHLIGHTS) {
    throw new HttpError(400, `At most ${MAX_HIGHLIGHTS} highlights are allowed`);
  }
  return value.map((item, index) => {
    const entry = asRecord(item, `Highlight #${index + 1} must be an object`);
    const square = parseSquare(entry.square, 'highlight.square');
    const color = resolveColorOrThrow(entry.color, annotationPalette.yellow, 'highlight color');
    const label = entry.label === undefined ? undefined : String(entry.label);
    return { square, color, ...(label ? { label } : {}) };
  });
}

function parseLines(value: unknown, currentFen: string, currentPly: number): AgentLine[] {
  if (!Array.isArray(value)) throw new HttpError(400, 'lines must be an array');
  if (value.length > MAX_LINES) throw new HttpError(400, `At most ${MAX_LINES} lines are allowed`);
  const seen = new Set<string>();
  return value.map((item, index) => {
    const entry = asRecord(item, `Line #${index + 1} must be an object`);
    const label =
      typeof entry.label === 'string' && entry.label.trim()
        ? entry.label.trim()
        : `Line ${index + 1}`;
    const note =
      typeof entry.note === 'string' && entry.note.trim() ? entry.note.trim() : undefined;
    const color = resolveColorOrThrow(
      entry.color,
      DEFAULT_AGENT_COLORS[index % DEFAULT_AGENT_COLORS.length],
      'line color',
    );
    const from = entry.from === undefined ? 'current' : entry.from;
    if (from !== 'current' && from !== 'start') {
      throw new HttpError(400, 'line.from must be "current" or "start"');
    }
    const baseFen = from === 'start' ? STANDARD_START_FEN : currentFen;
    const basePly = from === 'start' ? 0 : currentPly;
    const moves = parseMoveList(baseFen, entry.moves, `lines[${index}].moves`);
    if (moves.length === 0) {
      throw new HttpError(400, `Line "${label}" must contain at least one move`);
    }
    const rawId =
      typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `line-${index + 1}`;
    const id = seen.has(rawId) ? `${rawId}-${index + 1}` : rawId;
    seen.add(id);
    return { id, label, ...(note ? { note } : {}), color, from, baseFen, basePly, moves };
  });
}

function parseActiveLine(value: unknown, lines: AgentLine[]): AgentActiveLine | null {
  if (value === null) return null;
  const entry = asRecord(value, 'activeLine must be null or an object with id');
  if (typeof entry.id !== 'string') throw new HttpError(400, 'activeLine.id must be a string');
  const line = lines.find(item => item.id === entry.id);
  if (!line) throw new HttpError(400, `Unknown line id: ${entry.id}`);
  const step =
    entry.step === undefined
      ? Math.min(1, line.moves.length)
      : parsePly(entry.step, line.moves.length);
  return { id: line.id, step };
}

function resolveShownFen(
  mainFen: string,
  lines: AgentLine[],
  activeLine: AgentActiveLine | null,
): string {
  if (!activeLine) return mainFen;
  const line = lines.find(item => item.id === activeLine.id);
  if (!line) return mainFen;
  return replayStrict(line.baseFen, line.moves.slice(0, activeLine.step)).fen();
}
