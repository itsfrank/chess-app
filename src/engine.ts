import { Chess } from 'chess.js';
import type { Analysis, Candidate, Evaluation, PositionEval } from '../shared/protocol';

export const STOCKFISH_WORKER_URL = '/engine/stockfish-19-lite-single.js';
export const STOCKFISH_LICENSE_URL = '/engine/stockfish-LICENSE.txt';
export const STOCKFISH_SOURCE_URL = 'https://github.com/nmrugg/stockfish.js/tree/v19.0.1';
export const STOCKFISH_LABEL = 'Stockfish 19 (WASM)';

const INFO = /info depth (\d+).*?multipv (\d+).*?score (cp|mate) (-?\d+)(.*?) pv (.+)/;
const SCORE_INFO = /info depth (\d+).*? score (cp|mate) (-?\d+)(?:\s+(lowerbound|upperbound))?/;
const MAX_CONTINUATION = 10;
export const DEFAULT_ENGINE_LINES = 3;
export const MAX_ENGINE_LINES = 12;
const MULTI_PV = DEFAULT_ENGINE_LINES;
const SCAN_MULTI_PV = 2;
const CACHE_LIMIT = 500;
const EVAL_CACHE_LIMIT = 2000;

export type CachedPositionEval = PositionEval & { depth: number };

/** Shared position-verdict cache between live MultiPV analysis and the background game scanner. */
const evalCache = new Map<string, CachedPositionEval>();

function rememberEval(key: string, entry: CachedPositionEval) {
  const existing = evalCache.get(key);
  if (existing && existing.depth > entry.depth) return;
  if (existing && existing.depth === entry.depth && existing.best !== null && entry.best === null) {
    return;
  }
  if (evalCache.size >= EVAL_CACHE_LIMIT && !existing) {
    const oldest = evalCache.keys().next().value;
    if (oldest !== undefined) evalCache.delete(oldest);
  }
  evalCache.set(key, entry);
}

/** Returns the deepest cached position verdict for `fen` (from live analysis or background scan). */
export function cachedEvaluation(fen: string): CachedPositionEval | undefined {
  return evalCache.get(engineCacheKey(fen));
}

/** Parses an exact single-PV score from a UCI `info` line, normalized to White's perspective. */
export function parseUciScore(
  line: string,
  turn: 'w' | 'b',
): { depth: number; evaluation: Evaluation } | undefined {
  const match = line.match(SCORE_INFO);
  if (!match || match[4]) return undefined;
  const [, depth, type, value] = match;
  const sign = turn === 'w' ? 1 : -1;
  return {
    depth: Number(depth),
    evaluation: { type: type as 'cp' | 'mate', value: Number(value) * sign },
  };
}

const firstMoveSans = new Map<string, string>();

/** SAN of `uci` in `fen` (memoized: each depth repeats the same first moves); throws if illegal. */
function firstMoveSan(fen: string, uci: string): string {
  const key = `${fen}|${uci}`;
  let san = firstMoveSans.get(key);
  if (san === undefined) {
    san = new Chess(fen).move(uci).san;
    if (firstMoveSans.size >= 4000) firstMoveSans.clear();
    firstMoveSans.set(key, san);
  }
  return san;
}

/** Parses one fast MultiPV UCI `info` line (first PV move only) for background game review. */
function parseFastPvInfo(
  line: string,
  fen: string,
  turn: 'w' | 'b',
): { depth: number; rank: number; san: string; evaluation: Evaluation } | undefined {
  const match = line.match(INFO);
  if (!match || /lowerbound|upperbound/.test(match[5])) return undefined;
  const [, depth, rank, type, value, , pv] = match;
  const firstUci = pv.trim().split(/\s+/)[0];
  if (!firstUci) return undefined;
  try {
    const san = firstMoveSan(fen, firstUci);
    const sign = turn === 'w' ? 1 : -1;
    return {
      depth: Number(depth),
      rank: Number(rank),
      san,
      evaluation: { type: type as 'cp' | 'mate', value: Number(value) * sign },
    };
  } catch {
    return undefined;
  }
}

