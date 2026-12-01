import { useCallback, useEffect, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  OPPONENT_ELOS,
  type OpponentElo,
  type OpponentEngineKind,
  type PlayerColor,
} from '../../shared/protocol';
import type { SessionState } from '../../shared/session';
import type { SparGame, SparMode, SparRatings, SparUpdateResponse } from '../../shared/spar';
import { openingMove, sparOpening } from '../../shared/spar-openings';
import { fetchOpponentStatus, requestOpponentMove, sparApi } from '../api';
import { chooseFallbackOpponentMove } from '../sparring';

const SPAR_ELO_STORAGE_KEY = 'chess-app.sparElo';
const MIN_REPLY_PACE_MS = 260;

export type SparStatus = 'idle' | 'playing' | 'paused' | 'finished';

export type ActiveSpar = {
  sessionId: string;
  status: Exclude<SparStatus, 'idle'>;
  mode: SparMode;
  playerColor: PlayerColor;
  elo: number;
  fogOfWar: boolean;
  startPly: number;
  engineUsed: OpponentEngineKind;
  /** The bot's latest move was its opening's book move, not an engine's. */
  bookMoveLast: boolean;
  /** The `SPAR_OPENINGS` id the bot opens with, if any. */
  opening: string | null;
  /** The player resigned (the board itself is not game over). */
  resigned: boolean;
  /** The server record (owner only); null when the game is not being recorded. */
  record: SparGame | null;
};

export type SparStartOptions = {
  sessionId: string;
  mode: SparMode;
  playerColor: PlayerColor;
  elo: number;
  fogOfWar: boolean;
  startFen: string;
  /** The session's moves when the spar begins (all before `startPly`). */
  moves: readonly string[];
  startPly: number;
  /** A `SPAR_OPENINGS` id for the bot to open with (games from the initial position only). */
  opening: string | null;
};

function readSavedSparElo(): OpponentElo {
  try {
    const raw = Number(window.localStorage.getItem(SPAR_ELO_STORAGE_KEY));
    if ((OPPONENT_ELOS as readonly number[]).includes(raw)) return raw as OpponentElo;
  } catch {
    // Ignore storage errors.
  }
  return 1600;
}

export type SparController = {
  active: ActiveSpar | null;
  maiaAvailable: boolean | null;
  defaultElo: OpponentElo;
  thinking: boolean;
  error: string | null;
  /** Owner only: the ranked rating in each bot's pool, once loaded. */
  ratings: SparRatings | null;
  refreshRating: () => void;
  /** Starts a game, recording it first when recording; rejects if a ranked game can't start. */
  start: (options: SparStartOptions) => Promise<void>;
  pauseForCoach: () => void;
  resume: () => void;
  resign: () => Promise<void>;
  end: () => void;
  retry: () => void;
};

/**
 * Orchestrates live Spar & Coach sessions against server-side Maia3-5M (with automatic
 * Lichess + Stockfish human-like fallback when Maia3 is unavailable). Supports instant
 * "Pause & Coach" mid-game without losing move history.
 */
