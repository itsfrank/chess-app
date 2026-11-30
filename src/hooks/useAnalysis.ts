import { useEffect, useState } from 'react';
import type { Analysis, Evaluation, ExplorerResult, UserSettings } from '../../shared/protocol';
import {
  browserStockfish,
  cachedEvaluation,
  DEFAULT_ENGINE_LINES,
  MAX_ENGINE_LINES,
} from '../engine';
import { fetchLichessExplorer, LichessError } from '../lichess';

export type PositionResult<T> = {
  fen: string;
  resetKey?: string;
  data?: T;
  error?: string;
  errorCode?: string;
  running?: boolean;
};

export type AnalysisTab = 'engine' | 'explorer';

const SETTLE_MS = 200;

/**
 * Browser-local Stockfish WASM + browser-direct Lichess Opening Explorer.
 * Stockfish runs only when `settings.engineEnabled` is true and the tab is visible.
 */
export function useAnalysis(fen: string, settings: UserSettings, resetKey = '') {
  const [tab, setTab] = useState<AnalysisTab>('engine');
  const [showArrows, setShowArrows] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [visible, setVisible] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState === 'visible',
  );
  const [engine, setEngine] = useState<PositionResult<Analysis>>({ fen: '', resetKey: '' });
  const [explorer, setExplorer] = useState<PositionResult<ExplorerResult>>({ fen: '' });
  const [engineLinesState, setEngineLinesState] = useState<{ fen: string; count: number }>({
    fen: '',
    count: DEFAULT_ENGINE_LINES,
  });
  const engineLines = engineLinesState.fen === fen ? engineLinesState.count : DEFAULT_ENGINE_LINES;

  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // Browser Stockfish WASM
  useEffect(() => {
    if (!settings.engineEnabled || !visible) return;
    const controller = new AbortController();
    const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 900;
    const movetimeMs = isNarrow ? 4000 : 8000;

    const timer = setTimeout(() => {
      browserStockfish
        .analyze(
          fen,
          {
            targetDepth: settings.engineDepth,
            movetimeMs,
            multiPv: engineLines,
            onUpdate: analysis => {
              if (!controller.signal.aborted) {
                setEngine({
                  fen,
                  resetKey,
                  data: analysis,
                  running:
                    analysis.depth < settings.engineDepth || analysis.moves.length < engineLines,
                });
              }
            },
          },
          controller.signal,
        )
        .then(
          final => {
            if (!controller.signal.aborted) {
              setEngine(prev => ({
                fen,
                resetKey,
                data: final ?? (prev.fen === fen ? prev.data : undefined),
                running: false,
              }));
            }
          },
          (error: unknown) => {
            if (controller.signal.aborted) return;
            setEngine({
              fen,
              resetKey,
              error: error instanceof Error ? error.message : 'Stockfish failed.',
              running: false,
            });
          },
        );
    }, SETTLE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [fen, resetKey, settings.engineEnabled, settings.engineDepth, engineLines, visible, attempt]);

  // Browser-direct Lichess Opening Explorer (only queried while Explorer tab is active)
  const ratingsKey = settings.explorerRatings.join(',');
  const speedsKey = settings.explorerSpeeds.join(',');
  const explorerKey = `${fen}|${ratingsKey}|${speedsKey}`;
  useEffect(() => {
    if (tab !== 'explorer') return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetchLichessExplorer(
        {
          fen,
          token: settings.lichessToken,
          ratings: settings.explorerRatings,
          speeds: settings.explorerSpeeds,
        },
        controller.signal,
      ).then(
        data => setExplorer({ fen, resetKey: explorerKey, data }),
        (error: unknown) => {
          if (controller.signal.aborted) return;
          setExplorer({
            fen,
            resetKey: explorerKey,
            error: error instanceof Error ? error.message : 'Lichess explorer failed.',
            errorCode: error instanceof LichessError ? error.code : undefined,
          });
        },
      );
    }, SETTLE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    fen,
    tab,
    settings.lichessToken,
    ratingsKey,
    speedsKey,
    explorerKey,
    settings.explorerRatings,
    settings.explorerSpeeds,
    attempt,
  ]);

  const cachedEngine = browserStockfish.cached(fen);
  const currentEngine: PositionResult<Analysis> = !settings.engineEnabled
    ? { fen, data: cachedEngine, running: false }
    : engine.fen === fen
      ? engine
      : {
          fen,
          data: cachedEngine,
          running:
            !cachedEngine ||
            cachedEngine.depth < settings.engineDepth ||
            cachedEngine.moves.length < engineLines,
        };
  const currentExplorer: PositionResult<ExplorerResult> =
    explorer.resetKey === explorerKey ? explorer : { fen };

  // Prefer the exact evaluation for `fen` (live MultiPV or fast eval-chart cache).
  // While an uncached move is still settling/searching in the same session, hold the previous
  // score so the eval bar waits to move until the new score is known instead of snapping to 0.0.
  const exactEvaluation: Evaluation | undefined =
    currentEngine.data?.evaluation ?? cachedEvaluation(fen)?.evaluation;
  const heldEvaluation: Evaluation | undefined =
    settings.engineEnabled && engine.resetKey === resetKey ? engine.data?.evaluation : undefined;
  const barEvaluation = exactEvaluation ?? heldEvaluation;

  return {
    engine: currentEngine,
    engineLines,
    showMoreEngineLines: () =>
      setEngineLinesState({ fen, count: Math.min(MAX_ENGINE_LINES, engineLines + 3) }),
    resetEngineLines: () => setEngineLinesState({ fen, count: DEFAULT_ENGINE_LINES }),
    barEvaluation,
    explorer: currentExplorer,
    tab,
    setTab,
    showArrows,
    setShowArrows,
    retry: () => setAttempt(n => n + 1),
    candidates:
      (tab === 'engine' ? currentEngine.data?.moves : currentExplorer.data?.moves)?.map(
        move => move.san,
      ) ?? [],
  };
}

export type AnalysisState = ReturnType<typeof useAnalysis>;
