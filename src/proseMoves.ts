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

/** Builds deduplicated static position snapshots from the anchor position, mainline plies, and sidebar lines. */
export function buildPositionSnapshots(context: ProsePositionContext): PositionSnapshot[] {
  const byFen = new Map<string, PositionSnapshot>();
  const add = (snap: PositionSnapshot) => {
    const existing = byFen.get(snap.fen);
    if (!existing || snap.priority < existing.priority) {
      byFen.set(snap.fen, snap);
    }
  };

  const baseBoard = loadBoard(context.baseFen);
  if (baseBoard) {
    const norm = baseBoard.fen();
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
    const game = loadBoard(context.startFen);
    if (game) {
      const startNorm = game.fen();
      const startInfo = fenMoveInfo(startNorm);
      add({
        fen: startNorm,
        moveNumber: startInfo.moveNumber,
        turn: startInfo.turn,
        baseFen: startNorm,
        basePly: 0,
        prefixMoves: [],
        priority: 2,
      });
      const prefix: string[] = [];
      for (let i = 0; i < context.moves.length; i++) {
        try {
          const moved = game.move(context.moves[i]!);
          prefix.push(moved.san);
          const fen = game.fen();
          const info = fenMoveInfo(fen);
          add({
            fen,
            moveNumber: info.moveNumber,
            turn: info.turn,
            baseFen: fen,
            basePly: i + 1,
            prefixMoves: [],
            priority: 2,
          });
        } catch {
          break;
        }
      }
    }
  }

  for (const line of context.lines ?? []) {
    const game = loadBoard(line.baseFen);
    if (!game) continue;
    const baseNorm = game.fen();
    const prefix: string[] = [];
    for (let i = 0; i < line.moves.length; i++) {
      const fen = game.fen();
      const info = fenMoveInfo(fen);
      add({
        fen,
        moveNumber: info.moveNumber,
        turn: info.turn,
        baseFen: baseNorm,
        basePly: line.basePly,
        prefixMoves: [...prefix],
        lineId: line.id,
        priority: 3,
      });
      try {
        const moved = game.move(line.moves[i]!);
        prefix.push(moved.san);
      } catch {
        break;
      }
    }
    const endFen = game.fen();
    const endInfo = fenMoveInfo(endFen);
    add({
      fen: endFen,
      moveNumber: endInfo.moveNumber,
      turn: endInfo.turn,
      baseFen: baseNorm,
      basePly: line.basePly,
      prefixMoves: [...prefix],
      lineId: line.id,
      priority: 3,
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
    const game = loadBoard(line.baseFen);
    if (!game) continue;
    for (let k = 0; k <= line.moves.length - playedMoves.length; k++) {
      if (game.fen() === snap.fen) {
        let matches = true;
        for (let i = 0; i < playedMoves.length; i++) {
          if (line.moves[k + i] !== playedMoves[i]) {
            matches = false;
            break;
          }
        }
        if (matches) return { lineId: line.id, startStep: k + 1 };
      }
      if (k < line.moves.length) {
        try {
          game.move(line.moves[k]!);
        } catch {
          break;
        }
      }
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
    for (const s of allSnapshots) if (s.priority === 1 && matchesMove(s)) push(s);
    for (const s of allSnapshots) if (s.priority === 2 && matchesMove(s)) push(s);
    // Prefer sidebar lines already referenced in the current paragraph/bullet first.
    for (const s of allSnapshots)
      if (s.priority === 3 && s.lineId && activeLineIds.has(s.lineId) && matchesMove(s)) push(s);
    for (const s of allSnapshots) if (s.priority === 3 && matchesMove(s)) push(s);
  }

  // 2. Current anchor baseFen, then rolling paragraph contexts, then active sidebar line positions.
  for (const s of allSnapshots) if (s.priority === 1) push(s);
  for (const s of recentSnapshots) push(s);
  for (const s of allSnapshots) {
    if (s.priority === 3 && s.lineId && activeLineIds.has(s.lineId)) push(s);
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
    const board =
      turn === currentTurn ? loadBoard(snap.fen) : loadBoard(flipFenTurn(snap.fen, turn));
    if (!board) continue;
    try {
      const moved = board.move(san);
      const side: PlayerColor = turn === 'w' ? 'white' : 'black';
      return {
        from: moved.from,
        to: moved.to,
        san: moved.san,
        piece: moved.piece,
        side,
        legalOnTurn: turn === currentTurn,
        nextFen: board.fen(),
      };
    } catch {
      // Try next turn.
    }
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
    const startFen = startTurn === currentTurn ? snap.fen : flipFenTurn(snap.fen, startTurn);
    const board = loadBoard(startFen);
    if (!board) continue;

    const moves: string[] = [];
    const arrows: PreviewArrow[] = [];
    let ok = true;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      const expectedTurn = board.turn();
      if (tok.sideHint && tok.sideHint !== expectedTurn) {
        ok = false;
        break;
      }
      try {
        const moved = board.move(tok.san);
        const side: PlayerColor = expectedTurn === 'w' ? 'white' : 'black';
        moves.push(moved.san);
        arrows.push({
          from: moved.from,
          to: moved.to,
          color: previewColorForSide(side),
          side,
          san: moved.san,
          piece: moved.piece,
          step: i + 1,
        });
      } catch {
        ok = false;
        break;
      }
    }

    if (ok && moves.length >= 2) {
      return {
        moves,
        arrows,
        legalFromSnapTurn: startTurn === currentTurn,
        endFen: board.fen(),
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
      const board = loadBoard(workingFen);
      if (!board) {
        ok = false;
        break;
      }
      try {
        const moved = board.move(tokens[i]!.san);
        moves.push(moved.san);
        arrows.push({
          from: moved.from,
          to: moved.to,
          color,
          side,
          san: moved.san,
          piece: moved.piece,
          step: i + 1,
        });
        workingFen = flipFenTurn(board.fen(), sideTurn);
      } catch {
        ok = false;
        break;
      }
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
          clickable: false,
          label: firstToken.raw.trim(),
        });
        if (hit.legalOnTurn) {
          const lineMatch = matchingSidebarLineId(snap, [hit.san], lines);
          pushRecent(advanceSnapshot(snap, [hit.san], hit.nextFen, lineMatch?.lineId));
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
