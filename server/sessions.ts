import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { Chess, type Move, type Square } from 'chess.js';
import { annotationPalette, maxAnnotations } from '../shared/annotation-palette.ts';
import type { PlayerColor } from '../shared/protocol.ts';
import { stripMoveNumber } from '../shared/san.ts';
import {
  DEFAULT_AGENT_COLORS,
  parseAgentColor,
  STANDARD_START_FEN,
  type ActorAnnotations,
  type AgentStatus,
  type NotesStage,
  type SessionActiveLine,
  type SessionActor,
  type SessionAnchor,
  type SessionAnnotations,
  type SessionArrow,
  type SessionContextLine,
  type SessionEvent,
  type SessionEventType,
  type SessionEventsResponse,
  type SessionHighlight,
  type SessionLine,
  type SessionMessage,
  type SessionMessageContext,
  type SessionMessageProseLine,
  type SessionNoteEntry,
  type SessionPlayers,
  type SessionPositionRef,
  type SessionQuiz,
  type SessionQuizOption,
  type SessionQuizSet,
  type SessionQuizStep,
  type SessionQuizVerdict,
  type SessionState,
  type SessionSummary,
  type SessionWebhookSummary,
} from '../shared/session.ts';
import { VALID_USER_ID } from './auth.ts';
import {
  DEFAULT_WAIT_MS,
  MAX_EVENTS_RETAINED,
  MAX_SESSIONS_PER_USER,
  MAX_STREAMS_PER_USER,
  MAX_WAIT_MS,
  MAX_WAITS_PER_USER,
} from './config.ts';
import { HttpError } from './http.ts';
import {
  deliverWebhook,
  generateDeliveryId,
  redactWebhookUrl,
  validateWebhookUrl,
  type WebhookDeliveryResult,
  type WebhookMessagePayload,
  type WebhookTarget,
} from './webhook.ts';

const VALID_SESSION_ID = /^[a-z0-9]{6,24}$/;
const SQUARE = /^[a-h][1-8]$/;
const UCI = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/;
const MAX_HIGHLIGHTS = 32;
const MAX_LINES = 24;
const MAX_CONTEXT_LINES = 30;
const MAX_MESSAGES_RETAINED = 50;
const MAX_NOTE_ENTRIES_RETAINED = 50;
const MAX_MESSAGE_LENGTH = 10_000;
const MAX_CITATIONS_PER_MESSAGE = 5;
const MAX_CITATION_LENGTH = 500;
const DEFAULT_AGENT_STATUS_TTL_MS = 90_000;
const VALID_EVENT_TYPES = new Set<SessionEventType>([
  'move',
  'undo',
  'reset',
  'state',
  'navigate',
  'annotation',
  'message',
  'quiz',
]);

type PersistedWebhook = {
  url: string;
  secret?: string;
  label: string;
  registeredAt: string;
  lastStatus?: 'delivered' | 'failed';
  lastHttpStatus?: number;
  lastDeliveredAt?: string;
  lastError?: string;
};

type PersistedSession = {
  id: string;
  ownerId: string;
  version: number;
  startFen: string;
  moves: string[];
  ply: number;
  orientation: PlayerColor;
  players?: SessionPlayers;
  interactive: boolean;
  title: string;
  notes: string;
  notesStage?: NotesStage;
  notesPly?: number | null;
  notesFen?: string | null;
  noteEntries?: SessionNoteEntry[];
  quiz?: SessionQuiz | null;
  quizSet?: SessionQuizSet | null;
  quizContextLines?: SessionContextLine[];
  contextLines?: SessionContextLine[];
  messages?: SessionMessage[];
  webhook?: PersistedWebhook;
  annotations: SessionAnnotations;
  lines: SessionLine[];
  activeLine: SessionActiveLine | null;
  anchor: SessionAnchor;
  updatedAt: string;
};

type Listener = {
  send: (state: SessionState) => void;
  close: () => void;
};

type Waiter = {
  sinceSeq: number;
  actor: SessionActor | 'any';
  types: ReadonlySet<SessionEventType> | null;
  resolve: (timedOut: boolean) => void;
};

type LiveSession = {
  data: PersistedSession;
  seq: number;
  /** First `seq` still present in `events` (or `seq + 1` when empty). */
  oldestRetainedSeq: number;
  events: SessionEvent[];
  listeners: Set<Listener>;
  waiters: Set<Waiter>;
  agentStatus: AgentStatus | null;
  agentStatusTimer: ReturnType<typeof setTimeout> | null;
};

export type SessionManagerOptions = {
  usersDir?: string;
  maxSessionsPerUser?: number;
  maxEventsRetained?: number;
  agentStatusTtlMs?: number;
  /** Allow `http://localhost` / loopback webhook URLs (true in dev, false in production). */
  allowLoopbackWebhooks?: boolean;
  /** Optional webhook transport override for tests. */
  webhookDeliver?: (
    target: WebhookTarget,
    payload: WebhookMessagePayload,
  ) => Promise<WebhookDeliveryResult>;
  /** Optional hook for tests to simulate disk persistence failure. */
  persist?: (file: string, content: string) => void;
};

/**
 * Per-user persistent session store with atomic writes, optimistic concurrency (`expectedVersion`),
 * restart-safe `<gen>:<seq>` event cursors, SSE subscriptions, and bounded long-polling.
 */
export class SessionManager {
  readonly serverGen: string;
  private readonly usersDir?: string;
  private readonly maxSessionsPerUser: number;
  private readonly maxEventsRetained: number;
  private readonly agentStatusTtlMs: number;
  private readonly allowLoopbackWebhooks: boolean;
  private readonly webhookDeliverFn: (
    target: WebhookTarget,
    payload: WebhookMessagePayload,
  ) => Promise<WebhookDeliveryResult>;
  private readonly persistFn: (file: string, content: string) => void;
  /** `userId -> Map<sessionId, LiveSession>` */
  private readonly users = new Map<string, Map<string, LiveSession>>();
  private readonly streamCounts = new Map<string, number>();
  private readonly waitCounts = new Map<string, number>();

  constructor(options: SessionManagerOptions = {}) {
    this.serverGen = randomBytes(4).toString('hex');
    this.usersDir = options.usersDir;
    this.maxSessionsPerUser = options.maxSessionsPerUser ?? MAX_SESSIONS_PER_USER;
    this.maxEventsRetained = options.maxEventsRetained ?? MAX_EVENTS_RETAINED;
    this.agentStatusTtlMs = options.agentStatusTtlMs ?? DEFAULT_AGENT_STATUS_TTL_MS;
    this.allowLoopbackWebhooks = options.allowLoopbackWebhooks ?? false;
    this.webhookDeliverFn =
      options.webhookDeliver ??
      ((target, payload) =>
        deliverWebhook(target, payload, { allowLoopback: this.allowLoopbackWebhooks }));
    this.persistFn = options.persist ?? atomicWrite;
  }

  list(userId: string): SessionSummary[] {
    const map = this.loadUser(userId);
    return [...map.values()]
      .map(live => this.summarize(live))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  create(userId: string, raw?: unknown): SessionState {
    const map = this.loadUser(userId);
    // At the limit, make room by deleting the least recently changed sessions that nobody has
    // open (no browser stream or agent wait).
    if (map.size >= this.maxSessionsPerUser) {
      const idle = [...map.values()]
        .filter(live => live.listeners.size === 0 && live.waiters.size === 0)
        .sort((a, b) => a.data.updatedAt.localeCompare(b.data.updatedAt));
      for (const live of idle.slice(0, map.size - this.maxSessionsPerUser + 1)) {
        this.discard(userId, live);
      }
    }
    if (map.size >= this.maxSessionsPerUser) {
      throw new HttpError(
        409,
        `Session limit (${this.maxSessionsPerUser}) reached and every session is open somewhere. Close or delete one first.`,
        'SESSION_LIMIT_REACHED',
      );
    }

    let title = '';
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const candidate = (raw as { title?: unknown }).title;
      if (candidate !== undefined) {
        if (typeof candidate !== 'string') throw new HttpError(400, 'title must be a string');
        title = candidate.slice(0, 120);
      }
    }

    let id = generateSessionId();
    while (map.has(id)) id = generateSessionId();

    const data: PersistedSession = {
      id,
      ownerId: userId,
      version: 1,
      startFen: STANDARD_START_FEN,
      moves: [],
      ply: 0,
      orientation: 'white',
      players: {},
      interactive: true,
      title,
      notes: '',
      notesStage: 'final',
      notesPly: null,
      notesFen: null,
      noteEntries: [],
      quiz: null,
      quizSet: null,
      messages: [],
      annotations: emptyAnnotations(STANDARD_START_FEN),
      lines: [],
      activeLine: null,
      anchor: { startFen: STANDARD_START_FEN, moves: [], ply: 0 },
      updatedAt: new Date().toISOString(),
    };

    this.writeSession(data);
    const live: LiveSession = {
      data,
      seq: 0,
      oldestRetainedSeq: 1,
      events: [],
      listeners: new Set(),
      waiters: new Set(),
      agentStatus: null,
      agentStatusTimer: null,
    };
    map.set(id, live);
    return this.snapshot(live, false);
  }

  get(userId: string, sessionId: string, includeEvents = false): SessionState {
    const live = this.requireOwned(userId, sessionId);
    return this.snapshot(live, includeEvents);
  }

  remove(userId: string, sessionId: string, expectedVersion: number): { deleted: true } {
    const live = this.requireOwned(userId, sessionId);
    this.assertVersion(live, expectedVersion);
    this.discard(userId, live);
    return { deleted: true };
  }

  /** Deletes a session's file and memory, waking its waiters and closing its streams. */
  private discard(userId: string, live: LiveSession) {
    const sessionId = live.data.id;
    if (live.agentStatusTimer) {
      clearTimeout(live.agentStatusTimer);
      live.agentStatusTimer = null;
    }
    const file = this.fileOf(userId, sessionId);
    if (file && existsSync(file)) rmSync(file, { force: true });

    this.loadUser(userId).delete(sessionId);

    for (const waiter of [...live.waiters]) waiter.resolve(true);
    live.waiters.clear();
    for (const listener of [...live.listeners]) listener.close();
    live.listeners.clear();
  }