/** Parses one exact-score MultiPV UCI `info` line, normalizing scores to White's perspective. */
export function parseUciInfo(
  line: string,
  fen: string,
): { rank: number; candidate: Candidate } | undefined {
  const match = line.match(INFO);
  if (!match || /lowerbound|upperbound/.test(match[5])) return undefined;
  const [, depth, rank, type, value, , pv] = match;
  const board = new Chess(fen);
  const sign = board.turn() === 'w' ? 1 : -1;
  const uci = pv.trim().split(/\s+/);
  const continuation: string[] = [];
  try {
    for (const move of uci.slice(0, MAX_CONTINUATION)) continuation.push(board.move(move).san);
  } catch {
    return undefined;
  }
  if (!continuation.length) return undefined;
  return {
    rank: Number(rank),
    candidate: {
      move: uci[0],
      san: continuation[0],
      evaluation: { type: type as 'cp' | 'mate', value: Number(value) * sign },
      continuation,
      depth: Number(depth),
    },
  };
}

/** Terminal game-over analysis (checkmate / draw) without waking Stockfish. */
export function terminalAnalysis(board: Chess): Analysis {
  const winner = board.turn() === 'w' ? 'black' : 'white';
  return {
    fen: board.fen(),
    perspective: 'white',
    depth: 0,
    evaluation: board.isCheckmate() ? { type: 'mate', value: 0, winner } : { type: 'cp', value: 0 },
    moves: [],
  };
}

const cacheKeys = new Map<string, string>();

/** 5-field FEN key (board, turn, castling, normalized ep, halfmove), omitting only fullmove. */
export function engineCacheKey(fen: string): string {
  // Looked up for every game position on every engine update, so memoize the chess.js parse.
  let key = cacheKeys.get(fen);
  if (key === undefined) {
    key = new Chess(fen).fen().split(' ').slice(0, 5).join(' ');
    if (cacheKeys.size >= 4000) cacheKeys.clear();
    cacheKeys.set(fen, key);
  }
  return key;
}

type ActiveSearch = {
  fen: string;
  key: string;
  expected: number;
  byDepth: Map<number, Map<number, Candidate>>;
  bestPublishedDepth: number;
  timer: ReturnType<typeof setTimeout> | null;
  abortTimer: ReturnType<typeof setTimeout> | null;
  onUpdate: (analysis: Analysis) => void;
  done: () => void;
  aborted: boolean;
};

/**
 * Single persistent browser Stockfish WASM Web Worker.
 * Uses an explicit `isready` / `readyok` barrier before each search (and resets the worker if an
 * abort drain stalls) so late `info` or `bestmove` output can never bleed across positions.
 */
class BrowserStockfish {
  private worker: Worker | null = null;
  private readyPromise: Promise<void> | null = null;
  private readyWaiters: { resolve: () => void; reject: (err: Error) => void }[] = [];
  private active: ActiveSearch | null = null;
  private queue: Promise<void> = Promise.resolve();
  private currentMultiPv = MULTI_PV;
  private readonly cache = new Map<string, Analysis>();

  cached(fen: string): Analysis | undefined {
    return this.cache.get(engineCacheKey(fen));
  }

