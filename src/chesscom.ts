/** Browser-direct Chess.com public archive loader (zero server egress). */
import { monthStart, parseChesscomGame, type RawChesscomGame } from '../shared/chesscom';
import type { ChesscomGame } from '../shared/protocol';

const API = 'https://api.chess.com/pub/player';
const PAGE_SIZE = 30;
const MAX_ARCHIVES = 4;
const CACHE_TTL_MS = 120_000;

const cache = new Map<string, { until: number; games: ChesscomGame[] }>();

/** Fetches a player's most recent standard Chess.com games directly from the browser. */
export async function fetchRecentChesscomGames(
  rawUsername: string,
  signal?: AbortSignal,
  refresh = false,
): Promise<ChesscomGame[]> {
  const username = rawUsername.trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,50}$/.test(username)) {
    throw new Error('Enter a valid chess.com username in Settings.');
  }

  const cached = cache.get(username);
  if (!refresh && cached && cached.until > Date.now()) return cached.games;

  const getJson = async <T>(url: string): Promise<T> => {
    const timeout = AbortSignal.timeout(12_000);
    const response = await fetch(url, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { Accept: 'application/json' },
    });
    if (response.status === 404)
      throw new Error(`No chess.com player named "${rawUsername.trim()}".`);
    if (response.status === 429) throw new Error('Chess.com rate limit — please wait a moment.');
    if (!response.ok) throw new Error(`Chess.com unavailable (HTTP ${response.status}).`);
    return (await response.json()) as T;
  };

  const { archives = [] } = await getJson<{ archives?: string[] }>(
    `${API}/${username}/games/archives`,
  );
  const months = [...archives].sort((a, b) => monthStart(b) - monthStart(a));

  const rawGames: RawChesscomGame[] = [];
  for (let i = 0; i < months.length && i < MAX_ARCHIVES && rawGames.length < PAGE_SIZE * 2; i++) {
    const { games = [] } = await getJson<{ games?: RawChesscomGame[] }>(months[i]);
    rawGames.push(...games);
  }

  rawGames.sort((a, b) => (b.end_time ?? 0) - (a.end_time ?? 0));
  const parsed = rawGames
    .flatMap(raw => parseChesscomGame(raw, username) ?? [])
    .slice(0, PAGE_SIZE);

  cache.set(username, { until: Date.now() + CACHE_TTL_MS, games: parsed });
  return parsed;
}
