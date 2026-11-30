import { useCallback, useEffect, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  OPPONENT_ELOS,
  type OpponentElo,
  type OpponentEngineKind,
  type PlayerColor,
} from '../../shared/protocol';
import type { SessionState } from '../../shared/session';
import { fetchOpponentStatus, requestOpponentMove } from '../api';
import { chooseFallbackOpponentMove } from '../sparring';

const SPAR_ELO_STORAGE_KEY = 'chess-app.sparElo';
const MIN_REPLY_PACE_MS = 260;

export type SparStatus = 'idle' | 'playing' | 'paused' | 'finished';

export type ActiveSpar = {
  sessionId: string;
  status: Exclude<SparStatus, 'idle'>;
  playerColor: PlayerColor;
  elo: OpponentElo;
  fogOfWar: boolean;
  startPly: number;
  engineUsed: OpponentEngineKind;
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
  start: (options: {
    sessionId: string;
    playerColor: PlayerColor;
    elo: OpponentElo;
    fogOfWar: boolean;
    startPly: number;
  }) => void;
  pauseForCoach: () => void;
  resume: () => void;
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
  onOpponentMove: (san: string) => Promise<void>;
}): SparController {
  const { state, shownGame, isAtMainlineTip, hasPendingUserMove, lichessToken, onOpponentMove } =
    options;

  const [maiaAvailable, setMaiaAvailable] = useState<boolean | null>(null);
  const [defaultElo, setDefaultElo] = useState<OpponentElo>(readSavedSparElo);
  const [stored, setStored] = useState<ActiveSpar | null>(null);
  const [thinking, setThinking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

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
        let reply;
        if (maiaAvailable) {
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
        setStored(prev => (prev ? { ...prev, engineUsed: reply.engine } : prev));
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
    maiaAvailable,
    lichessToken,
    attempt,
  ]);

  const start = useCallback(
    (cfg: {
      sessionId: string;
      playerColor: PlayerColor;
      elo: OpponentElo;
      fogOfWar: boolean;
      startPly: number;
    }) => {
      setDefaultElo(cfg.elo);
      try {
        window.localStorage.setItem(SPAR_ELO_STORAGE_KEY, String(cfg.elo));
      } catch {
        // Ignore storage errors.
      }
      setError(null);
      setStored({
        sessionId: cfg.sessionId,
        status: 'playing',
        playerColor: cfg.playerColor,
        elo: cfg.elo,
        fogOfWar: cfg.fogOfWar,
        startPly: cfg.startPly,
        engineUsed: maiaAvailable ? 'maia3' : 'fallback',
      });
    },
    [maiaAvailable],
  );

  const pauseForCoach = useCallback(() => {
    setError(null);
    setStored(prev => (prev ? { ...prev, status: 'paused' } : null));
  }, []);

  const resume = useCallback(() => {
    setError(null);
    setStored(prev => (prev ? { ...prev, status: 'playing' } : null));
  }, []);

  const end = useCallback(() => {
    setError(null);
    setStored(null);
  }, []);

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
    start,
    pauseForCoach,
    resume,
    end,
    retry,
  };
}
