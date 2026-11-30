import { Chess, type PieceSymbol, type Square } from 'chess.js';
import type { PlayerColor } from '../shared/protocol';

export const WHITE_PREVIEW_COLOR = '#3b82f6';
export const BLACK_PREVIEW_COLOR = '#ea580c';
export const SQUARE_PREVIEW_COLOR = '#f59e0b';

export const previewColorForSide = (side: PlayerColor): string =>
  side === 'white' ? WHITE_PREVIEW_COLOR : BLACK_PREVIEW_COLOR;

/**
 * Replays `moves` (SAN) from `fen` and builds `PreviewArrow[]` with alternating White/Black colors
 * (blue/orange) and 1-based step badges whenever two or more moves are included.
 */
export function previewMovesFromFen(fen: string, moves: readonly string[]): PreviewArrow[] {
  if (moves.length === 0) return [];
  let board: Chess;
  try {
    board = new Chess(fen);
  } catch {
    return [];
  }
  const arrows: PreviewArrow[] = [];
  const multi = moves.length >= 2;
  for (let i = 0; i < moves.length; i++) {
    try {
      const moved = board.move(moves[i]!);
      const side: PlayerColor = moved.color === 'w' ? 'white' : 'black';
      arrows.push({
        from: moved.from,
        to: moved.to,
        color: previewColorForSide(side),
        side,
        san: moved.san,
        piece: moved.piece,
        ...(multi ? { step: i + 1 } : {}),
      });
    } catch {
      break;
    }
  }
  return arrows;
}

export type PreviewArrow = {
  from: Square;
  to: Square;
  color: string;
  side: PlayerColor;
  san: string;
  /** Moving piece type, used to draw a phantom piece if the origin square doesn't hold it yet. */
  piece?: PieceSymbol;
  /** 1-based step number when displaying a multi-move sequence. */
  step?: number;
  /** True for connecting lead-in moves prepended from the parent anchor position on hover. */
  setup?: boolean;
};

export type PreviewHighlight = {
  square: Square;
  color: string;
};

export type ProseMentionKind = 'move' | 'line' | 'plan' | 'square';

export type ProseExploreTarget = {
  /** Base FEN where `moves` starts. */
  baseFen: string;
  /** Mainline ply corresponding to `baseFen`. */
  basePly: number;
  /** Full canonical SAN sequence from `baseFen` (includes any contextual prefix moves). */
  moves: string[];
  /** 1-based step to jump to immediately when clicked (first move of the clicked text). */
  startStep: number;
  /** Matching server sidebar line id when this sequence belongs to `state.lines`. */
  lineId?: string;
};

export type ProseMention = {
  kind: ProseMentionKind;
  /** Exact matched text slice from the source prose. */
  raw: string;
  start: number;
  end: number;
  /** Canonical SAN moves in the mention (empty for square mentions). */
  moves: string[];
  /** Arrows to render on the board while hovered/tapped. */
  arrows: PreviewArrow[];
  /** Square highlights to render on the board while hovered/tapped (for square mentions). */
  highlights?: PreviewHighlight[];
  /** Exact origin FEN where `arrows` apply (for live off-board hover preview). */
  fen?: string;
  /** Connecting SAN moves from `context.baseFen` to `fen` when resolved via rolling context. */
  prefixMoves?: string[];
  /** True when clicking explores this two-player line on the board. */
  clickable: boolean;
  /** Exploration target for clickable two-player lines. */
  explore?: ProseExploreTarget;
  /** Compact display label for the sideline preview bar. */
  label: string;
};

export type ProseContextLine = {
  id: string;
  baseFen: string;
  basePly: number;
  moves: readonly string[];
};

export type ProsePositionContext = {
  baseFen: string;
  basePly: number;
  /** Optional reply-level root FEN when a section overrides `baseFen` via a `<!-- pos: ... -->` directive. */
  rootBaseFen?: string;
  startFen?: string;
  moves?: readonly string[];
  lines?: readonly ProseContextLine[];
};

export type PositionSnapshot = {
  fen: string;
  moveNumber: number;
  turn: 'w' | 'b';
  baseFen: string;
  basePly: number;
  prefixMoves: string[];
  lineId?: string;
  /** Lower is higher priority: 0 = rolling paragraph, 1 = anchor baseFen, 2 = mainline, 3 = sidebar line. */
  priority: number;
};

type RawToken = {
  raw: string;
  start: number;
  end: number;
  san: string;
  moveNumber: number | null;
  sideHint: 'w' | 'b' | null;
  /** True when the token is a bare `[a-h][1-8]` coordinate with no move number, ellipsis, piece, or capture. */
  isBareCoord: boolean;
  /** Context cue for bare coordinates: 'square' (e.g. "eyeing d3"), 'move' (e.g. "plays e4"), or null. */
  bareHint: 'square' | 'move' | null;
};

/**
 * Matches a single chess SAN token with optional move-number/ellipsis prefix (`7. dxe5`, `7...Nf6`, `...Re8`, `Nc3`, `O-O`, `0-0`, `Qxf7#`).
 */
const TOKEN_SOURCE = String.raw`(?:(?<![A-Za-z0-9_])(?:(\d+)\s*(\.{3}|…|\.)\s*|(\.{3}|…)\s*)?)((?:O-O-O|O-O|0-0-0|0-0|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?)(?:[!?]{1,2})?(?![A-Za-z0-9_])`;

const BARE_SQUARE = /^[a-h][1-8]$/;
const PIECE_MOVE_HINT = /[KQRBN][a-h]?[1-8]?x?[a-h][1-8]/;

