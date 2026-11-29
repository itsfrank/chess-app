/** Browser-direct Lichess Opening Explorer client (uses caller's own PAT & IP). */
import { Chess } from 'chess.js';
import type { ExplorerResult, ExplorerSpeed } from '../shared/protocol';

const EXPLORER_URL = 'https://explorer.lichess.org/lichess';
const ACCOUNT_URL = 'https://lichess.org/api/account';
const TOP_MOVES = 12;
const REQUEST_SPACING_MS = 1000;
const RATE_LIMIT_PAUSE_MS = 60_000;
const CACHE_TTL_MS = 3_600_000;
const CACHE_LIMIT = 200;

/** Opening-book thresholds matching Lichess club-master theory (2000+ rated). */
export const BOOK_CONFIG = {
  maxPlies: 30,
  ratings: [2000, 2200, 2500] as readonly number[],
  speeds: ['blitz', 'rapid', 'classical'] as readonly ExplorerSpeed[],
  minShare: 0.05,
  minGames: 100,
};

type Counts = { white: number; draws: number; black: number };
type RawMove = Counts & { uci: string; san: string; averageRating?: number };
type RawExplorer = Counts & { opening?: { eco: string; name: string }; moves: RawMove[] };

export class LichessError extends Error {
  readonly code:
    'LICHESS_TOKEN_REQUIRED' | 'LICHESS_TOKEN_INVALID' | 'LICHESS_RATE_LIMITED' | 'LICHESS_ERROR';
  constructor(
    code:
      'LICHESS_TOKEN_REQUIRED' | 'LICHESS_TOKEN_INVALID' | 'LICHESS_RATE_LIMITED' | 'LICHESS_ERROR',
    message: string,
  ) {
    super(message);
    this.code = code;
  }
}

const cache = new Map<string, { until: number; value: ExplorerResult }>();
const bookCache = new Map<string, string[]>();
let queue: Promise<unknown> = Promise.resolve();
let nextRequestAt = 0;
let blockedUntil = 0;
let lastToken = '';

function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.catch(() => {});
  return run;
}

const countGames = (row: Counts) => row.white + row.draws + row.black;

/** Validates a Lichess personal access token directly from the browser (`GET /api/account`). */
export async function validateLichessToken(token: string, signal?: AbortSignal): Promise<string> {
  const trimmed = token.trim();
  if (!trimmed) throw new LichessError('LICHESS_TOKEN_REQUIRED', 'Enter a Lichess token.');
  const timeout = AbortSignal.timeout(8_000);
  const response = await fetch(ACCOUNT_URL, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { Accept: 'application/json', Authorization: `Bearer ${trimmed}` },
  });
  if (response.status === 401 || response.status === 403) {
    throw new LichessError('LICHESS_TOKEN_INVALID', 'Lichess rejected this token.');
  }
  if (!response.ok) {
    throw new LichessError('LICHESS_ERROR', `Could not verify token (HTTP ${response.status}).`);
  }
  const data = (await response.json()) as { username?: string };
  return data.username ?? 'Lichess user';
}

