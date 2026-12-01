import { useEffect, useState } from 'react';
import { Chess } from 'chess.js';
import type { SessionStatePatch } from '../../shared/session';
import {
  botOf,
  playerScore,
  poolOf,
  SPAR_POOL_LABELS,
  SPAR_POOLS,
  sparBotName,
  type SparGame,
  type SparGamesResponse,
  type SparTermination,
} from '../../shared/spar';
import { openingReached, sparOpening } from '../../shared/spar-openings';
import { sparApi } from '../api';
import { formatSparRating } from './SparControls';

type Filter = 'all' | 'ranked' | 'casual';

const ENDINGS: Record<SparTermination, string> = {
  checkmate: 'checkmate',
  stalemate: 'stalemate',
  repetition: 'repetition',
  'fifty-move': '50-move rule',
  insufficient: 'insufficient material',
  resigned: 'resigned',
  abandoned: 'abandoned',
  ended: 'ended early',
};

const botName = (game: SparGame) => sparBotName(botOf(game), game.botElo);

/** "vs 1. d4", or "1. e4 c5 (Sicilian) not reached" when the player left the line first. */
function openingDetail(game: SparGame): string | null {
  const opening = sparOpening(game.opening);
  if (!opening) return null;
  return openingReached(opening, game.moves) || game.moves.length < opening.line.length
    ? `vs ${opening.name}`
    : `${opening.name} not reached`;
}

/** PGN of the whole recorded line (with SetUp/FEN headers for a custom start). */
export function sparGamePgn(game: SparGame): string {
  const board = new Chess(game.startFen);
  board.setHeader('Event', game.mode === 'ranked' ? 'Ranked spar' : 'Casual spar');
  board.setHeader('Date', game.startedAt.slice(0, 10).replace(/-/g, '.'));
  board.setHeader('White', game.playerColor === 'white' ? 'You' : botName(game));
  board.setHeader('Black', game.playerColor === 'black' ? 'You' : botName(game));
  board.setHeader('Result', game.result);
  for (const san of game.moves) board.move(san);
  return board.pgn();
}

/** The session patch that loads a recorded spar game, facing the player's side. */
export function sparGamePatch(game: SparGame): Omit<SessionStatePatch, 'expectedVersion'> {
  const bot = botName(game);
  const kind = game.mode === 'ranked' ? 'Ranked' : 'Spar';
  return {
    pgn: sparGamePgn(game),
    orientation: game.playerColor,
    players:
      game.playerColor === 'white' ? { white: 'You', black: bot } : { white: bot, black: 'You' },
    title: `${kind} · You vs ${bot}${game.result === '*' ? '' : ` · ${game.result}`}`,
    notes: '',
    annotationScope: 'all',
  };
}

function ratingDelta(game: SparGame): string | null {
  const after = game.rating?.after;
  if (game.mode !== 'ranked' || !game.rating) return null;
  if (!game.rated) return 'unrated';
  if (!after) return null;
  const delta = Math.round(after.rating) - Math.round(game.rating.before.rating);
  return `${delta >= 0 ? '+' : '−'}${Math.abs(delta)}`;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Load dialog tab listing the owner's recorded spar games, ranked and casual. */
export function SparGamesTab({
  submitting,
  onLoadGame,
}: {
  submitting: boolean;
  onLoadGame: (game: SparGame) => void;
}) {
  const [data, setData] = useState<SparGamesResponse | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>('all');

  useEffect(() => {
    let alive = true;
    sparApi
      .list()
      .then(response => {
        if (alive) setData(response);
      })
      .catch(caught => {
        if (alive) setError(caught instanceof Error ? caught.message : 'Could not load games.');
      });
    return () => {
      alive = false;
    };
  }, []);

  const games = (data?.games ?? []).filter(game => filter === 'all' || game.mode === filter);

  return (
    <div className="load-chesscom load-spar">
      <div className="load-chesscom-bar">
        <span className="label">
          {data
            ? SPAR_POOLS.filter(pool => pool === 'maia3' || data.ratings[pool].games > 0)
                .map(
                  pool =>
                    `${SPAR_POOL_LABELS[pool]} ${formatSparRating(data.ratings[pool])} · ${data.ratings[pool].games} rated`,
                )
                .join('  ·  ')
            : 'Your spar games'}
        </span>
        <div className="spar-segmented load-spar-filter" role="group" aria-label="Show">
          {(['all', 'ranked', 'casual'] as const).map(value => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {value === 'all' ? 'All' : value === 'ranked' ? 'Ranked' : 'Casual'}
            </button>
          ))}
        </div>
      </div>
      <div className="load-games-list">
        {error ? (
          <p className="repertoire-note">{error}</p>
        ) : !data ? (
          <p className="repertoire-note">Loading your spar games…</p>
        ) : !games.length ? (
          <p className="repertoire-note">
            {filter === 'all'
              ? 'No spar games yet. Start one with Spar under the board.'
              : `No ${filter} games yet.`}
          </p>
        ) : (
          games.map(game => {
            const score = playerScore(game);
            const outcome = score === null ? '–' : score === 1 ? 'W' : score === 0 ? 'L' : '½';
            const outcomeClass =
              score === null ? 'open' : score === 1 ? 'w' : score === 0 ? 'l' : '½';
            const played = game.moves.length - game.startPly;
            const delta = ratingDelta(game);
            const details = [
              game.playerColor,
              openingDetail(game),
              botOf(game) === 'fallback'
                ? game.lichessExplorer === false
                  ? 'fallback bot, no Lichess book'
                  : 'fallback bot'
                : null,
              game.startPly > 0 ? `from move ${Math.floor(game.startPly / 2) + 1}` : null,
              `${Math.ceil(played / 2)} move${Math.ceil(played / 2) === 1 ? '' : 's'}`,
              game.status === 'playing'
                ? 'in progress'
                : game.termination
                  ? ENDINGS[game.termination]
                  : null,
            ].filter(Boolean);
            return (
              <button
                key={game.id}
                type="button"
                className="load-game-row"
                disabled={submitting}
                onClick={() => onLoadGame(game)}
              >
                <span className={`load-outcome is-${outcomeClass}`}>{outcome}</span>
                <span className="load-game-main">
                  <strong>
                    vs {botName(game)}
                    {game.mode === 'ranked' && (
                      <span className={`load-spar-badge is-${poolOf(game)}`}>
                        {poolOf(game) === 'fallback' ? 'Ranked · fallback pool' : 'Ranked'}
                      </span>
                    )}
                    {delta && (
                      <span
                        className={`load-spar-delta ${delta.startsWith('+') ? 'is-up' : delta === 'unrated' ? '' : 'is-down'}`}
                      >
                        {delta}
                      </span>
                    )}
                  </strong>
                  <small>{details.join(' · ')}</small>
                </span>
                <span className="label">{formatDate(game.startedAt)}</span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
