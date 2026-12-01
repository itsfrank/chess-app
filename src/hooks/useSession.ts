import { useCallback, useEffect, useRef, useState } from 'react';
import { Chess, type Square } from 'chess.js';
import { annotationPalette } from '../../shared/annotation-palette';
import type {
  AgentStatus,
  SessionArrowInput,
  SessionHighlightInput,
  SessionMessageProseLine,
  SessionState,
  SessionStatePatch,
  SessionSummary,
} from '../../shared/session';
import { fetchMe, onSessionExpired, sessionsApi, VersionConflictError } from '../api';
import { replayFrom, type Promotion } from '../chess';

const SESSION_PATH = /^\/s\/([a-z0-9]{6,24})$/;
const MAX_RECONNECT_MS = 15_000;
const NAV_SYNC_DEBOUNCE_MS = 120;

type PendingNav =
  | { sessionId: string; kind: 'ply'; ply: number }
  | { sessionId: string; kind: 'line'; id: string | null; step?: number };

function sameAgentStatus(a: AgentStatus | null, b: AgentStatus | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.state === b.state && a.message === b.message && a.updatedAt === b.updatedAt;
}

/**
 * JSON of values already compared, so each retained object is serialized once rather than per
 * snapshot (entries die with their objects). Relies on session state never being mutated in
 * place, which already holds: every update builds a new object.
 */
const jsonCache = new WeakMap<object, string>();
function jsonOf(value: object): string {
  let json = jsonCache.get(value);
  if (json === undefined) {
    json = JSON.stringify(value);
    jsonCache.set(value, json);
  }
  return json;
}

/** `prev` when it is structurally equal to `next` (so memoized children can bail out), else `next`. */
function reuse<T>(prev: T, next: T): T {
  if (prev === next) return prev;
  if (prev === null || next === null || typeof prev !== 'object' || typeof next !== 'object') {
    return next;
  }
  return jsonOf(prev) === jsonOf(next) ? prev : next;
}

/**
 * Reuses unchanged items, matched by id so that trimming the oldest reply or deleting a line
 * (which shifts every later index) doesn't invalidate the survivors. Returns `prev` itself when
 * nothing changed.
 */
function reuseItems<T extends { id: string }>(prev: readonly T[], next: T[]): T[] {
  if (prev === next) return next;
  const byId = new Map(prev.map(item => [item.id, item]));
  let changed = prev.length !== next.length;
  const merged = next.map((item, index) => {
    const old = byId.get(item.id);
    const kept = old === undefined ? item : reuse(old, item);
    if (kept !== prev[index]) changed = true;
    return kept;
  });
  return changed ? merged : (prev as T[]);
}

function reuseAnnotations(
  prev: SessionState['annotations'],
  next: SessionState['annotations'],
): SessionState['annotations'] {
  const agent = reuse(prev.agent, next.agent);
  const user = reuse(prev.user, next.user);
  return agent === prev.agent && user === prev.user ? prev : { ...next, agent, user };
}

/**
 * Every SSE push / HTTP response is a full `SessionState` parsed from JSON, so without this every
 * message, reply and line would be a brand-new object on each navigation echo — defeating `memo`
 * and forcing every reply's Markdown (and chess mention parsing) to run again.
 */
export function shareStructure(prev: SessionState | null, next: SessionState): SessionState {
  if (!prev || prev.id !== next.id) return next;
  return {
    ...next,
    moves: reuse(prev.moves, next.moves),
    players: reuse(prev.players, next.players),
    noteEntries: next.noteEntries && reuseItems(prev.noteEntries ?? [], next.noteEntries),
    agentStatus: reuse(prev.agentStatus, next.agentStatus),
    messages: next.messages && reuseItems(prev.messages ?? [], next.messages),
    webhook: reuse(prev.webhook, next.webhook),
    annotations: reuseAnnotations(prev.annotations, next.annotations),
    lines: reuseItems(prev.lines, next.lines),
    activeLine: reuse(prev.activeLine, next.activeLine),
    anchor: reuse(prev.anchor, next.anchor),
    userMoves: reuse(prev.userMoves, next.userMoves),
    quiz: reuse(prev.quiz, next.quiz),
    quizSet: reuse(prev.quizSet, next.quizSet),
    quizContextLines: reuse(prev.quizContextLines, next.quizContextLines),
    contextLines: reuse(prev.contextLines, next.contextLines),
  };
}