/** Strips check/mate/eval marks so `Qxa1`, `Qxa1+`, and `Qxa1!` share a lookup key. */
function stripSanMarks(san: string): string {
  return san.replace(/[+#!?]+$/, '');
}

/** Reply-wide index of legally resolved move arrows, keyed by mark-stripped SAN. */
export type KnownReplyArrows = Map<string, { white?: PreviewArrow; black?: PreviewArrow }>;

/** True when `text` contains an explicit piece-move token worth retrying once reply arrows are known. */
export function hasPieceMoveToken(text: string): boolean {
  return PIECE_MOVE_HINT.test(text);
}

/** Records legally resolved arrows from `mentions` for fallback resolution of hypothetical/blocked mentions. */
export function recordKnownArrows(
  known: KnownReplyArrows,
  mentions: readonly ProseMention[],
): void {
  for (const mention of mentions) {
    for (const arrow of mention.arrows) {
      const key = stripSanMarks(arrow.san);
      const entry = known.get(key) ?? {};
      if (!entry[arrow.side]) {
        entry[arrow.side] = {
          from: arrow.from,
          to: arrow.to,
          color: arrow.color,
          side: arrow.side,
          san: arrow.san,
          ...(arrow.piece ? { piece: arrow.piece } : {}),
        };
      }
      known.set(key, entry);
    }
  }
}

function lookupKnownArrow(
  known: KnownReplyArrows | undefined,
  san: string,
  sideHint: 'w' | 'b' | null,
): PreviewArrow | null {
  if (!known || known.size === 0) return null;
  const entry = known.get(stripSanMarks(san));
  if (!entry) return null;
  if (sideHint === 'w') return entry.white ?? null;
  if (sideHint === 'b') return entry.black ?? null;
  if (entry.white && !entry.black) return entry.white;
  if (entry.black && !entry.white) return entry.black;
  return null;
}
const MOVE_CUE_BEFORE =
  /\b(?:play|plays|played|playing|push|pushes|pushed|pushing|advance|advances|try|tries|tried|meet|meets|after|with|allows|allow|allowing|stops|stop|stopping|prevents|prevent|kills|kill|blunders?\s+to|loses?\s+to|answers?\s+with)\s+(?:the\s+)?(?:pawn\s+)?(?:move\s+)?(?:[a-h][1-8]\s*(?:,|\/|\bor\b|\band\b)\s*)*$/i;
const SQUARE_NOUN_AFTER =
  /^(?:\s*(?:\/|,|\band\b|\bor\b)\s*[a-h][1-8])*(?:\s+|-)(?:square|squares|outpost|outposts|hole|holes|point|points|pawn|pawns|knight|knights|bishop|bishops|rook|rooks|queen|queens|king|kings|diagonal|diagonals|file|files|rank|ranks|weakness|weaknesses|complex)\b/i;
const SQUARE_CUE_BEFORE =
  /\b(?:eyeing|eying|eyes|eye|targeting|targets|target|pressuring|pressures|pressure|controlling|controls|control|occupying|occupies|occupy|weak|strong|soft|tender|vulnerable|undefended|hanging|loose|hole\s+on|outpost\s+on|landing\s+on|lands\s+on|land\s+on|hop\s+into|hops\s+into|sits\s+on|sitting\s+on|guards|guarding|guard|defends|defending|defend|attacks|attacking|attack|hits|hitting|hit|dominates|dominating|dominate|around|over|into|onto|toward|towards|from|on|at|your|white's|black's|the)\s+(?:weak\s+|strong\s+|soft\s+|open\s+|backward\s+|isolated\s+)?(?:[a-h][1-8]\s*(?:,|\/|\band\b|\bor\b)\s*)*$/i;

const ARROW_CONNECTOR = /^\s*(?:→|->|=>|⇒|\+)\s*$/;
const HYPHEN_CONNECTOR = /^[-–]$/;
const THEN_CONNECTOR = /^\s*(?:,\s*)?then\s+$/i;
const SPACE_CONNECTOR = /^\s+$/;
const COMMA_CONNECTOR = /^\s*,\s*$/;
const COMMA_AND_CONNECTOR = /^\s*,\s+and\s+$/i;
const OR_WORD = /\bor\b/i;

function normalizeSanToken(san: string): string {
  if (san.startsWith('0-0-0')) return `O-O-O${san.slice(5)}`;
  if (san.startsWith('0-0')) return `O-O${san.slice(3)}`;
  return san;
}

function fenMoveInfo(fen: string): { moveNumber: number; turn: 'w' | 'b' } {
  const parts = fen.split(' ');
  return {
    turn: parts[1] === 'b' ? 'b' : 'w',
    moveNumber: Number(parts[5]) || 1,
  };
}

function flipFenTurn(fen: string, target: 'w' | 'b'): string {
  const parts = fen.split(' ');
  parts[1] = target;
  parts[3] = '-';
  return parts.join(' ');
}

function loadBoard(fen: string): Chess | null {
  try {
    return new Chess(fen);
  } catch {
    try {
      const game = new Chess();
      game.load(fen, { skipValidation: true });
      return game;
    } catch {
      return null;
    }
  }
}

/*
 * Move resolution cache.
 *
 * Prose parsing tries every SAN token against many candidate positions (anchor, every mainline
 * ply, every sidebar-line ply, with both sides to move), and nearly all of those attempts fail.
 * Building a chess.js board and calling `move()` for each attempt made a single long reply cost
 * hundreds of milliseconds. Results depend only on (FEN, SAN), so they are memoized here, and a
 * per-FEN index of legal destination squares rejects impossible tokens without calling `move()`.
 */
/**
 * Bounded memo: once `limit` is reached the oldest ~10% is dropped (Map keeps insertion order).
 * Limits are per cache and sized from a 50-reply, 24-line session (~1.2k positions indexed,
 * ~5k move attempts, ~40 line replays), so a few sessions' working sets fit without thrashing
 * while heavier entries stay capped at a few MB in a long-lived tab.
 */
function remember<K, V>(cache: Map<K, V>, limit: number, key: K, value: V): V {
  if (cache.size >= limit) {
    let drop = Math.ceil(limit / 10);
    for (const k of cache.keys()) {
      cache.delete(k);
      if (--drop <= 0) break;
    }
  }
  cache.set(key, value);
  return value;
}

type MoveHit = {
  from: Square;
  to: Square;
  san: string;
  piece: PieceSymbol;
  color: 'w' | 'b';
  /** FEN after the move. */
  after: string;
};

/** Legal destination squares in a position: any piece (`to`), and per piece letter (`Nf3`). */
type LegalIndex = { tos: Set<string>; pieceTos: Set<string> };

const normalizedFenCache = new Map<string, string | null>();
const legalIndexCache = new Map<string, LegalIndex | null>();
const moveCache = new Map<string, MoveHit | null>();
const lineReplayCache = new Map<string, LineReplay>();
const NORMALIZED_FEN_LIMIT = 2_000;
const LEGAL_INDEX_LIMIT = 6_000;
const MOVE_LIMIT = 25_000;
const LINE_REPLAY_LIMIT = 500;

/** chess.js-normalized FEN (or null when the FEN cannot be loaded at all). */
function normalizeFen(fen: string): string | null {
  const cached = normalizedFenCache.get(fen);
  if (cached !== undefined) return cached;
  return remember(normalizedFenCache, NORMALIZED_FEN_LIMIT, fen, loadBoard(fen)?.fen() ?? null);
}

const SAN_DEST = /([a-h][1-8])(?:=?[QRBNqrbn])?[+#]?[!?]*$/;
const FILES = 'abcdefgh';
const RANKS = '87654321';

/** Index built from chess.js's private generator, or null if its shape is not the expected one. */
function internalIndex(board: Chess): LegalIndex | null {
  // chess.js's internal generator skips SAN (which plays every move to test for check and mate),
  // several times cheaper than `moves()`.
  const internal = (board as unknown as { _moves?: (options: { legal: boolean }) => unknown })
    ._moves;
  const raw = typeof internal === 'function' ? internal.call(board, { legal: true }) : null;
  if (
    !Array.isArray(raw) ||
    !raw.every(
      (m: { to?: unknown; piece?: unknown }) =>
        typeof m.to === 'number' && typeof m.piece === 'string',
    )
  ) {
    return null;
  }
  const tos = new Set<string>();
  const pieceTos = new Set<string>();
  for (const move of raw as { to: number; piece: string }[]) {
    // 0x88 square index → algebraic (castling moves already target the king's square).
    const to = `${FILES[move.to & 15]}${RANKS[move.to >> 4]}`;
    tos.add(to);
    pieceTos.add(`${move.piece.toUpperCase()}${to}`);
  }
  return { tos, pieceTos };
}

/** Index built from the public SAN list. */
function sanIndex(board: Chess): LegalIndex {
  const tos = new Set<string>();
  const pieceTos = new Set<string>();
  for (const move of board.moves({ verbose: false }) as string[]) {
    if (move.startsWith('O-O')) {
      // Castling also parses from long algebraic (`e1g1`, `Ke1g1`), so index the king's target.
      const rank = board.turn() === 'w' ? '1' : '8';
      const to = `${move.startsWith('O-O-O') ? 'c' : 'g'}${rank}`;
      tos.add(to);
      pieceTos.add(`K${to}`);
      continue;
    }
    const dest = SAN_DEST.exec(move)?.[1];
    if (!dest) continue;
    tos.add(dest);
    pieceTos.add(`${/^[KQRBN]/.test(move) ? move[0] : 'P'}${dest}`);
  }
  return { tos, pieceTos };
}

const sameSet = (a: Set<string>, b: Set<string>) =>
  a.size === b.size && [...a].every(x => b.has(x));

/**
 * Whether the private generator still decodes as 0x88. Checked once against the public API on a
 * position with castling, captures and promotions, so a chess.js release that changes the
 * encoding (or drops `_moves`) falls back to `sanIndex` instead of silently rejecting real moves.
 */
let internalIndexTrusted: boolean | undefined;
function trustInternalIndex(): boolean {
  if (internalIndexTrusted === undefined) {
    const probe = new Chess('r3k2r/1P3ppp/8/3pP3/8/8/5PPP/R3K2R w KQkq d6 0 1');
    const fast = internalIndex(probe);
    const slow = sanIndex(probe);
    internalIndexTrusted =
      !!fast && sameSet(fast.tos, slow.tos) && sameSet(fast.pieceTos, slow.pieceTos);
  }
  return internalIndexTrusted;
}

function legalIndex(fen: string): LegalIndex | null {
  const cached = legalIndexCache.get(fen);
  if (cached !== undefined) return cached;
  const board = loadBoard(fen);
  const index = board
    ? ((trustInternalIndex() ? internalIndex(board) : null) ?? sanIndex(board))
    : null;
  return remember(legalIndexCache, LEGAL_INDEX_LIMIT, fen, index);
}

/**
 * Cheap, conservative legality check: false only when chess.js `move(san)` would certainly fail.
 * chess.js (strict or permissive) always resolves a token to a move landing on the token's final
 * square, and an uppercase leading piece letter restricts the moving piece type.
 */
function mightBeLegal(fen: string, san: string): boolean {
  const index = legalIndex(fen);
  if (!index) return false;
  if (/^[O0]-[O0]/.test(san)) {
    const rank = fenMoveInfo(fen).turn === 'w' ? '1' : '8';
    return index.tos.has(`${/^[O0]-[O0]-[O0]/.test(san) ? 'c' : 'g'}${rank}`);
  }
  const dest = SAN_DEST.exec(san)?.[1];
  if (!dest) return true;
  if (!index.tos.has(dest)) return false;
  return /^[KQRBN]/.test(san) ? index.pieceTos.has(`${san[0]}${dest}`) : true;
}

/** Memoized equivalent of `loadBoard(fen).move(san)`, returning null when illegal. */
function tryMove(fen: string, san: string): MoveHit | null {
  const key = `${fen}|${san}`;
  const cached = moveCache.get(key);
  if (cached !== undefined) return cached;
  let hit: MoveHit | null = null;
  if (mightBeLegal(fen, san)) {
    const board = loadBoard(fen);
    if (board) {
      try {
        const moved = board.move(san);
        hit = {
          from: moved.from,
          to: moved.to,
          san: moved.san,
          piece: moved.piece,
          color: moved.color,
          after: board.fen(),
        };
      } catch {
        hit = null;
      }
    }
  }
  return remember(moveCache, MOVE_LIMIT, key, hit);
}

type LineReplay = {
  /** `[base, after move 1, after move 2, …]`, stopping at the first illegal move. */
  fens: readonly string[];
  /** Canonical SAN of each move that was played (`fens.length - 1` entries). */
  sans: readonly string[];
};

const EMPTY_REPLAY: LineReplay = { fens: [], sans: [] };

/** Memoized replay of `moves` from `baseFen` (chess.js-normalized); unloadable bases are empty. */
function replayLine(baseFen: string, moves: readonly string[]): LineReplay {
  const key = `${baseFen}|${moves.join(' ')}`;
  const cached = lineReplayCache.get(key);
  if (cached) return cached;
  let fen = normalizeFen(baseFen);
  if (fen === null) return remember(lineReplayCache, LINE_REPLAY_LIMIT, key, EMPTY_REPLAY);
  const fens: string[] = [fen];
  const sans: string[] = [];
  for (const san of moves) {
    const hit = tryMove(fen, san);
    if (!hit) break;
    fen = hit.after;
    fens.push(fen);
    sans.push(hit.san);
  }
  return remember(lineReplayCache, LINE_REPLAY_LIMIT, key, { fens, sans });
}

/** Longest connecting lead-in (in plies) drawn as setup arrows before a hovered continuation. */
export const MAX_SETUP_PLIES = 4;

/**
 * Connecting "setup" arrows for `moves` played from `fromFen`, or `null` unless every move is legal,
 * the sequence is 1..`MAX_SETUP_PLIES` plies long, and it lands exactly on `expectedFen`. Used to draw
 * the lead-in (e.g. `4. b3`) on a board parked at a section anchor (e.g. `3...b5`) when hovering a
 * continuation that starts after it (e.g. `4...bxc4 5. bxc4`).
 */
export function previewSetupArrows(
  fromFen: string,
  moves: readonly string[],
  expectedFen: string,
): PreviewArrow[] | null {
  if (moves.length === 0 || moves.length > MAX_SETUP_PLIES) return null;
  const { fens, sans } = replayLine(fromFen, moves);
  if (sans.length !== moves.length) return null;
  const target = normalizeFen(expectedFen);
  if (target === null || fens[fens.length - 1] !== target) return null;
  return previewMovesFromFen(fens[0]!, sans).map(arrow => ({ ...arrow, setup: true }));
}

/**
 * Moves leading from `fromFen` to `toFen` when `toFen`'s path (`toStartFen` + `toMoves`) passes
 * through `fromFen`, or `null` if it doesn't. Lets a silent inline `<!-- pos: ... -->` hint stay
 * attached to its enclosing section when it is just a short continuation of that section's anchor.
 */
export function connectingMoves(
  fromFen: string,
  toStartFen: string,
  toMoves: readonly string[],
): string[] | null {
  const from = normalizeFen(fromFen);
  if (from === null) return null;
  const { fens, sans } = replayLine(toStartFen, toMoves);
  if (sans.length !== toMoves.length) return null;
  const idx = fens.lastIndexOf(from);
  return idx < 0 ? null : sans.slice(idx);
}

/** Builds deduplicated static position snapshots from the anchor position, mainline plies, and sidebar lines. */
export function buildPositionSnapshots(context: ProsePositionContext): PositionSnapshot[] {
  const byFen = new Map<string, PositionSnapshot>();
  const add = (snap: PositionSnapshot) => {
    const existing = byFen.get(snap.fen);
    if (!existing || snap.priority < existing.priority) {
      byFen.set(snap.fen, snap);
    }
  };

  const norm = normalizeFen(context.baseFen);
  if (norm !== null) {
    const info = fenMoveInfo(norm);
    add({
      fen: norm,
      moveNumber: info.moveNumber,
      turn: info.turn,
      baseFen: norm,
      basePly: context.basePly,
      prefixMoves: [],
      priority: 1,
    });
  }

  if (context.startFen && context.moves && context.moves.length > 0) {
    const { fens } = replayLine(context.startFen, context.moves);
    fens.forEach((fen, ply) => {
      const info = fenMoveInfo(fen);
      add({
        fen,
        moveNumber: info.moveNumber,
        turn: info.turn,
        baseFen: fen,
        basePly: ply,
        prefixMoves: [],
        priority: 2,
      });
    });
  }

  for (const line of context.lines ?? []) {
    const { fens, sans } = replayLine(line.baseFen, line.moves);
    if (fens.length === 0) continue;
    const baseNorm = fens[0]!;
    // One snapshot per position before each played move, plus the position where the line ends
    // (or stops at its first illegal move).
    fens.forEach((fen, i) => {
      const info = fenMoveInfo(fen);
      add({
        fen,
        moveNumber: info.moveNumber,
        turn: info.turn,
        baseFen: baseNorm,
        basePly: line.basePly,
        prefixMoves: sans.slice(0, i),
        lineId: line.id,
        priority: 3,
      });
    });
  }

  return [...byFen.values()].sort((a, b) => a.priority - b.priority);
}

function advanceSnapshot(
  snap: PositionSnapshot,
  moves: readonly string[],
  resultingFen: string,
  lineId?: string,
): PositionSnapshot {
  const info = fenMoveInfo(resultingFen);
  return {
    fen: resultingFen,
    moveNumber: info.moveNumber,
    turn: info.turn,
    baseFen: snap.baseFen,
    basePly: snap.basePly,
    prefixMoves: [...snap.prefixMoves, ...moves],
    lineId: lineId ?? snap.lineId,
    priority: 0,
  };
}

function matchingSidebarLineId(
  snap: PositionSnapshot,
  playedMoves: readonly string[],
  lines: readonly ProseContextLine[],
): { lineId: string; startStep: number } | null {
  for (const line of lines) {
    if (snap.lineId && line.id !== snap.lineId) continue;
    const { fens } = replayLine(line.baseFen, line.moves);
    // `fens[k]` is the position before line move k; the replay stops at the first illegal move.
    for (let k = 0; k <= line.moves.length - playedMoves.length && k < fens.length; k++) {
      if (fens[k] !== snap.fen) continue;
      let matches = true;
      for (let i = 0; i < playedMoves.length; i++) {
        if (line.moves[k + i] !== playedMoves[i]) {
          matches = false;
          break;
        }
      }
      if (matches) return { lineId: line.id, startStep: k + 1 };
    }
  }
  return null;
}

function orderCandidatesForToken(
  token: RawToken,
  allSnapshots: readonly PositionSnapshot[],
  recentSnapshots: readonly PositionSnapshot[],
): PositionSnapshot[] {
  const seen = new Set<string>();
  const ordered: PositionSnapshot[] = [];
  const push = (snap: PositionSnapshot) => {
    const key = `${snap.fen}|${snap.lineId ?? ''}|${snap.prefixMoves.length}`;
    if (seen.has(key)) return;
    seen.add(key);
    ordered.push(snap);
  };

  const activeLineIds = new Set(
    recentSnapshots.map(s => s.lineId).filter((id): id is string => Boolean(id)),
  );
  const expectedTurn = token.sideHint;

  // 1. Exact (moveNumber, turn) match when an explicit move number is given (e.g., "5. b6", "6. e4", "7...g6", "8. Nd2").
  if (token.moveNumber !== null) {
    const matchesMove = (s: PositionSnapshot) =>
      s.moveNumber === token.moveNumber && (!expectedTurn || s.turn === expectedTurn);

    for (const s of recentSnapshots) if (matchesMove(s)) push(s);
    // If this bullet/paragraph already established a specific line (e.g. a Benko quiz line),
    // prefer matching move numbers from that line before falling back to an unrelated anchor.
    if (activeLineIds.size > 0) {
      for (const s of allSnapshots) {
        if (s.priority === 3 && s.lineId && activeLineIds.has(s.lineId) && matchesMove(s)) push(s);
      }
    }
    for (const s of allSnapshots) if (s.priority === 1 && matchesMove(s)) push(s);
    for (const s of allSnapshots) if (s.priority === 2 && matchesMove(s)) push(s);
    for (const s of allSnapshots) if (s.priority === 3 && matchesMove(s)) push(s);
  }

  // 2. Rolling paragraph contexts & active line positions, then anchor baseFen, then remaining snapshots.
  if (activeLineIds.size > 0) {
    for (const s of recentSnapshots) push(s);
    for (const s of allSnapshots) {
      if (s.priority === 3 && s.lineId && activeLineIds.has(s.lineId)) push(s);
    }
    for (const s of allSnapshots) if (s.priority === 1) push(s);
  } else {
    for (const s of allSnapshots) if (s.priority === 1) push(s);
    for (const s of recentSnapshots) push(s);
  }
  for (const s of allSnapshots) push(s);

  return ordered;
}

function trySingleMoveOnSnapshot(
  snap: PositionSnapshot,
  san: string,
  sideHint: 'w' | 'b' | null,
  allowFlip: boolean,
): {
  from: Square;
  to: Square;
  san: string;
  piece: PieceSymbol;
  side: PlayerColor;
  legalOnTurn: boolean;
  nextFen: string;
} | null {
  const currentTurn = snap.turn;
  const otherTurn: 'w' | 'b' = currentTurn === 'w' ? 'b' : 'w';

  const order: ('w' | 'b')[] = allowFlip
    ? sideHint === otherTurn
      ? [otherTurn, currentTurn]
      : [currentTurn, otherTurn]
    : !sideHint || sideHint === currentTurn
      ? [currentTurn]
      : [];

  for (const turn of order) {
    const hit = tryMove(turn === currentTurn ? snap.fen : flipFenTurn(snap.fen, turn), san);
    if (!hit) continue;
    return {
      from: hit.from,
      to: hit.to,
      san: hit.san,
      piece: hit.piece,
      side: turn === 'w' ? 'white' : 'black',
      legalOnTurn: turn === currentTurn,
      nextFen: hit.after,
    };
  }
  return null;
}

/** Tries playing `tokens` as an alternating two-player line from `snap`. */
function tryAlternatingLineOnSnapshot(
  snap: PositionSnapshot,
  tokens: readonly RawToken[],
  allowFlippedStart: boolean,
): {
  moves: string[];
  arrows: PreviewArrow[];
  legalFromSnapTurn: boolean;
  endFen: string;
} | null {
  if (tokens.length < 2) return null;
  const currentTurn = snap.turn;
  const otherTurn: 'w' | 'b' = currentTurn === 'w' ? 'b' : 'w';

  const firstHint = tokens[0]!.sideHint;
  const candidates: ('w' | 'b')[] = allowFlippedStart
    ? firstHint === otherTurn
      ? [otherTurn, currentTurn]
      : [currentTurn, otherTurn]
    : [currentTurn];

  for (const startTurn of candidates) {
    let fen = startTurn === currentTurn ? snap.fen : flipFenTurn(snap.fen, startTurn);
    const moves: string[] = [];
    const arrows: PreviewArrow[] = [];
    let ok = true;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      const expectedTurn = fenMoveInfo(fen).turn;
      if (tok.sideHint && tok.sideHint !== expectedTurn) {
        ok = false;
        break;
      }
      const hit = tryMove(fen, tok.san);
      if (!hit) {
        ok = false;
        break;
      }
      const side: PlayerColor = expectedTurn === 'w' ? 'white' : 'black';
      moves.push(hit.san);
      arrows.push({
        from: hit.from,
        to: hit.to,
        color: previewColorForSide(side),
        side,
        san: hit.san,
        piece: hit.piece,
        step: i + 1,
      });
      fen = hit.after;
    }

    if (ok && moves.length >= 2) {
      return {
        moves,
        arrows,
        legalFromSnapTurn: startTurn === currentTurn,
        endFen: fen,
      };
    }
  }
  return null;
}

/** Tries playing `tokens` as consecutive moves by the SAME player (multi-move plan / threat). */
function trySameSidePlanOnSnapshot(
  snap: PositionSnapshot,
  tokens: readonly RawToken[],
): { moves: string[]; arrows: PreviewArrow[] } | null {
  if (tokens.length < 2) return null;
  const currentTurn = snap.turn;
  const otherTurn: 'w' | 'b' = currentTurn === 'w' ? 'b' : 'w';

  const explicitSides = new Set(tokens.map(t => t.sideHint).filter((s): s is 'w' | 'b' => !!s));
  if (explicitSides.size > 1) return null;

  // Repeated identical move number (e.g. "3. Nc3, 3. Nf3") indicates alternatives, not a sequence.
  const seenNumbers = new Set<number>();
  for (const tok of tokens) {
    if (tok.moveNumber !== null) {
      if (seenNumbers.has(tok.moveNumber)) return null;
      seenNumbers.add(tok.moveNumber);
    }
  }

  const hinted = explicitSides.size === 1 ? [...explicitSides][0]! : null;
  const order: ('w' | 'b')[] = hinted ? [hinted] : [currentTurn, otherTurn];

  for (const sideTurn of order) {
    let workingFen = flipFenTurn(snap.fen, sideTurn);
    const moves: string[] = [];
    const arrows: PreviewArrow[] = [];
    const side: PlayerColor = sideTurn === 'w' ? 'white' : 'black';
    const color = previewColorForSide(side);
    let ok = true;

    for (let i = 0; i < tokens.length; i++) {
      const hit = tryMove(workingFen, tokens[i]!.san);
      if (!hit) {
        ok = false;
        break;
      }
      moves.push(hit.san);
      arrows.push({
        from: hit.from,
        to: hit.to,
        color,
        side,
        san: hit.san,
        piece: hit.piece,
        step: i + 1,
      });
      workingFen = flipFenTurn(hit.after, sideTurn);
    }

    if (ok && moves.length >= 2) {
      return { moves, arrows };
    }
  }
  return null;
}

function tokenizeMoves(text: string, beforeText = '', afterText = ''): RawToken[] {
  const regex = new RegExp(TOKEN_SOURCE, 'g');
  const tokens: RawToken[] = [];
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const [raw, digits, dotsAfterDigits, leadingEllipsis, rawSan] = match;
    if (!rawSan) continue;
    const start = match.index;
    const end = start + raw.length;
    const san = normalizeSanToken(rawSan);
    const isBareCoord = !digits && !leadingEllipsis && BARE_SQUARE.test(san);

    let bareHint: 'square' | 'move' | null = null;
    if (isBareCoord) {
      const fullBefore = `${beforeText}${text.slice(0, start)}`;
      const fullAfter = `${text.slice(end)}${afterText}`;
      if (MOVE_CUE_BEFORE.test(fullBefore)) {
        bareHint = 'move';
      } else if (SQUARE_NOUN_AFTER.test(fullAfter) || SQUARE_CUE_BEFORE.test(fullBefore)) {
        bareHint = 'square';
      }
    }

    let sideHint: 'w' | 'b' | null = null;
    if (leadingEllipsis || dotsAfterDigits === '...' || dotsAfterDigits === '…') {
      sideHint = 'b';
    } else if (digits && dotsAfterDigits === '.') {
      sideHint = 'w';
    }

    tokens.push({
      raw,
      start,
      end,
      san,
      moveNumber: digits ? Number(digits) : null,
      sideHint,
      isBareCoord,
      bareHint,
    });
  }

  return tokens;
}

type ConnectorKind = 'space' | 'arrow' | 'comma';

function classifyConnector(gap: string): ConnectorKind | null {
  if (ARROW_CONNECTOR.test(gap) || HYPHEN_CONNECTOR.test(gap) || THEN_CONNECTOR.test(gap)) {
    return 'arrow';
  }
  if (SPACE_CONNECTOR.test(gap)) return 'space';
  if (COMMA_CONNECTOR.test(gap) || COMMA_AND_CONNECTOR.test(gap)) return 'comma';
  return null;
}

function makeLabel(raw: string): string {
  const compact = raw.replace(/\s+/g, ' ').trim();
  return compact.length > 56 ? `${compact.slice(0, 53)}…` : compact;
}

function buildExploreTarget(
  snap: PositionSnapshot,
  moves: string[],
  lines: readonly ProseContextLine[],
): ProseExploreTarget {
  const lineMatch = matchingSidebarLineId(snap, moves, lines);
  if (lineMatch) {
    return {
      baseFen: snap.baseFen,
      basePly: snap.basePly,
      moves: [...snap.prefixMoves, ...moves],
      startStep: lineMatch.startStep,
      lineId: lineMatch.lineId,
    };
  }
  return {
    baseFen: snap.baseFen,
    basePly: snap.basePly,
    moves: [...snap.prefixMoves, ...moves],
    startStep: snap.prefixMoves.length + 1,
  };
}

/**
 * Resolves chess move mentions inside `text`, optionally using full session context (mainline plies,
 * sidebar lines, and rolling paragraph positions) so references to earlier plies, variations, and
 * follow-up lines after a mentioned move all resolve without truncation and remain clickable.
 */
export function parseProseMentions(
  text: string,
  fenOrContext: string | ProsePositionContext,
  recentSnapshots: PositionSnapshot[] = [],
  precomputedSnapshots?: readonly PositionSnapshot[],
  surrounding?: { before?: string; after?: string },
  knownArrows?: KnownReplyArrows,
): ProseMention[] {
  const tokens = tokenizeMoves(text, surrounding?.before ?? '', surrounding?.after ?? '');
  if (tokens.length === 0) return [];

  const context: ProsePositionContext =
    typeof fenOrContext === 'string' ? { baseFen: fenOrContext, basePly: 0 } : fenOrContext;
  const allSnapshots = precomputedSnapshots ?? buildPositionSnapshots(context);
  const lines = context.lines ?? [];
  if (allSnapshots.length === 0) return [];

  const pushRecent = (snap: PositionSnapshot) => {
    recentSnapshots.unshift(snap);
    if (recentSnapshots.length > 12) recentSnapshots.length = 12;
  };

  const mentions: ProseMention[] = [];
  const prefixFromContext = (snap: PositionSnapshot) =>
    snap.baseFen === context.baseFen && snap.prefixMoves.length > 0
      ? { prefixMoves: [...snap.prefixMoves] }
      : {};

  let index = 0;

  while (index < tokens.length) {
    let runEnd = index;
    const connectors: ConnectorKind[] = [];
    while (runEnd + 1 < tokens.length) {
      const gap = text.slice(tokens[runEnd]!.end, tokens[runEnd + 1]!.start);
      const kind = classifyConnector(gap);
      if (!kind) break;
      connectors.push(kind);
      runEnd += 1;
    }

    const trailingAfterRun = text.slice(tokens[runEnd]!.end, tokens[runEnd]!.end + 20);
    const isOrList = connectors.includes('comma') && /^\s*,?\s*or\b/i.test(trailingAfterRun);

    let matched = false;
    const firstToken = tokens[index]!;
    const candidates = orderCandidatesForToken(firstToken, allSnapshots, recentSnapshots);

    if (runEnd > index) {
      // Try longest prefix first across ALL candidate contexts so a full 7-move line in Sideline D
      // always beats an accidental 4-move prefix at the anchor position.
      for (let end = runEnd; end > index; end--) {
        const slice = tokens.slice(index, end + 1);
        const sliceConnectors = connectors.slice(0, end - index);
        const hasArrow = sliceConnectors.includes('arrow');
        const hasComma = sliceConnectors.includes('comma');
        const sliceRaw = text.slice(slice[0]!.start, slice[slice.length - 1]!.end);

        if (hasComma && (isOrList || OR_WORD.test(sliceRaw))) {
          continue;
        }

        const preferPlan =
          hasArrow ||
          hasComma ||
          (slice.every(t => t.sideHint !== null) && new Set(slice.map(t => t.sideHint)).size === 1);

        if (preferPlan) {
          for (const snap of candidates) {
            const plan = trySameSidePlanOnSnapshot(snap, slice);
            if (plan) {
              mentions.push({
                kind: 'plan',
                raw: sliceRaw,
                start: slice[0]!.start,
                end: slice[slice.length - 1]!.end,
                moves: plan.moves,
                arrows: plan.arrows,
                fen: snap.fen,
                ...prefixFromContext(snap),
                clickable: false,
                label: makeLabel(sliceRaw),
              });
              index = end + 1;
              matched = true;
              break;
            }
          }
          if (matched) break;

          if (hasArrow) {
            for (const snap of candidates) {
              const alt = tryAlternatingLineOnSnapshot(snap, slice, false);
              if (alt) {
                const explore = buildExploreTarget(snap, alt.moves, lines);
                mentions.push({
                  kind: 'line',
                  raw: sliceRaw,
                  start: slice[0]!.start,
                  end: slice[slice.length - 1]!.end,
                  moves: alt.moves,
                  arrows: alt.arrows,
                  fen: snap.fen,
                  ...prefixFromContext(snap),
                  clickable: true,
                  explore,
                  label: makeLabel(sliceRaw),
                });
                pushRecent(advanceSnapshot(snap, alt.moves, alt.endFen, explore.lineId));
                index = end + 1;
                matched = true;
                break;
              }
            }
            if (matched) break;
          }
        } else {
          // 1. Exact-turn two-player alternating line on any candidate snapshot (always clickable!).
          for (const snap of candidates) {
            const alt = tryAlternatingLineOnSnapshot(snap, slice, false);
            if (alt) {
              const explore = buildExploreTarget(snap, alt.moves, lines);
              mentions.push({
                kind: 'line',
                raw: sliceRaw,
                start: slice[0]!.start,
                end: slice[slice.length - 1]!.end,
                moves: alt.moves,
                arrows: alt.arrows,
                fen: snap.fen,
                ...prefixFromContext(snap),
                clickable: true,
                explore,
                label: makeLabel(sliceRaw),
              });
              pushRecent(advanceSnapshot(snap, alt.moves, alt.endFen, explore.lineId));
              index = end + 1;
              matched = true;
              break;
            }
          }
          if (matched) break;

          // 2. Same-side plan (e.g. "Nc3 Nd5 Nf6+").
          for (const snap of candidates) {
            const plan = trySameSidePlanOnSnapshot(snap, slice);
            if (plan) {
              mentions.push({
                kind: 'plan',
                raw: sliceRaw,
                start: slice[0]!.start,
                end: slice[slice.length - 1]!.end,
                moves: plan.moves,
                arrows: plan.arrows,
                fen: snap.fen,
                ...prefixFromContext(snap),
                clickable: false,
                label: makeLabel(sliceRaw),
              });
              index = end + 1;
              matched = true;
              break;
            }
          }
          if (matched) break;

          // 3. Flipped-turn hypothetical line (hoverable, not clickable).
          const flippedAlt = tryAlternatingLineOnSnapshot(allSnapshots[0]!, slice, true);
          if (flippedAlt) {
            mentions.push({
              kind: 'line',
              raw: sliceRaw,
              start: slice[0]!.start,
              end: slice[slice.length - 1]!.end,
              moves: flippedAlt.moves,
              arrows: flippedAlt.arrows,
              fen: allSnapshots[0]!.fen,
              clickable: false,
              label: makeLabel(sliceRaw),
            });
            index = end + 1;
            matched = true;
            break;
          }
        }
      }
    }

    if (!matched) {
      // Bare square reference in square context (e.g. "eyeing d3 and c4", "a6-bishop", "b2/a2 pawns"):
      // highlight the square directly instead of guessing a pawn push. Trim trailing `!`/`?` so
      // sentence punctuation like "eyeing d3 and c4!" stays outside the highlighted coordinate.
      if (firstToken.isBareCoord && firstToken.bareHint === 'square') {
        const sq = firstToken.san as Square;
        mentions.push({
          kind: 'square',
          raw: sq,
          start: firstToken.start,
          end: firstToken.start + sq.length,
          moves: [],
          arrows: [],
          highlights: [{ square: sq, color: SQUARE_PREVIEW_COLOR }],
          clickable: false,
          label: sq,
        });
        index += 1;
        continue;
      }

      // Single move: for bare `[a-h][1-8]` coordinates without a move number, restrict lookup to
      // the current anchor & rolling paragraph context so we never match unrelated earlier plies
      // (e.g. matching "c4" in move-5 notes against "2. c4" at ply 2).
      const singleCandidates = firstToken.isBareCoord
        ? candidates.filter(s => s.priority <= 1)
        : candidates;

      let resolved: {
        snap: PositionSnapshot;
        hit: NonNullable<ReturnType<typeof trySingleMoveOnSnapshot>>;
      } | null = null;

      for (const snap of singleCandidates) {
        const hit = trySingleMoveOnSnapshot(snap, firstToken.san, firstToken.sideHint, false);
        if (hit) {
          resolved = { snap, hit };
          break;
        }
      }

      if (!resolved && (!firstToken.isBareCoord || firstToken.bareHint === 'move')) {
        const anchor = allSnapshots[0]!;
        const hit = trySingleMoveOnSnapshot(anchor, firstToken.san, firstToken.sideHint, true);
        if (hit) resolved = { snap: anchor, hit };
      }

      if (resolved) {
        const { snap, hit } = resolved;
        const replyAnchorFen = context.rootBaseFen ?? context.baseFen;
        const singleExplore =
          hit.legalOnTurn && snap.fen !== replyAnchorFen
            ? buildExploreTarget(snap, [hit.san], lines)
            : undefined;
        mentions.push({
          kind: 'move',
          raw: firstToken.raw,
          start: firstToken.start,
          end: firstToken.end,
          moves: [hit.san],
          arrows: [
            {
              from: hit.from,
              to: hit.to,
              color: previewColorForSide(hit.side),
              side: hit.side,
              san: hit.san,
              piece: hit.piece,
            },
          ],
          fen: snap.fen,
          ...prefixFromContext(snap),
          clickable: !!singleExplore,
          ...(singleExplore ? { explore: singleExplore } : {}),
          label: firstToken.raw.trim(),
        });
        if (hit.legalOnTurn) {
          const lineMatch = matchingSidebarLineId(snap, [hit.san], lines);
          pushRecent(advanceSnapshot(snap, [hit.san], hit.nextFen, lineMatch?.lineId));
        }
      } else if (!firstToken.isBareCoord) {
        // Fallback for blocked/hypothetical piece mentions (e.g. "blocking Qxa1") that were
        // legally resolved elsewhere in the same reply (e.g. "9. Nxd5 Bxa1 10. Qxa1!").
        const knownArrow = lookupKnownArrow(knownArrows, firstToken.san, firstToken.sideHint);
        if (knownArrow) {
          mentions.push({
            kind: 'move',
            raw: firstToken.raw,
            start: firstToken.start,
            end: firstToken.end,
            moves: [knownArrow.san],
            arrows: [knownArrow],
            fen: context.baseFen,
            clickable: false,
            label: firstToken.raw.trim(),
          });
        }
      } else if (firstToken.isBareCoord) {
        // Bare coordinate not legal as a pawn push right now (e.g. "b2", "f1", "a6") -> square highlight.
        const sq = firstToken.san as Square;
        mentions.push({
          kind: 'square',
          raw: sq,
          start: firstToken.start,
          end: firstToken.start + sq.length,
          moves: [],
          arrows: [],
          highlights: [{ square: sq, color: SQUARE_PREVIEW_COLOR }],
          clickable: false,
          label: sq,
        });
      }
      index += 1;
    }
  }

  return mentions;
}