  analyze(
    fen: string,
    options: {
      targetDepth: number;
      movetimeMs: number;
      multiPv?: number;
      onUpdate: (analysis: Analysis) => void;
    },
    signal: AbortSignal,
  ): Promise<Analysis | null> {
    const board = new Chess(fen);
    if (board.isGameOver()) {
      const term = terminalAnalysis(board);
      options.onUpdate(term);
      return Promise.resolve(term);
    }

    const requestedMultiPv = Math.max(
      1,
      Math.min(MAX_ENGINE_LINES, Math.round(options.multiPv ?? MULTI_PV)),
    );
    const expected = Math.min(requestedMultiPv, board.moves().length);

    const key = engineCacheKey(fen);
    const hit = this.cache.get(key);
    if (hit) {
      options.onUpdate(hit);
      if (hit.depth >= options.targetDepth && hit.moves.length >= expected) {
        return Promise.resolve(hit);
      }
    }

    if (this.active && !this.active.aborted) {
      this.active.aborted = true;
      this.worker?.postMessage('stop');
    }

    const needsMoreLines = !hit || hit.moves.length < expected;

    const run = this.queue.then(async (): Promise<Analysis | null> => {
      if (signal.aborted) return null;
      await this.ensureWorker();
      if (signal.aborted) return null;
      // Explicit barrier: guarantees any prior search has fully finished before starting a new `go`.
      await this.syncReady();
      if (signal.aborted) return null;

      if (this.currentMultiPv !== requestedMultiPv) {
        this.worker!.postMessage(`setoption name MultiPV value ${requestedMultiPv}`);
        this.currentMultiPv = requestedMultiPv;
        await this.syncReady();
        if (signal.aborted) return null;
      }

      return new Promise<Analysis | null>(resolve => {
        let settled = false;
        let latest: Analysis | null = hit ?? null;

        const finish = () => {
          if (settled) return;
          settled = true;
          if (search.timer) clearTimeout(search.timer);
          if (search.abortTimer) clearTimeout(search.abortTimer);
          signal.removeEventListener('abort', onAbort);
          if (this.active === search) this.active = null;
          resolve(latest);
        };

        const search: ActiveSearch = {
          fen: board.fen(),
          key,
          expected,
          byDepth: new Map(),
          bestPublishedDepth: needsMoreLines ? 0 : (hit?.depth ?? 0),
          timer: null,
          abortTimer: null,
          onUpdate: analysis => {
            latest = analysis;
            this.remember(key, analysis);
            if (!signal.aborted) options.onUpdate(analysis);
          },
          done: finish,
          aborted: false,
        };

        const onAbort = () => {
          search.aborted = true;
          this.worker?.postMessage('stop');
          // If the single-threaded worker fails to answer `stop` in time, terminate it cleanly
          // so leftover `info`/`bestmove` lines cannot corrupt the next position.
          search.abortTimer = setTimeout(() => {
            if (!settled) this.resetWorker();
          }, 1500);
        };

        signal.addEventListener('abort', onAbort, { once: true });
        search.timer = setTimeout(() => {
          this.worker?.postMessage('stop');
        }, options.movetimeMs);

        this.active = search;
        this.worker!.postMessage(`position fen ${search.fen}`);
        this.worker!.postMessage(`go depth ${options.targetDepth} movetime ${options.movetimeMs}`);
      });
    });

    this.queue = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  private remember(key: string, analysis: Analysis) {
    rememberEval(key, {
      depth: analysis.depth,
      evaluation: analysis.evaluation,
      best: analysis.moves[0]?.san ?? null,
      ...(analysis.moves[1] ? { second: analysis.moves[1].evaluation } : {}),
    });
    const existing = this.cache.get(key);
    if (
      existing &&
      existing.moves.length >= analysis.moves.length &&
      existing.depth > analysis.depth
    ) {
      return;
    }
    if (this.cache.size >= CACHE_LIMIT && !existing) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, analysis);
  }

  private syncReady(): Promise<void> {
    if (!this.worker) return Promise.reject(new Error('Stockfish worker is not running.'));
    return new Promise<void>((resolve, reject) => {
      this.readyWaiters.push({ resolve, reject });
      this.worker!.postMessage('isready');
    });
  }

  private ensureWorker(): Promise<void> {
    if (this.readyPromise) return this.readyPromise;
    if (typeof Worker === 'undefined') {
      return Promise.reject(new Error('Web Workers are unavailable in this browser.'));
    }

    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.readyWaiters.push({ resolve, reject });
      const worker = new Worker(STOCKFISH_WORKER_URL);
      this.worker = worker;

      worker.onmessage = (event: MessageEvent<unknown>) => {
        const line = typeof event.data === 'string' ? event.data.trim() : '';
        if (!line) return;
        this.handleLine(line);
      };

      worker.onerror = () => {
        this.resetWorker(new Error('Stockfish WASM worker failed to start.'));
      };

      worker.postMessage('uci');
    });

    return this.readyPromise;
  }

  private handleLine(line: string) {
    if (line === 'uciok') {
      this.currentMultiPv = MULTI_PV;
      this.worker?.postMessage(`setoption name MultiPV value ${MULTI_PV}`);
      this.worker?.postMessage('setoption name Hash value 32');
      this.worker?.postMessage('isready');
      return;
    }
    if (line === 'readyok') {
      const waiter = this.readyWaiters.shift();
      waiter?.resolve();
      return;
    }

    const search = this.active;
    if (!search) return;

    if (line.startsWith('info ')) {
      const parsed = parseUciInfo(line, search.fen);
      if (!parsed) return;
      let ranks = search.byDepth.get(parsed.candidate.depth);
      if (!ranks) search.byDepth.set(parsed.candidate.depth, (ranks = new Map()));
      ranks.set(parsed.rank, parsed.candidate);

      if (
        ranks.size >= search.expected &&
        parsed.candidate.depth > search.bestPublishedDepth &&
        !search.aborted
      ) {
        const moves = [...ranks.entries()]
          .sort(([a], [b]) => a - b)
          .map(([, candidate]) => candidate);
        if (moves.length > 0) {
          search.bestPublishedDepth = parsed.candidate.depth;
          search.onUpdate({
            fen: search.fen,
            perspective: 'white',
            depth: parsed.candidate.depth,
            evaluation: moves[0].evaluation,
            moves,
          });
        }
      }
      return;
    }

    if (line.startsWith('bestmove')) {
      search.done();
    }
  }

  private resetWorker(error?: Error) {
    this.worker?.terminate();
    this.worker = null;
    this.readyPromise = null;
    this.currentMultiPv = MULTI_PV;
    const err = error ?? new Error('Stockfish worker restarted.');
    for (const waiter of this.readyWaiters.splice(0)) waiter.reject(err);
    this.active?.done();
    this.active = null;
  }
}