  /** Atomically applies any subset of state fields, persisting before updating memory or broadcasting. */
  setState(userId: string, sessionId: string, raw: unknown, actor: SessionActor): SessionState {
    const live = this.requireOwned(userId, sessionId);
    const body = asRecord(raw, 'State update must be a JSON object');
    this.assertVersion(live, parseExpectedVersion(body.expectedVersion));

    const prev = live.data;
    const clear = body.clear === true;
    const hasPositionInput =
      clear || body.fen !== undefined || body.pgn !== undefined || body.moves !== undefined;

    if (body.pgn !== undefined && (body.fen !== undefined || body.moves !== undefined)) {
      throw new HttpError(400, 'Provide pgn OR fen/moves, not both');
    }
    if (body.notes !== undefined && body.appendNotes !== undefined) {
      throw new HttpError(400, 'Provide notes OR appendNotes, not both');
    }

    let nextStartFen = clear ? STANDARD_START_FEN : prev.startFen;
    let nextMoves = clear ? [] : [...prev.moves];
    let nextPly = clear ? 0 : prev.ply;
    let nextOrientation = clear ? 'white' : prev.orientation;
    let nextPlayers: SessionPlayers = clear ? {} : clonePlayers(prev.players);
    let nextInteractive = clear ? true : prev.interactive;
    let nextTitle = clear ? '' : prev.title;
    let nextNotes = clear ? '' : prev.notes;
    let nextNotesStage: NotesStage = clear ? 'final' : (prev.notesStage ?? 'final');
    let nextNotesPly: number | null = clear ? null : (prev.notesPly ?? null);
    let nextNotesFen: string | null = clear ? null : (prev.notesFen ?? null);
    let nextLines = hasPositionInput ? [] : cloneLines(prev.lines);
    let nextActiveLine = hasPositionInput ? null : cloneActiveLine(prev.activeLine);
    const nextAnnotations = clear
      ? emptyAnnotations(STANDARD_START_FEN)
      : cloneAnnotations(prev.annotations);

    if (body.pgn !== undefined) {
      const parsed = parsePgnInput(body.pgn);
      nextStartFen = parsed.startFen;
      nextMoves = parsed.moves;
      nextPly = parsed.moves.length;
      nextPlayers = parsed.players;
    } else {
      if (body.fen !== undefined) {
        nextStartFen = parseFen(body.fen);
        nextMoves = [];
        nextPly = 0;
        nextPlayers = {};
      }
      if (body.moves !== undefined) {
        nextMoves = parseMoveList(nextStartFen, body.moves, 'moves');
        nextPly = nextMoves.length;
      }
    }

    if (body.ply !== undefined) {
      nextPly = parsePly(body.ply, nextMoves.length);
      if (body.activeLine === undefined) nextActiveLine = null;
    }

    if (body.orientation !== undefined) {
      nextOrientation = parseColor(body.orientation, 'orientation');
    }
    if (body.players !== undefined) {
      nextPlayers = parsePlayers(body.players);
    }
    if (body.interactive !== undefined) {
      if (typeof body.interactive !== 'boolean') {
        throw new HttpError(400, 'interactive must be a boolean');
      }
      nextInteractive = body.interactive;
    }
    if (body.title !== undefined) {
      if (typeof body.title !== 'string') throw new HttpError(400, 'title must be a string');
      nextTitle = body.title.slice(0, 120);
    }

    const mainFen = replayStrict(nextStartFen, nextMoves.slice(0, nextPly)).fen();

    if (body.lines !== undefined) {
      nextLines = parseLines(body.lines, nextStartFen, nextMoves, nextPly);
      if (body.activeLine === undefined) nextActiveLine = null;
    }

    if (body.activeLine !== undefined) {
      nextActiveLine = parseActiveLine(body.activeLine, nextLines);
    }

    const shownFen = resolveShownFen(mainFen, nextLines, nextActiveLine);

    const parsedAgentStatus =
      body.agentStatus !== undefined ? parseAgentStatus(body.agentStatus) : undefined;
    const isFullReset = clear || body.fen !== undefined || body.pgn !== undefined;

    let nextQuizSet: SessionQuizSet | null = clear || isFullReset ? null : resolveQuizSet(prev);
    const defaultQuizLabel = () =>
      labelForPosition(
        nextStartFen,
        nextMoves,
        nextActiveLine === null ? nextPly : null,
        shownFen,
        nextLines,
        nextActiveLine,
      );
    if (body.quizzes !== undefined) {
      if (body.quizzes === null) {
        nextQuizSet = null;
      } else {
        if (!Array.isArray(body.quizzes) || body.quizzes.length === 0 || body.quizzes.length > 20) {
          throw new HttpError(400, 'quizzes must be a non-empty array of up to 20 quizzes');
        }
        let quizTitle: string | undefined;
        if (body.quizTitle !== undefined && body.quizTitle !== null) {
          if (typeof body.quizTitle !== 'string') {
            throw new HttpError(400, 'quizTitle must be a string');
          }
          const trimmed = body.quizTitle.trim().slice(0, 120);
          if (trimmed) quizTitle = trimmed;
        }
        const label = defaultQuizLabel();
        const items = body.quizzes.map(rawItem =>
          parseQuizInput(
            rawItem,
            shownFen,
            label,
            nextStartFen,
            nextMoves,
            nextLines,
            nextActiveLine,
          ),
        );
        nextQuizSet = {
          id: `qset-${randomBytes(6).toString('hex')}`,
          ...(quizTitle ? { title: quizTitle } : {}),
          current: 0,
          items,
        };
      }
    } else if (body.quiz !== undefined) {
      if (body.quiz === null) {
        nextQuizSet = null;
      } else {
        const parsed = parseQuizInput(
          body.quiz,
          shownFen,
          defaultQuizLabel(),
          nextStartFen,
          nextMoves,
          nextLines,
          nextActiveLine,
        );
        nextQuizSet = {
          id: parsed.id,
          current: 0,
          items: [parsed],
        };
      }
    }
    const nextQuiz: SessionQuiz | null = nextQuizSet
      ? cloneQuiz(nextQuizSet.items[nextQuizSet.current]!)
      : null;
    const nextQuizContextLines =
      clear || isFullReset
        ? []
        : mergeQuizContextLines(
            prev.quizContextLines,
            nextQuizSet ??
              (body.quiz === null || body.quizzes === null ? resolveQuizSet(prev) : null),
          );
    let nextContextLines: SessionContextLine[] =
      clear || isFullReset ? [] : cloneContextLines(prev.contextLines);
    if (body.contextLines !== undefined) {
      nextContextLines = body.contextLines === null ? [] : parseContextLines(body.contextLines);
    }

    let nextNoteEntries: SessionNoteEntry[] =
      clear || isFullReset ? [] : cloneNoteEntries(prev.noteEntries);
    if (
      !clear &&
      !isFullReset &&
      nextNoteEntries.length === 0 &&
      prev.notes.trim() &&
      body.appendNotes !== undefined
    ) {
      const legacyFen = prev.notesFen ?? shownFen;
      const legacyPly = prev.notesPly ?? null;
      nextNoteEntries.push({
        id: `note-${randomBytes(6).toString('hex')}`,
        at: prev.updatedAt,
        markdown: prev.notes,
        stage: prev.notesStage ?? 'final',
        position: {
          fen: legacyFen,
          ply: legacyPly,
          label: labelForPosition(nextStartFen, nextMoves, legacyPly, legacyFen, nextLines, null),
          activeLine: null,
        },
      });
    }

    const prevMessages = clear ? [] : (prev.messages ?? []);
    const lastUserMsg = [...prevMessages].reverse().find(m => m.actor === 'user');
    const lastNoteEntry = nextNoteEntries[nextNoteEntries.length - 1];
    const hasUnansweredUserMsg =
      !!lastUserMsg && (!lastNoteEntry || lastUserMsg.at >= lastNoteEntry.at);

    let replyToMessage: SessionMessage | undefined;
    if (body.replyToMessageId !== undefined && body.replyToMessageId !== null) {
      if (typeof body.replyToMessageId !== 'string' || !body.replyToMessageId.trim()) {
        throw new HttpError(400, 'replyToMessageId must be a non-empty string or null');
      }
      const wantedId = body.replyToMessageId.trim();
      replyToMessage = prevMessages.find(m => m.id === wantedId);
      if (!replyToMessage) {
        throw new HttpError(400, `Unknown replyToMessageId: ${wantedId}`);
      }
    }

    const notesUpdated = body.notes !== undefined || body.appendNotes !== undefined;
    let notesText: string | undefined;
    let appendNotesText: string | undefined;
    if (body.notes !== undefined) {
      if (typeof body.notes !== 'string') throw new HttpError(400, 'notes must be a string');
      notesText = body.notes;
      nextNotes = notesText;
    } else if (body.appendNotes !== undefined) {
      if (typeof body.appendNotes !== 'string') {
        throw new HttpError(400, 'appendNotes must be a string');
      }
      appendNotesText = body.appendNotes;
      const chunk = appendNotesText.trimStart();
      if (chunk) {
        nextNotes = nextNotes.trim() ? `${nextNotes.trimEnd()}\n\n${chunk}` : appendNotesText;
      }
    }

    const explicitPositionChange =
      hasPositionInput || body.ply !== undefined || body.activeLine !== undefined;

    let entryPosition: SessionPositionRef | null = null;
    if (body.notesFen !== undefined) {
      if (body.notesFen === null) {
        nextNotesPly = null;
        nextNotesFen = null;
      } else {
        const targetFen = parseFen(body.notesFen);
        entryPosition = positionRefForFen(
          targetFen,
          nextStartFen,
          nextMoves,
          nextLines,
          nextActiveLine,
          prevMessages,
        );
        nextNotesPly = entryPosition.ply;
        nextNotesFen = entryPosition.fen;
      }
    } else if (replyToMessage) {
      entryPosition = positionRefFromMessageContext(
        replyToMessage.context,
        nextStartFen,
        nextMoves,
        nextLines,
      );
      nextNotesPly = entryPosition.ply;
      nextNotesFen = entryPosition.fen;
    } else if (body.notesPly !== undefined) {
      if (body.notesPly === null) {
        nextNotesPly = null;
        nextNotesFen = null;
      } else {
        const targetPly = parsePly(body.notesPly, nextMoves.length);
        const targetFen = replayStrict(nextStartFen, nextMoves.slice(0, targetPly)).fen();
        // Guard against mainline drift: if the agent passed `notesPly` matching the unanswered
        // user message's ply, but the user branched the mainline while waiting, anchor to the
        // message's immutable `shownFen` instead of silently binding to the new branch.
        if (
          !explicitPositionChange &&
          hasUnansweredUserMsg &&
          lastUserMsg &&
          lastUserMsg.context.ply === targetPly &&
          targetFen !== lastUserMsg.context.shownFen
        ) {
          entryPosition = positionRefFromMessageContext(
            lastUserMsg.context,
            nextStartFen,
            nextMoves,
            nextLines,
          );
        } else {
          entryPosition = {
            fen: targetFen,
            ply: targetPly,
            label:
              targetPly === 0
                ? 'Start'
                : formatPlyMoveLabel(nextStartFen, targetPly - 1, nextMoves[targetPly - 1]!),
            activeLine: null,
          };
        }
        nextNotesPly = entryPosition.ply;
        nextNotesFen = entryPosition.fen;
      }
    } else if (!nextNotes.trim()) {
      nextNotesPly = null;
      nextNotesFen = null;
    } else if (notesUpdated) {
      if (!explicitPositionChange && hasUnansweredUserMsg && lastUserMsg) {
        entryPosition = positionRefFromMessageContext(
          lastUserMsg.context,
          nextStartFen,
          nextMoves,
          nextLines,
        );
      } else if (!explicitPositionChange && prev.notesStage === 'preliminary' && lastNoteEntry) {
        entryPosition = clonePositionRef(lastNoteEntry.position);
      } else if (!explicitPositionChange && prev.notesStage === 'preliminary' && prev.notesFen) {
        entryPosition = positionRefForFen(
          prev.notesFen,
          nextStartFen,
          nextMoves,
          nextLines,
          null,
          prevMessages,
        );
      } else {
        entryPosition = {
          fen: shownFen,
          ply: nextActiveLine === null ? nextPly : null,
          label: labelForPosition(
            nextStartFen,
            nextMoves,
            nextActiveLine === null ? nextPly : null,
            shownFen,
            nextLines,
            nextActiveLine,
          ),
          activeLine: cloneActiveLine(nextActiveLine),
        };
      }
      nextNotesPly = entryPosition.ply;
      nextNotesFen = entryPosition.fen;
    } else if (isFullReset || (nextNotesPly !== null && nextNotesPly > nextMoves.length)) {
      nextNotesPly = null;
      nextNotesFen = null;
    }

    // Resolve `notesStage` (`preliminary` vs `final`) and ephemeral `agentStatus`.
    let nextAgentStatus: AgentStatus | null = isFullReset ? null : live.agentStatus;
    if (parsedAgentStatus !== undefined) {
      nextAgentStatus = parsedAgentStatus;
    } else if (
      actor === 'agent' &&
      (notesUpdated ||
        body.lines !== undefined ||
        body.quiz !== undefined ||
        body.quizzes !== undefined) &&
      body.notesStage !== 'preliminary'
    ) {
      // Publishing final notes/lines implicitly clears any prior working banner.
      nextAgentStatus = null;
    }

    if (body.notesStage !== undefined) {
      nextNotesStage = parseNotesStage(body.notesStage);
    } else if (!nextNotes.trim()) {
      nextNotesStage = 'final';
    } else if (notesUpdated) {
      nextNotesStage = nextAgentStatus?.state === 'working' ? 'preliminary' : 'final';
    } else if (parsedAgentStatus === null || parsedAgentStatus?.state === 'idle') {
      nextNotesStage = 'final';
    }

    const now = nextTimestampIso(prevMessages, nextNoteEntries);
    if (notesText !== undefined) {
      const cleaned = notesText.trim();
      if (!cleaned) {
        nextNoteEntries = [];
      } else {
        const resolvedPos = entryPosition ?? {
          fen: shownFen,
          ply: nextActiveLine === null ? nextPly : null,
          label: labelForPosition(
            nextStartFen,
            nextMoves,
            nextActiveLine === null ? nextPly : null,
            shownFen,
            nextLines,
            nextActiveLine,
          ),
          activeLine: cloneActiveLine(nextActiveLine),
        };
        const startsNewReply =
          hasUnansweredUserMsg ||
          nextNoteEntries.length === 0 ||
          (!!replyToMessage &&
            nextNoteEntries[nextNoteEntries.length - 1]?.replyToMessageId !== replyToMessage.id);
        if (startsNewReply) {
          if (nextNotesStage === 'final') {
            nextNoteEntries = nextNoteEntries.map(e =>
              e.stage === 'preliminary' ? { ...e, stage: 'final' } : e,
            );
          }
          nextNoteEntries.push({
            id: `note-${randomBytes(6).toString('hex')}`,
            at: now,
            markdown: notesText,
            stage: nextNotesStage,
            position: resolvedPos,
            ...(replyToMessage ? { replyToMessageId: replyToMessage.id } : {}),
          });
        } else {
          const prevLast = nextNoteEntries[nextNoteEntries.length - 1]!;
          nextNoteEntries[nextNoteEntries.length - 1] = {
            ...prevLast,
            markdown: notesText,
            stage: nextNotesStage,
            position: resolvedPos,
            ...(replyToMessage ? { replyToMessageId: replyToMessage.id } : {}),
          };
        }
      }
    } else if (appendNotesText !== undefined) {
      const cleaned = stripLeadingDivider(appendNotesText).trim();
      if (cleaned) {
        const resolvedPos = entryPosition ?? {
          fen: shownFen,
          ply: nextActiveLine === null ? nextPly : null,
          label: labelForPosition(
            nextStartFen,
            nextMoves,
            nextActiveLine === null ? nextPly : null,
            shownFen,
            nextLines,
            nextActiveLine,
          ),
          activeLine: cloneActiveLine(nextActiveLine),
        };
        if (nextNotesStage === 'final') {
          nextNoteEntries = nextNoteEntries.map(e =>
            e.stage === 'preliminary' ? { ...e, stage: 'final' } : e,
          );
        }
        nextNoteEntries.push({
          id: `note-${randomBytes(6).toString('hex')}`,
          at: now,
          markdown: cleaned,
          stage: nextNotesStage,
          position: resolvedPos,
          ...(replyToMessage ? { replyToMessageId: replyToMessage.id } : {}),
        });
      }
    } else if (
      (parsedAgentStatus === null || parsedAgentStatus?.state === 'idle') &&
      nextNoteEntries.length > 0
    ) {
      nextNoteEntries = nextNoteEntries.map(e =>
        e.stage === 'preliminary' ? { ...e, stage: 'final' } : e,
      );
    }

    if (nextNoteEntries.length > MAX_NOTE_ENTRIES_RETAINED) {
      nextNoteEntries.splice(0, nextNoteEntries.length - MAX_NOTE_ENTRIES_RETAINED);
    }

    const scope = parseAnnotationScope(body.annotationScope);
    const hasAnnotationFields =
      body.arrows !== undefined ||
      body.highlights !== undefined ||
      body.arrowsFen !== undefined ||
      body.annotationScope !== undefined;

    if (scope === 'all') {
      nextAnnotations.agent = { fen: shownFen, arrows: [], highlights: [] };
      nextAnnotations.user = { fen: shownFen, arrows: [], highlights: [] };
    }

    if (
      body.arrows !== undefined ||
      body.highlights !== undefined ||
      body.arrowsFen !== undefined
    ) {
      const bucket = nextAnnotations[actor];
      const targetFen = body.arrowsFen !== undefined ? parseFen(body.arrowsFen) : shownFen;
      const fenChanged = bucket.fen !== targetFen;
      const arrows =
        body.arrows !== undefined
          ? parseArrows(body.arrows, targetFen)
          : fenChanged
            ? []
            : bucket.arrows;
      const highlights =
        body.highlights !== undefined
          ? parseHighlights(body.highlights)
          : fenChanged
            ? []
            : bucket.highlights;
      nextAnnotations[actor] = { fen: targetFen, arrows, highlights };
    }

    const shouldMoveAnchor =
      (actor === 'agent' && (hasPositionInput || body.ply !== undefined)) ||
      (actor === 'user' && isFullReset);

    const nextAnchor: SessionAnchor = shouldMoveAnchor
      ? { startFen: nextStartFen, moves: [...nextMoves], ply: nextPly }
      : {
          startFen: prev.anchor.startFen,
          moves: [...prev.anchor.moves],
          ply: prev.anchor.ply,
        };

    const nextData: PersistedSession = {
      ...prev,
      version: prev.version + 1,
      startFen: nextStartFen,
      moves: nextMoves,
      ply: nextPly,
      orientation: nextOrientation,
      players: nextPlayers,
      interactive: nextInteractive,
      title: nextTitle,
      notes: nextNotes,
      notesStage: nextNotesStage,
      notesPly: nextNotesPly,
      notesFen: nextNotesFen,
      noteEntries: nextNoteEntries,
      quiz: nextQuiz,
      quizSet: nextQuizSet,
      quizContextLines: nextQuizContextLines.length > 0 ? nextQuizContextLines : undefined,
      contextLines: nextContextLines.length > 0 ? nextContextLines : undefined,
      messages: clear ? [] : cloneMessages(prev.messages),
      annotations: nextAnnotations,
      lines: nextLines,
      activeLine: nextActiveLine,
      anchor: nextAnchor,
      updatedAt: new Date().toISOString(),
    };

    const annotationOnly =
      hasAnnotationFields &&
      !hasPositionInput &&
      body.ply === undefined &&
      body.orientation === undefined &&
      body.players === undefined &&
      body.interactive === undefined &&
      body.title === undefined &&
      body.notes === undefined &&
      body.appendNotes === undefined &&
      body.notesStage === undefined &&
      body.notesPly === undefined &&
      body.notesFen === undefined &&
      body.quiz === undefined &&
      body.quizzes === undefined &&
      body.quizTitle === undefined &&
      body.agentStatus === undefined &&
      body.lines === undefined &&
      body.contextLines === undefined &&
      body.activeLine === undefined;

    const event: DistributiveOmit<SessionEvent, 'seq' | 'at'> = annotationOnly
      ? {
          actor,
          type: 'annotation',
          fen: nextAnnotations[actor].fen,
          arrows: nextAnnotations[actor].arrows.map(a => ({ ...a })),
          highlights: nextAnnotations[actor].highlights.map(h => ({ ...h })),
        }
      : {
          actor,
          type: 'state',
          fen: mainFen,
          moves: [...nextMoves],
          ply: nextPly,
        };

    this.commit(live, nextData, [event], nextAgentStatus);
    return this.snapshot(live, false);
  }

