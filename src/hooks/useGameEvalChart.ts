import { useEffect, useMemo, useState } from 'react';
import { Chess } from 'chess.js';
import type { Analysis, Evaluation, PositionEval } from '../../shared/protocol';
import { reviewGame, type MoveReview } from '../../shared/quality';
import { STANDARD_START_FEN } from '../../shared/session';
import { cachedEvaluation, engineCacheKey, gameEvalScanner } from '../engine';
import { BOOK_CONFIG, cachedBookMoves, fetchBookMoves } from '../lichess';

export type EvalChartPoint = {
  ply: number;
  label: string;
  evaluation?: Evaluation;
};

const SCAN_DEPTH = 11;
const SCAN_MOVETIME_MS = 180;

type PositionEntry = {
  ply: number;
  fen: string;
  key: string;
  label: string;
};

function buildPositions(startFen: string, moves: readonly string[]): PositionEntry[] {
  if (moves.length === 0) return [];
  const game = new Chess(startFen);
  const startParts = startFen.split(' ');
  const startsBlack = startParts[1] === 'b';
  const startMove = Number(startParts[5]) || 1;
  const startFenNorm = game.fen();

  const entries: PositionEntry[] = [
    { ply: 0, fen: startFenNorm, key: engineCacheKey(startFenNorm), label: 'Start' },
  ];

  for (let i = 0; i < moves.length; i++) {
    const san = moves[i]!;
    try {
      game.move(san);
    } catch {
      break;
    }
    const fen = game.fen();
    const isWhite = startsBlack ? i % 2 === 1 : i % 2 === 0;
    const moveNumber = startMove + Math.floor((i + (startsBlack ? 1 : 0)) / 2);
    const label = isWhite ? `${moveNumber}. ${san}` : `${moveNumber}… ${san}`;
    entries.push({ ply: i + 1, fen, key: engineCacheKey(fen), label });
  }
  return entries;
}

/**
 * Sweeps the session's mainline plies in a lightweight background Stockfish worker (MultiPV 2),
 * checks opening-book plies via Lichess Explorer when a token is configured, and merges deeper
 * live analysis results to power both the eval chart and per-move quality badges.
 */
export function useGameEvalChart(
  startFen: string,
  moves: readonly string[],
  engineEnabled: boolean,
  liveAnalysis?: Analysis,
  lichessToken = '',
): { points: EvalChartPoint[]; reviews: (MoveReview | undefined)[]; scanning: boolean } {
  const [visible, setVisible] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState === 'visible',
  );
  const [scanned, setScanned] = useState<Record<string, PositionEval>>({});
  const [scanDoneKey, setScanDoneKey] = useState('');
  const [bookState, setBookState] = useState<{ gameKey: string; plies: number }>({
    gameKey: '',
    plies: 0,
  });

  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  const movesKey = moves.join(' ');
  const gameKey = `${startFen}|${movesKey}`;

  const movesList = useMemo(() => (movesKey ? movesKey.split(' ') : []), [movesKey]);

  const positions = useMemo(() => {
    try {
      return buildPositions(startFen, movesList);
    } catch {
      return [];
    }
  }, [startFen, movesList]);

  useEffect(() => {
    if (!engineEnabled || !visible || positions.length === 0) return;
    const controller = new AbortController();

    const run = async () => {
      for (const pos of positions) {
        if (controller.signal.aborted) return;
        const cached = cachedEvaluation(pos.fen);
        if (
          cached &&
          cached.depth >= SCAN_DEPTH &&
          (cached.best !== null || pos.ply === positions.length - 1)
        ) {
          setScanned(prev =>
            prev[pos.key]
              ? prev
              : {
                  ...prev,
                  [pos.key]: {
                    evaluation: cached.evaluation,
                    best: cached.best,
                    ...(cached.second ? { second: cached.second } : {}),
                  },
                },
          );
          continue;
        }
        try {
          const result = await gameEvalScanner.evaluate(
            pos.fen,
            { depth: SCAN_DEPTH, movetimeMs: SCAN_MOVETIME_MS },
            controller.signal,
          );
          if (controller.signal.aborted) return;
          if (result) {
            setScanned(prev => ({ ...prev, [pos.key]: result }));
          }
        } catch {
          if (controller.signal.aborted) return;
          break;
        }
      }
      if (!controller.signal.aborted) setScanDoneKey(gameKey);
    };

    void run();
    return () => controller.abort();
  }, [positions, engineEnabled, visible, gameKey]);

  const trimmedToken = lichessToken.trim();
  const isStandardStart = startFen === STANDARD_START_FEN;

  useEffect(() => {
    if (!isStandardStart || !trimmedToken || !visible || positions.length < 2) return;
    const controller = new AbortController();
    const maxCheck = Math.min(movesList.length, positions.length - 1, BOOK_CONFIG.maxPlies);

    const run = async () => {
      let plies = 0;
      for (let ply = 0; ply < maxCheck; ply++) {
        if (controller.signal.aborted) return;
        const pos = positions[ply]!;
        const played = movesList[ply]!;
        try {
          const bookMoves =
            cachedBookMoves(pos.fen) ??
            (await fetchBookMoves(pos.fen, trimmedToken, controller.signal));
          if (controller.signal.aborted) return;
          if (!bookMoves.includes(played)) break;
          plies = ply + 1;
          setBookState(prev =>
            prev.gameKey === gameKey && prev.plies >= plies ? prev : { gameKey, plies },
          );
        } catch {
          break;
        }
      }
    };

    void run();
    return () => controller.abort();
  }, [isStandardStart, trimmedToken, visible, positions, movesList, gameKey]);

  const liveKey = liveAnalysis ? engineCacheKey(liveAnalysis.fen) : null;
  const liveVerdict = useMemo<PositionEval | null>(() => {
    if (!liveAnalysis) return null;
    const best = liveAnalysis.moves[0]?.san ?? null;
    const second = liveAnalysis.moves[1]?.evaluation;
    return {
      evaluation: liveAnalysis.evaluation,
      best,
      ...(second ? { second } : {}),
    };
  }, [liveAnalysis]);

  const positionEvals = useMemo<(PositionEval | undefined)[]>(
    () =>
      positions.map(pos => {
        if (liveVerdict && liveKey === pos.key) return liveVerdict;
        const cached = cachedEvaluation(pos.fen);
        const fromScan = scanned[pos.key];
        if (cached && (!fromScan || cached.depth >= SCAN_DEPTH)) {
          return {
            evaluation: cached.evaluation,
            best: cached.best ?? fromScan?.best ?? null,
            ...((cached.second ?? fromScan?.second)
              ? { second: cached.second ?? fromScan?.second }
              : {}),
          };
        }
        return fromScan;
      }),
    [positions, scanned, liveVerdict, liveKey],
  );

  const points = useMemo<EvalChartPoint[]>(
    () =>
      positions.map((pos, idx) => ({
        ply: pos.ply,
        label: pos.label,
        evaluation: positionEvals[idx]?.evaluation,
      })),
    [positions, positionEvals],
  );

  const activeBookPlies = bookState.gameKey === gameKey ? bookState.plies : 0;

  const reviews = useMemo<(MoveReview | undefined)[]>(() => {
    if (movesList.length === 0 || positionEvals.length < 2) return [];
    return reviewGame(movesList, positionEvals, activeBookPlies, startFen).moves;
  }, [movesList, positionEvals, activeBookPlies, startFen]);

  const scanning =
    engineEnabled &&
    visible &&
    positions.length > 0 &&
    scanDoneKey !== gameKey &&
    points.some(point => point.evaluation === undefined);

  return { points, reviews, scanning };
}