function applyOptimisticNav(base: SessionState, nav: PendingNav): SessionState {
  try {
    if (nav.kind === 'ply') {
      const ply = Math.max(0, Math.min(base.moves.length, nav.ply));
      const mainGame = replayFrom(base.startFen, base.moves.slice(0, ply));
      const fen = mainGame.fen();
      return {
        ...base,
        ply,
        activeLine: null,
        fen,
        shownFen: fen,
        turn: mainGame.turn() === 'w' ? 'white' : 'black',
      };
    }
    if (nav.id === null) {
      const mainGame = new Chess(base.fen);
      return {
        ...base,
        activeLine: null,
        shownFen: base.fen,
        turn: mainGame.turn() === 'w' ? 'white' : 'black',
      };
    }
    const line = base.lines.find(l => l.id === nav.id);
    if (!line) return base;
    const step =
      nav.step === undefined
        ? Math.min(1, line.moves.length)
        : Math.max(0, Math.min(line.moves.length, nav.step));
    const lineGame = replayFrom(line.baseFen, line.moves.slice(0, step));
    return {
      ...base,
      activeLine: { id: line.id, step },
      shownFen: lineGame.fen(),
      turn: lineGame.turn() === 'w' ? 'white' : 'black',
    };
  } catch {
    return base;
  }
}

function readSessionIdFromUrl(): string | null {
  const match = SESSION_PATH.exec(window.location.pathname);
  return match ? match[1] : null;
}

function setSessionUrl(id: string, replace = false) {
  const next = `/s/${id}`;
  if (window.location.pathname === next) return;
  if (replace) window.history.replaceState(null, '', next);
  else window.history.pushState(null, '', next);
}

export type SessionController = {
  sessionId: string | null;
  sessions: SessionSummary[];
  state: SessionState | null;
  connected: boolean;
  loading: boolean;
  error: string | null;
  selectSession: (id: string) => void;
  createSession: (title?: string) => Promise<void>;
  deleteSession: (id: string) => Promise<void>;
  /** Patches session state; rethrows on error so callers like LoadDialog can keep form state open. */
  patchState: (patch: Omit<SessionStatePatch, 'expectedVersion'>) => Promise<void>;
  /**
   * Creates a fresh session and loads a position/PGN into it (or reuses current if blank).
   * Resolves to the id of the session it loaded into.
   */
  loadIntoSession: (patch: Omit<SessionStatePatch, 'expectedVersion'>) => Promise<string>;
  playMove: (from: Square, to: Square, promotion?: Promotion, branch?: boolean) => Promise<void>;
  playMoves: (moves: string[], branch?: boolean, atPly?: number, baseFen?: string) => Promise<void>;
  selectPly: (ply: number) => Promise<void>;
  selectLine: (id: string | null, step?: number) => Promise<void>;
  undo: () => Promise<void>;
  resetToAnchor: () => Promise<void>;
  flip: () => Promise<void>;
  /**
   * User-mark helpers take the FEN the board is showing, which differs from the server's
   * `shownFen` while a client-only preview (e.g. a line clicked in chat) is open.
   */
  toggleUserArrow: (from: Square, to: Square, fen?: string) => Promise<void>;
  toggleUserHighlight: (square: Square, fen?: string) => Promise<void>;
  clearUserAnnotations: (fen?: string) => Promise<void>;
  sendMessage: (
    text: string,
    options?: {
      citations?: string[];
      proseLine?: SessionMessageProseLine & { shownFen: string };
    },
  ) => Promise<void>;
  quizAttempt: (from: Square, to: Square, promotion?: Promotion) => Promise<void>;
  quizHint: () => Promise<void>;
  quizReveal: () => Promise<void>;
  quizReset: () => Promise<void>;
  quizNext: () => Promise<void>;
  quizSelect: (index: number) => Promise<void>;
  quizDismiss: () => Promise<void>;
  /** Toggles "From move 1" for the whole quiz set (restarts unfinished quizzes). */
  quizFromStart: (enabled: boolean) => Promise<void>;
  retryMessage: (messageId: string) => Promise<void>;
  disconnectWebhook: () => Promise<void>;
};