  /** Atomically validates and plays one or more legal moves. */
  playMove(userId: string, sessionId: string, raw: unknown, actor: SessionActor): SessionState {
    const live = this.requireOwned(userId, sessionId);
    const body = asRecord(raw, 'Move payload must be a JSON object');
    this.assertVersion(live, parseExpectedVersion(body.expectedVersion));

    const prev = live.data;
    if (actor === 'user' && !prev.interactive) {
      throw new HttpError(409, 'Board is currently read-only', 'READ_ONLY');
    }

    const branch = body.branch === true;
    const requestedBaseFen = body.baseFen === undefined ? undefined : parseFen(body.baseFen);
    // When `baseFen` is supplied (e.g. from a section-anchored prose line), `atPly` is only an
    // optional hint to match the current mainline; an out-of-range non-negative ply must not fail.
    const atPly = (() => {
      if (body.atPly === undefined) return undefined;
      if (requestedBaseFen === undefined) return parsePly(body.atPly, prev.moves.length);
      if (typeof body.atPly !== 'number' || !Number.isInteger(body.atPly) || body.atPly < 0) {
        throw new HttpError(400, 'atPly must be a non-negative integer');
      }
      return body.atPly <= prev.moves.length ? body.atPly : undefined;
    })();

    let nextStartFen = prev.startFen;
    let nextMoves = [...prev.moves];
    let nextPly = prev.ply;
    let nextActiveLine = cloneActiveLine(prev.activeLine);
    let preserveDisplay = false;

    if (requestedBaseFen !== undefined) {
      if (!branch) {
        throw new HttpError(
          400,
          'Pass branch: true to play from a custom or historical base position',
          'BRANCH_REQUIRED',
        );
      }
      const matchPlyIn = (startFen: string, lineMoves: readonly string[]): number | null => {
        try {
          const probe = new Chess(startFen);
          if (probe.fen() === requestedBaseFen) return 0;
          for (let i = 0; i < lineMoves.length; i++) {
            probe.move(lineMoves[i]!);
            if (probe.fen() === requestedBaseFen) return i + 1;
          }
        } catch {
          // Ignore malformed history; fall through to direct baseFen.
        }
        return null;
      };

      const atPlyMatches =
        atPly !== undefined &&
        atPly <= prev.moves.length &&
        replayStrict(prev.startFen, prev.moves.slice(0, atPly)).fen() === requestedBaseFen;
      if (atPlyMatches) {
        nextMoves = prev.moves.slice(0, atPly);
        nextPly = atPly;
      } else {
        const mainMatch = matchPlyIn(prev.startFen, prev.moves);
        if (mainMatch !== null) {
          nextMoves = prev.moves.slice(0, mainMatch);
          nextPly = mainMatch;
        } else {
          const anchorMatch = matchPlyIn(prev.anchor.startFen, prev.anchor.moves);
          if (anchorMatch !== null) {
            nextStartFen = prev.anchor.startFen;
            nextMoves = prev.anchor.moves.slice(0, anchorMatch);
            nextPly = anchorMatch;
          } else {
            nextStartFen = requestedBaseFen;
            nextMoves = [];
            nextPly = 0;
          }
        }
      }
      nextActiveLine = null;
    } else if (atPly !== undefined && atPly === prev.moves.length) {
      // Explicit tip append: allows agent to extend mainline without clobbering user's browsing view.
      preserveDisplay = prev.activeLine !== null || prev.ply < prev.moves.length;
    } else if (atPly !== undefined && atPly < prev.moves.length) {
      if (!branch) {
        throw new HttpError(
          400,
          'Pass branch: true to play from an earlier mainline position',
          'BRANCH_REQUIRED',
        );
      }
      nextMoves = prev.moves.slice(0, atPly);
      nextPly = atPly;
      nextActiveLine = null;
    } else if (prev.activeLine !== null) {
      if (!branch) {
        throw new HttpError(
          400,
          'Pass branch: true to play from a previewed sidebar line',
          'BRANCH_REQUIRED',
        );
      }
      const line = prev.lines.find(item => item.id === prev.activeLine!.id);
      if (!line) throw new HttpError(409, 'Active preview line no longer exists');
      const prefix = line.moves.slice(0, prev.activeLine.step);
      const baseValid =
        line.basePly <= prev.moves.length &&
        replayStrict(prev.startFen, prev.moves.slice(0, line.basePly)).fen() === line.baseFen;
      if (baseValid) {
        nextMoves = [...prev.moves.slice(0, line.basePly), ...prefix];
      } else {
        nextStartFen = line.baseFen;
        nextMoves = [...prefix];
      }
      nextPly = nextMoves.length;
      nextActiveLine = null;
    } else if (prev.ply < prev.moves.length) {
      if (!branch) {
        throw new HttpError(
          400,
          'Pass branch: true to play from an earlier history position',
          'BRANCH_REQUIRED',
        );
      }
      nextMoves = prev.moves.slice(0, prev.ply);
      nextPly = nextMoves.length;
    }

    const game = replayStrict(nextStartFen, nextMoves);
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

    const events: DistributiveOmit<SessionEvent, 'seq' | 'at'>[] = [];
    for (const move of played) {
      nextMoves.push(move.san);
      const movePly = nextMoves.length;
      events.push({
        actor,
        type: 'move',
        san: move.san,
        from: move.from,
        to: move.to,
        fen: move.after,
        moves: [...nextMoves],
        ply: movePly,
      });
    }

    if (!preserveDisplay) {
      nextPly = nextMoves.length;
    }

    const nextAnchor: SessionAnchor =
      actor === 'agent'
        ? { startFen: nextStartFen, moves: [...nextMoves], ply: nextMoves.length }
        : {
            startFen: prev.anchor.startFen,
            moves: [...prev.anchor.moves],
            ply: prev.anchor.ply,
          };

    const nextData: PersistedSession = {
      ...prev,
      version: prev.version + 1,
      startFen: nextStartFen,
      moves: nextMoves,
      ply: nextPly,
      activeLine: nextActiveLine,
      anchor: nextAnchor,
      updatedAt: new Date().toISOString(),
    };

    this.commit(live, nextData, events);
    return this.snapshot(live, false);
  }

  /** Steps history/line preview, undoes at mainline tip, resets to anchor, or flips orientation. */
  navigate(userId: string, sessionId: string, raw: unknown, actor: SessionActor): SessionState {
    const live = this.requireOwned(userId, sessionId);
    const body = asRecord(raw, 'Navigation payload must be a JSON object');
    this.assertVersion(live, parseExpectedVersion(body.expectedVersion));

    const prev = live.data;
    const action = body.action;

    if (action === 'ply') {
      const nextPly = parsePly(body.ply, prev.moves.length);
      const fen = replayStrict(prev.startFen, prev.moves.slice(0, nextPly)).fen();
      const nextData: PersistedSession = {
        ...prev,
        version: prev.version + 1,
        ply: nextPly,
        activeLine: null,
        updatedAt: new Date().toISOString(),
      };
      this.commit(live, nextData, [
        { actor, type: 'navigate', fen, ply: nextPly, activeLine: null },
      ]);
      return this.snapshot(live, false);
    }

    if (action === 'line') {
      const nextActiveLine =
        body.id === null || body.id === undefined
          ? null
          : parseActiveLine({ id: body.id, step: body.step }, prev.lines);
      const mainFen = replayStrict(prev.startFen, prev.moves.slice(0, prev.ply)).fen();
      const shownFen = resolveShownFen(mainFen, prev.lines, nextActiveLine);
      const nextData: PersistedSession = {
        ...prev,
        version: prev.version + 1,
        activeLine: nextActiveLine,
        updatedAt: new Date().toISOString(),
      };
      this.commit(live, nextData, [
        {
          actor,
          type: 'navigate',
          fen: shownFen,
          ply: prev.ply,
          activeLine: cloneActiveLine(nextActiveLine),
        },
      ]);
      return this.snapshot(live, false);
    }

    if (action === 'undo') {
      if (prev.activeLine !== null) {
        if (prev.activeLine.step === 0) {
          return this.snapshot(live, false);
        }
        const nextActiveLine = { id: prev.activeLine.id, step: prev.activeLine.step - 1 };
        const mainFen = replayStrict(prev.startFen, prev.moves.slice(0, prev.ply)).fen();
        const shownFen = resolveShownFen(mainFen, prev.lines, nextActiveLine);
        const nextData: PersistedSession = {
          ...prev,
          version: prev.version + 1,
          activeLine: nextActiveLine,
          updatedAt: new Date().toISOString(),
        };
        this.commit(live, nextData, [
          {
            actor,
            type: 'navigate',
            fen: shownFen,
            ply: prev.ply,
            activeLine: cloneActiveLine(nextActiveLine),
          },
        ]);
        return this.snapshot(live, false);
      }

      if (prev.ply < prev.moves.length) {
        throw new HttpError(400, 'Undo is only allowed at the end of the main line');
      }
      if (prev.ply === 0) {
        return this.snapshot(live, false);
      }
      const nextMoves = prev.moves.slice(0, prev.ply - 1);
      const nextPly = nextMoves.length;
      const fen = replayStrict(prev.startFen, nextMoves).fen();
      const nextData: PersistedSession = {
        ...prev,
        version: prev.version + 1,
        moves: nextMoves,
        ply: nextPly,
        updatedAt: new Date().toISOString(),
      };
      this.commit(live, nextData, [
        { actor, type: 'undo', fen, moves: [...nextMoves], ply: nextPly },
      ]);
      return this.snapshot(live, false);
    }

    if (action === 'reset') {
      const nextStartFen = prev.anchor.startFen;
      const nextMoves = [...prev.anchor.moves];
      const nextPly = prev.anchor.ply;
      const fen = replayStrict(nextStartFen, nextMoves.slice(0, nextPly)).fen();
      const nextData: PersistedSession = {
        ...prev,
        version: prev.version + 1,
        startFen: nextStartFen,
        moves: nextMoves,
        ply: nextPly,
        activeLine: null,
        updatedAt: new Date().toISOString(),
      };
      this.commit(live, nextData, [
        { actor, type: 'reset', fen, moves: [...nextMoves], ply: nextPly },
      ]);
      return this.snapshot(live, false);
    }

    if (action === 'flip') {
      const nextOrientation: PlayerColor = prev.orientation === 'white' ? 'black' : 'white';
      const mainFen = replayStrict(prev.startFen, prev.moves.slice(0, prev.ply)).fen();
      const shownFen = resolveShownFen(mainFen, prev.lines, prev.activeLine);
      const nextData: PersistedSession = {
        ...prev,
        version: prev.version + 1,
        orientation: nextOrientation,
        updatedAt: new Date().toISOString(),
      };
      this.commit(live, nextData, [
        {
          actor,
          type: 'navigate',
          fen: shownFen,
          ply: prev.ply,
          activeLine: cloneActiveLine(prev.activeLine),
        },
      ]);
      return this.snapshot(live, false);
    }

    throw new HttpError(400, 'Unknown navigation action');
  }