export function useSparring(options: {
  state: SessionState | null;
  shownGame: Chess;
  isAtMainlineTip: boolean;
  hasPendingUserMove: boolean;
  lichessToken: string;
  /** Owner accounts record every game and can play ranked. */
  recording: boolean;
  onOpponentMove: (san: string) => Promise<void>;
}): SparController {
  const {
    state,
    shownGame,
    isAtMainlineTip,
    hasPendingUserMove,
    lichessToken,
    recording,
    onOpponentMove,
  } = options;

  const [maiaAvailable, setMaiaAvailable] = useState<boolean | null>(null);
  const [defaultElo, setDefaultElo] = useState<OpponentElo>(readSavedSparElo);
  const [stored, setStored] = useState<ActiveSpar | null>(null);
  const [thinking, setThinking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [ratings, setRatings] = useState<SparRatings | null>(null);
  /** Record writes run one at a time, in order. */
  const recordQueue = useRef<Promise<unknown>>(Promise.resolve());
  const syncedKey = useRef('');
  const restoredSessions = useRef(new Set<string>());
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const onOpponentMoveRef = useRef(onOpponentMove);
  useEffect(() => {
    onOpponentMoveRef.current = onOpponentMove;
  }, [onOpponentMove]);

  useEffect(() => {
    let alive = true;
    void fetchOpponentStatus()
      .then(status => {
        if (alive) setMaiaAvailable(status.maiaAvailable);
      })
      .catch(() => {
        if (alive) setMaiaAvailable(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const gameOver = shownGame.isGameOver();
  const active: ActiveSpar | null =
    stored && state && stored.sessionId === state.id
      ? stored.status === 'playing' && gameOver && isAtMainlineTip
        ? { ...stored, status: 'finished' }
        : stored
      : null;

  const isOpponentTurn =
    !!active &&
    active.status === 'playing' &&
    isAtMainlineTip &&
    !hasPendingUserMove &&
    !gameOver &&
    !!state &&
    state.turn !== active.playerColor;

  const startFen = state?.startFen ?? '';
  const movesKey = state ? state.moves.join(' ') : '';
  const shownFen = shownGame.fen();
  const activeElo = active?.elo ?? defaultElo;
  const activePlayerColor = active?.playerColor ?? 'white';
  const activeOpening = active?.opening ?? null;

  useEffect(() => {
    if (!isOpponentTurn || !state) return;
    const controller = new AbortController();
    let cancelled = false;
    const startedAt = Date.now();

    const run = async () => {
      setThinking(true);
      setError(null);
      try {
        const moves = movesKey ? movesKey.split(' ') : [];
        const book = openingMove(sparOpening(activeOpening), startFen, moves);
        let reply: { san: string; engine: OpponentEngineKind | 'book' };
        if (book) {
          reply = { san: book, engine: 'book' };
        } else if (maiaAvailable) {
          try {
            reply = await requestOpponentMove(
              {
                startFen,
                moves,
                fen: shownFen,
                playerColor: activePlayerColor,
                elo: activeElo,
              },
              controller.signal,
            );
          } catch (caught) {
            if (controller.signal.aborted) return;
            // If Maia3 failed unexpectedly (e.g. missing weights), fall back gracefully once.
            const msg = caught instanceof Error ? caught.message : '';
            if (/not installed|unavailable/i.test(msg)) {
              setMaiaAvailable(false);
              reply = await chooseFallbackOpponentMove(
                shownFen,
                activeElo,
                lichessToken,
                controller.signal,
              );
            } else {
              throw caught;
            }
          }
        } else {
          reply = await chooseFallbackOpponentMove(
            shownFen,
            activeElo,
            lichessToken,
            controller.signal,
          );
        }

        if (cancelled || controller.signal.aborted) return;
        const elapsed = Date.now() - startedAt;
        if (elapsed < MIN_REPLY_PACE_MS) {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, MIN_REPLY_PACE_MS - elapsed);
            controller.signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                reject(controller.signal.reason);
              },
              { once: true },
            );
          });
        }
        if (cancelled || controller.signal.aborted) return;
        setStored(prev =>
          prev
            ? reply.engine === 'book'
              ? { ...prev, bookMoveLast: true }
              : { ...prev, engineUsed: reply.engine, bookMoveLast: false }
            : prev,
        );
        await onOpponentMoveRef.current(reply.san);
      } catch (caught) {
        if (!cancelled && !controller.signal.aborted) {
          setError(caught instanceof Error ? caught.message : 'Opponent failed to respond');
        }
      } finally {
        if (!cancelled) setThinking(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
      controller.abort();
      setThinking(false);
    };
  }, [
    isOpponentTurn,
    state,
    startFen,
    movesKey,
    shownFen,
    activePlayerColor,
    activeElo,
    activeOpening,
    maiaAvailable,
    lichessToken,
    attempt,
  ]);

  /** Applies a record response if it still belongs to the stored game. */
  const applyRecord = useCallback((recordId: string, response: SparUpdateResponse) => {
    setRatings(response.ratings);
    setStored(prev =>
      prev?.record?.id === recordId ? { ...prev, record: response.game ?? prev.record } : prev,
    );
  }, []);

  const writeRecord = useCallback(
    (recordId: string, body: Parameters<typeof sparApi.update>[1]) => {
      const run = recordQueue.current.then(async () => {
        try {
          const response = await sparApi.update(recordId, body);
          applyRecord(recordId, response);
          return response;
        } catch (caught) {
          setError(
            `Couldn't save this game: ${caught instanceof Error ? caught.message : 'request failed'}`,
          );
          return null;
        }
      });
      recordQueue.current = run;
      return run;
    },
    [applyRecord],
  );

  const refreshRating = useCallback(() => {
    if (!recording) return;
    void sparApi
      .ratings()
      .then(setRatings)
      .catch(() => {});
  }, [recording]);

  // Record each move as it lands (the opponent's with the engine that chose it).
  const record = stored?.record ?? null;
  const recordId = record && record.status === 'playing' ? record.id : null;
  const storedPlaying = stored?.status === 'playing';
  const sessionMatches = !!stored && !!state && stored.sessionId === state.id;
  const botMovedLast = !!state && !!stored && state.turn === stored.playerColor;
  const engineUsed = stored?.bookMoveLast ? null : (stored?.engineUsed ?? 'maia3');
  useEffect(() => {
    if (!recordId || !storedPlaying || !sessionMatches) return;
    const key = `${recordId}|${startFen}|${movesKey}`;
    if (syncedKey.current === key) return;
    syncedKey.current = key;
    const moves = movesKey ? movesKey.split(' ') : [];
    void writeRecord(recordId, {
      moves,
      ...(botMovedLast && moves.length > 0 && engineUsed ? { engine: engineUsed } : {}),
    });
  }, [
    recordId,
    storedPlaying,
    sessionMatches,
    startFen,
    movesKey,
    botMovedLast,
    engineUsed,
    writeRecord,
  ]);

  // After a reload, pick an unfinished recorded game in this session back up.
  const sessionId = state?.id ?? null;
  const hasStored = !!stored;
  useEffect(() => {
    if (!recording || !sessionId || hasStored || restoredSessions.current.has(sessionId)) return;
    restoredSessions.current.add(sessionId);
    let alive = true;
    void sparApi
      .active(sessionId)
      .then(game => {
        const current = stateRef.current;
        if (!alive || !game || !current || current.id !== sessionId) return;
        const prefixMatches =
          current.startFen === game.startFen &&
          game.moves.every((san, i) => current.moves[i] === san);
        if (!prefixMatches) return;
        setStored(prev =>
          prev
            ? prev
            : {
                sessionId,
                // A casual game comes back paused so the bot doesn't move before you look.
                status: game.mode === 'ranked' ? 'playing' : 'paused',
                mode: game.mode,
                playerColor: game.playerColor,
                elo: game.botElo,
                fogOfWar: game.fogOfWar,
                startPly: game.startPly,
                engineUsed: game.engines.at(-1) ?? 'maia3',
                bookMoveLast: false,
                opening: game.opening ?? null,
                resigned: false,
                record: game,
              },
        );
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [recording, sessionId, hasStored]);

  const start = useCallback(
    async (cfg: SparStartOptions) => {
      setError(null);
      const engine: OpponentEngineKind = maiaAvailable ? 'maia3' : 'fallback';
      let game: SparGame | null = null;
      if (recording) {
        try {
          const response = await sparApi.start({
            mode: cfg.mode,
            playerColor: cfg.playerColor,
            ...(cfg.mode === 'casual' ? { botElo: cfg.elo, fogOfWar: cfg.fogOfWar } : {}),
            sessionId: cfg.sessionId,
            startFen: cfg.startFen,
            moves: [...cfg.moves],
            startPly: cfg.startPly,
            engine,
            ...(engine === 'fallback' ? { lichessExplorer: !!lichessToken.trim() } : {}),
            ...(cfg.opening ? { opening: cfg.opening } : {}),
          });
          game = response.game;
          setRatings(response.ratings);
        } catch (caught) {
          if (cfg.mode === 'ranked') throw caught;
          setError(
            `This game isn't being recorded: ${caught instanceof Error ? caught.message : 'request failed'}`,
          );
        }
      }
      if (cfg.mode === 'casual') {
        const saved = cfg.elo as OpponentElo;
        if ((OPPONENT_ELOS as readonly number[]).includes(saved)) {
          setDefaultElo(saved);
          try {
            window.localStorage.setItem(SPAR_ELO_STORAGE_KEY, String(saved));
          } catch {
            // Ignore storage errors.
          }
        }
      }
      if (game) {
        restoredSessions.current.add(cfg.sessionId);
        syncedKey.current = `${game.id}|${game.startFen}|${game.moves.join(' ')}`;
      }
      setStored({
        sessionId: cfg.sessionId,
        status: 'playing',
        mode: cfg.mode,
        playerColor: game?.playerColor ?? cfg.playerColor,
        elo: game?.botElo ?? cfg.elo,
        fogOfWar: game?.fogOfWar ?? cfg.fogOfWar,
        startPly: cfg.startPly,
        engineUsed: engine,
        bookMoveLast: false,
        opening: game ? (game.opening ?? null) : cfg.opening,
        resigned: false,
        record: game,
      });
    },
    [maiaAvailable, recording, lichessToken],
  );

  const pauseForCoach = useCallback(() => {
    setError(null);
    setStored(prev => {
      if (prev?.mode === 'ranked') return prev;
      if (prev?.record?.status === 'playing') {
        void writeRecord(prev.record.id, { action: 'pause' });
      }
      return prev ? { ...prev, status: 'paused' } : null;
    });
  }, [writeRecord]);

  const resume = useCallback(() => {
    setError(null);
    setStored(prev => (prev ? { ...prev, status: 'playing' } : null));
  }, []);

  const resign = useCallback(async () => {
    const current = stored;
    if (!current || current.status === 'finished') return;
    setError(null);
    setStored(prev => (prev ? { ...prev, status: 'finished', resigned: true } : null));
    const live = stateRef.current;
    if (current.record?.status === 'playing') {
      await writeRecord(current.record.id, {
        ...(live && live.id === current.sessionId ? { moves: [...live.moves] } : {}),
        action: 'resign',
      });
    }
  }, [stored, writeRecord]);

  const end = useCallback(() => {
    setError(null);
    setStored(prev => {
      if (prev?.record?.status === 'playing' && prev.status !== 'finished') {
        void writeRecord(prev.record.id, { action: 'end' });
      }
      return null;
    });
  }, [writeRecord]);

  const retry = useCallback(() => {
    setError(null);
    setAttempt(n => n + 1);
  }, []);

  return {
    active,
    maiaAvailable,
    defaultElo,
    thinking: isOpponentTurn && thinking,
    error,
    ratings,
    refreshRating,
    start,
    pauseForCoach,
    resume,
    resign,
    end,
    retry,
  };
}
