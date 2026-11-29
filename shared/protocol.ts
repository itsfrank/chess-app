/** Shared types and constants used by both browser client and backend. */
import type { Square } from 'chess.js';

export type PlayerColor = 'white' | 'black';
export type Annotation = { id: string; from: Square; to: Square; color: string };

export type AuthRole = 'owner' | 'member';
export type AuthMethod = 'session' | 'key';

export type MeInfo = {
  id: string;
  user: string;
  email: string;
  role: AuthRole;
  authMethod: AuthMethod;
  devMode: boolean;
};

/** Engine scores are always normalized to White's perspective. */
export type Evaluation =
  { type: 'cp'; value: number } | { type: 'mate'; value: number; winner?: PlayerColor };

/** Single-position engine verdict used to classify a move as Book/Great/Best/…/Blunder. */
export type PositionEval = {
  evaluation: Evaluation;
  /** Engine's top move in SAN, or null at game over. */
  best: string | null;
  /** Evaluation of the engine's second-best move, used to detect only-move "Great" moves. */
  second?: Evaluation;
};

export type Candidate = {
  move: string;
  san: string;
  evaluation: Evaluation;
  continuation: string[];
  depth: number;
};

export type Analysis = {
  fen: string;
  perspective: 'white';
  depth: number;
  evaluation: Evaluation;
  moves: Candidate[];
};

/** Lichess explorer rating buckets; each runs up to the next bucket. */
export const RATING_BUCKETS = [0, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500] as const;
export const EXPLORER_SPEEDS = [
  'ultraBullet',
  'bullet',
  'blitz',
  'rapid',
  'classical',
  'correspondence',
] as const;
export type ExplorerSpeed = (typeof EXPLORER_SPEEDS)[number];

export type ExplorerMove = {
  uci: string;
  san: string;
  games: number;
  frequency: number | null;
  whiteWins: number;
  draws: number;
  blackWins: number;
  averageRating: number | null;
};

export type ExplorerResult = {
  fen: string;
  totalGames: number;
  opening: { eco: string; name: string } | null;
  moves: ExplorerMove[];
  otherGames: number;
};

export type ChesscomPlayer = { name: string; rating: number | null };
export type GameResult = '1-0' | '0-1' | '1/2-1/2';

export type ChesscomGame = {
  url: string;
  playedAt: string;
  white: ChesscomPlayer;
  black: ChesscomPlayer;
  playerColor: PlayerColor;
  result: GameResult;
  termination: string;
  timeClass: string;
  timeControl: string;
  opening: string | null;
  pgn: string;
  moves: string[];
};

export type UserSettings = {
  chesscomUsername: string;
  /** Read-only Lichess personal access token synced for browser-direct Explorer queries. */
  lichessToken: string;
  /** Opt-in: allow scoped frk.gg agent API keys to fetch `lichessToken` via `GET /api/lichess-token`. */
  shareLichessTokenWithAgents: boolean;
  engineEnabled: boolean;
  engineDepth: number;
  explorerRatings: number[];
  explorerSpeeds: ExplorerSpeed[];
};

export const ENGINE_DEPTH_LIMITS = { min: 10, max: 24 } as const;

export const DEFAULT_USER_SETTINGS: UserSettings = {
  chesscomUsername: '',
  lichessToken: '',
  shareLichessTokenWithAgents: false,
  engineEnabled: true,
  engineDepth: 18,
  explorerRatings: [...RATING_BUCKETS],
  explorerSpeeds: [...EXPLORER_SPEEDS],
};