  /**
   * Records a user→agent message with a snapshot of the live board context (FEN, ply, active line,
   * exploratory moves, and user marks), emits a `message` event, and asynchronously dispatches the
   * per-session outbound webhook when registered.
   */
  sendMessage(userId: string, sessionId: string, raw: unknown, actor: SessionActor): SessionState {
    const live = this.requireOwned(userId, sessionId);
    const body = asRecord(raw, 'Message payload must be a JSON object');
    this.assertVersion(live, parseExpectedVersion(body.expectedVersion));

    if (typeof body.text !== 'string') {
      throw new HttpError(400, 'text must be a string');
    }
    const text = body.text.trim();
    if (!text) throw new HttpError(400, 'Message text cannot be empty');
    if (text.length > MAX_MESSAGE_LENGTH) {
      throw new HttpError(400, `Message text must be at most ${MAX_MESSAGE_LENGTH} characters`);
    }

    const proseLineInput =
      body.proseLine === undefined ? undefined : parseProseLineInput(body.proseLine);
    const citations =
      body.citations === undefined ? undefined : parseCitationsInput(body.citations);

    const prev = live.data;
    const mainGame = replayStrict(prev.startFen, prev.moves.slice(0, prev.ply));
    const shownGame = shownGameOf(mainGame, prev.lines, prev.activeLine);
    const shownFen = proseLineInput ? proseLineInput.shownFen : shownGame.fen();

    const positionLabel = buildPositionLabel(prev, proseLineInput);
    const userMarksMatch = prev.annotations.user.fen === shownFen;
    const context: SessionMessageContext = {
      shownFen,
      ply: prev.ply,
      positionLabel,
      activeLine: cloneActiveLine(prev.activeLine),
      ...(proseLineInput
        ? {
            proseLine: {
              label: proseLineInput.label,
              moves: [...proseLineInput.moves],
              step: proseLineInput.step,
              ...(proseLineInput.baseFen ? { baseFen: proseLineInput.baseFen } : {}),
              ...(proseLineInput.basePly !== undefined ? { basePly: proseLineInput.basePly } : {}),
            },
          }
        : {}),
      userMoves: computeUserMoves(prev),
      userArrows: userMarksMatch ? prev.annotations.user.arrows.map(a => ({ ...a })) : [],
      userHighlights: userMarksMatch ? prev.annotations.user.highlights.map(h => ({ ...h })) : [],
    };

    const now = nextTimestampIso(prev.messages, prev.noteEntries);
    const shouldDeliver = actor === 'user' && !!prev.webhook;
    const message: SessionMessage = {
      id: `msg-${randomBytes(6).toString('hex')}`,
      at: now,
      actor,
      text,
      ...(citations?.length ? { citations } : {}),
      context,
      delivery: shouldDeliver ? { status: 'sending', attemptedAt: now } : { status: 'queued' },
    };

    const nextMessages = [...cloneMessages(prev.messages), message];
    if (nextMessages.length > MAX_MESSAGES_RETAINED) {
      nextMessages.splice(0, nextMessages.length - MAX_MESSAGES_RETAINED);
    }

    const nextData: PersistedSession = {
      ...prev,
      version: prev.version + 1,
      messages: nextMessages,
      updatedAt: now,
    };

    this.commit(live, nextData, [{ actor, type: 'message', message: cloneMessage(message) }]);

    if (shouldDeliver && nextData.webhook) {
      void this.dispatchWebhook(userId, sessionId, live, message, nextData.version, live.seq);
    }
    return this.snapshot(live, false);
  }

  /** Grades a move attempt, reveals a hint/solution, resets, switches quizzes, or dismisses the quiz set. */
  quizAction(userId: string, sessionId: string, raw: unknown, actor: SessionActor): SessionState {
    const live = this.requireOwned(userId, sessionId);
    const body = asRecord(raw, 'Quiz action payload must be a JSON object');
    this.assertVersion(live, parseExpectedVersion(body.expectedVersion));

    const prev = live.data;
    const action = body.action;
    if (
      action !== 'attempt' &&
      action !== 'hint' &&
      action !== 'reveal' &&
      action !== 'reset' &&
      action !== 'next' &&
      action !== 'select' &&
      action !== 'dismiss' &&
      action !== 'fromStart'
    ) {
      throw new HttpError(400, 'Unknown quiz action');
    }

    const existingSet = resolveQuizSet(prev);

    if (action === 'dismiss') {
      if (!existingSet) return this.snapshot(live, false);
      const quizId = existingSet.items[existingSet.current]!.id;
      const retainedContextLines = mergeQuizContextLines(prev.quizContextLines, existingSet);
      const nextData: PersistedSession = {
        ...prev,
        version: prev.version + 1,
        quiz: null,
        quizSet: null,
        ...(retainedContextLines.length > 0 ? { quizContextLines: retainedContextLines } : {}),
        updatedAt: new Date().toISOString(),
      };
      this.commit(live, nextData, [
        { actor, type: 'quiz', quizId, action: 'dismiss', status: 'dismissed' },
      ]);
      return this.snapshot(live, false);
    }

    if (!existingSet) {
      throw new HttpError(409, 'No active quiz in this session', 'NO_ACTIVE_QUIZ');
    }

    const now = new Date().toISOString();

    if (action === 'fromStart') {
      if (typeof body.enabled !== 'boolean') {
        throw new HttpError(400, 'enabled must be a boolean');
      }
      const enabled = body.enabled;
      if (!!existingSet.fromStart === enabled) return this.snapshot(live, false);
      const mainline = { startFen: prev.startFen, moves: prev.moves };
      let changed = 0;
      existingSet.items = existingSet.items.map(item => {
        const next = enabled ? quizFromStart(item, mainline) : quizFromBase(item);
        if (next !== item) changed++;
        return next;
      });
      const current = existingSet.items[existingSet.current]!;
      if (enabled && changed === 0) {
        throw new HttpError(
          409,
          'No quiz in this set has a lead-in line from move 1',
          'QUIZ_NO_LEAD',
        );
      }
      if (enabled) existingSet.fromStart = true;
      else delete existingSet.fromStart;
      const nextData: PersistedSession = {
        ...prev,
        version: prev.version + 1,
        quiz: cloneQuiz(current),
        quizSet: existingSet,
        updatedAt: now,
      };
      this.commit(live, nextData, [
        {
          actor,
          type: 'quiz',
          quizId: current.id,
          action: 'fromStart',
          status: current.status,
        },
      ]);
      return this.snapshot(live, false);
    }

    if (action === 'next' || action === 'select') {
      let targetIdx: number;
      if (action === 'select') {
        if (
          typeof body.index !== 'number' ||
          !Number.isInteger(body.index) ||
          body.index < 0 ||
          body.index >= existingSet.items.length
        ) {
          throw new HttpError(
            400,
            `quiz index must be an integer between 0 and ${existingSet.items.length - 1}`,
          );
        }
        targetIdx = body.index;
      } else {
        // Prefer the next unsolved quiz after current, wrapping around if needed.
        const total = existingSet.items.length;
        let found: number | null = null;
        for (let offset = 1; offset < total; offset++) {
          const candidate = (existingSet.current + offset) % total;
          if (existingSet.items[candidate]!.status === 'active') {
            found = candidate;
            break;
          }
        }
        targetIdx = found ?? Math.min(existingSet.current + 1, total - 1);
      }
      if (targetIdx === existingSet.current) return this.snapshot(live, false);
      existingSet.current = targetIdx;
      const selectedQuiz = existingSet.items[targetIdx]!;
      const nextData: PersistedSession = {
        ...prev,
        version: prev.version + 1,
        quiz: cloneQuiz(selectedQuiz),
        quizSet: existingSet,
        updatedAt: now,
      };
      this.commit(live, nextData, [
        {
          actor,
          type: 'quiz',
          quizId: selectedQuiz.id,
          action,
          status: selectedQuiz.status,
          index: targetIdx,
        },
      ]);
      return this.snapshot(live, false);
    }

    const nextQuiz = cloneQuiz(existingSet.items[existingSet.current]!)!;
    const commitQuizUpdate = (event: DistributiveOmit<SessionEvent, 'seq' | 'at'>) => {
      existingSet.items[existingSet.current] = nextQuiz;
      const nextData: PersistedSession = {
        ...prev,
        version: prev.version + 1,
        quiz: cloneQuiz(nextQuiz),
        quizSet: existingSet,
        updatedAt: now,
      };
      this.commit(live, nextData, [event]);
      return this.snapshot(live, false);
    };

    if (action === 'hint') {
      if (nextQuiz.status !== 'active') return this.snapshot(live, false);
      const hasPerStepHints = nextQuiz.steps.some(step => (step.hints?.length ?? 0) > 0);
      if (hasPerStepHints) {
        const currentStep = nextQuiz.steps[nextQuiz.step];
        const stepHints = currentStep?.hints ?? [];
        const revealed = currentStep?.hintsRevealed ?? 0;
        if (currentStep && revealed < stepHints.length) {
          currentStep.hintsRevealed = revealed + 1;
          nextQuiz.hintsRevealed += 1;
        }
      } else if (nextQuiz.hintsRevealed < nextQuiz.hints.length) {
        nextQuiz.hintsRevealed += 1;
      }
      return commitQuizUpdate({
        actor,
        type: 'quiz',
        quizId: nextQuiz.id,
        action: 'hint',
        status: nextQuiz.status,
      });
    }

    if (action === 'reveal') {
      nextQuiz.status = 'revealed';
      nextQuiz.playedMoves = [...nextQuiz.solutionMoves];
      nextQuiz.step = nextQuiz.steps.length;
      return commitQuizUpdate({
        actor,
        type: 'quiz',
        quizId: nextQuiz.id,
        action: 'reveal',
        status: 'revealed',
      });
    }

    if (action === 'reset') {
      resetQuizProgress(nextQuiz);
      return commitQuizUpdate({
        actor,
        type: 'quiz',
        quizId: nextQuiz.id,
        action: 'reset',
        status: 'active',
      });
    }

    // action === 'attempt'
    if (nextQuiz.status !== 'active' || nextQuiz.step >= nextQuiz.steps.length) {
      throw new HttpError(409, 'Quiz is no longer accepting move attempts', 'QUIZ_NOT_ACTIVE');
    }

    const currentStep = nextQuiz.steps[nextQuiz.step]!;
    const game = new Chess(currentStep.fen);
    let played: Move;
    if (body.san !== undefined) {
      if (typeof body.san !== 'string') throw new HttpError(400, 'san must be a string');
      played = applyMoveToken(game, body.san);
    } else if (body.from !== undefined || body.to !== undefined) {
      const from = parseSquare(body.from, 'from');
      const to = parseSquare(body.to, 'to');
      const promotion = parsePromotion(body.promotion);
      try {
        played = game.move({ from, to, promotion });
      } catch {
        throw new HttpError(400, `Illegal move: ${from}${to}${promotion ?? ''}`);
      }
    } else {
      throw new HttpError(400, 'Provide san or from/to');
    }

    const matched = currentStep.answers.find(option => option.san === played.san);
    const verdict: SessionQuizVerdict | 'unexpected' = matched?.verdict ?? 'unexpected';

    nextQuiz.attempts.push({
      step: nextQuiz.step,
      san: played.san,
      verdict,
      ...(matched?.feedback ? { feedback: matched.feedback } : {}),
      at: now,
    });
    if (nextQuiz.attempts.length > 40) {
      nextQuiz.attempts.splice(0, nextQuiz.attempts.length - 40);
    }

    const hasCorrectAnswer = currentStep.answers.some(a => a.verdict === 'correct');
    const advancesStep = verdict === 'correct' || (verdict === 'good' && !hasCorrectAnswer);

    if (advancesStep) {
      nextQuiz.playedMoves.push(played.san);
      if (matched?.reply) {
        try {
          const replyMove = applyMoveToken(game, matched.reply);
          nextQuiz.playedMoves.push(replyMove.san);
        } catch {
          // Ignore malformed reply; step still completes safely.
        }
      }
      nextQuiz.step += 1;
      if (nextQuiz.step >= nextQuiz.steps.length) {
        nextQuiz.status = 'solved';
      }
    }

    return commitQuizUpdate({
      actor,
      type: 'quiz',
      quizId: nextQuiz.id,
      action: 'attempt',
      san: played.san,
      verdict,
      status: nextQuiz.status,
    });
  }

  /** Re-attempts webhook delivery for a previously recorded session message. */
  retryMessageDelivery(userId: string, sessionId: string, messageId: string): SessionState {
    const live = this.requireOwned(userId, sessionId);
    const prev = live.data;
    if (!prev.webhook) {
      throw new HttpError(400, 'No webhook is registered for this session', 'NO_WEBHOOK');
    }
    const existing = cloneMessages(prev.messages);
    const index = existing.findIndex(m => m.id === messageId);
    if (index < 0) throw new HttpError(404, 'Message not found');

    const now = new Date().toISOString();
    const updatedMessage: SessionMessage = {
      ...existing[index]!,
      delivery: { status: 'sending', attemptedAt: now },
    };
    existing[index] = updatedMessage;

    const nextData: PersistedSession = {
      ...prev,
      version: prev.version + 1,
      messages: existing,
      updatedAt: now,
    };

    this.commit(live, nextData, []);
    void this.dispatchWebhook(userId, sessionId, live, updatedMessage, nextData.version, live.seq);
    return this.snapshot(live, false);
  }

  /** Registers or replaces the per-session outbound webhook used to wake an external agent. */
  setWebhook(userId: string, sessionId: string, raw: unknown): SessionState {
    const live = this.requireOwned(userId, sessionId);
    const body = asRecord(raw, 'Webhook payload must be a JSON object');
    if (body.expectedVersion !== undefined) {
      this.assertVersion(live, parseExpectedVersion(body.expectedVersion));
    }
    if (typeof body.url !== 'string') {
      throw new HttpError(400, 'url must be a string');
    }
    const parsedUrl = validateWebhookUrl(body.url, this.allowLoopbackWebhooks);

    let secret: string | undefined;
    if (body.secret !== undefined && body.secret !== null && body.secret !== '') {
      if (typeof body.secret !== 'string') throw new HttpError(400, 'secret must be a string');
      if (body.secret.length > 256) throw new HttpError(400, 'secret must be at most 256 chars');
      secret = body.secret;
    }

    let label = parsedUrl.hostname;
    if (body.label !== undefined && body.label !== null) {
      if (typeof body.label !== 'string') throw new HttpError(400, 'label must be a string');
      const trimmed = body.label.trim().slice(0, 40);
      if (trimmed) label = trimmed;
    }

    const now = new Date().toISOString();
    const prev = live.data;
    const webhook: PersistedWebhook = {
      url: parsedUrl.toString(),
      ...(secret ? { secret } : {}),
      label,
      registeredAt: now,
    };

    const nextData: PersistedSession = {
      ...prev,
      version: prev.version + 1,
      webhook,
      updatedAt: now,
    };

    this.commit(live, nextData, []);
    return this.snapshot(live, false);
  }

  /** Disconnects the per-session outbound webhook. */
  deleteWebhook(userId: string, sessionId: string, expectedVersion?: number): SessionState {
    const live = this.requireOwned(userId, sessionId);
    if (expectedVersion !== undefined) {
      this.assertVersion(live, expectedVersion);
    }
    const prev = live.data;
    if (!prev.webhook) return this.snapshot(live, false);

    const nextData: PersistedSession = {
      ...prev,
      version: prev.version + 1,
      webhook: undefined,
      updatedAt: new Date().toISOString(),
    };
    this.commit(live, nextData, []);
    return this.snapshot(live, false);
  }