/** Queries Lichess rated-games opening explorer directly from the browser. */
export async function fetchLichessExplorer(
  options: {
    fen: string;
    token: string;
    ratings: number[];
    speeds: ExplorerSpeed[];
  },
  signal?: AbortSignal,
): Promise<ExplorerResult> {
  const token = options.token.trim();
  if (!token) {
    throw new LichessError(
      'LICHESS_TOKEN_REQUIRED',
      'Add a read-only Lichess personal access token in Settings to use the Opening Explorer.',
    );
  }
  if (token !== lastToken) {
    cache.clear();
    bookCache.clear();
    blockedUntil = 0;
    lastToken = token;
  }

  const normalizedFen = new Chess(options.fen).fen();
  const url = new URL(EXPLORER_URL);
  url.search = new URLSearchParams({
    variant: 'standard',
    fen: normalizedFen,
    ratings: options.ratings.join(','),
    speeds: options.speeds.join(','),
    moves: String(TOP_MOVES),
    topGames: '0',
    recentGames: '0',
  }).toString();
  const key = url.toString();

  return serialized(async () => {
    signal?.throwIfAborted();
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.value;
    if (Date.now() < blockedUntil) {
      throw new LichessError(
        'LICHESS_RATE_LIMITED',
        'Lichess rate limit reached — wait a minute and retry.',
      );
    }

    const waitMs = Math.max(0, nextRequestAt - Date.now());
    if (waitMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, waitMs);
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(signal.reason);
          },
          { once: true },
        );
      });
    }
    signal?.throwIfAborted();
    nextRequestAt = Date.now() + REQUEST_SPACING_MS;

    const timeout = AbortSignal.timeout(12_000);
    const response = await fetch(url, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });

    if (response.status === 429) {
      const retryAfterMs = (Number(response.headers.get('retry-after')) || 0) * 1000;
      blockedUntil = Date.now() + Math.max(RATE_LIMIT_PAUSE_MS, retryAfterMs);
      throw new LichessError(
        'LICHESS_RATE_LIMITED',
        'Lichess rate limit reached — wait a minute and retry.',
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new LichessError(
        'LICHESS_TOKEN_INVALID',
        'Lichess rejected your token. Update it in Settings.',
      );
    }
    if (!response.ok) {
      throw new LichessError(
        'LICHESS_ERROR',
        `Lichess explorer unavailable (HTTP ${response.status}).`,
      );
    }

    const data = (await response.json()) as RawExplorer;
    if (!Array.isArray(data.moves)) {
      throw new LichessError('LICHESS_ERROR', 'Unexpected response from Lichess explorer.');
    }

    const totalGames = countGames(data);
    const listedGames = data.moves.reduce((sum, move) => sum + countGames(move), 0);
    const result: ExplorerResult = {
      fen: normalizedFen,
      totalGames,
      opening: data.opening ?? null,
      moves: data.moves.map(move => ({
        uci: move.uci,
        san: move.san,
        games: countGames(move),
        frequency: totalGames ? countGames(move) / totalGames : null,
        whiteWins: move.white,
        draws: move.draws,
        blackWins: move.black,
        averageRating: move.averageRating ?? null,
      })),
      otherGames: Math.max(0, totalGames - listedGames),
    };

    if (cache.size >= CACHE_LIMIT) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, { until: Date.now() + CACHE_TTL_MS, value: result });
    return result;
  });
}

function bookKey(fen: string): string {
  return fen.split(' ').slice(0, 4).join(' ');
}

/** Returns cached opening-book SAN moves for a FEN, if already queried this session. */
export function cachedBookMoves(fen: string): string[] | undefined {
  return bookCache.get(bookKey(fen));
}

/**
 * Fetches standard Lichess opening-book SAN moves for `fen` (2000+ rated games, ≥5% share, ≥100 games).
 * Reuses the serialized Lichess queue and caches results per position.
 */
export async function fetchBookMoves(
  fen: string,
  token: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const key = bookKey(fen);
  const hit = bookCache.get(key);
  if (hit) return hit;

  const explorer = await fetchLichessExplorer(
    {
      fen,
      token,
      ratings: [...BOOK_CONFIG.ratings],
      speeds: [...BOOK_CONFIG.speeds],
    },
    signal,
  );
  const moves = explorer.moves
    .filter(
      move => move.games >= BOOK_CONFIG.minGames && (move.frequency ?? 0) >= BOOK_CONFIG.minShare,
    )
    .map(move => move.san);
  if (bookCache.size >= CACHE_LIMIT) {
    const oldest = bookCache.keys().next().value;
    if (oldest !== undefined) bookCache.delete(oldest);
  }
  bookCache.set(key, moves);
  return moves;
}