/**
 * Manages the active URL-bound session (`/s/:id`), session list, live SSE sync with
 * monotonic version filtering, automatic backoff reconnect after 502/429/deploy,
 * expired-session detection, and serialized optimistic-concurrency writes.
 */
export function useSession(): SessionController {
  const [sessionId, setSessionId] = useState<string | null>(() => readSessionIdFromUrl());
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [state, setState] = useState<SessionState | null>(null);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reconnectTick, setReconnectTick] = useState(0);

  const activeSessionIdRef = useRef<string | null>(sessionId);
  const serverStateRef = useRef<SessionState | null>(null);
  const stateRef = useRef<SessionState | null>(null);
  const pendingNavRef = useRef<PendingNav | null>(null);
  const navTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mutationTailRef = useRef<Promise<void>>(Promise.resolve());
  const reconnectAttemptRef = useRef(0);

  const clearPendingNav = useCallback(() => {
    if (navTimerRef.current) {
      clearTimeout(navTimerRef.current);
      navTimerRef.current = null;
    }
    pendingNavRef.current = null;
  }, []);

  useEffect(() => () => clearPendingNav(), [clearPendingNav]);

  const upsertSummary = useCallback((next: SessionState) => {
    setSessions(list => {
      const summary: SessionSummary = {
        id: next.id,
        title: next.title,
        fen: next.fen,
        moveCount: next.moves.length,
        updatedAt: next.updatedAt,
        clients: next.clients,
      };
      const exists = list.some(item => item.id === next.id);
      const updated = exists
        ? list.map(item => (item.id === next.id ? summary : item))
        : [summary, ...list];
      return [...updated].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    });
  }, []);

  const applySnapshot = useCallback(
    (incoming: SessionState) => {
      const prevServer = serverStateRef.current;
      // Ignore stale or duplicate snapshots (e.g. HTTP response matching an already-applied SSE push).
      if (prevServer && prevServer.id === incoming.id) {
        if (incoming.version < prevServer.version) return;
        if (
          incoming.version === prevServer.version &&
          incoming.seq === prevServer.seq &&
          incoming.clients === prevServer.clients &&
          sameAgentStatus(prevServer.agentStatus, incoming.agentStatus)
        ) {
          return;
        }
      }

      upsertSummary(incoming);
      // Ignore late snapshots belonging to a previously selected session.
      if (activeSessionIdRef.current !== incoming.id) return;

      const next = shareStructure(stateRef.current ?? prevServer, incoming);
      serverStateRef.current = next;
      const pending = pendingNavRef.current;
      const displayed =
        pending && pending.sessionId === next.id ? applyOptimisticNav(next, pending) : next;
      stateRef.current = displayed;
      setState(displayed);
    },
    [upsertSummary],
  );

  // Boot: restore URL session, or latest existing session, or create first session.
  useEffect(() => {
    let active = true;
    void (async () => {
      setLoading(true);
      try {
        const list = await sessionsApi.list();
        if (!active) return;
        setSessions(list);

        const fromUrl = readSessionIdFromUrl();
        if (fromUrl && list.some(s => s.id === fromUrl)) {
          activeSessionIdRef.current = fromUrl;
          setSessionId(fromUrl);
        } else if (list.length > 0) {
          const latest = list[0].id;
          activeSessionIdRef.current = latest;
          setSessionUrl(latest, true);
          setSessionId(latest);
        } else {
          const created = await sessionsApi.create();
          if (!active) return;
          activeSessionIdRef.current = created.id;
          applySnapshot(created);
          setSessionUrl(created.id, true);
          setSessionId(created.id);
        }
      } catch (caught) {
        if (active) setError(caught instanceof Error ? caught.message : 'Could not load sessions');
      } finally {
        if (active) setLoading(false);
      }
    })();

    const onPopState = () => {
      const id = readSessionIdFromUrl();
      if (id) {
        activeSessionIdRef.current = id;
        setSessionId(id);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      active = false;
      window.removeEventListener('popstate', onPopState);
    };
  }, [applySnapshot]);

  // Subscribe to active session's SSE stream, recreating with backoff if closed by 502/429/deploy.
  useEffect(() => {
    if (!sessionId) return;
    activeSessionIdRef.current = sessionId;
    if (stateRef.current && stateRef.current.id !== sessionId) {
      clearPendingNav();
      serverStateRef.current = null;
      stateRef.current = null;
      setState(null);
    }

    let disposed = false;
    let authExpired = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    const stopExpired = onSessionExpired(() => {
      authExpired = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    });
    const source = new EventSource(`/api/sessions/${encodeURIComponent(sessionId)}/stream`);

    const scheduleReconnect = () => {
      if (disposed || authExpired || reconnectTimer) return;
      const attempt = reconnectAttemptRef.current++;
      const delay = Math.min(MAX_RECONNECT_MS, 1000 * 2 ** Math.min(attempt, 4));
      reconnectTimer = setTimeout(() => {
        if (!disposed && !authExpired) setReconnectTick(n => n + 1);
      }, delay);
    };

    const onState = (event: MessageEvent<string>) => {
      try {
        applySnapshot(JSON.parse(event.data) as SessionState);
        reconnectAttemptRef.current = 0;
        setConnected(true);
        setError(null);
      } catch {
        setError('Received malformed session update from server.');
      }
    };
    source.addEventListener('state', onState);
    source.onopen = () => {
      reconnectAttemptRef.current = 0;
      setConnected(true);
      setError(null);
    };
    source.onerror = () => {
      setConnected(false);
      const closed = source.readyState === EventSource.CLOSED;
      // EventSource hides HTTP status codes; probe /api/me so expired sessions show the reload banner.
      void fetchMe()
        .then(() => {
          if (closed) scheduleReconnect();
        })
        .catch(() => {
          // 401 sets authExpired via onSessionExpired; transient network/502 errors still retry if CLOSED.
          if (closed) scheduleReconnect();
        });
    };

    return () => {
      disposed = true;
      stopExpired();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      source.removeEventListener('state', onState);
      source.close();
      setConnected(false);
    };
  }, [sessionId, reconnectTick, applySnapshot, clearPendingNav]);

  const selectSession = useCallback(
    (id: string) => {
      clearPendingNav();
      activeSessionIdRef.current = id;
      reconnectAttemptRef.current = 0;
      setSessionUrl(id);
      setSessionId(id);
      setError(null);
    },
    [clearPendingNav],
  );

  const createSession = useCallback(
    async (title?: string) => {
      try {
        clearPendingNav();
        const created = await sessionsApi.create(title);
        activeSessionIdRef.current = created.id;
        reconnectAttemptRef.current = 0;
        applySnapshot(created);
        setSessionUrl(created.id);
        setSessionId(created.id);
        setError(null);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Could not create session');
      }
    },
    [applySnapshot, clearPendingNav],
  );

  const deleteSession = useCallback(
    async (id: string) => {
      clearPendingNav();
      const current = serverStateRef.current ?? stateRef.current;
      try {
        const target = current?.id === id ? current : await sessionsApi.get(id);
        await sessionsApi.remove(id, target.version);
        const remaining = await sessionsApi.list();
        setSessions(remaining);
        if (activeSessionIdRef.current === id) {
          if (remaining.length > 0) {
            activeSessionIdRef.current = remaining[0].id;
            setSessionUrl(remaining[0].id, true);
            setSessionId(remaining[0].id);
          } else {
            const created = await sessionsApi.create();
            activeSessionIdRef.current = created.id;
            applySnapshot(created);
            setSessionUrl(created.id, true);
            setSessionId(created.id);
          }
        }
        setError(null);
      } catch (caught) {
        if (caught instanceof VersionConflictError) {
          applySnapshot(caught.state);
          setError('Session changed just now — please try deleting again.');
        } else {
          setError(caught instanceof Error ? caught.message : 'Could not delete session');
        }
      }
    },
    [applySnapshot, clearPendingNav],
  );

  /** Flushes any debounced optimistic navigation to the server before running another mutation. */
  const flushPendingNav = useCallback(
    async (targetSessionId: string | null) => {
      const nav = pendingNavRef.current;
      if (!nav || nav.sessionId !== targetSessionId) return;
      if (navTimerRef.current) {
        clearTimeout(navTimerRef.current);
        navTimerRef.current = null;
      }
      pendingNavRef.current = null;

      const cur = serverStateRef.current;
      if (!cur || cur.id !== targetSessionId) return;

      if (nav.kind === 'ply') {
        const clamped = Math.max(0, Math.min(cur.moves.length, nav.ply));
        if (cur.ply === clamped && cur.activeLine === null) {
          // Server already matches; ensure UI state equals server state cleanly.
          if (stateRef.current !== cur) {
            stateRef.current = cur;
            setState(cur);
          }
          return;
        }
        const next = await sessionsApi.navigate(cur.id, {
          expectedVersion: cur.version,
          action: 'ply',
          ply: clamped,
        });
        applySnapshot(next);
        return;
      }

      if (nav.id === null) {
        if (cur.activeLine === null) {
          if (stateRef.current !== cur) {
            stateRef.current = cur;
            setState(cur);
          }
          return;
        }
        const next = await sessionsApi.navigate(cur.id, {
          expectedVersion: cur.version,
          action: 'line',
          id: null,
        });
        applySnapshot(next);
        return;
      }

      const line = cur.lines.find(l => l.id === nav.id);
      if (!line) return;
      const step =
        nav.step === undefined
          ? Math.min(1, line.moves.length)
          : Math.max(0, Math.min(line.moves.length, nav.step));
      if (cur.activeLine?.id === line.id && cur.activeLine.step === step) {
        if (stateRef.current !== cur) {
          stateRef.current = cur;
          setState(cur);
        }
        return;
      }
      const next = await sessionsApi.navigate(cur.id, {
        expectedVersion: cur.version,
        action: 'line',
        id: line.id,
        step,
      });
      applySnapshot(next);
    },
    [applySnapshot],
  );

  /**
   * Serializes browser mutations so rapid consecutive actions read the updated `version`
   * after the previous write commits instead of colliding with 409s.
   */
  const mutate = useCallback(
    (
      run: (current: SessionState) => Promise<SessionState>,
      rethrow = false,
      flushNav = true,
    ): Promise<void> => {
      const targetSessionId = activeSessionIdRef.current;
      const task = mutationTailRef.current.then(async () => {
        try {
          if (flushNav) await flushPendingNav(targetSessionId);
          const current = serverStateRef.current ?? stateRef.current;
          if (!current || current.id !== targetSessionId) {
            if (rethrow) throw new Error('Session changed or is still loading; please retry.');
            return;
          }
          const next = await run(current);
          applySnapshot(next);
          setError(null);
        } catch (caught) {
          if (caught instanceof VersionConflictError) {
            applySnapshot(caught.state);
            setError('Board was updated externally — synced to the latest state.');
          } else {
            setError(caught instanceof Error ? caught.message : 'Request failed');
          }
          if (rethrow) throw caught;
        }
      });
      mutationTailRef.current = task.catch(() => {});
      return task;
    },
    [applySnapshot, flushPendingNav],
  );

  const patchState = useCallback(
    (patch: Omit<SessionStatePatch, 'expectedVersion'>) =>
      mutate(cur => sessionsApi.setState(cur.id, { ...patch, expectedVersion: cur.version }), true),
    [mutate],
  );

  const loadIntoSession = useCallback(
    async (patch: Omit<SessionStatePatch, 'expectedVersion'>) => {
      const current = stateRef.current;
      const isBlank =
        current &&
        current.moves.length === 0 &&
        current.notes.length === 0 &&
        current.lines.length === 0 &&
        current.title.length === 0;
      if (isBlank) {
        await patchState(patch);
        return current.id;
      }
      const created = await sessionsApi.create();
      try {
        const updated = await sessionsApi.setState(created.id, {
          ...patch,
          expectedVersion: created.version,
        });
        activeSessionIdRef.current = updated.id;
        reconnectAttemptRef.current = 0;
        applySnapshot(updated);
        setSessionUrl(updated.id);
        setSessionId(updated.id);
        setError(null);
        return updated.id;
      } catch (caught) {
        await sessionsApi.remove(created.id, created.version).catch(() => {});
        throw caught;
      }
    },
    [patchState, applySnapshot],
  );

  const playMove = useCallback(
    (from: Square, to: Square, promotion?: Promotion, branch?: boolean) =>
      mutate(cur =>
        sessionsApi.move(cur.id, {
          expectedVersion: cur.version,
          from,
          to,
          ...(promotion ? { promotion } : {}),
          ...(branch ? { branch: true } : {}),
        }),
      ),
    [mutate],
  );

  const playMoves = useCallback(
    (moves: string[], branch?: boolean, atPly?: number, baseFen?: string) =>
      mutate(cur =>
        sessionsApi.move(cur.id, {
          expectedVersion: cur.version,
          moves,
          ...(branch ? { branch: true } : {}),
          ...(atPly !== undefined ? { atPly } : {}),
          ...(baseFen ? { baseFen } : {}),
        }),
      ),
    [mutate],
  );

  const scheduleNavFlush = useCallback(
    (targetSessionId: string) => {
      if (navTimerRef.current) clearTimeout(navTimerRef.current);
      navTimerRef.current = setTimeout(() => {
        navTimerRef.current = null;
        const task = mutationTailRef.current.then(async () => {
          try {
            await flushPendingNav(targetSessionId);
            setError(null);
          } catch (caught) {
            if (caught instanceof VersionConflictError) {
              applySnapshot(caught.state);
            } else {
              setError(caught instanceof Error ? caught.message : 'Request failed');
            }
          }
        });
        mutationTailRef.current = task.catch(() => {});
      }, NAV_SYNC_DEBOUNCE_MS);
    },
    [applySnapshot, flushPendingNav],
  );

  const selectPly = useCallback(
    (ply: number) => {
      const cur = stateRef.current;
      if (!cur) return Promise.resolve();
      const nav: PendingNav = { sessionId: cur.id, kind: 'ply', ply };
      pendingNavRef.current = nav;
      const optimistic = applyOptimisticNav(serverStateRef.current ?? cur, nav);
      stateRef.current = optimistic;
      setState(optimistic);
      scheduleNavFlush(cur.id);
      return Promise.resolve();
    },
    [scheduleNavFlush],
  );

  const selectLine = useCallback(
    (id: string | null, step?: number) => {
      const cur = stateRef.current;
      if (!cur) return Promise.resolve();
      const nav: PendingNav = { sessionId: cur.id, kind: 'line', id, step };
      pendingNavRef.current = nav;
      const optimistic = applyOptimisticNav(serverStateRef.current ?? cur, nav);
      stateRef.current = optimistic;
      setState(optimistic);
      scheduleNavFlush(cur.id);
      return Promise.resolve();
    },
    [scheduleNavFlush],
  );

  const undo = useCallback(
    () =>
      mutate(cur => sessionsApi.navigate(cur.id, { expectedVersion: cur.version, action: 'undo' })),
    [mutate],
  );

  const resetToAnchor = useCallback(() => {
    clearPendingNav();
    return mutate(
      cur => sessionsApi.navigate(cur.id, { expectedVersion: cur.version, action: 'reset' }),
      false,
      false,
    );
  }, [clearPendingNav, mutate]);

  const flip = useCallback(
    () =>
      mutate(cur => sessionsApi.navigate(cur.id, { expectedVersion: cur.version, action: 'flip' })),
    [mutate],
  );

  const toggleUserArrow = useCallback(
    (from: Square, to: Square, fen?: string) =>
      mutate(cur => {
        const targetFen = fen ?? cur.shownFen;
        const same = cur.annotations.user.fen === targetFen;
        const existing = same ? cur.annotations.user.arrows : [];
        const highlights: SessionHighlightInput[] = same ? cur.annotations.user.highlights : [];
        const match = existing.findIndex(a => a.from === from && a.to === to);
        const nextArrows: SessionArrowInput[] =
          match >= 0
            ? existing.filter((_, idx) => idx !== match)
            : [...existing, { id: `user-${from}-${to}`, from, to, color: annotationPalette.green }];
        return sessionsApi.setState(cur.id, {
          expectedVersion: cur.version,
          arrowsFen: targetFen,
          arrows: nextArrows,
          highlights,
          annotationScope: 'mine',
        });
      }),
    [mutate],
  );

  const toggleUserHighlight = useCallback(
    (square: Square, fen?: string) =>
      mutate(cur => {
        const targetFen = fen ?? cur.shownFen;
        const same = cur.annotations.user.fen === targetFen;
        const arrows: SessionArrowInput[] = same ? cur.annotations.user.arrows : [];
        const existing = same ? cur.annotations.user.highlights : [];
        const match = existing.findIndex(h => h.square === square);
        const nextHighlights: SessionHighlightInput[] =
          match >= 0
            ? existing.filter((_, idx) => idx !== match)
            : [...existing, { square, color: annotationPalette.yellow }];
        return sessionsApi.setState(cur.id, {
          expectedVersion: cur.version,
          arrowsFen: targetFen,
          arrows,
          highlights: nextHighlights,
          annotationScope: 'mine',
        });
      }),
    [mutate],
  );

  const clearUserAnnotations = useCallback(
    (fen?: string) =>
      mutate(cur =>
        sessionsApi.setState(cur.id, {
          expectedVersion: cur.version,
          arrowsFen: fen ?? cur.shownFen,
          arrows: [],
          highlights: [],
          annotationScope: 'mine',
        }),
      ),
    [mutate],
  );

  const sendMessage = useCallback(
    (
      text: string,
      options?: {
        citations?: string[];
        proseLine?: SessionMessageProseLine & { shownFen: string };
      },
    ) =>
      mutate(
        cur =>
          sessionsApi.sendMessage(cur.id, {
            expectedVersion: cur.version,
            text,
            ...(options?.citations?.length ? { citations: options.citations } : {}),
            ...(options?.proseLine ? { proseLine: options.proseLine } : {}),
          }),
        true,
      ),
    [mutate],
  );

  const retryMessage = useCallback(
    (messageId: string) => mutate(cur => sessionsApi.retryMessage(cur.id, messageId)),
    [mutate],
  );

  const quizAttempt = useCallback(
    (from: Square, to: Square, promotion?: Promotion) =>
      mutate(cur =>
        sessionsApi.quizAction(cur.id, {
          expectedVersion: cur.version,
          action: 'attempt',
          from,
          to,
          ...(promotion ? { promotion } : {}),
        }),
      ),
    [mutate],
  );

  const quizHint = useCallback(
    () =>
      mutate(cur =>
        sessionsApi.quizAction(cur.id, { expectedVersion: cur.version, action: 'hint' }),
      ),
    [mutate],
  );

  const quizReveal = useCallback(
    () =>
      mutate(cur =>
        sessionsApi.quizAction(cur.id, { expectedVersion: cur.version, action: 'reveal' }),
      ),
    [mutate],
  );

  const quizReset = useCallback(
    () =>
      mutate(cur =>
        sessionsApi.quizAction(cur.id, { expectedVersion: cur.version, action: 'reset' }),
      ),
    [mutate],
  );

  const quizNext = useCallback(
    () =>
      mutate(cur =>
        sessionsApi.quizAction(cur.id, { expectedVersion: cur.version, action: 'next' }),
      ),
    [mutate],
  );

  const quizSelect = useCallback(
    (index: number) =>
      mutate(cur =>
        sessionsApi.quizAction(cur.id, { expectedVersion: cur.version, action: 'select', index }),
      ),
    [mutate],
  );

  const quizFromStart = useCallback(
    (enabled: boolean) =>
      mutate(cur =>
        sessionsApi.quizAction(cur.id, {
          expectedVersion: cur.version,
          action: 'fromStart',
          enabled,
        }),
      ),
    [mutate],
  );

  const quizDismiss = useCallback(
    () =>
      mutate(cur =>
        sessionsApi.quizAction(cur.id, { expectedVersion: cur.version, action: 'dismiss' }),
      ),
    [mutate],
  );

  const disconnectWebhook = useCallback(
    () => mutate(cur => sessionsApi.deleteWebhook(cur.id)),
    [mutate],
  );

  return {
    sessionId,
    sessions,
    state,
    connected,
    loading,
    error,
    selectSession,
    createSession,
    deleteSession,
    patchState,
    loadIntoSession,
    playMove,
    playMoves,
    selectPly,
    selectLine,
    undo,
    resetToAnchor,
    flip,
    toggleUserArrow,
    toggleUserHighlight,
    clearUserAnnotations,
    sendMessage,
    quizAttempt,
    quizHint,
    quizReveal,
    quizReset,
    quizNext,
    quizSelect,
    quizDismiss,
    quizFromStart,
    retryMessage,
    disconnectWebhook,
  };
}