  private async dispatchWebhook(
    userId: string,
    sessionId: string,
    live: LiveSession,
    message: SessionMessage,
    version: number,
    seq: number,
  ): Promise<void> {
    const webhook = live.data.webhook;
    if (!webhook) return;
    const targetUrl = webhook.url;
    const deliveryId = generateDeliveryId();
    const sentAt = new Date().toISOString();

    const payload: WebhookMessagePayload = {
      event: 'user.message',
      deliveryId,
      sessionId,
      version,
      seq,
      sentAt,
      message: {
        id: message.id,
        at: message.at,
        actor: message.actor,
        text: message.text,
        ...(message.citations?.length ? { citations: message.citations } : {}),
        shownFen: message.context.shownFen,
        ply: message.context.ply,
        positionLabel: message.context.positionLabel,
        activeLine: message.context.activeLine,
        ...(message.context.proseLine ? { proseLine: message.context.proseLine } : {}),
        userMoves: message.context.userMoves,
        userArrows: message.context.userArrows,
        userHighlights: message.context.userHighlights,
      },
    };

    let result: WebhookDeliveryResult;
    try {
      result = await this.webhookDeliverFn({ url: webhook.url, secret: webhook.secret }, payload);
    } catch (error) {
      result = {
        ok: false,
        error: error instanceof Error ? error.message.slice(0, 160) : 'Webhook delivery failed',
      };
    }

    // Session may have been deleted while webhook was in flight.
    if (this.users.get(userId)?.get(sessionId) !== live) return;

    const now = new Date().toISOString();
    const prev = live.data;
    const nextMessages = cloneMessages(prev.messages);
    const idx = nextMessages.findIndex(m => m.id === message.id);
    if (idx >= 0) {
      nextMessages[idx] = {
        ...nextMessages[idx]!,
        delivery: result.ok
          ? {
              status: 'delivered',
              attemptedAt: sentAt,
              deliveredAt: now,
              ...(result.httpStatus !== undefined ? { httpStatus: result.httpStatus } : {}),
            }
          : {
              status: 'failed',
              attemptedAt: sentAt,
              ...(result.httpStatus !== undefined ? { httpStatus: result.httpStatus } : {}),
              error: result.error || 'Webhook delivery failed',
            },
      };
    }

    const nextWebhook: PersistedWebhook | undefined =
      prev.webhook && prev.webhook.url === targetUrl
        ? {
            ...prev.webhook,
            lastStatus: result.ok ? 'delivered' : 'failed',
            ...(result.httpStatus !== undefined ? { lastHttpStatus: result.httpStatus } : {}),
            ...(result.ok ? { lastDeliveredAt: now, lastError: undefined } : {}),
            ...(!result.ok ? { lastError: result.error || 'Webhook delivery failed' } : {}),
          }
        : prev.webhook;

    const nextData: PersistedSession = {
      ...prev,
      version: prev.version + 1,
      messages: nextMessages,
      webhook: nextWebhook,
      updatedAt: now,
    };

    try {
      this.commit(live, nextData, []);
    } catch {
      // Never crash the server on a background delivery status persistence error.
    }
  }

  /**
   * Unified event reader & bounded long-poll with restart-safe `<gen>:<seq>` cursors.
   */
  async readOrWaitEvents(
    userId: string,
    sessionId: string,
    options: {
      since: string | null;
      waitMs: number;
      actor: SessionActor | 'any';
      types: ReadonlySet<SessionEventType> | null;
      signal?: AbortSignal;
    },
  ): Promise<SessionEventsResponse> {
    const live = this.requireOwned(userId, sessionId);
    const { actor, types, signal } = options;

    if (options.since !== null && options.since !== '') {
      const parsed = parseCursor(options.since);
      if (!parsed) throw new HttpError(400, 'Invalid since cursor (expected "<gen>:<seq>")');
      if (
        parsed.gen !== this.serverGen ||
        parsed.seq < live.oldestRetainedSeq - 1 ||
        parsed.seq > live.seq
      ) {
        const cur = this.cursorOf(live);
        return {
          timedOut: false,
          cursorReset: true,
          cursor: cur,
          nextCursor: cur,
          events: [],
          state: this.snapshot(live, false),
        };
      }
      return this.waitFromSeq(userId, live, parsed.seq, options.waitMs, actor, types, signal);
    }

    const sinceSeq = options.waitMs > 0 ? live.seq : 0;
    return this.waitFromSeq(userId, live, sinceSeq, options.waitMs, actor, types, signal);
  }

  /** Subscribes a live browser SSE connection, enforcing per-user concurrency cap. */
  subscribe(userId: string, sessionId: string, listener: Listener): () => void {
    const live = this.requireOwned(userId, sessionId);
    const active = this.streamCounts.get(userId) ?? 0;
    if (active >= MAX_STREAMS_PER_USER) {
      throw new HttpError(
        429,
        'Too many open live streams for this account',
        'STREAM_LIMIT_REACHED',
      );
    }
    this.streamCounts.set(userId, active + 1);
    live.listeners.add(listener);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      live.listeners.delete(listener);
      const count = (this.streamCounts.get(userId) ?? 1) - 1;
      if (count <= 0) this.streamCounts.delete(userId);
      else this.streamCounts.set(userId, count);
    };
  }

  dispose() {
    for (const sessions of this.users.values()) {
      for (const live of sessions.values()) {
        if (live.agentStatusTimer) {
          clearTimeout(live.agentStatusTimer);
          live.agentStatusTimer = null;
        }
        for (const waiter of [...live.waiters]) waiter.resolve(true);
        live.waiters.clear();
        for (const listener of [...live.listeners]) listener.close();
        live.listeners.clear();
      }
    }
    this.streamCounts.clear();
    this.waitCounts.clear();
  }

  private async waitFromSeq(
    userId: string,
    live: LiveSession,
    sinceSeq: number,
    waitMs: number,
    actor: SessionActor | 'any',
    types: ReadonlySet<SessionEventType> | null,
    signal?: AbortSignal,
  ): Promise<SessionEventsResponse> {
    const existing = filterEvents(live.events, sinceSeq, actor, types);
    const clampedWait = Math.max(0, Math.min(MAX_WAIT_MS, Math.round(waitMs)));
    if (existing.length > 0 || clampedWait === 0 || signal?.aborted) {
      const cur = this.cursorOf(live);
      return {
        timedOut: existing.length === 0 && clampedWait > 0,
        cursorReset: false,
        cursor: cur,
        nextCursor: cur,
        events: existing,
        state: this.snapshot(live, false),
      };
    }

    const activeWaits = this.waitCounts.get(userId) ?? 0;
    if (activeWaits >= MAX_WAITS_PER_USER) {
      throw new HttpError(
        429,
        'Too many concurrent event waits for this account',
        'WAIT_LIMIT_REACHED',
      );
    }
    this.waitCounts.set(userId, activeWaits + 1);

    try {
      const timedOut = await new Promise<boolean>(resolve => {
        let settled = false;
        const done = (flag: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          live.waiters.delete(waiter);
          resolve(flag);
        };
        const waiter: Waiter = { sinceSeq, actor, types, resolve: done };
        const onAbort = () => done(true);
        const timer = setTimeout(() => done(true), clampedWait);
        signal?.addEventListener('abort', onAbort, { once: true });
        live.waiters.add(waiter);
      });

      const cur = this.cursorOf(live);
      return {
        timedOut,
        cursorReset: false,
        cursor: cur,
        nextCursor: cur,
        events: filterEvents(live.events, sinceSeq, actor, types),
        state: this.snapshot(live, false),
      };
    } finally {
      const count = (this.waitCounts.get(userId) ?? 1) - 1;
      if (count <= 0) this.waitCounts.delete(userId);
      else this.waitCounts.set(userId, count);
    }
  }

  private commit(
    live: LiveSession,
    nextData: PersistedSession,
    newEvents: DistributiveOmit<SessionEvent, 'seq' | 'at'>[],
    nextAgentStatus?: AgentStatus | null,
  ) {
    // Persist BEFORE mutating memory or counters so a disk failure leaves state untouched.
    this.writeSession(nextData);

    live.data = nextData;
    if (nextAgentStatus !== undefined) {
      this.applyAgentStatus(live, nextAgentStatus);
    }
    const now = new Date().toISOString();
    for (const event of newEvents) {
      const full = { ...event, seq: ++live.seq, at: now } as SessionEvent;
      live.events.push(full);
    }
    if (live.events.length > this.maxEventsRetained) {
      live.events.splice(0, live.events.length - this.maxEventsRetained);
      live.oldestRetainedSeq = live.events[0]!.seq;
    }

    this.broadcastSnapshot(live);
    for (const waiter of [...live.waiters]) {
      if (filterEvents(live.events, waiter.sinceSeq, waiter.actor, waiter.types).length > 0) {
        waiter.resolve(false);
      }
    }
  }

  private applyAgentStatus(live: LiveSession, status: AgentStatus | null) {
    if (live.agentStatusTimer) {
      clearTimeout(live.agentStatusTimer);
      live.agentStatusTimer = null;
    }
    live.agentStatus = status && status.state === 'working' ? status : null;
    if (live.agentStatus) {
      const timer = setTimeout(() => {
        live.agentStatus = null;
        live.agentStatusTimer = null;
        this.broadcastSnapshot(live);
      }, this.agentStatusTtlMs);
      timer.unref?.();
      live.agentStatusTimer = timer;
    }
  }

  private broadcastSnapshot(live: LiveSession) {
    const snap = this.snapshot(live, false);
    for (const listener of [...live.listeners]) {
      try {
        listener.send(snap);
      } catch {
        // Broken socket will clean up via res.on('close').
      }
    }
  }

  private cursorOf(live: LiveSession): string {
    return `${this.serverGen}:${live.seq}`;
  }

  private summarize(live: LiveSession): SessionSummary {
    const { data } = live;
    const fen = replayStrict(data.startFen, data.moves.slice(0, data.ply)).fen();
    return {
      id: data.id,
      title: data.title,
      fen,
      moveCount: data.moves.length,
      updatedAt: data.updatedAt,
      clients: live.listeners.size,
    };
  }

  private snapshot(live: LiveSession, includeEvents: boolean): SessionState {
    const { data } = live;
    const mainGame = replayStrict(data.startFen, data.moves.slice(0, data.ply));
    const fen = mainGame.fen();
    const shownGame = shownGameOf(mainGame, data.lines, data.activeLine);
    const shownFen = shownGame.fen();
    const quizSet = resolveQuizSet(data);
    return {
      id: data.id,
      version: data.version,
      seq: live.seq,
      cursor: this.cursorOf(live),
      startFen: data.startFen,
      moves: [...data.moves],
      ply: data.ply,
      fen,
      shownFen,
      turn: shownGame.turn() === 'w' ? 'white' : 'black',
      orientation: data.orientation,
      userSide: data.orientation,
      players: clonePlayers(data.players),
      interactive: data.interactive,
      title: data.title,
      notes: data.notes,
      notesStage: data.notesStage ?? 'final',
      notesPly: data.notesPly ?? null,
      notesFen: data.notesFen ?? null,
      noteEntries: cloneNoteEntries(data.noteEntries),
      quiz: quizSet ? cloneQuiz(quizSet.items[quizSet.current]!) : null,
      quizSet,
      ...(data.quizContextLines?.length
        ? { quizContextLines: cloneContextLines(data.quizContextLines) }
        : {}),
      ...(data.contextLines?.length ? { contextLines: cloneContextLines(data.contextLines) } : {}),
      agentStatus: live.agentStatus ? { ...live.agentStatus } : null,
      messages: cloneMessages(data.messages),
      webhook: summarizeWebhook(data.webhook),
      annotations: cloneAnnotations(data.annotations),
      lines: cloneLines(data.lines),
      activeLine: cloneActiveLine(data.activeLine),
      anchor: {
        startFen: data.anchor.startFen,
        moves: [...data.anchor.moves],
        ply: data.anchor.ply,
      },
      userMoves: computeUserMoves(data),
      clients: live.listeners.size,
      updatedAt: data.updatedAt,
      ...(includeEvents ? { events: [...live.events] } : {}),
    };
  }

  private assertVersion(live: LiveSession, expectedVersion: number) {
    if (live.data.version !== expectedVersion) {
      throw new HttpError(
        409,
        `Version conflict: expected ${expectedVersion}, current is ${live.data.version}`,
        'VERSION_CONFLICT',
        { state: this.snapshot(live, false) },
      );
    }
  }

  private requireOwned(userId: string, sessionId: string): LiveSession {
    if (!VALID_SESSION_ID.test(sessionId)) throw new HttpError(404, 'Session not found');
    const live = this.loadUser(userId).get(sessionId);
    if (!live || live.data.ownerId !== userId) {
      throw new HttpError(404, 'Session not found');
    }
    return live;
  }

  private loadUser(userId: string): Map<string, LiveSession> {
    if (!VALID_USER_ID.test(userId)) throw new HttpError(400, 'Invalid user identity');
    let map = this.users.get(userId);
    if (map) return map;

    map = new Map();
    const dir = this.dirOf(userId);
    if (dir && existsSync(dir)) {
      for (const name of readdirSync(dir)) {
        if (!name.endsWith('.json')) continue;
        const id = name.slice(0, -5);
        if (!VALID_SESSION_ID.test(id)) continue;
        try {
          const parsed = JSON.parse(readFileSync(join(dir, name), 'utf8')) as PersistedSession;
          if (parsed && parsed.id === id && parsed.ownerId === userId) {
            // Validate replayability up front so one corrupt file never breaks GET /api/sessions.
            replayStrict(parsed.startFen, parsed.moves.slice(0, parsed.ply));
            map.set(id, {
              data: parsed,
              seq: 0,
              oldestRetainedSeq: 1,
              events: [],
              listeners: new Set(),
              waiters: new Set(),
              agentStatus: null,
              agentStatusTimer: null,
            });
          }
        } catch {
          // Ignore corrupt/partial files on startup.
        }
      }
    }
    this.users.set(userId, map);
    return map;
  }

  private dirOf(userId: string): string | undefined {
    return this.usersDir ? join(this.usersDir, userId, 'sessions') : undefined;
  }

  private fileOf(userId: string, sessionId: string): string | undefined {
    const dir = this.dirOf(userId);
    return dir ? join(dir, `${sessionId}.json`) : undefined;
  }

  private writeSession(data: PersistedSession) {
    const file = this.fileOf(data.ownerId, data.id);
    if (!file) return;
    this.persistFn(file, JSON.stringify(data, null, 2));
  }
}

export function parseEventTypes(raw: string | null): ReadonlySet<SessionEventType> | null {
  if (!raw || !raw.trim()) return null;
  const set = new Set<SessionEventType>();
  for (const part of raw.split(',')) {
    const token = part.trim() as SessionEventType;
    if (!token) continue;
    if (!VALID_EVENT_TYPES.has(token)) {
      throw new HttpError(400, `Unknown event type: ${token}`);
    }
    set.add(token);
  }
  return set.size > 0 ? set : null;
}