export const browserStockfish = new BrowserStockfish();

type FastSearch = {
  fen: string;
  turn: 'w' | 'b';
  key: string;
  expected: number;
  byDepth: Map<number, Map<number, { san: string; evaluation: Evaluation }>>;
  bestDepth: number;
  bestVerdict: PositionEval | null;
  timer: ReturnType<typeof setTimeout> | null;
  abortTimer: ReturnType<typeof setTimeout> | null;
  done: () => void;
  aborted: boolean;
};

/**
 * Dedicated MultiPV-2 Stockfish WASM worker for fast background game-eval & move-classification
 * sweeps. Runs independently of `browserStockfish` so live deep analysis is never interrupted.
 */
class FastEvalScanner {
  private worker: Worker | null = null;
  private readyPromise: Promise<void> | null = null;
  private readyWaiters: { resolve: () => void; reject: (err: Error) => void }[] = [];
  private active: FastSearch | null = null;
  private queue: Promise<void> = Promise.resolve();

  evaluate(
    fen: string,
    options: { depth: number; movetimeMs: number },
    signal: AbortSignal,
  ): Promise<PositionEval | null> {
    const board = new Chess(fen);
    if (board.isGameOver()) {
      const verdict: PositionEval = { evaluation: terminalAnalysis(board).evaluation, best: null };
      rememberEval(engineCacheKey(fen), { depth: 99, ...verdict });
      return Promise.resolve(verdict);
    }

    const key = engineCacheKey(fen);
    const hit = evalCache.get(key);
    if (hit && hit.depth >= options.depth && hit.best !== null) {
      return Promise.resolve({
        evaluation: hit.evaluation,
        best: hit.best,
        ...(hit.second ? { second: hit.second } : {}),
      });
    }

    const expected = Math.min(SCAN_MULTI_PV, board.moves().length);

    const run = this.queue.then(async (): Promise<PositionEval | null> => {
      if (signal.aborted) return null;
      const freshHit = evalCache.get(key);
      if (freshHit && freshHit.depth >= options.depth && freshHit.best !== null) {
        return {
          evaluation: freshHit.evaluation,
          best: freshHit.best,
          ...(freshHit.second ? { second: freshHit.second } : {}),
        };
      }

      await this.ensureWorker();
      if (signal.aborted) return null;
      await this.syncReady();
      if (signal.aborted) return null;

      return new Promise<PositionEval | null>(resolve => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (search.timer) clearTimeout(search.timer);
          if (search.abortTimer) clearTimeout(search.abortTimer);
          signal.removeEventListener('abort', onAbort);
          if (this.active === search) this.active = null;
          if (!search.bestVerdict) {
            // Fall back to highest-depth rank-1 entry if search stopped before rank-2 completed.
            const depths = [...search.byDepth.keys()].sort((a, b) => b - a);
            for (const d of depths) {
              const ranks = search.byDepth.get(d);
              const first = ranks?.get(1);
              if (first) {
                const second = ranks?.get(2);
                search.bestDepth = d;
                search.bestVerdict = {
                  evaluation: first.evaluation,
                  best: first.san,
                  ...(second ? { second: second.evaluation } : {}),
                };
                break;
              }
            }
          }
          if (search.bestVerdict) {
            rememberEval(search.key, { depth: search.bestDepth, ...search.bestVerdict });
          }
          resolve(search.bestVerdict);
        };

        const search: FastSearch = {
          fen: board.fen(),
          turn: board.turn(),
          key,
          expected,
          byDepth: new Map(),
          bestDepth: freshHit?.depth ?? 0,
          bestVerdict:
            freshHit && freshHit.best !== null
              ? {
                  evaluation: freshHit.evaluation,
                  best: freshHit.best,
                  ...(freshHit.second ? { second: freshHit.second } : {}),
                }
              : null,
          timer: null,
          abortTimer: null,
          done: finish,
          aborted: false,
        };

        const onAbort = () => {
          search.aborted = true;
          this.worker?.postMessage('stop');
          search.abortTimer = setTimeout(() => {
            if (!settled) this.resetWorker();
          }, 1500);
        };

        signal.addEventListener('abort', onAbort, { once: true });
        search.timer = setTimeout(() => {
          this.worker?.postMessage('stop');
        }, options.movetimeMs);

        this.active = search;
        this.worker!.postMessage(`position fen ${search.fen}`);
        this.worker!.postMessage(`go depth ${options.depth} movetime ${options.movetimeMs}`);
      });
    });

    this.queue = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  private syncReady(): Promise<void> {
    if (!this.worker) return Promise.reject(new Error('Stockfish scanner is not running.'));
    return new Promise<void>((resolve, reject) => {
      this.readyWaiters.push({ resolve, reject });
      this.worker!.postMessage('isready');
    });
  }

  private ensureWorker(): Promise<void> {
    if (this.readyPromise) return this.readyPromise;
    if (typeof Worker === 'undefined') {
      return Promise.reject(new Error('Web Workers are unavailable in this browser.'));
    }

    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.readyWaiters.push({ resolve, reject });
      const worker = new Worker(STOCKFISH_WORKER_URL);
      this.worker = worker;

      worker.onmessage = (event: MessageEvent<unknown>) => {
        const line = typeof event.data === 'string' ? event.data.trim() : '';
        if (!line) return;
        this.handleLine(line);
      };

      worker.onerror = () => {
        this.resetWorker(new Error('Stockfish chart worker failed to start.'));
      };

      worker.postMessage('uci');
    });

    return this.readyPromise;
  }

  private handleLine(line: string) {
    if (line === 'uciok') {
      this.worker?.postMessage(`setoption name MultiPV value ${SCAN_MULTI_PV}`);
      this.worker?.postMessage('setoption name Hash value 16');
      this.worker?.postMessage('isready');
      return;
    }
    if (line === 'readyok') {
      const waiter = this.readyWaiters.shift();
      waiter?.resolve();
      return;
    }

    const search = this.active;
    if (!search) return;

    if (line.startsWith('info ') && !search.aborted) {
      const parsed = parseFastPvInfo(line, search.fen, search.turn);
      if (!parsed || parsed.rank > SCAN_MULTI_PV) return;
      let ranks = search.byDepth.get(parsed.depth);
      if (!ranks) search.byDepth.set(parsed.depth, (ranks = new Map()));
      ranks.set(parsed.rank, { san: parsed.san, evaluation: parsed.evaluation });

      if (ranks.size >= search.expected && parsed.depth >= search.bestDepth) {
        const first = ranks.get(1);
        if (first) {
          const second = ranks.get(2);
          search.bestDepth = parsed.depth;
          search.bestVerdict = {
            evaluation: first.evaluation,
            best: first.san,
            ...(second ? { second: second.evaluation } : {}),
          };
        }
      }
      return;
    }

    if (line.startsWith('bestmove')) {
      search.done();
    }
  }

  private resetWorker(error?: Error) {
    this.worker?.terminate();
    this.worker = null;
    this.readyPromise = null;
    const err = error ?? new Error('Stockfish chart worker restarted.');
    for (const waiter of this.readyWaiters.splice(0)) waiter.reject(err);
    this.active?.done();
    this.active = null;
  }
}

export const gameEvalScanner = new FastEvalScanner();