export function parseWaitParam(raw: string | null): number {
  if (raw === null) return 0;
  if (raw === '') return DEFAULT_WAIT_MS;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new HttpError(400, 'wait must be a non-negative number of milliseconds');
  }
  return Math.min(MAX_WAIT_MS, Math.round(value));
}

export function parseActorFilter(raw: string | null): SessionActor | 'any' {
  if (!raw) return 'any';
  if (raw === 'user' || raw === 'agent' || raw === 'any') return raw;
  throw new HttpError(400, 'actor must be "user", "agent", or "any"');
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function atomicWrite(file: string, content: string) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  renameSync(tmp, file);
}

function generateSessionId(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(8);
  let out = '';
  for (const byte of bytes) out += alphabet[byte % alphabet.length];
  return out;
}

function parseCursor(raw: string): { gen: string; seq: number } | null {
  const idx = raw.indexOf(':');
  if (idx <= 0) return null;
  const gen = raw.slice(0, idx);
  const seq = Number(raw.slice(idx + 1));
  if (!/^[a-f0-9]{4,32}$/.test(gen) || !Number.isInteger(seq) || seq < 0) return null;
  return { gen, seq };
}

function filterEvents(
  events: readonly SessionEvent[],
  sinceSeq: number,
  actor: SessionActor | 'any',
  types: ReadonlySet<SessionEventType> | null,
): SessionEvent[] {
  return events.filter(
    event =>
      event.seq > sinceSeq &&
      (actor === 'any' || event.actor === actor) &&
      (!types || types.has(event.type)),
  );
}

function emptyAnnotations(fen: string): SessionAnnotations {
  return {
    agent: { fen, arrows: [], highlights: [] },
    user: { fen, arrows: [], highlights: [] },
  };
}

function cloneActorAnnotations(bucket: ActorAnnotations): ActorAnnotations {
  return {
    fen: bucket.fen,
    arrows: bucket.arrows.map(a => ({ ...a })),
    highlights: bucket.highlights.map(h => ({ ...h })),
  };
}

function cloneAnnotations(annotations: SessionAnnotations): SessionAnnotations {
  return {
    agent: cloneActorAnnotations(annotations.agent),
    user: cloneActorAnnotations(annotations.user),
  };
}

function cloneLines(lines: readonly SessionLine[]): SessionLine[] {
  return lines.map(line => ({ ...line, moves: [...line.moves] }));
}

function cloneActiveLine(active: SessionActiveLine | null): SessionActiveLine | null {
  return active ? { ...active } : null;
}

function cloneMessage(message: SessionMessage): SessionMessage {
  return {
    ...message,
    ...(message.citations ? { citations: [...message.citations] } : {}),
    context: {
      ...message.context,
      activeLine: cloneActiveLine(message.context.activeLine),
      ...(message.context.proseLine
        ? {
            proseLine: {
              ...message.context.proseLine,
              moves: [...message.context.proseLine.moves],
            },
          }
        : {}),
      userMoves: [...message.context.userMoves],
      userArrows: message.context.userArrows.map(a => ({ ...a })),
      userHighlights: message.context.userHighlights.map(h => ({ ...h })),
    },
    delivery: { ...message.delivery },
  };
}

function cloneMessages(messages?: readonly SessionMessage[]): SessionMessage[] {
  return messages ? messages.map(cloneMessage) : [];
}

function clonePositionRef(pos: SessionPositionRef): SessionPositionRef {
  return {
    ...pos,
    activeLine: cloneActiveLine(pos.activeLine),
    ...(pos.proseLine
      ? {
          proseLine: {
            ...pos.proseLine,
            moves: [...pos.proseLine.moves],
          },
        }
      : {}),
  };
}

function cloneNoteEntry(entry: SessionNoteEntry): SessionNoteEntry {
  return {
    ...entry,
    position: clonePositionRef(entry.position),
  };
}

function cloneNoteEntries(entries?: readonly SessionNoteEntry[]): SessionNoteEntry[] {
  return entries ? entries.map(cloneNoteEntry) : [];
}

function cloneContextLines(lines?: readonly SessionContextLine[]): SessionContextLine[] {
  return lines ? lines.map(line => ({ ...line, moves: [...line.moves] })) : [];
}

function mergeQuizContextLines(
  existing: readonly SessionContextLine[] | undefined,
  quizSet: SessionQuizSet | null,
): SessionContextLine[] {
  const out: SessionContextLine[] = [];
  const seen = new Set<string>();
  const add = (line: SessionContextLine) => {
    if (line.moves.length === 0) return;
    const key = `${line.baseFen}|${line.moves.join(' ')}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ ...line, moves: [...line.moves] });
  };
  if (quizSet) {
    for (const item of quizSet.items) {
      const baseFen = item.leadStartFen ?? item.baseFen;
      const moves = [...(item.leadMoves ?? []), ...item.solutionMoves];
      add({ id: `quizctx-${item.id}`, baseFen, basePly: 0, moves });
    }
  }
  if (existing) {
    for (const line of existing) add(line);
  }
  return out.slice(0, 30);
}

function cloneQuiz(quiz: SessionQuiz | null | undefined): SessionQuiz | null {
  if (!quiz) return null;
  const hasExplicitStepHints = quiz.steps.some(step => (step.hints?.length ?? 0) > 0);
  // Legacy auto-mapping assumes steps start at the quiz base; lead steps would shift it.
  const autoMapTopLevelHints =
    !quiz.fromStart &&
    !hasExplicitStepHints &&
    quiz.hints.length > 0 &&
    (quiz.steps.length === 1 || quiz.hints.length <= quiz.steps.length);

  return {
    ...quiz,
    ...(quiz.leadMoves ? { leadMoves: [...quiz.leadMoves] } : {}),
    ...(quiz.fromStart
      ? {
          fromStart: {
            ...quiz.fromStart,
            ...(quiz.fromStart.leadMoves ? { leadMoves: [...quiz.fromStart.leadMoves] } : {}),
          },
        }
      : {}),
    hints: [...quiz.hints],
    steps: quiz.steps.map((step, idx) => {
      let stepHints = step.hints ? [...step.hints] : undefined;
      let stepHintsRevealed = step.hintsRevealed;
      if (autoMapTopLevelHints) {
        if (quiz.steps.length === 1) {
          stepHints = [...quiz.hints];
          stepHintsRevealed = Math.min(stepHints.length, quiz.hintsRevealed);
        } else if (idx < quiz.hints.length) {
          stepHints = [quiz.hints[idx]!];
          stepHintsRevealed = 0;
        }
      }
      return {
        fen: step.fen,
        answers: step.answers.map(answer => ({ ...answer })),
        ...(stepHints?.length ? { hints: stepHints, hintsRevealed: stepHintsRevealed ?? 0 } : {}),
      };
    }),
    playedMoves: [...quiz.playedMoves],
    solutionMoves: [...quiz.solutionMoves],
    attempts: quiz.attempts.map(attempt => ({ ...attempt })),
  };
}

function resolveQuizSet(data: Pick<PersistedSession, 'quiz' | 'quizSet'>): SessionQuizSet | null {
  if (data.quizSet && Array.isArray(data.quizSet.items) && data.quizSet.items.length > 0) {
    const items = data.quizSet.items
      .map(item => cloneQuiz(item))
      .filter((item): item is SessionQuiz => item !== null);
    if (items.length === 0) return null;
    const current = Math.max(0, Math.min(items.length - 1, data.quizSet.current ?? 0));
    return {
      id: data.quizSet.id,
      ...(data.quizSet.title ? { title: data.quizSet.title } : {}),
      current,
      items,
      ...(data.quizSet.fromStart ? { fromStart: true } : {}),
    };
  }
  const single = cloneQuiz(data.quiz ?? null);
  if (!single) return null;
  return {
    id: single.id,
    current: 0,
    items: [single],
  };
}

function resetQuizProgress(quiz: SessionQuiz): void {
  quiz.step = 0;
  quiz.playedMoves = [];
  quiz.attempts = [];
  quiz.hintsRevealed = 0;
  for (const step of quiz.steps) {
    if (step.hints?.length) step.hintsRevealed = 0;
  }
  quiz.status = 'active';
}

/**
 * The line from a start position to the quiz base: the quiz's own lead-in, else the session
 * mainline prefix that reaches `baseFen` (mirrors the board's lead lookup in the client).
 */
function quizLeadLine(
  quiz: SessionQuiz,
  mainline: { startFen: string; moves: readonly string[] },
): { startFen: string; moves: string[] } | null {
  if (quiz.leadMoves?.length) {
    return { startFen: quiz.leadStartFen ?? STANDARD_START_FEN, moves: [...quiz.leadMoves] };
  }
  try {
    const probe = new Chess(mainline.startFen);
    for (let i = 0; i < mainline.moves.length; i++) {
      probe.move(mainline.moves[i]!);
      if (probe.fen() === quiz.baseFen) {
        return { startFen: mainline.startFen, moves: mainline.moves.slice(0, i + 1) };
      }
    }
  } catch {
    // Malformed mainline; treat as no lead.
  }
  return null;
}

/**
 * "From move 1": prepends the lead-in line as graded steps so the user plays their side's moves
 * from the first one (opponent moves auto-reply). Active quizzes restart; finished ones keep
 * their result. Returns the quiz unchanged when it has no lead with at least one user move.
 */
function quizFromStart(
  quiz: SessionQuiz,
  mainline: { startFen: string; moves: readonly string[] },
): SessionQuiz {
  if (quiz.fromStart) return quiz;
  const lead = quizLeadLine(quiz, mainline);
  if (!lead) return quiz;
  const sideToMove = quiz.side === 'white' ? 'w' : 'b';
  const fens: string[] = [];
  try {
    const game = new Chess(lead.startFen);
    for (const san of lead.moves) {
      fens.push(game.fen());
      game.move(san);
    }
    if (game.fen() !== quiz.baseFen) return quiz;
  } catch {
    return quiz;
  }
  // The opponent may move first (e.g. Black quizzes from the initial position): that move stays
  // as the new lead-in so the board still shows it.
  const first = fens.findIndex(fen => fen.split(' ')[1] === sideToMove);
  if (first < 0 || first >= lead.moves.length) return quiz;
  const playedLead = lead.moves.slice(first);
  const leadSteps: SessionQuizStep[] = [];
  for (let i = first; i < lead.moves.length; i += 2) {
    const reply = lead.moves[i + 1];
    leadSteps.push({
      fen: fens[i]!,
      answers: [{ san: lead.moves[i]!, verdict: 'correct', ...(reply ? { reply } : {}) }],
    });
  }
  const newBaseFen = fens[first]!;
  const next = cloneQuiz(quiz)!;
  next.fromStart = {
    leadSteps: leadSteps.length,
    leadPlies: playedLead.length,
    baseFen: quiz.baseFen,
    baseLabel: quiz.baseLabel,
    ...(quiz.leadStartFen !== undefined ? { leadStartFen: quiz.leadStartFen } : {}),
    ...(quiz.leadMoves ? { leadMoves: [...quiz.leadMoves] } : {}),
  };
  next.baseFen = newBaseFen;
  next.baseLabel =
    first === 0
      ? lead.startFen === STANDARD_START_FEN
        ? 'Start'
        : 'Start position'
      : `After ${formatPlyMoveLabel(lead.startFen, 0, lead.moves[0]!)}`;
  if (first > 0) {
    next.leadStartFen = lead.startFen;
    next.leadMoves = lead.moves.slice(0, first);
  } else {
    delete next.leadStartFen;
    delete next.leadMoves;
  }
  next.steps = [...leadSteps, ...next.steps];
  next.solutionMoves = [...playedLead, ...next.solutionMoves];
  if (next.status === 'active') {
    resetQuizProgress(next);
  } else {
    next.playedMoves = [...playedLead, ...next.playedMoves];
    next.step += leadSteps.length;
    next.attempts = next.attempts.map(a => ({ ...a, step: a.step + leadSteps.length }));
  }
  return next;
}

/** Undoes `quizFromStart`, restoring the original base position and steps. */
function quizFromBase(quiz: SessionQuiz): SessionQuiz {
  const original = quiz.fromStart;
  if (!original) return quiz;
  const next = cloneQuiz(quiz)!;
  delete next.fromStart;
  next.baseFen = original.baseFen;
  next.baseLabel = original.baseLabel;
  if (original.leadStartFen !== undefined) next.leadStartFen = original.leadStartFen;
  else delete next.leadStartFen;
  if (original.leadMoves) next.leadMoves = [...original.leadMoves];
  else delete next.leadMoves;
  next.steps = next.steps.slice(original.leadSteps);
  next.solutionMoves = next.solutionMoves.slice(original.leadPlies);
  if (next.status === 'active') {
    resetQuizProgress(next);
  } else {
    next.playedMoves = next.playedMoves.slice(original.leadPlies);
    next.step = Math.max(0, next.step - original.leadSteps);
    next.attempts = next.attempts
      .filter(a => a.step >= original.leadSteps)
      .map(a => ({ ...a, step: a.step - original.leadSteps }));
  }
  return next;
}

function parseQuizVerdict(value: unknown, fallback: SessionQuizVerdict): SessionQuizVerdict {
  if (value === undefined) return fallback;
  if (value === 'correct' || value === 'good' || value === 'wrong') return value;
  throw new HttpError(400, 'quiz answer verdict must be "correct", "good", or "wrong"');
}

function parseQuizInput(
  value: unknown,
  defaultFen: string,
  defaultLabel: string,
  startFen: string,
  moves: readonly string[],
  lines: readonly SessionLine[],
  activeLine: SessionActiveLine | null,
): SessionQuiz {
  const entry = asRecord(value, 'quiz must be an object or null');
  if (typeof entry.prompt !== 'string' || !entry.prompt.trim()) {
    throw new HttpError(400, 'quiz.prompt must be a non-empty string');
  }
  const prompt = entry.prompt.trim().slice(0, 300);

  let fogOfWar = true;
  if (entry.fogOfWar !== undefined) {
    if (typeof entry.fogOfWar !== 'boolean') {
      throw new HttpError(400, 'quiz.fogOfWar must be a boolean');
    }
    fogOfWar = entry.fogOfWar;
  }

  let baseFen: string;
  let baseLabel: string;
  let leadStartFen: string | undefined;
  let leadMoves: string[] | undefined;

  if (entry.moves !== undefined) {
    if (!Array.isArray(entry.moves) || entry.moves.length > 200) {
      throw new HttpError(400, 'quiz.moves must be an array of up to 200 SAN/UCI moves');
    }
    const start = entry.startFen !== undefined ? parseFen(entry.startFen) : STANDARD_START_FEN;
    const leadGame = new Chess(start);
    const canonicalLead: string[] = [];
    for (const token of entry.moves) {
      if (typeof token !== 'string' || !token.trim()) {
        throw new HttpError(400, 'Each move in quiz.moves must be a non-empty string');
      }
      canonicalLead.push(applyMoveToken(leadGame, token).san);
    }
    baseFen = leadGame.fen();
    baseLabel =
      canonicalLead.length === 0
        ? 'Start'
        : `After ${formatPlyMoveLabel(start, canonicalLead.length - 1, canonicalLead[canonicalLead.length - 1]!)}`;
    leadStartFen = start;
    leadMoves = canonicalLead;
  } else {
    baseFen = entry.fen !== undefined ? parseFen(entry.fen) : defaultFen;
    baseLabel =
      entry.fen !== undefined && baseFen !== defaultFen
        ? positionRefForFen(baseFen, startFen, moves, lines, activeLine).label
        : defaultLabel;
  }
  const side: PlayerColor = new Chess(baseFen).turn() === 'w' ? 'white' : 'black';

  const hints: string[] = [];
  if (entry.hints !== undefined) {
    if (!Array.isArray(entry.hints)) throw new HttpError(400, 'quiz.hints must be an array');
    for (const item of entry.hints.slice(0, 6)) {
      if (typeof item !== 'string') throw new HttpError(400, 'Each quiz hint must be a string');
      const cleaned = item.trim().slice(0, 240);
      if (cleaned) hints.push(cleaned);
    }
  }

  let solutionNote: string | undefined;
  if (entry.solutionNote !== undefined && entry.solutionNote !== null) {
    if (typeof entry.solutionNote !== 'string') {
      throw new HttpError(400, 'quiz.solutionNote must be a string');
    }
    const cleaned = entry.solutionNote.trim().slice(0, 600);
    if (cleaned) solutionNote = cleaned;
  }

  const steps: SessionQuizStep[] = [];
  const solutionMoves: string[] = [];

  if (entry.steps !== undefined) {
    if (!Array.isArray(entry.steps) || entry.steps.length === 0 || entry.steps.length > 6) {
      throw new HttpError(400, 'quiz.steps must be an array of 1 to 6 steps');
    }
    const game = new Chess(baseFen);
    for (let idx = 0; idx < entry.steps.length; idx++) {
      const stepObj = asRecord(entry.steps[idx], `quiz.steps[${idx}] must be an object`);
      if (!Array.isArray(stepObj.answers) || stepObj.answers.length === 0) {
        throw new HttpError(400, `quiz.steps[${idx}].answers must be a non-empty array`);
      }
      const stepFen = game.fen();
      const answers: SessionQuizOption[] = [];
      const seen = new Set<string>();
      for (const rawOpt of stepObj.answers.slice(0, 12)) {
        const opt = asRecord(rawOpt, 'Each quiz answer must be an object');
        if (typeof opt.san !== 'string' || !opt.san.trim()) {
          throw new HttpError(400, 'Each quiz answer must specify san');
        }
        const probe = new Chess(stepFen);
        const move = applyMoveToken(probe, opt.san);
        if (seen.has(move.san)) continue;
        seen.add(move.san);
        const verdict = parseQuizVerdict(opt.verdict, 'correct');
        const feedback =
          typeof opt.feedback === 'string' && opt.feedback.trim()
            ? opt.feedback.trim().slice(0, 260)
            : undefined;
        let reply: string | undefined;
        if (opt.reply !== undefined && opt.reply !== null && opt.reply !== '') {
          if (typeof opt.reply !== 'string') throw new HttpError(400, 'quiz reply must be string');
          reply = applyMoveToken(probe, opt.reply).san;
        }
        answers.push({
          san: move.san,
          verdict,
          ...(feedback ? { feedback } : {}),
          ...(reply ? { reply } : {}),
        });
      }
      const main =
        answers.find(a => a.verdict === 'correct') ?? answers.find(a => a.verdict === 'good');
      if (!main) {
        throw new HttpError(
          400,
          `quiz.steps[${idx}] must include at least one "correct" or "good" answer`,
        );
      }
      const stepHints: string[] = [];
      if (stepObj.hint !== undefined && stepObj.hint !== null) {
        if (typeof stepObj.hint !== 'string') {
          throw new HttpError(400, `quiz.steps[${idx}].hint must be a string`);
        }
        const cleaned = stepObj.hint.trim().slice(0, 240);
        if (cleaned) stepHints.push(cleaned);
      }
      if (stepObj.hints !== undefined) {
        if (!Array.isArray(stepObj.hints)) {
          throw new HttpError(400, `quiz.steps[${idx}].hints must be an array`);
        }
        for (const item of stepObj.hints.slice(0, 4)) {
          if (typeof item !== 'string') {
            throw new HttpError(400, `Each hint in quiz.steps[${idx}].hints must be a string`);
          }
          const cleaned = item.trim().slice(0, 240);
          if (cleaned && !stepHints.includes(cleaned)) stepHints.push(cleaned);
        }
      }
      steps.push({
        fen: stepFen,
        answers,
        ...(stepHints.length > 0 ? { hints: stepHints.slice(0, 4), hintsRevealed: 0 } : {}),
      });
      const appliedMain = applyMoveToken(game, main.san);
      solutionMoves.push(appliedMain.san);
      if (main.reply) {
        const appliedReply = applyMoveToken(game, main.reply);
        solutionMoves.push(appliedReply.san);
      }
    }
  } else if (entry.solution !== undefined) {
    if (
      !Array.isArray(entry.solution) ||
      entry.solution.length === 0 ||
      entry.solution.length > 12
    ) {
      throw new HttpError(400, 'quiz.solution must be a non-empty array of up to 12 moves');
    }
    const game = new Chess(baseFen);
    for (let i = 0; i < entry.solution.length; i += 2) {
      const token = entry.solution[i];
      if (typeof token !== 'string')
        throw new HttpError(400, 'Each solution move must be a string');
      const stepFen = game.fen();
      const userMove = applyMoveToken(game, token);
      solutionMoves.push(userMove.san);
      let replySan: string | undefined;
      if (i + 1 < entry.solution.length) {
        const replyToken = entry.solution[i + 1];
        if (typeof replyToken !== 'string') {
          throw new HttpError(400, 'Each solution move must be a string');
        }
        const replyMove = applyMoveToken(game, replyToken);
        replySan = replyMove.san;
        solutionMoves.push(replySan);
      }
      const answers: SessionQuizOption[] = [
        { san: userMove.san, verdict: 'correct', ...(replySan ? { reply: replySan } : {}) },
      ];
      if (i === 0 && entry.alternatives !== undefined) {
        if (!Array.isArray(entry.alternatives)) {
          throw new HttpError(400, 'quiz.alternatives must be an array');
        }
        for (const rawAlt of entry.alternatives.slice(0, 12)) {
          const alt = asRecord(rawAlt, 'Each quiz alternative must be an object');
          if (typeof alt.san !== 'string' || !alt.san.trim()) {
            throw new HttpError(400, 'Each quiz alternative must specify san');
          }
          const probe = new Chess(stepFen);
          const altMove = applyMoveToken(probe, alt.san);
          const feedback =
            typeof alt.feedback === 'string' && alt.feedback.trim()
              ? alt.feedback.trim().slice(0, 260)
              : undefined;
          if (altMove.san === userMove.san) {
            if (feedback) answers[0]!.feedback = feedback;
            continue;
          }
          if (answers.some(a => a.san === altMove.san)) continue;
          const verdict = parseQuizVerdict(alt.verdict, 'wrong');
          let reply: string | undefined;
          if (alt.reply !== undefined && alt.reply !== null && alt.reply !== '') {
            if (typeof alt.reply !== 'string') {
              throw new HttpError(400, 'quiz alternative reply must be a string');
            }
            reply = applyMoveToken(probe, alt.reply).san;
          }
          answers.push({
            san: altMove.san,
            verdict,
            ...(feedback ? { feedback } : {}),
            ...(reply ? { reply } : {}),
          });
        }
      }
      steps.push({ fen: stepFen, answers });
    }
  } else {
    throw new HttpError(400, 'quiz must include either solution or steps');
  }

  const hasExplicitStepHints = steps.some(step => (step.hints?.length ?? 0) > 0);
  if (!hasExplicitStepHints && hints.length > 0) {
    if (steps.length === 1) {
      steps[0]!.hints = [...hints];
      steps[0]!.hintsRevealed = 0;
    } else if (hints.length <= steps.length) {
      for (let i = 0; i < hints.length; i++) {
        steps[i]!.hints = [hints[i]!];
        steps[i]!.hintsRevealed = 0;
      }
    }
  }

  return {
    id: `quiz-${randomBytes(6).toString('hex')}`,
    prompt,
    hints,
    baseFen,
    baseLabel,
    ...(leadStartFen !== undefined ? { leadStartFen } : {}),
    ...(leadMoves !== undefined ? { leadMoves } : {}),
    side,
    steps,
    playedMoves: [],
    solutionMoves,
    step: 0,
    status: 'active',
    fogOfWar,
    hintsRevealed: 0,
    attempts: [],
    ...(solutionNote ? { solutionNote } : {}),
  };
}

function stripLeadingDivider(markdown: string): string {
  return markdown.replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*(?:\r?\n)+/, '');
}

function nextTimestampIso(
  messages?: readonly SessionMessage[],
  entries?: readonly SessionNoteEntry[],
): string {
  let maxMs = 0;
  if (messages) {
    for (const m of messages) {
      const ms = Date.parse(m.at);
      if (Number.isFinite(ms) && ms > maxMs) maxMs = ms;
    }
  }
  if (entries) {
    for (const e of entries) {
      const ms = Date.parse(e.at);
      if (Number.isFinite(ms) && ms > maxMs) maxMs = ms;
    }
  }
  const nowMs = Date.now();
  return new Date(nowMs > maxMs ? nowMs : maxMs + 1).toISOString();
}

function formatLineStepLabel(
  label: string,
  baseFen: string | undefined,
  moves: readonly string[],
  step: number,
): string {
  if (step <= 0) return label;
  const san = moves[step - 1];
  if (san && baseFen) {
    const moveLabel = formatPlyMoveLabel(baseFen, step - 1, san);
    if (label.endsWith(moveLabel) || label.endsWith(san)) return label;
    return `${label} · ${moveLabel}`;
  }
  return `${label} · step ${step}`;
}

function labelForPosition(
  startFen: string,
  moves: readonly string[],
  ply: number | null,
  fen: string,
  lines: readonly SessionLine[],
  activeLine: SessionActiveLine | null,
): string {
  if (activeLine) {
    const line = lines.find(l => l.id === activeLine.id);
    if (line) {
      return formatLineStepLabel(line.label, line.baseFen, line.moves, activeLine.step);
    }
  }
  if (ply !== null) {
    if (ply === 0) return 'Start';
    const san = moves[ply - 1];
    return san ? formatPlyMoveLabel(startFen, ply - 1, san) : `ply ${ply}`;
  }
  if (fen === STANDARD_START_FEN) return 'Start';
  const parts = fen.split(' ');
  const fullMove = Number(parts[5]) || 1;
  const side = parts[1] === 'b' ? 'Black' : 'White';
  return `Move ${fullMove} (${side})`;
}

function findLineMatchForFen(
  targetFen: string,
  lines: readonly SessionLine[],
): { activeLine: SessionActiveLine; label: string } | null {
  for (const line of lines) {
    try {
      const probe = new Chess(line.baseFen);
      for (let i = 0; i < line.moves.length; i++) {
        probe.move(line.moves[i]!);
        if (probe.fen() === targetFen) {
          return {
            activeLine: { id: line.id, step: i + 1 },
            label: formatPlyMoveLabel(line.baseFen, i, line.moves[i]!),
          };
        }
      }
    } catch {
      // Ignore malformed line; try next.
    }
  }
  return null;
}

function positionRefFromMessageContext(
  ctx: SessionMessageContext,
  startFen: string,
  moves: readonly string[],
  lines: readonly SessionLine[],
): SessionPositionRef {
  const validActiveLine =
    ctx.activeLine && lines.some(l => l.id === ctx.activeLine!.id)
      ? cloneActiveLine(ctx.activeLine)
      : null;
  const plyMatches =
    !validActiveLine &&
    !ctx.proseLine &&
    ctx.ply <= moves.length &&
    replayStrict(startFen, moves.slice(0, ctx.ply)).fen() === ctx.shownFen;
  const matchedLine =
    !validActiveLine && !plyMatches && !ctx.proseLine
      ? findLineMatchForFen(ctx.shownFen, lines)
      : null;
  return {
    fen: ctx.shownFen,
    ply: plyMatches ? ctx.ply : null,
    label: ctx.positionLabel,
    activeLine: validActiveLine ?? matchedLine?.activeLine ?? null,
    ...(ctx.proseLine
      ? {
          proseLine: {
            ...ctx.proseLine,
            moves: [...ctx.proseLine.moves],
          },
        }
      : {}),
  };
}

function positionRefForFen(
  targetFen: string,
  startFen: string,
  moves: readonly string[],
  lines: readonly SessionLine[],
  activeLine: SessionActiveLine | null,
  messages: readonly SessionMessage[] = [],
): SessionPositionRef {
  if (activeLine) {
    const line = lines.find(l => l.id === activeLine.id);
    if (line) {
      const lineFen = replayStrict(line.baseFen, line.moves.slice(0, activeLine.step)).fen();
      if (lineFen === targetFen) {
        return {
          fen: targetFen,
          ply: null,
          label: formatLineStepLabel(line.label, line.baseFen, line.moves, activeLine.step),
          activeLine: cloneActiveLine(activeLine),
        };
      }
    }
  }
  const game = new Chess(startFen);
  if (game.fen() === targetFen) {
    return { fen: targetFen, ply: 0, label: 'Start', activeLine: null };
  }
  for (let i = 0; i < moves.length; i++) {
    game.move(moves[i]!);
    if (game.fen() === targetFen) {
      return {
        fen: targetFen,
        ply: i + 1,
        label: formatPlyMoveLabel(startFen, i, moves[i]!),
        activeLine: null,
      };
    }
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!;
    if (msg.context.shownFen === targetFen) {
      return positionRefFromMessageContext(msg.context, startFen, moves, lines);
    }
  }
  const lineMatch = findLineMatchForFen(targetFen, lines);
  if (lineMatch) {
    return {
      fen: targetFen,
      ply: null,
      label: lineMatch.label,
      activeLine: lineMatch.activeLine,
    };
  }
  return {
    fen: targetFen,
    ply: null,
    label: labelForPosition(startFen, moves, null, targetFen, lines, null),
    activeLine: null,
  };
}

function summarizeWebhook(webhook?: PersistedWebhook): SessionWebhookSummary | null {
  if (!webhook) return null;
  return {
    configured: true,
    label: webhook.label,
    urlPreview: redactWebhookUrl(webhook.url),
    hasSecret: !!webhook.secret,
    registeredAt: webhook.registeredAt,
    ...(webhook.lastStatus ? { lastStatus: webhook.lastStatus } : {}),
    ...(webhook.lastHttpStatus !== undefined ? { lastHttpStatus: webhook.lastHttpStatus } : {}),
    ...(webhook.lastDeliveredAt ? { lastDeliveredAt: webhook.lastDeliveredAt } : {}),
    ...(webhook.lastError ? { lastError: webhook.lastError } : {}),
  };
}

function parseCitationsInput(value: unknown): string[] {
  if (!Array.isArray(value)) throw new HttpError(400, 'citations must be an array of strings');
  if (value.length > MAX_CITATIONS_PER_MESSAGE) {
    throw new HttpError(400, `At most ${MAX_CITATIONS_PER_MESSAGE} citations are allowed`);
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') throw new HttpError(400, 'Every citation must be a string');
    const cleaned = item.replace(/\s+/g, ' ').trim().slice(0, MAX_CITATION_LENGTH);
    if (cleaned) out.push(cleaned);
  }
  return out;
}

function parseProseLineInput(value: unknown): SessionMessageProseLine & { shownFen: string } {
  const entry = asRecord(value, 'proseLine must be an object');
  if (typeof entry.label !== 'string' || !entry.label.trim()) {
    throw new HttpError(400, 'proseLine.label must be a non-empty string');
  }
  if (!Array.isArray(entry.moves) || entry.moves.some(m => typeof m !== 'string')) {
    throw new HttpError(400, 'proseLine.moves must be an array of strings');
  }
  const moves = (entry.moves as string[]).slice(0, 60);
  const step = parsePly(entry.step, moves.length);
  const shownFen = parseFen(entry.shownFen);
  const baseFen = entry.baseFen !== undefined ? parseFen(entry.baseFen) : undefined;
  const basePly =
    entry.basePly !== undefined &&
    typeof entry.basePly === 'number' &&
    Number.isInteger(entry.basePly) &&
    entry.basePly >= 0
      ? entry.basePly
      : undefined;
  return {
    label: entry.label.trim().slice(0, 80),
    moves,
    step,
    shownFen,
    ...(baseFen ? { baseFen } : {}),
    ...(basePly !== undefined ? { basePly } : {}),
  };
}

function formatPlyMoveLabel(startFen: string, index: number, san: string): string {
  const parts = startFen.split(' ');
  const startsBlack = parts[1] === 'b';
  const startMove = Number(parts[5]) || 1;
  const isWhite = startsBlack ? index % 2 === 1 : index % 2 === 0;
  const moveNumber = startMove + Math.floor((index + (startsBlack ? 1 : 0)) / 2);
  return isWhite ? `${moveNumber}. ${san}` : `${moveNumber}...${san}`;
}

function buildPositionLabel(data: PersistedSession, proseLine?: SessionMessageProseLine): string {
  if (proseLine) {
    return formatLineStepLabel(proseLine.label, proseLine.baseFen, proseLine.moves, proseLine.step);
  }
  if (data.activeLine) {
    const line = data.lines.find(l => l.id === data.activeLine!.id);
    if (line) {
      return formatLineStepLabel(line.label, line.baseFen, line.moves, data.activeLine.step);
    }
  }
  if (data.ply === 0) return 'Start';
  const san = data.moves[data.ply - 1];
  return san ? formatPlyMoveLabel(data.startFen, data.ply - 1, san) : `ply ${data.ply}`;
}

function computeUserMoves(data: PersistedSession): string[] {
  if (data.startFen !== data.anchor.startFen) return [...data.moves];
  const anchorPrefix = data.anchor.moves.slice(0, data.anchor.ply);
  let common = 0;
  while (
    common < anchorPrefix.length &&
    common < data.moves.length &&
    anchorPrefix[common] === data.moves[common]
  ) {
    common++;
  }
  if (common === data.moves.length) return [];
  return data.moves.slice(common);
}

function shownGameOf(
  mainGame: Chess,
  lines: readonly SessionLine[],
  activeLine: SessionActiveLine | null,
): Chess {
  if (!activeLine) return mainGame;
  const line = lines.find(item => item.id === activeLine.id);
  if (!line) return mainGame;
  return replayStrict(line.baseFen, line.moves.slice(0, activeLine.step));
}

function resolveShownFen(
  mainFen: string,
  lines: readonly SessionLine[],
  activeLine: SessionActiveLine | null,
): string {
  if (!activeLine) return mainFen;
  const line = lines.find(item => item.id === activeLine.id);
  if (!line) return mainFen;
  return replayStrict(line.baseFen, line.moves.slice(0, activeLine.step)).fen();
}

function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, message);
  }
  return value as Record<string, unknown>;
}

function parseExpectedVersion(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new HttpError(400, 'expectedVersion must be a positive integer');
  }
  return value;
}

function parseAnnotationScope(value: unknown): 'mine' | 'all' {
  if (value === undefined || value === 'mine') return 'mine';
  if (value === 'all') return 'all';
  throw new HttpError(400, 'annotationScope must be "mine" or "all"');
}

function parseFen(value: unknown): string {
  if (typeof value !== 'string') throw new HttpError(400, 'Invalid FEN');
  try {
    return new Chess(value).fen();
  } catch {
    throw new HttpError(400, `Invalid FEN: ${value}`);
  }
}

function normalizePlayerName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().slice(0, 64);
  if (!trimmed || trimmed === '?') return undefined;
  return trimmed;
}

function clonePlayers(players?: SessionPlayers): SessionPlayers {
  if (!players) return {};
  const white = normalizePlayerName(players.white);
  const black = normalizePlayerName(players.black);
  return { ...(white ? { white } : {}), ...(black ? { black } : {}) };
}

function parsePlayers(value: unknown): SessionPlayers {
  if (value === null) return {};
  const entry = asRecord(value, 'players must be an object or null');
  if (entry.white !== undefined && entry.white !== null && typeof entry.white !== 'string') {
    throw new HttpError(400, 'players.white must be a string');
  }
  if (entry.black !== undefined && entry.black !== null && typeof entry.black !== 'string') {
    throw new HttpError(400, 'players.black must be a string');
  }
  const white = normalizePlayerName(entry.white);
  const black = normalizePlayerName(entry.black);
  return { ...(white ? { white } : {}), ...(black ? { black } : {}) };
}

function parsePgnInput(value: unknown): {
  startFen: string;
  moves: string[];
  players: SessionPlayers;
} {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, 'Invalid PGN');
  const game = new Chess();
  try {
    game.loadPgn(value);
  } catch {
    throw new HttpError(400, 'Could not parse PGN');
  }
  const headers = game.getHeaders();
  const startFen = headers.FEN ? parseFen(headers.FEN) : STANDARD_START_FEN;
  const white = normalizePlayerName(headers.White);
  const black = normalizePlayerName(headers.Black);
  const players: SessionPlayers = {
    ...(white ? { white } : {}),
    ...(black ? { black } : {}),
  };
  return { startFen, moves: game.history(), players };
}

function parseNotesStage(value: unknown): NotesStage {
  if (value === 'preliminary' || value === 'final') return value;
  throw new HttpError(400, 'notesStage must be "preliminary" or "final"');
}

function parseAgentStatus(value: unknown): AgentStatus | null {
  if (value === null) return null;
  const now = new Date().toISOString();
  if (typeof value === 'string') {
    const message = value.trim().slice(0, 140);
    return message ? { state: 'working', message, updatedAt: now } : null;
  }
  const entry = asRecord(value, 'agentStatus must be a string, an object, or null');
  if (entry.state !== 'working' && entry.state !== 'idle') {
    throw new HttpError(400, 'agentStatus.state must be "working" or "idle"');
  }
  if (entry.state === 'idle') return null;
  if (entry.message !== undefined && typeof entry.message !== 'string') {
    throw new HttpError(400, 'agentStatus.message must be a string');
  }
  const message = entry.message?.trim().slice(0, 140);
  return { state: 'working', ...(message ? { message } : {}), updatedAt: now };
}

function parseColor(value: unknown, field: string): PlayerColor {
  if (value === 'white' || value === 'black') return value;
  throw new HttpError(400, `${field} must be "white" or "black"`);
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

function parseArrows(value: unknown, fen: string): SessionArrow[] {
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
    const label = entry.label === undefined ? undefined : String(entry.label).slice(0, 80);
    const rawId =
      typeof entry.id === 'string' && entry.id.trim()
        ? entry.id.trim().slice(0, 48)
        : `arrow-${index + 1}`;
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

function parseHighlights(value: unknown): SessionHighlight[] {
  if (!Array.isArray(value)) throw new HttpError(400, 'highlights must be an array');
  if (value.length > MAX_HIGHLIGHTS) {
    throw new HttpError(400, `At most ${MAX_HIGHLIGHTS} highlights are allowed`);
  }
  return value.map((item, index) => {
    const entry = asRecord(item, `Highlight #${index + 1} must be an object`);
    const square = parseSquare(entry.square, 'highlight.square');
    const color = resolveColorOrThrow(entry.color, annotationPalette.yellow, 'highlight color');
    const label = entry.label === undefined ? undefined : String(entry.label).slice(0, 80);
    return { square, color, ...(label ? { label } : {}) };
  });
}

/** How much of a line that only repeats mainline moves is kept, since it has no branch point to anchor at. */
const MAINLINE_ECHO_TAIL = 4;

/**
 * Sidebar lines, each anchored at the mainline position where its own moves begin. The UI lists
 * and previews exactly `moves`, so a line posted from the start that follows the game for thirty
 * moves before branching is stored from the branch, not from move 1.
 */
function parseLines(
  value: unknown,
  sessionStartFen: string,
  mainMoves: readonly string[],
  currentPly: number,
): SessionLine[] {
  if (!Array.isArray(value)) throw new HttpError(400, 'lines must be an array');
  if (value.length > MAX_LINES) throw new HttpError(400, `At most ${MAX_LINES} lines are allowed`);
  const seen = new Set<string>();
  return value.map((item, index) => {
    const entry = asRecord(item, `Line #${index + 1} must be an object`);
    const label =
      typeof entry.label === 'string' && entry.label.trim()
        ? entry.label.trim().slice(0, 80)
        : `Line ${index + 1}`;
    const note =
      typeof entry.note === 'string' && entry.note.trim()
        ? entry.note.trim().slice(0, 400)
        : undefined;
    const color = resolveColorOrThrow(
      entry.color,
      DEFAULT_AGENT_COLORS[index % DEFAULT_AGENT_COLORS.length],
      'line color',
    );
    const origin = entry.from === undefined ? 'current' : entry.from;
    const mainFenAt = (ply: number) => replayStrict(sessionStartFen, mainMoves.slice(0, ply)).fen();
    let from: SessionLine['from'];
    let basePly: number;
    if (origin === 'current') {
      from = 'current';
      basePly = currentPly;
    } else if (origin === 'start') {
      from = 'start';
      basePly = 0;
    } else if (typeof origin === 'object' && origin !== null && !Array.isArray(origin)) {
      const ply = (origin as Record<string, unknown>).ply;
      if (typeof ply !== 'number' || !Number.isInteger(ply) || ply < 0 || ply > mainMoves.length) {
        throw new HttpError(
          400,
          `line.from.ply must be an integer between 0 and ${mainMoves.length}`,
        );
      }
      from = 'ply';
      basePly = ply;
    } else {
      throw new HttpError(400, 'line.from must be "current", "start", or { ply }');
    }
    let baseFen = mainFenAt(basePly);
    let moves = parseMoveList(baseFen, entry.moves, `lines[${index}].moves`);
    if (moves.length === 0) {
      throw new HttpError(400, `Line "${label}" must contain at least one move`);
    }
    if (origin === 'start') {
      let shared = 0;
      while (
        shared < moves.length &&
        shared < mainMoves.length &&
        moves[shared] === mainMoves[shared]
      ) {
        shared++;
      }
      if (shared === moves.length) shared = Math.max(0, moves.length - MAINLINE_ECHO_TAIL);
      if (shared > 0) {
        from = 'ply';
        basePly = shared;
        baseFen = mainFenAt(shared);
        moves = moves.slice(shared);
      }
    }
    const baseLabel =
      basePly > 0
        ? formatPlyMoveLabel(sessionStartFen, basePly - 1, mainMoves[basePly - 1]!)
        : undefined;
    const rawId =
      typeof entry.id === 'string' && entry.id.trim()
        ? entry.id.trim().slice(0, 48)
        : `line-${index + 1}`;
    const id = seen.has(rawId) ? `${rawId}-${index + 1}` : rawId;
    seen.add(id);
    return {
      id,
      label,
      ...(note ? { note } : {}),
      color,
      from,
      baseFen,
      basePly,
      ...(baseLabel ? { baseLabel } : {}),
      moves,
    };
  });
}

function parseContextLines(value: unknown): SessionContextLine[] {
  if (!Array.isArray(value)) throw new HttpError(400, 'contextLines must be an array or null');
  if (value.length > MAX_CONTEXT_LINES) {
    throw new HttpError(400, `At most ${MAX_CONTEXT_LINES} contextLines are allowed`);
  }
  const seen = new Set<string>();
  return value.map((item, index) => {
    const entry = asRecord(item, `contextLines[${index}] must be an object`);
    const baseFen = entry.startFen === undefined ? STANDARD_START_FEN : parseFen(entry.startFen);
    const moves = parseMoveList(baseFen, entry.moves, `contextLines[${index}].moves`);
    if (moves.length === 0) {
      throw new HttpError(400, `contextLines[${index}].moves must contain at least one move`);
    }
    const rawId =
      typeof entry.id === 'string' && entry.id.trim()
        ? entry.id.trim().slice(0, 48)
        : `ctx-${index + 1}`;
    const id = seen.has(rawId) ? `${rawId}-${index + 1}` : rawId;
    seen.add(id);
    return { id, baseFen, basePly: 0, moves };
  });
}

function parseActiveLine(value: unknown, lines: readonly SessionLine[]): SessionActiveLine | null {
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
