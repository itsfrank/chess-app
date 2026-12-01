import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Chess, type Square } from 'chess.js';
import type {
  SessionArrow,
  SessionHighlight,
  SessionLine,
  SessionPositionRef,
  SessionState,
} from '../../shared/session';
import { STANDARD_START_FEN } from '../../shared/session';
import { sparBotName } from '../../shared/spar';
import { analysisArrows } from '../analysis';
import { externalAnalysisLinks, withMainlinePrefix, type AnalysisLine } from '../analysisLinks';
import {
  capturedMaterial,
  gameResult,
  lastMoveOf,
  replayFrom,
  sanForMove,
  type Promotion,
} from '../chess';
import { useAnalysis } from '../hooks/useAnalysis';
import { useGameEvalChart } from '../hooks/useGameEvalChart';
import { useInitialIds } from '../hooks/useInitialIds';
import { useSession } from '../hooks/useSession';
import { useSparring } from '../hooks/useSparring';
import {
  previewMovesFromFen,
  WHITE_PREVIEW_COLOR,
  type PreviewArrow,
  type PreviewHighlight,
  type ProseContextLine,
  type ProseExploreTarget,
  type ProsePositionContext,
} from '../proseMoves';
import { useAppContext } from '../settings';
import { AgentComposer, SelectionCiteButton } from './AgentComposer';
import { AnalysisPanel, EvalBar } from './AnalysisPanel';
import { Board, type SquareBadge, type SquareHighlight } from './Board';
import { CapturedPieces } from './CapturedPieces';
import { ConnectAgentDialog } from './ConnectAgentDialog';
import { ConversationThread } from './ConversationThread';
import { EvalChart } from './EvalChart';
import { Icon } from './Icon';
import { LoadDialog } from './LoadDialog';
import { HistoryNavigation } from './MoveHistory';
import { NotesMarkdown, type MentionPreview } from './NotesMarkdown';
import { QuizCard } from './QuizCard';
import { SparBar, SparMenuButton, type SparStartChoice } from './SparControls';

const NO_CANDIDATES: SessionArrow[] = [];
const NO_PREVIEW_ARROWS: PreviewArrow[] = [];
const NO_PREVIEW_HIGHLIGHTS: PreviewHighlight[] = [];
const NO_MOVES: readonly string[] = [];

type ProsePreviewLine = {
  sessionId: string;
  anchorKey: string;
  baseFen: string;
  basePly: number;
  label: string;
  moves: string[];
  step: number;
};

function boardAnchorKey(state: {
  startFen: string;
  ply: number;
  moves: readonly string[];
}): string {
  return `${state.startFen}|${state.ply}|${state.moves.join(' ')}`;
}
/** Pre-2026-11-30 sidebar width; the layout now stores total width + board size instead. */
const LEGACY_SIDEBAR_STORAGE_KEY = 'chess-app.sidebarWidth';
const WORKSPACE_STORAGE_KEY = 'chess-app.workspaceWidth';
const BOARD_SIZE_STORAGE_KEY = 'chess-app.boardSize';
const EVAL_COLLAPSED_STORAGE_KEY = 'chess-app.evalBarCollapsed';
/** Smallest sidebar; matches the `280px` terms in layout.css. */
const MIN_SIDEBAR_WIDTH = 280;
/** Smallest board the size controls allow; matches the `max(280px, …)` floor in layout.css. */
const MIN_BOARD_SIZE = 280;

function readSavedSize(key: string, min: number): number | null {
  try {
    const parsed = Number(window.localStorage.getItem(key) ?? NaN);
    return Number.isFinite(parsed) && parsed >= min ? Math.round(parsed) : null;
  } catch {
    return null;
  }
}

function persistSize(key: string, size: number | null) {
  try {
    if (size === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, String(size));
  } catch {
    // Ignore storage errors (private mode / quota).
  }
}

/** Sizes of the board/sidebar pair, measured before a resize starts. */
type LayoutSplit = {
  board: number;
  /** Board column including its padding and eval-bar gutter. */
  section: number;
  panel: number;
  /** Height-limited board size (`--board-tall`): the most the board can grow to. */
  tall: number;
};

/**
 * Single-screen interactive chess workspace synchronized with an external coding agent
 * over `/api/sessions/:id/*`, paired with browser Stockfish WASM and browser-direct Lichess Explorer.
 */
function resolveQuizLead(
  quiz: SessionState['quiz'],
  state: SessionState | null,
): { startFen: string; moves: readonly string[] } | null {
  if (!quiz) return null;
  if (quiz.leadMoves && quiz.leadMoves.length > 0) {
    return {
      startFen: quiz.leadStartFen ?? STANDARD_START_FEN,
      moves: quiz.leadMoves,
    };
  }
  if (!state) return null;
  if (state.ply <= state.moves.length) {
    try {
      if (replayFrom(state.startFen, state.moves.slice(0, state.ply)).fen() === quiz.baseFen) {
        return { startFen: state.startFen, moves: state.moves.slice(0, state.ply) };
      }
    } catch {
      // Fall through to full scan.
    }
  }
  try {
    const probe = new Chess(state.startFen);
    if (probe.fen() === quiz.baseFen) return { startFen: state.startFen, moves: [] };
    for (let i = 0; i < state.moves.length; i++) {
      probe.move(state.moves[i]!);
      if (probe.fen() === quiz.baseFen) {
        return { startFen: state.startFen, moves: state.moves.slice(0, i + 1) };
      }
    }
  } catch {
    // Custom quiz FEN not on current mainline.
  }
  return null;
}

export function Workspace() {
  const { me, settings, save, openSettings } = useAppContext();
  /** Spar records and ranked play are owner-only. */
  const isOwner = me?.role === 'owner';
  const session = useSession();
  const { state, connected, loading, error } = session;

  const [activeArrow, setActiveArrow] = useState<string | null>(null);
  const [activeHighlight, setActiveHighlight] = useState<string | null>(null);
  const [hoveredPreview, setHoveredPreview] = useState<{
    fen: string;
    preview: MentionPreview;
  } | null>(null);
  const [pinnedMention, setPinnedMention] = useState<{
    id: string;
    fen: string;
    preview: MentionPreview;
  } | null>(null);
  const [proseLine, setProseLine] = useState<ProsePreviewLine | null>(null);
  const [optimisticMove, setOptimisticMove] = useState<{
    sessionId: string;
    game: Chess;
  } | null>(null);
  const pendingMoveCountRef = useRef(0);
  const [annotateMode, setAnnotateMode] = useState(false);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [loadOpen, setLoadOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  /** Total width of the board + sidebar pair (null: automatic, centered). */
  const [workspaceWidth, setWorkspaceWidth] = useState<number | null>(() =>
    readSavedSize(WORKSPACE_STORAGE_KEY, MIN_BOARD_SIZE + MIN_SIDEBAR_WIDTH),
  );
  const [resizing, setResizing] = useState(false);
  const [citedState, setCitedState] = useState<{ sessionId: string; quotes: string[] }>({
    sessionId: '',
    quotes: [],
  });
  const [composerFocusSignal, setComposerFocusSignal] = useState(0);
  const [quizView, setQuizView] = useState<{
    quizId: string;
    step: number | null;
    browsingAway: boolean;
  }>({ quizId: '', step: null, browsingAway: false });
  const [dismissedGoodAttemptKey, setDismissedGoodAttemptKey] = useState<string | null>(null);
  const [sendingQuizResults, setSendingQuizResults] = useState(false);
  const newMenuRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const agentBodyRef = useRef<HTMLDivElement>(null);
  const [boardSize, setBoardSize] = useState<number | null>(() =>
    readSavedSize(BOARD_SIZE_STORAGE_KEY, MIN_BOARD_SIZE),
  );
  useEffect(() => persistSize(LEGACY_SIDEBAR_STORAGE_KEY, null), []);
  /** Hides the eval bar so the board takes its gutter. */
  const [evalCollapsed, setEvalCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem(EVAL_COLLAPSED_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const toggleEvalCollapsed = () =>
    setEvalCollapsed(collapsed => {
      try {
        if (collapsed) window.localStorage.removeItem(EVAL_COLLAPSED_STORAGE_KEY);
        else window.localStorage.setItem(EVAL_COLLAPSED_STORAGE_KEY, '1');
      } catch {
        // Ignore storage errors (private mode / quota).
      }
      return !collapsed;
    });
  /** Divider drag (moves the board/sidebar boundary) or outer-edge drag (total width). */
  const dragRef = useRef<
    | { kind: 'split'; startX: number; split: LayoutSplit; latest: number | null }
    | { kind: 'outer'; startX: number; split: LayoutSplit; latest: number | null }
    | null
  >(null);
  const [resizingBoard, setResizingBoard] = useState(false);
  const boardDragRef = useRef<{
    startX: number;
    startY: number;
    split: LayoutSplit;
    latest: number | null;
  } | null>(null);

  useEffect(() => {
    if (!newMenuOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (!newMenuRef.current?.contains(event.target as Node)) setNewMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setNewMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [newMenuOpen]);

  const activeLine = useMemo(
    () =>
      state?.activeLine
        ? (state.lines.find(line => line.id === state.activeLine!.id) ?? null)
        : null,
    [state],
  );

  const activeProseLine =
    proseLine &&
    state &&
    proseLine.sessionId === state.id &&
    proseLine.anchorKey === boardAnchorKey(state) &&
    state.activeLine === null
      ? proseLine
      : null;

  const activeOptimistic =
    optimisticMove && state && optimisticMove.sessionId === state.id ? optimisticMove : null;

  const activeQuizSet = state?.quizSet ?? null;
  const activeQuiz = state?.quiz ?? null;
  const latestQuizStepAttempt =
    activeQuiz && activeQuiz.status === 'active'
      ? [...activeQuiz.attempts].reverse().find(attempt => attempt.step === activeQuiz.step)
      : undefined;
  const activeGoodAttempt =
    activeQuiz &&
    latestQuizStepAttempt &&
    latestQuizStepAttempt.verdict === 'good' &&
    dismissedGoodAttemptKey !== `${activeQuiz.id}:${latestQuizStepAttempt.at}`
      ? latestQuizStepAttempt
      : null;
  const quizViewMatches = !!activeQuiz && quizView.quizId === activeQuiz.id;
  const browsingAwayFromQuiz = quizViewMatches && quizView.browsingAway;
  const viewingQuiz =
    !!activeQuiz && !browsingAwayFromQuiz && activeLine === null && activeProseLine === null;
  const quizLineMoves = useMemo<readonly string[]>(() => {
    if (!activeQuiz) return NO_MOVES;
    if (
      activeQuiz.status === 'revealed' ||
      (activeQuiz.status === 'solved' && activeQuiz.playedMoves.length === 0)
    ) {
      return activeQuiz.solutionMoves;
    }
    if (activeGoodAttempt) {
      return [...activeQuiz.playedMoves, activeGoodAttempt.san];
    }
    return activeQuiz.playedMoves;
  }, [activeQuiz, activeGoodAttempt]);
  const quizLead = useMemo(() => resolveQuizLead(activeQuiz, state), [activeQuiz, state]);
  const quizBaseOffset = quizLead?.moves.length ?? 0;
  const quizNavMoves = useMemo<readonly string[]>(() => {
    if (!activeQuiz || !quizLead) return quizLineMoves;
    return [...quizLead.moves, ...quizLineMoves];
  }, [activeQuiz, quizLead, quizLineMoves]);
  const quizStep =
    quizViewMatches && quizView.step !== null
      ? Math.max(-quizBaseOffset, Math.min(quizView.step, quizLineMoves.length))
      : quizLineMoves.length;
  const atActiveQuizStep =
    viewingQuiz &&
    !!activeQuiz &&
    activeQuiz.status === 'active' &&
    !activeGoodAttempt &&
    quizStep === activeQuiz.playedMoves.length;

  const shownGame = useMemo(() => {
    if (activeOptimistic) return activeOptimistic.game;
    if (!state) return new Chess();
    try {
      if (activeLine && state.activeLine) {
        return replayFrom(activeLine.baseFen, activeLine.moves.slice(0, state.activeLine.step));
      }
      if (activeProseLine) {
        return replayFrom(
          activeProseLine.baseFen,
          activeProseLine.moves.slice(0, activeProseLine.step),
        );
      }
      if (viewingQuiz && activeQuiz) {
        if (quizLead && quizStep <= 0) {
          return replayFrom(
            quizLead.startFen,
            quizLead.moves.slice(0, quizLead.moves.length + quizStep),
          );
        }
        return replayFrom(activeQuiz.baseFen, quizLineMoves.slice(0, Math.max(0, quizStep)));
      }
      return replayFrom(state.startFen, state.moves.slice(0, state.ply));
    } catch {
      return new Chess();
    }
  }, [
    activeOptimistic,
    state,
    activeLine,
    activeProseLine,
    viewingQuiz,
    activeQuiz,
    quizLead,
    quizLineMoves,
    quizStep,
  ]);

  const shownFen = shownGame.fen();

  /**
   * The whole line containing the shown position (extended back through the mainline) and how
   * far along it the board is, for external analysis links: the user can step back and forward.
   * Called lazily when the Analyze menu opens.
   */
  const resolveShownLine = (): AnalysisLine | null => {
    if (activeOptimistic || !state) return null;
    const mainline = { startFen: state.startFen, moves: state.moves };
    /** `line` from `baseFen`, `step` moves in, prefixed with the mainline moves reaching it. */
    const along = (baseFen: string, line: readonly string[], step: number): AnalysisLine => {
      const full = withMainlinePrefix(baseFen, line, mainline);
      return { ...full, ply: full.moves.length - line.length + step };
    };
    if (activeLine && state.activeLine) {
      return along(activeLine.baseFen, activeLine.moves, state.activeLine.step);
    }
    if (activeProseLine) {
      return along(activeProseLine.baseFen, activeProseLine.moves, activeProseLine.step);
    }
    if (viewingQuiz && activeQuiz) {
      // While a quiz is active `quizLineMoves` holds only what was played, so nothing is spoiled.
      if (quizLead) {
        return along(
          quizLead.startFen,
          [...quizLead.moves, ...quizLineMoves],
          quizLead.moves.length + quizStep,
        );
      }
      return along(activeQuiz.baseFen, quizLineMoves, Math.max(0, quizStep));
    }
    return { startFen: state.startFen, moves: state.moves, ply: state.ply };
  };
  const flipped = state?.orientation === 'black';
  const result = gameResult(shownGame);
  const material = useMemo(() => capturedMaterial(shownGame), [shownGame]);

  const isAtMainlineTip =
    !activeLine && !activeProseLine && !viewingQuiz && !!state && state.ply === state.moves.length;

  const handleSparOpponentMove = useCallback(
    async (san: string) => {
      await session.playMoves([san], false);
    },
    [session],
  );

  const spar = useSparring({
    state,
    shownGame,
    isAtMainlineTip,
    hasPendingUserMove: activeOptimistic !== null,
    lichessToken: settings.lichessToken,
    recording: isOwner,
    onOpponentMove: handleSparOpponentMove,
  });

  const quizFog = !!activeQuiz && activeQuiz.status === 'active' && activeQuiz.fogOfWar;
  const sparFog = !!spar.active && spar.active.status === 'playing' && spar.active.fogOfWar;
  const fogOfWar = quizFog || sparFog;
  const fogReason = quizFog
    ? 'Analysis hidden during quiz (Fog of War)'
    : sparFog
      ? spar.active?.mode === 'ranked'
        ? 'Analysis hidden during a ranked game — resign to unlock'
        : 'Analysis hidden while sparring — click Pause & Coach to unlock'
      : null;
  const rankedInPlay = spar.active?.mode === 'ranked' && spar.active.status === 'playing';

  const sparAllowsTurn =
    !spar.active ||
    spar.active.status !== 'playing' ||
    (!spar.thinking &&
      ((spar.active.playerColor === 'white' && shownGame.turn() === 'w') ||
        (spar.active.playerColor === 'black' && shownGame.turn() === 'b')));

  const quizAllowsTurn =
    !activeQuiz ||
    activeQuiz.status !== 'active' ||
    (atActiveQuizStep &&
      ((activeQuiz.side === 'white' && shownGame.turn() === 'w') ||
        (activeQuiz.side === 'black' && shownGame.turn() === 'b')));

  const interactive = !!state?.interactive && !result && sparAllowsTurn && quizAllowsTurn;

  const analysisSettings = useMemo(
    () => (fogOfWar ? { ...settings, engineEnabled: false } : settings),
    [settings, fogOfWar],
  );

  const analysis = useAnalysis(shownFen, analysisSettings, state?.id ?? '');
  const evalChart = useGameEvalChart(
    state?.startFen ?? STANDARD_START_FEN,
    state?.moves ?? NO_MOVES,
    settings.engineEnabled && !fogOfWar,
    fogOfWar ? undefined : analysis.engine.data,
    settings.lichessToken,
  );
  const showEvalChart = evalChart.points.length >= 2;
  const activeChartEval =
    !activeLine && !activeProseLine && !viewingQuiz && state
      ? evalChart.points[state.ply]?.evaluation
      : undefined;
  const evalBarScore = fogOfWar
    ? undefined
    : (analysis.engine.data?.evaluation ?? activeChartEval ?? analysis.barEvaluation);
  const moveBadge = useMemo<SquareBadge | undefined>(() => {
    if (
      fogOfWar ||
      viewingQuiz ||
      activeLine ||
      activeProseLine ||
      activeOptimistic ||
      !state ||
      state.ply <= 0
    ) {
      return undefined;
    }
    const review = evalChart.reviews[state.ply - 1];
    const lastMove = lastMoveOf(shownGame);
    if (!review || !lastMove) return undefined;
    const { quality, best } = review;
    const title =
      quality.id === 'book'
        ? 'Book move'
        : quality.id === 'great' || quality.id === 'best'
          ? `${quality.label} move`
          : best && best !== lastMove.san
            ? `${quality.label} — best was ${best}`
            : quality.label;
    return {
      square: lastMove.to,
      glyph: quality.glyph,
      ...(quality.id === 'book' ? { icon: 'book' as const } : {}),
      className: `quality-${quality.id}`,
      title,
    };
  }, [
    fogOfWar,
    viewingQuiz,
    activeLine,
    activeProseLine,
    activeOptimistic,
    state,
    evalChart.reviews,
    shownGame,
  ]);
  const candidateArrows =
    !fogOfWar && analysis.showArrows
      ? analysisArrows(shownFen, analysis.candidates)
      : NO_CANDIDATES;

  const activeMentionPreview: MentionPreview | null =
    hoveredPreview && hoveredPreview.fen === shownFen
      ? hoveredPreview.preview
      : pinnedMention && pinnedMention.fen === shownFen
        ? pinnedMention.preview
        : null;
  const previewArrows: readonly PreviewArrow[] = activeMentionPreview?.arrows ?? NO_PREVIEW_ARROWS;
  const previewHighlights: readonly PreviewHighlight[] =
    activeMentionPreview?.highlights ?? NO_PREVIEW_HIGHLIGHTS;
  const activePinnedId = pinnedMention && pinnedMention.fen === shownFen ? pinnedMention.id : null;

  const shownFenRef = useRef(shownFen);
  const stateRef = useRef(state);
  useEffect(() => {
    shownFenRef.current = shownFen;
    stateRef.current = state;
  }, [shownFen, state]);

  const handleHoverShownMention = useCallback((preview: MentionPreview | null) => {
    const curShown = shownFenRef.current;
    setHoveredPreview(preview ? { fen: curShown, preview } : null);
  }, []);

  const handleTogglePinShownMention = useCallback((id: string, preview: MentionPreview) => {
    const curShown = shownFenRef.current;
    setPinnedMention(prev =>
      prev && prev.id === id && prev.fen === curShown ? null : { id, fen: curShown, preview },
    );
  }, []);

  // Stabilize moves & lines by value so stepping through history never triggers full Markdown/chess re-parses.
  const startFen = state?.startFen;
  const movesKey = state ? state.moves.join(' ') : '';
  const stableMoves = useMemo(() => (movesKey ? movesKey.split(' ') : NO_MOVES), [movesKey]);
  // Position at every mainline ply, so each line card can tell whether the board is on the way to it.
  const mainlineKeys = useMemo(() => {
    const keys: string[] = [];
    try {
      const game = new Chess(startFen ?? STANDARD_START_FEN);
      keys.push(positionKey(game.fen()));
      for (const san of stableMoves) {
        game.move(san);
        keys.push(positionKey(game.fen()));
      }
    } catch {
      // A mainline that no longer replays leaves the keys short; lines past that point don't preview.
    }
    return keys;
  }, [startFen, stableMoves]);
  const shownKey = positionKey(shownFen);
  const contextLinesSource: ProseContextLine[] = [];
  if (state?.lines.length) {
    for (const l of state.lines) {
      contextLinesSource.push({
        id: l.id,
        baseFen: l.baseFen,
        basePly: l.basePly,
        moves: l.moves,
      });
    }
  }
  if (!quizFog && state?.quizContextLines?.length) {
    for (const l of state.quizContextLines) {
      contextLinesSource.push({
        id: l.id,
        baseFen: l.baseFen,
        basePly: l.basePly,
        moves: l.moves,
      });
    }
  }
  if (state?.contextLines?.length) {
    for (const l of state.contextLines) {
      contextLinesSource.push({
        id: `ctx:${l.id}`,
        baseFen: l.baseFen,
        basePly: l.basePly,
        moves: l.moves,
      });
    }
  }
  const linesJson = contextLinesSource.length ? JSON.stringify(contextLinesSource) : '';
  const stableContextLines = useMemo<readonly ProseContextLine[]>(
    () => (linesJson ? (JSON.parse(linesJson) as ProseContextLine[]) : []),
    [linesJson],
  );
  const initialLineIds = useInitialIds(state?.id ?? '', state?.lines.map(line => line.id) ?? []);

  const selectLine = session.selectLine;
  const selectPly = session.selectPly;
  const handleSelectLineStep = useCallback(
    (lineId: string, step: number) => {
      setProseLine(null);
      void selectLine(lineId, step);
    },
    [selectLine],
  );

  const handleJumpToPosition = useCallback(
    (position: SessionPositionRef) => {
      const curState = stateRef.current;
      if (!curState) return;
      if (curState.quiz) {
        setQuizView({ quizId: curState.quiz.id, step: null, browsingAway: true });
      }
      setOptimisticMove(null);
      setHoveredPreview(null);
      setPinnedMention(null);

      if (position.activeLine && curState.lines.some(line => line.id === position.activeLine!.id)) {
        setProseLine(null);
        void selectLine(position.activeLine.id, position.activeLine.step);
        return;
      }

      if (position.proseLine) {
        if (curState.activeLine) void selectLine(null);
        const hasBase = !!position.proseLine.baseFen;
        setProseLine({
          sessionId: curState.id,
          anchorKey: boardAnchorKey(curState),
          baseFen: hasBase ? position.proseLine.baseFen! : position.fen,
          basePly: position.proseLine.basePly ?? curState.ply,
          label: position.proseLine.label,
          moves: hasBase ? [...position.proseLine.moves] : [],
          step: hasBase ? position.proseLine.step : 0,
        });
        return;
      }

      if (position.ply !== null && position.ply <= curState.moves.length) {
        try {
          if (
            replayFrom(curState.startFen, curState.moves.slice(0, position.ply)).fen() ===
            position.fen
          ) {
            setProseLine(null);
            void selectPly(position.ply);
            return;
          }
        } catch {
          // Fall through to scan or FEN preview.
        }
      }

      try {
        const probe = new Chess(curState.startFen);
        if (probe.fen() === position.fen) {
          setProseLine(null);
          void selectPly(0);
          return;
        }
        for (let i = 0; i < curState.moves.length; i++) {
          probe.move(curState.moves[i]!);
          if (probe.fen() === position.fen) {
            setProseLine(null);
            void selectPly(i + 1);
            return;
          }
        }
      } catch {
        // Fall through to sidebar line scan or local FEN preview.
      }

      for (const line of curState.lines) {
        try {
          const probe = new Chess(line.baseFen);
          for (let i = 0; i < line.moves.length; i++) {
            probe.move(line.moves[i]!);
            if (probe.fen() === position.fen) {
              setProseLine(null);
              void selectLine(line.id, i + 1);
              return;
            }
          }
        } catch {
          // Ignore malformed line; try next.
        }
      }

      if (curState.activeLine) void selectLine(null);
      setProseLine({
        sessionId: curState.id,
        anchorKey: boardAnchorKey(curState),
        baseFen: position.fen,
        basePly: curState.ply,
        label: position.label,
        moves: [],
        step: 0,
      });
    },
    [selectLine, selectPly],
  );

  const handleJumpAndPreview = useCallback(
    (position: SessionPositionRef, id: string, preview: MentionPreview) => {
      handleJumpToPosition(position);
      setPinnedMention({ id, fen: position.fen, preview });
    },
    [handleJumpToPosition],
  );

  const handleExploreProseLine = useCallback(
    (label: string, target: ProseExploreTarget) => {
      const curState = stateRef.current;
      if (!curState || target.moves.length === 0) return;
      setHoveredPreview(null);
      setPinnedMention(null);

      // If this sequence belongs to an existing sidebar line, select that line at the clicked move.
      if (target.lineId && curState.lines.some(line => line.id === target.lineId)) {
        setProseLine(null);
        void selectLine(target.lineId, target.startStep);
        return;
      }

      const existing = curState.lines.find(
        line =>
          line.baseFen === target.baseFen &&
          line.moves.length === target.moves.length &&
          line.moves.every((m, idx) => m === target.moves[idx]),
      );
      if (existing) {
        setProseLine(null);
        void selectLine(existing.id, target.startStep);
        return;
      }

      if (curState.activeLine) {
        void selectLine(null);
      }

      setProseLine({
        sessionId: curState.id,
        anchorKey: boardAnchorKey(curState),
        baseFen: target.baseFen,
        basePly: target.basePly,
        label,
        moves: target.moves,
        step: target.startStep,
      });
    },
    [selectLine],
  );

  // Render each actor's annotations strictly when that actor's bucket matches `shownFen`.
  const agentArrows = useMemo(
    () => (state && state.annotations.agent.fen === shownFen ? state.annotations.agent.arrows : []),
    [state, shownFen],
  );
  const userArrows = useMemo(
    () => (state && state.annotations.user.fen === shownFen ? state.annotations.user.arrows : []),
    [state, shownFen],
  );
  const agentHighlights = useMemo(
    () =>
      state && state.annotations.agent.fen === shownFen ? state.annotations.agent.highlights : [],
    [state, shownFen],
  );
  const userHighlights = useMemo(
    () =>
      state && state.annotations.user.fen === shownFen ? state.annotations.user.highlights : [],
    [state, shownFen],
  );

  const shownArrows = useMemo(
    () => [
      ...agentArrows.map(a => ({ ...a, id: `agent:${a.id}` })),
      ...userArrows.map(a => ({ ...a, id: `user:${a.id}` })),
    ],
    [agentArrows, userArrows],
  );
  const shownHighlights: SquareHighlight[] = useMemo(
    () => [
      ...agentHighlights.map((h, i) => ({ ...h, id: `agent:${i}:${h.square}` })),
      ...userHighlights.map((h, i) => ({ ...h, id: `user:${i}:${h.square}` })),
    ],
    [agentHighlights, userHighlights],
  );
  const hasUserMarks = userArrows.length > 0 || userHighlights.length > 0;

  useEffect(() => {
    if (!activeLine && !activeProseLine) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (activeProseLine) setProseLine(null);
      else void session.selectLine(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeLine, activeProseLine, session]);

  const handleMove = (from: Square, to: Square, promotion?: Promotion) => {
    if (!interactive || !state) return false;
    const san = sanForMove(shownGame, from, to, promotion);
    if (!san) return false;
    const nextGame = new Chess(shownGame.fen());
    try {
      nextGame.move({ from, to, promotion });
    } catch {
      return false;
    }
    setActiveArrow(null);
    setActiveHighlight(null);
    setHoveredPreview(null);
    setPinnedMention(null);

    if (atActiveQuizStep && activeQuiz) {
      const stepSpec = activeQuiz.steps[activeQuiz.step];
      const matched = stepSpec?.answers.find(a => a.san === san);
      const keepOnBoard = matched?.verdict === 'correct' || matched?.verdict === 'good';
      if (keepOnBoard) {
        pendingMoveCountRef.current += 1;
        setDismissedGoodAttemptKey(null);
        setOptimisticMove({ sessionId: state.id, game: nextGame });
        setQuizView({ quizId: activeQuiz.id, step: null, browsingAway: false });
        void session.quizAttempt(from, to, promotion).finally(() => {
          pendingMoveCountRef.current = Math.max(0, pendingMoveCountRef.current - 1);
          if (pendingMoveCountRef.current === 0) setOptimisticMove(null);
        });
        return true;
      }
      // Wrong or unexpected candidate: let piece return smoothly while recording tailored feedback.
      void session.quizAttempt(from, to, promotion);
      return false;
    }

    pendingMoveCountRef.current += 1;
    setOptimisticMove({ sessionId: state.id, game: nextGame });
    const finishOptimistic = () => {
      pendingMoveCountRef.current = Math.max(0, pendingMoveCountRef.current - 1);
      if (pendingMoveCountRef.current === 0) {
        setOptimisticMove(null);
      }
    };
    if (activeProseLine) {
      const prefix = activeProseLine.moves.slice(0, activeProseLine.step);
      const basePly = activeProseLine.basePly;
      const baseFen = activeProseLine.baseFen;
      setProseLine(null);
      void session.playMoves([...prefix, san], true, basePly, baseFen).finally(finishOptimistic);
      return true;
    }
    if (viewingQuiz && activeQuiz && activeQuiz.status !== 'active') {
      const baseFen = quizLead ? quizLead.startFen : activeQuiz.baseFen;
      const prefix = quizLead
        ? quizNavMoves.slice(0, Math.max(0, quizBaseOffset + quizStep))
        : quizLineMoves.slice(0, Math.max(0, quizStep));
      setQuizView({ quizId: activeQuiz.id, step: null, browsingAway: true });
      void session.playMoves([...prefix, san], true, 0, baseFen).finally(finishOptimistic);
      return true;
    }
    const branch = activeLine !== null || state.ply < state.moves.length;
    void session.playMove(from, to, promotion, branch).finally(finishOptimistic);
    return true;
  };

  const handlePlayAnalysisLine = (moves: string[], step: number) => {
    if (!state || activeQuiz?.status === 'active') return;
    if (activeProseLine) {
      const prefix = activeProseLine.moves.slice(0, activeProseLine.step);
      const basePly = activeProseLine.basePly;
      const baseFen = activeProseLine.baseFen;
      setProseLine(null);
      void session.playMoves([...prefix, ...moves.slice(0, step)], true, basePly, baseFen);
      return;
    }
    if (viewingQuiz && activeQuiz) {
      const baseFen = quizLead ? quizLead.startFen : activeQuiz.baseFen;
      const prefix = quizLead
        ? quizNavMoves.slice(0, Math.max(0, quizBaseOffset + quizStep))
        : quizLineMoves.slice(0, Math.max(0, quizStep));
      setQuizView({ quizId: activeQuiz.id, step: null, browsingAway: true });
      void session.playMoves([...prefix, ...moves.slice(0, step)], true, 0, baseFen);
      return;
    }
    const branch = activeLine !== null || state.ply < state.moves.length;
    void session.playMoves(moves.slice(0, step), branch);
  };

  const hasDiverged = useMemo(() => {
    if (!state) return false;
    return (
      state.startFen !== state.anchor.startFen ||
      state.ply !== state.anchor.ply ||
      state.moves.length !== state.anchor.moves.length ||
      state.moves.some((move, index) => move !== state.anchor.moves[index])
    );
  }, [state]);

  const navMoves = activeLine
    ? activeLine.moves
    : activeProseLine
      ? activeProseLine.moves
      : viewingQuiz && activeQuiz
        ? quizNavMoves
        : (state?.moves ?? []);
  const navPly =
    activeLine && state?.activeLine
      ? state.activeLine.step
      : activeProseLine
        ? activeProseLine.step
        : viewingQuiz && activeQuiz
          ? quizBaseOffset + quizStep
          : (state?.ply ?? 0);
  const handleSelectNav = (nextPly: number) => {
    setOptimisticMove(null);
    if (activeLine) {
      void session.selectLine(activeLine.id, nextPly);
      return;
    }
    if (activeProseLine) {
      const clamped = Math.max(0, Math.min(activeProseLine.moves.length, nextPly));
      setProseLine(prev => (prev ? { ...prev, step: clamped } : null));
      return;
    }
    if (viewingQuiz && activeQuiz) {
      const clamped = Math.max(0, Math.min(quizNavMoves.length, nextPly));
      const nextQuizStep = clamped - quizBaseOffset;
      if (activeGoodAttempt && nextQuizStep <= activeQuiz.playedMoves.length) {
        setDismissedGoodAttemptKey(`${activeQuiz.id}:${activeGoodAttempt.at}`);
        setQuizView({
          quizId: activeQuiz.id,
          step: nextQuizStep === activeQuiz.playedMoves.length ? null : nextQuizStep,
          browsingAway: false,
        });
        return;
      }
      setQuizView({ quizId: activeQuiz.id, step: nextQuizStep, browsingAway: false });
      return;
    }
    void session.selectPly(nextPly);
  };

  const handleStartSpar = async (opts: SparStartChoice) => {
    if (!state) return;
    setOptimisticMove(null);
    setHoveredPreview(null);
    setPinnedMention(null);
    if (activeQuiz) {
      await session.quizDismiss();
    }

    if (opts.mode === 'ranked') {
      // Ranked games start from move 1 on a fresh board, leaving this session as it was.
      setProseLine(null);
      const bot = sparBotName(spar.maiaAvailable ? 'maia3' : 'fallback', opts.elo);
      const sessionId = await session.loadIntoSession({
        fen: STANDARD_START_FEN,
        orientation: opts.playerColor,
        players:
          opts.playerColor === 'white'
            ? { white: 'You', black: bot }
            : { white: bot, black: 'You' },
        title: `Ranked · You vs ${bot}`,
        notes: '',
        annotationScope: 'all',
      });
      await spar.start({
        sessionId,
        mode: 'ranked',
        playerColor: opts.playerColor,
        elo: opts.elo,
        fogOfWar: true,
        startFen: STANDARD_START_FEN,
        moves: [],
        startPly: 0,
        opening: opts.opening,
      });
      return;
    }

    let startFen = state.startFen;
    let startMoves: readonly string[] = state.moves;
    if (activeLine && state.activeLine) {
      const prefix = activeLine.moves.slice(0, state.activeLine.step);
      startMoves =
        activeLine.from === 'start'
          ? prefix
          : [...state.moves.slice(0, activeLine.basePly), ...prefix];
      await session.patchState({
        moves: [...startMoves],
        ply: startMoves.length,
        activeLine: null,
        orientation: opts.playerColor,
      });
    } else if (activeProseLine) {
      const prefix = activeProseLine.moves.slice(0, activeProseLine.step);
      const baseMatchesMainline =
        activeProseLine.basePly <= state.moves.length &&
        (() => {
          try {
            return (
              replayFrom(state.startFen, state.moves.slice(0, activeProseLine.basePly)).fen() ===
              activeProseLine.baseFen
            );
          } catch {
            return false;
          }
        })();
      setProseLine(null);
      if (baseMatchesMainline) {
        startMoves = [...state.moves.slice(0, activeProseLine.basePly), ...prefix];
        await session.patchState({
          moves: [...startMoves],
          ply: startMoves.length,
          activeLine: null,
          orientation: opts.playerColor,
        });
      } else {
        startFen = shownFen;
        startMoves = [];
        await session.patchState({
          fen: shownFen,
          activeLine: null,
          orientation: opts.playerColor,
        });
      }
    } else if (state.ply < state.moves.length) {
      startMoves = state.moves.slice(0, state.ply);
      await session.patchState({
        moves: [...startMoves],
        ply: startMoves.length,
        activeLine: null,
        orientation: opts.playerColor,
      });
    } else if (state.orientation !== opts.playerColor) {
      await session.patchState({ orientation: opts.playerColor });
    }

    await spar.start({
      sessionId: state.id,
      mode: 'casual',
      playerColor: opts.playerColor,
      elo: opts.elo,
      fogOfWar: opts.fogOfWar,
      startFen,
      moves: startMoves,
      startPly: startMoves.length,
      // The bot's opening only applies to a game from the initial position.
      opening: startFen === STANDARD_START_FEN && startMoves.length === 0 ? opts.opening : null,
    });
  };

  const handlePauseForCoach = () => {
    spar.pauseForCoach();
    setComposerFocusSignal(n => n + 1);
  };

  const handleResumeSpar = async () => {
    if (!state || !spar.active) return;
    setProseLine(null);
    if (activeLine) await session.selectLine(null);
    if (state.ply < state.moves.length) {
      const trimmed = state.moves.slice(0, state.ply);
      await session.patchState({ moves: trimmed, ply: trimmed.length, activeLine: null });
    }
    spar.resume();
  };

  const handleSparTakeback = async () => {
    if (!state || !spar.active) return;
    if (state.ply <= spar.active.startPly) return;
    const isHumanTurn = state.turn === spar.active.playerColor;
    if (isHumanTurn && state.ply >= spar.active.startPly + 2) {
      await session.undo();
      await session.undo();
    } else {
      await session.undo();
    }
  };

  const handleAskCoachReview = async () => {
    if (!state || !spar.active) return;
    const engineLabel = spar.active.engineUsed === 'maia3' ? 'Maia3' : 'the sparring opponent';
    const fromMove = Math.floor(spar.active.startPly / 2) + 1;
    const kind = spar.active.mode === 'ranked' ? 'a ranked game' : 'sparring';
    const ending = spar.active.resigned ? ' I resigned.' : '';
    await session.sendMessage(
      `I just finished ${kind} as ${spar.active.playerColor} against ${engineLabel} (${spar.active.elo}) starting from move ${fromMove}.${ending} Can you review my key mistakes and missed tactics?`,
    );
  };

  const quizProseContext = useMemo(() => {
    if (!viewingQuiz || !activeQuiz) return null;
    const total = activeQuizSet?.items.length ?? 1;
    const idx = activeQuizSet?.current ?? 0;
    const prefix = total > 1 ? `Quiz ${idx + 1}/${total}` : 'Quiz';
    const label = activeQuiz.baseLabel ? `${prefix} · ${activeQuiz.baseLabel}` : prefix;
    if (quizLead) {
      return {
        label,
        moves: [...quizNavMoves],
        step: Math.max(0, Math.min(quizNavMoves.length, quizBaseOffset + quizStep)),
        shownFen,
        baseFen: quizLead.startFen,
        basePly: 0,
      };
    }
    return {
      label,
      moves: [...quizLineMoves],
      step: Math.max(0, Math.min(quizLineMoves.length, quizStep)),
      shownFen,
      baseFen: activeQuiz.baseFen,
    };
  }, [
    viewingQuiz,
    activeQuiz,
    activeQuizSet,
    quizLead,
    quizNavMoves,
    quizBaseOffset,
    quizStep,
    shownFen,
    quizLineMoves,
  ]);

  const handleAskCoachAboutQuizMove = async (san: string) => {
    if (!state || !activeQuiz) return;
    const total = activeQuizSet?.items.length ?? 1;
    const idx = activeQuizSet?.current ?? 0;
    const prefix = total > 1 ? `Quiz ${idx + 1}/${total}` : 'this quiz';
    await session.sendMessage(
      `In ${prefix} ("${activeQuiz.prompt}"), I tried ${san} — why doesn't ${san} work here?`,
      quizProseContext ? { proseLine: quizProseContext } : undefined,
    );
  };

  const handleSendQuizResults = async () => {
    if (!state || !activeQuizSet || sendingQuizResults) return;
    const items = activeQuizSet.items;
    const solvedCount = items.filter(q => q.status === 'solved').length;
    const revealedCount = items.filter(q => q.status === 'revealed').length;

    const describeItem = (item: (typeof items)[number]) => {
      const status =
        item.status === 'solved'
          ? 'Solved'
          : item.status === 'revealed'
            ? 'Revealed'
            : 'In progress';
      const wrongMoves = item.attempts
        .filter(a => a.verdict === 'wrong' || a.verdict === 'unexpected')
        .map(a => a.san);
      const uniqueWrong = [...new Set(wrongMoves)];
      const stats: string[] = [];
      if (wrongMoves.length > 0) {
        stats.push(`${wrongMoves.length} wrong (${uniqueWrong.slice(0, 4).join(', ')})`);
      } else {
        stats.push('clean');
      }
      if (item.hintsRevealed > 0) {
        stats.push(`${item.hintsRevealed} hint${item.hintsRevealed === 1 ? '' : 's'}`);
      }
      const promptMax = items.length > 10 ? 52 : 90;
      const promptSnippet =
        item.prompt.length > promptMax
          ? `${item.prompt.slice(0, promptMax - 1).trimEnd()}…`
          : item.prompt;
      if (item.fromStart) stats.push('from move 1');
      return `${status} (${stats.join(', ')}) — ${promptSnippet}`;
    };

    let text: string;
    if (items.length === 1) {
      text = `Finished quiz: ${describeItem(items[0]!)}`;
    } else {
      const titlePart = activeQuizSet.title ? ` "${activeQuizSet.title}"` : '';
      const breakdown =
        revealedCount > 0
          ? `${solvedCount}/${items.length} solved, ${revealedCount} revealed`
          : `all ${solvedCount}/${items.length} solved`;
      const lines = items.map((item, i) => `${i + 1}. ${describeItem(item)}`);
      text = `Finished quiz set${titlePart} (${breakdown}):\n${lines.join('\n')}`;
    }
    if (text.length > 9800) {
      text = `${text.slice(0, 9797).trimEnd()}…`;
    }

    setSendingQuizResults(true);
    try {
      await session.sendMessage(
        text,
        items.length === 1 && quizProseContext ? { proseLine: quizProseContext } : undefined,
      );
      setQuizView({ quizId: '', step: null, browsingAway: false });
      await session.quizDismiss();
    } finally {
      setSendingQuizResults(false);
    }
  };

  const handleStartSelfQuiz = async () => {
    if (!state) return;
    if (spar.active) spar.end();
    const best = analysis.engine.data?.moves[0];
    if (!best) return;
    const lineMoves = best.continuation.slice(0, 3);
    const effectiveLine = lineMoves.length > 0 ? lineMoves : [best.san];
    const sideName = shownGame.turn() === 'w' ? 'White' : 'Black';
    const pieceNames: Record<string, string> = {
      p: 'pawn',
      n: 'knight',
      b: 'bishop',
      r: 'rook',
      q: 'queen',
      k: 'king',
    };
    const probe = new Chess(shownFen);
    const quizSteps: Array<{
      answers: Array<{ san: string; verdict: 'correct'; reply?: string }>;
      hint: string;
    }> = [];
    for (let i = 0; i < effectiveLine.length; i += 2) {
      const userMove = probe.move(effectiveLine[i]!);
      const hintPiece = pieceNames[userMove.piece] ?? 'piece';
      let replySan: string | undefined;
      if (i + 1 < effectiveLine.length) {
        replySan = probe.move(effectiveLine[i + 1]!).san;
      }
      quizSteps.push({
        answers: [
          { san: userMove.san, verdict: 'correct', ...(replySan ? { reply: replySan } : {}) },
        ],
        hint: `Look for an active ${hintPiece} move starting from ${userMove.from}.`,
      });
    }
    await session.patchState({
      quiz: {
        prompt: `Find the strongest continuation for ${sideName} in this position.`,
        steps: quizSteps,
        solutionNote: `Stockfish prefers ${effectiveLine.join(' ')}.`,
        fogOfWar: true,
        fen: shownFen,
      },
    });
    setProseLine(null);
    setQuizView({ quizId: '', step: null, browsingAway: false });
  };

  const handleUndoGoodAttempt = () => {
    if (!activeQuiz || !activeGoodAttempt) return;
    setOptimisticMove(null);
    setDismissedGoodAttemptKey(`${activeQuiz.id}:${activeGoodAttempt.at}`);
    setQuizView({ quizId: activeQuiz.id, step: null, browsingAway: false });
  };

  const handleUndo = () => {
    setOptimisticMove(null);
    if (viewingQuiz && activeGoodAttempt) {
      handleUndoGoodAttempt();
      return;
    }
    if (activeProseLine) {
      if (activeProseLine.step > 0) {
        setProseLine(prev => (prev ? { ...prev, step: prev.step - 1 } : null));
      }
      return;
    }
    void session.undo();
  };

  const canUndo =
    !!state &&
    ((viewingQuiz && !!activeGoodAttempt) ||
      (!viewingQuiz &&
        activeQuiz?.status !== 'active' &&
        spar.active?.status !== 'playing' &&
        (activeLine !== null || activeProseLine !== null
          ? navPly > 0
          : state.ply === state.moves.length && state.ply > 0)));

  const statusText =
    activeLine && state?.activeLine
      ? `Previewing · ${activeLine.label} (${state.activeLine.step}/${activeLine.moves.length})`
      : activeProseLine
        ? activeProseLine.moves.length > 0
          ? `Previewing line (${activeProseLine.step}/${activeProseLine.moves.length})`
          : `Viewing · ${activeProseLine.label}`
        : viewingQuiz && activeQuiz
          ? activeQuiz.status === 'active'
            ? activeGoodAttempt && quizStep === activeQuiz.playedMoves.length + 1
              ? `Good move (${activeGoodAttempt.san}) · press ← or Undo to try another move`
              : atActiveQuizStep
                ? `Quiz · ${activeQuiz.side === 'white' ? 'White' : 'Black'} to play`
                : 'Reviewing earlier move · press → to return to quiz'
            : activeQuiz.status === 'solved'
              ? 'Quiz solved! Play any move to explore'
              : 'Quiz solution · play any move to explore'
          : spar.active && spar.active.status === 'playing'
            ? spar.thinking
              ? `${spar.active.engineUsed === 'maia3' ? 'Maia3' : 'Opponent'} is thinking…`
              : 'Your turn'
            : annotateMode
              ? 'Annotate · click square to highlight, or two squares for an arrow'
              : describeTurn(shownGame, result, state?.interactive ?? true);

  const hasAgentContent =
    !!state &&
    (state.notes.length > 0 ||
      (state.noteEntries?.length ?? 0) > 0 ||
      !!state.quiz ||
      state.messages.length > 0 ||
      state.agentStatus?.state === 'working' ||
      state.lines.length > 0 ||
      shownArrows.length > 0 ||
      shownHighlights.length > 0 ||
      state.moves.length > 0);

  const activeCitations = useMemo(
    () => (state && citedState.sessionId === state.id ? citedState.quotes : []),
    [state, citedState],
  );

  const handleCiteSelection = useCallback(
    (excerpt: string) => {
      if (!state) return;
      setCitedState(prev => {
        const base = prev.sessionId === state.id ? prev.quotes : [];
        if (base.includes(excerpt) || base.length >= 5) {
          return { sessionId: state.id, quotes: base };
        }
        return { sessionId: state.id, quotes: [...base, excerpt] };
      });
      setComposerFocusSignal(n => n + 1);
    },
    [state],
  );

  const handleRemoveCitation = useCallback(
    (index: number) => {
      if (!state) return;
      setCitedState(prev => {
        if (prev.sessionId !== state.id) return prev;
        return { sessionId: state.id, quotes: prev.quotes.filter((_, i) => i !== index) };
      });
    },
    [state],
  );

  const currentPositionLabel = useMemo(() => {
    if (activeProseLine) {
      if (activeProseLine.step > 0) {
        const san = activeProseLine.moves[activeProseLine.step - 1];
        if (san) {
          const moveLabel = formatMoveLabel(activeProseLine.baseFen, activeProseLine.step - 1, san);
          return activeProseLine.label.endsWith(san)
            ? activeProseLine.label
            : `${activeProseLine.label} · ${moveLabel}`;
        }
      }
      return activeProseLine.label;
    }
    if (activeLine && state?.activeLine) {
      if (state.activeLine.step > 0) {
        const san = activeLine.moves[state.activeLine.step - 1];
        if (san) {
          const moveLabel = formatMoveLabel(activeLine.baseFen, state.activeLine.step - 1, san);
          return activeLine.label.endsWith(san)
            ? activeLine.label
            : `${activeLine.label} · ${moveLabel}`;
        }
      }
      return activeLine.label;
    }
    if (viewingQuiz && activeQuiz && quizProseContext) {
      return quizProseContext.label;
    }
    if (!state || state.ply === 0) return 'Start';
    const san = state.moves[state.ply - 1];
    return san
      ? `After ${formatMoveLabel(state.startFen, state.ply - 1, san)}`
      : `Ply ${state.ply}`;
  }, [state, activeLine, activeProseLine, viewingQuiz, activeQuiz, quizProseContext]);

  const notesTargetLabel = useMemo(() => {
    if (!state || state.notesPly === null) return null;
    if (state.notesPly === 0) return 'Start';
    const san = state.moves[state.notesPly - 1];
    return san ? formatMoveLabel(state.startFen, state.notesPly - 1, san) : `ply ${state.notesPly}`;
  }, [state]);

  const threadTurnCount = (state?.messages.length ?? 0) + (state?.noteEntries?.length ?? 0);
  const prevTurnCountRef = useRef<{ sessionId: string; count: number }>({
    sessionId: '',
    count: 0,
  });
  useEffect(() => {
    const sid = state?.id ?? '';
    const prev = prevTurnCountRef.current;
    prevTurnCountRef.current = { sessionId: sid, count: threadTurnCount };
    if (!sid || prev.sessionId !== sid || threadTurnCount <= prev.count) return;
    const container = agentBodyRef.current;
    if (!container) return;
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    if (distanceFromBottom < 260) {
      requestAnimationFrame(() => {
        container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
      });
    }
  }, [state?.id, threadTurnCount]);

  const copySessionId = () => {
    if (!state) return;
    void navigator.clipboard?.writeText(state.id).then(() => {
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1600);
    });
  };

  const handleDeleteCurrent = () => {
    if (!state) return;
    if (
      state.moves.length > 0 || state.notes.length > 0 || state.lines.length > 0
        ? window.confirm(`Delete session "${state.title || state.id}"?`)
        : true
    ) {
      void session.deleteSession(state.id);
    }
  };

  const seat = (color: 'white' | 'black') => {
    const side = material[color];
    const name = state?.players?.[color] || (color === 'white' ? 'White' : 'Black');
    return (
      <>
        <strong className="player-name" title={name}>
          {name}
        </strong>
        <CapturedPieces
          pieces={side.pieces}
          advantage={side.advantage}
          pieceColor={color === 'white' ? 'black' : 'white'}
        />
      </>
    );
  };

  const measureSplit = (): LayoutSplit | null => {
    const q = (sel: string) =>
      document.querySelector<HTMLElement>(`main.agent ${sel}`)?.getBoundingClientRect().width;
    const board = q('.board-wrap');
    const section = q('.board-section');
    const panel = sidebarRef.current?.getBoundingClientRect().width;
    if (board === undefined || section === undefined || panel === undefined) return null;
    return { board, section, panel, tall: q('.board-tall-probe') ?? board };
  };

  /**
   * Moves the board/sidebar boundary with both outer edges fixed: the pair keeps its total
   * width (frozen if it was automatic) and the sidebar takes what the board gives up.
   */
  const applySplit = (split: LayoutSplit, targetBoard: number, persist: boolean) => {
    const total = Math.round(split.section + split.panel);
    const chrome = split.section - split.board;
    const maxBoard = Math.max(
      MIN_BOARD_SIZE,
      Math.min(split.tall, total - chrome - MIN_SIDEBAR_WIDTH),
    );
    const board = Math.round(Math.min(Math.max(targetBoard, MIN_BOARD_SIZE), maxBoard));
    // At full height the cap does nothing, so drop it.
    const cap = board >= Math.floor(split.tall) ? null : board;
    setWorkspaceWidth(total);
    setBoardSize(cap);
    if (persist) {
      persistSize(WORKSPACE_STORAGE_KEY, total);
      persistSize(BOARD_SIZE_STORAGE_KEY, cap);
    }
  };

  /** Changes the pair's total width; it stays centered, so both margins change equally. */
  const applyOuterWidth = (split: LayoutSplit, targetTotal: number, persist: boolean) => {
    const minTotal = split.section - split.board + MIN_BOARD_SIZE + MIN_SIDEBAR_WIDTH;
    const total = Math.round(Math.min(Math.max(targetTotal, minTotal), window.innerWidth));
    setWorkspaceWidth(total);
    if (persist) persistSize(WORKSPACE_STORAGE_KEY, total);
  };

  /** Board back to full height inside the current total width. */
  const resetSplit = () => {
    const split = measureSplit();
    if (split) applySplit(split, split.tall, true);
  };

  /** Back to the automatic, centered layout. */
  const resetLayout = () => {
    setWorkspaceWidth(null);
    setBoardSize(null);
    persistSize(WORKSPACE_STORAGE_KEY, null);
    persistSize(BOARD_SIZE_STORAGE_KEY, null);
  };

  const startLayoutDrag = (kind: 'split' | 'outer', event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const split = measureSplit();
    if (!split) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { kind, startX: event.clientX, split, latest: null };
    setResizing(true);
  };

  const handleLayoutDragMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    if (drag.kind === 'split') {
      // The board's left edge is fixed, so the boundary follows the pointer 1:1.
      drag.latest = drag.split.board + dx;
      applySplit(drag.split, drag.latest, false);
    } else {
      // Centered: the right edge moves half as far as the total width changes.
      drag.latest = drag.split.section + drag.split.panel + 2 * dx;
      applyOuterWidth(drag.split, drag.latest, false);
    }
  };

  const finishLayoutDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setResizing(false);
    if (drag.latest === null) return;
    if (drag.kind === 'split') applySplit(drag.split, drag.latest, true);
    else applyOuterWidth(drag.split, drag.latest, true);
  };

  const layoutKeyDown = (kind: 'split' | 'outer', event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Home') {
      event.preventDefault();
      if (kind === 'split') resetSplit();
      else resetLayout();
      return;
    }
    const sign =
      event.key === 'ArrowRight' || (kind === 'split' && event.key === 'ArrowDown')
        ? 1
        : event.key === 'ArrowLeft' || (kind === 'split' && event.key === 'ArrowUp')
          ? -1
          : 0;
    if (!sign) return;
    event.preventDefault();
    const split = measureSplit();
    if (!split) return;
    const step = event.shiftKey ? 48 : 20;
    if (kind === 'split') applySplit(split, split.board + sign * step, true);
    else applyOuterWidth(split, split.section + split.panel + 2 * sign * step, true);
  };

  const handleBoardGripDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const split = measureSplit();
    if (!split) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    boardDragRef.current = { startX: event.clientX, startY: event.clientY, split, latest: null };
    setResizingBoard(true);
  };

  const handleBoardGripMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = boardDragRef.current;
    if (!drag) return;
    // With the outer edges fixed, the board's left edge stays put while it is centered
    // vertically, so per unit of size the corner moves (1, ½): least-squares fit to the pointer.
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    drag.latest = drag.split.board + (dx + 0.5 * dy) / 1.25;
    applySplit(drag.split, drag.latest, false);
  };

  const finishBoardResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = boardDragRef.current;
    if (!drag) return;
    boardDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setResizingBoard(false);
    if (drag.latest !== null) applySplit(drag.split, drag.latest, true);
  };

  const boardGrip = (
    <div
      className="board-size-grip"
      role="separator"
      aria-label="Resize board (double-click to reset)"
      title="Drag to resize the board · double-click to reset"
      tabIndex={0}
      onPointerDown={handleBoardGripDown}
      onPointerMove={handleBoardGripMove}
      onPointerUp={finishBoardResize}
      onPointerCancel={finishBoardResize}
      onDoubleClick={resetSplit}
      onKeyDown={event => layoutKeyDown('split', event)}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M10 10 4.5 4.5M4.5 10.5v-6h6M14 14l5.5 5.5M19.5 13.5v6h-6" />
      </svg>
    </div>
  );

  const mainStyle =
    workspaceWidth !== null || boardSize !== null
      ? ({
          ...(workspaceWidth !== null ? { '--workspace-width': `${workspaceWidth}px` } : {}),
          ...(boardSize !== null ? { '--board-limit': `${boardSize}px` } : {}),
        } as CSSProperties)
      : undefined;

  return (
    <main
      className={`agent ${showEvalChart ? 'has-eval-chart' : ''} ${
        activeLine || activeProseLine || spar.active ? 'has-sideline' : ''
      } ${workspaceWidth !== null ? 'has-workspace-width' : ''} ${resizing ? 'is-resizing' : ''} ${resizingBoard ? 'is-resizing-board' : ''} ${evalCollapsed ? 'eval-collapsed' : ''}`}
      style={mainStyle}
    >
      <div className="workspace">
        <section className="board-section" aria-label="Interactive chess board">
          <div className="board-tall-probe" aria-hidden="true" />
          <div className="stage">
            <div className="player">
              {seat(flipped ? 'white' : 'black')}
              <div className="board-top-right">
                <OpenInMenu fen={shownFen} flipped={flipped} resolvePath={resolveShownLine} />
              </div>
            </div>

            <Board
              id="session-board"
              position={shownGame}
              flipped={flipped}
              interactive={interactive}
              onMove={handleMove}
              arrows={shownArrows}
              activeArrow={activeArrow}
              activeHighlight={activeHighlight}
              previewArrows={previewArrows}
              previewHighlights={previewHighlights}
              candidates={candidateArrows}
              highlights={shownHighlights}
              badge={moveBadge}
              annotateMode={annotateMode}
              resizeHandle={boardGrip}
              onToggleArrow={(from, to) => void session.toggleUserArrow(from, to, shownFen)}
              onToggleHighlight={sq => void session.toggleUserHighlight(sq, shownFen)}
              onClearUserAnnotations={() => {
                setPinnedMention(null);
                if (hasUserMarks) void session.clearUserAnnotations(shownFen);
              }}
              evalBar={<EvalBar score={evalBarScore} flipped={flipped} masked={fogOfWar} />}
            />

            <div className="player">
              {seat(flipped ? 'black' : 'white')}
              <strong className="game-status" role="status">
                {statusText}
              </strong>
            </div>

            {spar.active && !activeLine && !activeProseLine && (
              <SparBar
                spar={spar.active}
                thinking={spar.thinking}
                error={spar.error}
                resultText={result}
                canTakeback={!!state && state.ply > spar.active.startPly && !spar.thinking}
                onPauseForCoach={handlePauseForCoach}
                onResume={() => void handleResumeSpar()}
                onTakeback={() => void handleSparTakeback()}
                onRetry={spar.retry}
                onResign={() => void spar.resign()}
                onAskCoachReview={() => void handleAskCoachReview()}
                onEnd={spar.end}
              />
            )}

            {(activeLine || activeProseLine) && (
              <div className="sideline-bar" role="region" aria-label="Previewing variation line">
                <span
                  className="agent-line-dot"
                  style={{ background: activeLine ? activeLine.color : WHITE_PREVIEW_COLOR }}
                />
                <span className="sideline-moves">
                  {activeProseLine ? (
                    activeProseLine.moves.length > 0 ? (
                      activeProseLine.moves.map((san, index) => {
                        const step = index + 1;
                        return (
                          <button
                            key={index}
                            type="button"
                            aria-current={activeProseLine.step === step ? 'step' : undefined}
                            onClick={() => setProseLine(prev => (prev ? { ...prev, step } : null))}
                          >
                            {formatMoveLabel(activeProseLine.baseFen, index, san)}
                          </button>
                        );
                      })
                    ) : (
                      <strong>{activeProseLine.label}</strong>
                    )
                  ) : (
                    <strong>{activeLine!.label}</strong>
                  )}
                </span>
                <button
                  className="sideline-back"
                  onClick={() => {
                    if (activeProseLine) setProseLine(null);
                    else void session.selectLine(null);
                  }}
                >
                  Back to position
                </button>
              </div>
            )}

            <div className="board-toolbar">
              <div className="board-nav-group">
                <button
                  type="button"
                  className="eval-toggle"
                  aria-expanded={!evalCollapsed}
                  aria-label={evalCollapsed ? 'Show evaluation bar' : 'Hide evaluation bar'}
                  title={evalCollapsed ? 'Show evaluation bar' : 'Hide evaluation bar'}
                  onClick={toggleEvalCollapsed}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d={evalCollapsed ? 'm9 5 7 7-7 7' : 'm15 5-7 7 7 7'} />
                  </svg>
                </button>
                <HistoryNavigation
                  moves={navMoves}
                  ply={navPly}
                  onSelect={handleSelectNav}
                  endLabel={activeLine || activeProseLine ? 'End of line' : 'Latest move'}
                />
              </div>
              <div className="controls">
                {spar.active?.status !== 'playing' && (
                  <button disabled={!canUndo} onClick={handleUndo}>
                    <Icon name="undo" size={15} />
                    Undo
                  </button>
                )}
                {hasDiverged && !spar.active && (
                  <button
                    title="Return to the anchor position"
                    onClick={() => void session.resetToAnchor()}
                  >
                    Reset
                  </button>
                )}
                <button onClick={() => void session.flip()}>
                  <Icon name="flip" size={15} />
                  Flip
                </button>
                <button
                  type="button"
                  aria-pressed={annotateMode}
                  className={annotateMode ? 'is-toggled' : undefined}
                  title="Draw arrows & highlights (or right-click on desktop)"
                  onClick={() => setAnnotateMode(v => !v)}
                >
                  <Icon name="pencil" size={14} />
                  Annotate
                </button>
                <SparMenuButton
                  defaultColor={state?.orientation ?? 'white'}
                  defaultElo={spar.defaultElo}
                  positionLabel={currentPositionLabel}
                  atInitialPosition={shownFen === STANDARD_START_FEN}
                  maiaAvailable={spar.maiaAvailable}
                  isActive={!!spar.active}
                  disabled={!state || !connected || (!!result && !isOwner)}
                  canRank={isOwner}
                  ratings={spar.ratings}
                  rankedInProgress={
                    spar.active?.mode === 'ranked' && spar.active.status !== 'finished'
                  }
                  onOpen={spar.refreshRating}
                  onStart={handleStartSpar}
                />
              </div>
            </div>

            {showEvalChart && (
              <EvalChart
                points={evalChart.points}
                currentPly={
                  activeLine || activeProseLine || viewingQuiz ? null : (state?.ply ?? null)
                }
                scanning={evalChart.scanning}
                fogReason={fogReason}
                onSelectPly={targetPly => {
                  setProseLine(null);
                  if (activeQuiz) {
                    setQuizView({ quizId: activeQuiz.id, step: null, browsingAway: true });
                  }
                  void session.selectPly(targetPly);
                }}
              />
            )}
          </div>
        </section>

        <div
          className="sidebar-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="Move the board and sidebar boundary (double-click to reset)"
          title="Drag to trade width between board and sidebar · double-click to reset"
          tabIndex={0}
          onPointerDown={event => startLayoutDrag('split', event)}
          onPointerMove={handleLayoutDragMove}
          onPointerUp={finishLayoutDrag}
          onPointerCancel={finishLayoutDrag}
          onDoubleClick={resetSplit}
          onKeyDown={event => layoutKeyDown('split', event)}
        />
        <div
          className="sidebar-resizer outer-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the layout width (double-click to reset)"
          title="Drag to resize the layout's margins · double-click to reset"
          tabIndex={0}
          onPointerDown={event => startLayoutDrag('outer', event)}
          onPointerMove={handleLayoutDragMove}
          onPointerUp={finishLayoutDrag}
          onPointerCancel={finishLayoutDrag}
          onDoubleClick={resetLayout}
          onKeyDown={event => layoutKeyDown('outer', event)}
        />

        <header className="agent-header">
          <div className="agent-header-top session-toolbar">
            <div className="session-picker">
              <select
                aria-label="Session"
                value={state?.id ?? ''}
                onChange={event => session.selectSession(event.target.value)}
              >
                {session.sessions.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.title ? `${item.title} (${item.id})` : `Session ${item.id}`}
                  </option>
                ))}
              </select>
              <div className="new-menu-wrap" ref={newMenuRef}>
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={newMenuOpen}
                  title="New session or load game"
                  onClick={() => setNewMenuOpen(open => !open)}
                >
                  <Icon name="plus" size={14} />
                  <span className="new-btn-label">New</span>
                  <Icon name="chevronDown" size={13} />
                </button>
                {newMenuOpen && (
                  <div className="new-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setNewMenuOpen(false);
                        void session.createSession();
                      }}
                    >
                      <Icon name="plus" size={14} />
                      New blank board
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      disabled={!state}
                      onClick={() => {
                        setNewMenuOpen(false);
                        setLoadOpen(true);
                      }}
                    >
                      <Icon name="upload" size={14} />
                      {isOwner
                        ? 'Load Chess.com / Spar / PGN / FEN…'
                        : 'Load Chess.com / PGN / FEN…'}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      disabled={!state || !analysis.engine.data?.moves[0] || !!result}
                      title="Start a Fog-of-War quiz from the current position using Stockfish's top line"
                      onClick={() => {
                        setNewMenuOpen(false);
                        void handleStartSelfQuiz();
                      }}
                    >
                      <Icon name="target" size={14} />
                      Quiz this position
                    </button>
                  </div>
                )}
              </div>
              <button
                type="button"
                title="Delete session"
                aria-label="Delete session"
                disabled={!state}
                onClick={handleDeleteCurrent}
              >
                <Icon name="trash" size={14} />
              </button>
            </div>
            <div className="corner-actions">
              <button
                type="button"
                className="corner-icon-btn"
                aria-label="Settings"
                title="Settings"
                onClick={openSettings}
              >
                <Icon name="settings" size={16} />
              </button>
              <button
                type="button"
                className="corner-icon-btn"
                aria-label="Connect an agent / Getting Started"
                title="Connect an agent / Getting Started"
                onClick={() => setHelpOpen(true)}
              >
                <Icon name="help" size={17} />
              </button>
            </div>
          </div>

          <h2>{state?.title || 'Interactive board'}</h2>
          {error && (
            <p className="repertoire-error" role="alert">
              {error}
            </p>
          )}
        </header>

        <section ref={sidebarRef} className="agent-panel" aria-label="Session sidebar">
          {activeQuiz && (
            <QuizCard
              quiz={activeQuiz}
              quizSet={activeQuizSet}
              activeGoodAttempt={activeGoodAttempt}
              isViewingQuiz={
                viewingQuiz &&
                (activeQuiz.status === 'active'
                  ? atActiveQuizStep ||
                    (!!activeGoodAttempt && quizStep === activeQuiz.playedMoves.length + 1)
                  : quizStep >= 0)
              }
              quizViewStep={quizStep}
              coachName={state?.webhook?.label || 'coach'}
              hasWebhook={!!state?.webhook}
              sendingResults={sendingQuizResults}
              onUndoGoodAttempt={handleUndoGoodAttempt}
              onJumpToQuiz={() => {
                setProseLine(null);
                if (activeLine) void session.selectLine(null);
                setQuizView({ quizId: activeQuiz.id, step: null, browsingAway: false });
              }}
              onSelectQuizStep={step => {
                setProseLine(null);
                if (activeLine) void session.selectLine(null);
                setQuizView({ quizId: activeQuiz.id, step, browsingAway: false });
              }}
              onNextQuiz={() => {
                setProseLine(null);
                if (activeLine) void session.selectLine(null);
                setQuizView({ quizId: '', step: null, browsingAway: false });
                void session.quizNext();
              }}
              onSelectQuiz={index => {
                setProseLine(null);
                if (activeLine) void session.selectLine(null);
                setQuizView({ quizId: '', step: null, browsingAway: false });
                void session.quizSelect(index);
              }}
              onSendResults={() => void handleSendQuizResults()}
              onHint={() => void session.quizHint()}
              onReveal={() => {
                setQuizView({ quizId: activeQuiz.id, step: null, browsingAway: false });
                void session.quizReveal();
              }}
              onReset={() => {
                setQuizView({ quizId: activeQuiz.id, step: 0, browsingAway: false });
                void session.quizReset();
              }}
              fromStart={!!activeQuizSet?.fromStart}
              canFromStart={!!activeQuiz.fromStart || (quizLead?.moves.length ?? 0) >= 2}
              onToggleFromStart={enabled => {
                setProseLine(null);
                if (activeLine) void session.selectLine(null);
                setQuizView({ quizId: activeQuiz.id, step: 0, browsingAway: false });
                void session.quizFromStart(enabled);
              }}
              onDismiss={() => {
                setQuizView({ quizId: '', step: null, browsingAway: false });
                void session.quizDismiss();
              }}
              onAskCoachAboutMove={san => void handleAskCoachAboutQuizMove(san)}
            />
          )}

          <div ref={agentBodyRef} className="agent-body">
            {!hasAgentContent ? (
              <div className="agent-empty">
                <p>
                  Move pieces on the board, right-click to draw arrows or highlight squares, or load
                  a Chess.com game / PGN. Click <strong>?</strong> in the top-right corner to copy a
                  Getting Started prompt for your coding agent.
                </p>
                {state && (
                  <div className="agent-empty-actions">
                    <button type="button" className="primary" onClick={() => setHelpOpen(true)}>
                      Connect an agent
                    </button>
                    <button type="button" onClick={() => setLoadOpen(true)}>
                      Load game / FEN
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <>
                <ConversationThread
                  sessionId={state.id}
                  messages={state.messages}
                  noteEntries={state.noteEntries ?? []}
                  legacyNotes={state.notes}
                  legacyStage={state.notesStage}
                  legacyNotesFen={state.notesFen}
                  legacyNotesPly={state.notesPly}
                  legacyNotesLabel={notesTargetLabel}
                  shownFen={shownFen}
                  startFen={startFen}
                  moves={stableMoves}
                  contextLines={stableContextLines}
                  webhook={state.webhook}
                  agentStatus={state.agentStatus}
                  activePreviewId={activePinnedId}
                  onJumpToPosition={handleJumpToPosition}
                  onJumpAndPreview={handleJumpAndPreview}
                  onHoverMention={handleHoverShownMention}
                  onTogglePinMention={handleTogglePinShownMention}
                  onExploreLine={handleExploreProseLine}
                  onRetryMessage={session.retryMessage}
                />

                {(shownArrows.length > 0 || shownHighlights.length > 0) && (
                  <section className="agent-section" aria-label="Board annotations">
                    <div className="agent-section-head">
                      <h3 className="label">Annotations</h3>
                      {hasUserMarks && (
                        <button
                          type="button"
                          onClick={() => void session.clearUserAnnotations(shownFen)}
                        >
                          Clear yours
                        </button>
                      )}
                    </div>
                    <div className="agent-legend">
                      {agentArrows.map(arrow => (
                        <ArrowChip
                          key={`agent-${arrow.id}`}
                          arrow={arrow}
                          activeKey={`agent:${arrow.id}`}
                          active={activeArrow === `agent:${arrow.id}`}
                          onFocusArrow={setActiveArrow}
                        />
                      ))}
                      {userArrows.map(arrow => (
                        <ArrowChip
                          key={`user-${arrow.id}`}
                          arrow={arrow}
                          badge="you"
                          activeKey={`user:${arrow.id}`}
                          active={activeArrow === `user:${arrow.id}`}
                          onFocusArrow={setActiveArrow}
                        />
                      ))}
                      {agentHighlights.map((h, i) => {
                        const key = `agent:${i}:${h.square}`;
                        return (
                          <HighlightChip
                            key={`ah-${h.square}-${i}`}
                            highlight={h}
                            activeKey={key}
                            active={activeHighlight === key}
                            onFocusHighlight={setActiveHighlight}
                          />
                        );
                      })}
                      {userHighlights.map((h, i) => {
                        const key = `user:${i}:${h.square}`;
                        return (
                          <HighlightChip
                            key={`uh-${h.square}-${i}`}
                            highlight={h}
                            badge="you"
                            activeKey={key}
                            active={activeHighlight === key}
                            onFocusHighlight={setActiveHighlight}
                          />
                        );
                      })}
                    </div>
                  </section>
                )}

                {state.lines.length > 0 && (
                  <section className="agent-section" aria-label="Sidebar lines">
                    <div className="agent-section-head">
                      <h3 className="label">Lines ({state.lines.length})</h3>
                      {activeLine && (
                        <button onClick={() => void session.selectLine(null)}>Exit preview</button>
                      )}
                    </div>
                    <div className="agent-lines">
                      {state.lines.map(line => (
                        <LineCard
                          key={line.id}
                          line={line}
                          deferInitialParse={initialLineIds.has(line.id)}
                          startFen={startFen}
                          moves={stableMoves}
                          contextLines={stableContextLines}
                          activePreviewId={activePinnedId}
                          onHoverMention={handleHoverShownMention}
                          onTogglePinMention={handleTogglePinShownMention}
                          onExploreLine={handleExploreProseLine}
                          activeStep={
                            state.activeLine?.id === line.id ? state.activeLine.step : null
                          }
                          leadUpPly={leadUpPly(line, mainlineKeys, shownKey)}
                          onSelectStep={handleSelectLineStep}
                        />
                      ))}
                    </div>
                  </section>
                )}

                {state.moves.length > 0 && (
                  <section className="agent-section" aria-label="Moves on the board">
                    <div className="agent-section-head">
                      <h3 className="label">
                        {state.userMoves.length > 0
                          ? `Played line (+${state.userMoves.length} yours)`
                          : 'Played line'}
                      </h3>
                      {hasDiverged && (
                        <button onClick={() => void session.resetToAnchor()}>
                          Reset to anchor
                        </button>
                      )}
                    </div>
                    <div className="agent-moves-list">
                      <button
                        aria-current={!activeLine && state.ply === 0 ? 'step' : undefined}
                        onClick={() => void session.selectPly(0)}
                      >
                        Start
                      </button>
                      {state.moves.map((san, index) => {
                        const isUserMove =
                          state.userMoves.length > 0 &&
                          index >= state.moves.length - state.userMoves.length;
                        return (
                          <button
                            key={index}
                            className={isUserMove ? 'is-user-move' : undefined}
                            aria-current={
                              !activeLine && state.ply === index + 1 ? 'step' : undefined
                            }
                            onClick={() => void session.selectPly(index + 1)}
                          >
                            {formatMoveLabel(state.startFen, index, san)}
                          </button>
                        );
                      })}
                    </div>
                  </section>
                )}
              </>
            )}
          </div>

          {state && (
            <>
              <SelectionCiteButton containerRef={agentBodyRef} onCite={handleCiteSelection} />
              <AgentComposer
                webhook={state.webhook}
                positionLabel={currentPositionLabel}
                userMovesCount={state.userMoves.length}
                userArrows={userArrows}
                userHighlights={userHighlights}
                citations={activeCitations}
                focusSignal={composerFocusSignal}
                disabled={!connected}
                lockedMessage={rankedInPlay ? 'Your coach unlocks when the ranked game ends' : null}
                onRemoveCitation={handleRemoveCitation}
                onSend={async text => {
                  const quotesToSend = activeCitations;
                  await session.sendMessage(text, {
                    ...(quotesToSend.length ? { citations: quotesToSend } : {}),
                    ...(activeProseLine
                      ? {
                          proseLine: {
                            label: activeProseLine.label,
                            moves: activeProseLine.moves,
                            step: activeProseLine.step,
                            shownFen,
                            baseFen: activeProseLine.baseFen,
                            basePly: activeProseLine.basePly,
                          },
                        }
                      : quizProseContext
                        ? { proseLine: quizProseContext }
                        : {}),
                  });
                  if (quotesToSend.length) {
                    setCitedState({ sessionId: state.id, quotes: [] });
                  }
                }}
                onDisconnectWebhook={session.disconnectWebhook}
                onOpenConnectHelp={() => setHelpOpen(true)}
              />
            </>
          )}

          <div className="agent-analysis-drawer">
            <AnalysisPanel
              analysis={analysis}
              fen={shownFen}
              engineEnabled={settings.engineEnabled}
              explorerRatings={settings.explorerRatings}
              fogReason={fogReason}
              onToggleEngine={enabled => void save({ engineEnabled: enabled }).catch(() => {})}
              onChangeExplorerRatings={explorerRatings =>
                void save({ explorerRatings }).catch(() => {})
              }
              onOpenSettings={openSettings}
              onPlayLine={handlePlayAnalysisLine}
              onHoverPreview={handleHoverShownMention}
            />
          </div>
        </section>
      </div>

      <footer className="status-bar">
        {me && (
          <span className="status-user">
            {me.user}
            {me.devMode ? ' · dev' : ''}
          </span>
        )}
        <span>FEN</span>
        <code>{shownFen}</code>
        <span className="usage status-session">
          {state ? (
            <span className="status-session-id">
              <span>session: {state.id}</span>
              <button
                type="button"
                className={`status-copy-id${copiedId ? ' is-copied' : ''}`}
                title={copiedId ? 'Copied session ID' : 'Copy session ID'}
                aria-label="Copy session ID"
                onClick={copySessionId}
              >
                <Icon name={copiedId ? 'check' : 'copy'} size={12} />
              </button>
            </span>
          ) : (
            <span>No session</span>
          )}
          <span className="status-sep" aria-hidden="true">
            ·
          </span>
          <span
            className={`status-live ${connected ? 'is-live' : 'is-offline'}`}
            title={connected ? 'Live session connected' : 'Reconnecting…'}
          >
            <i aria-hidden="true" />
            {connected ? 'live' : loading ? 'loading…' : 'reconnecting…'}
          </span>
        </span>
      </footer>

      {loadOpen && state && (
        <LoadDialog
          state={state}
          onLoad={async patch => {
            await session.loadIntoSession(patch);
          }}
          onClose={() => setLoadOpen(false)}
        />
      )}
      {helpOpen && state && (
        <ConnectAgentDialog sessionId={state.id} onClose={() => setHelpOpen(false)} />
      )}
    </main>
  );
}

function OpenInMenu({
  fen,
  flipped,
  resolvePath,
}: {
  fen: string;
  flipped: boolean;
  /** The line through `fen`, so the external board can step back and forward through it. */
  resolvePath: () => AnalysisLine | null;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Built only while the menu is open: resolving the path replays the line.
  const links = open ? externalAnalysisLinks(fen, flipped, resolvePath()) : null;

  return (
    <div
      className={`open-in-wrap ${open ? 'is-open' : ''}`}
      ref={wrapRef}
      onPointerEnter={event => {
        if (event.pointerType === 'mouse') setOpen(true);
      }}
      onPointerLeave={event => {
        if (event.pointerType === 'mouse') setOpen(false);
      }}
    >
      <button
        type="button"
        className="open-in-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Open position in external analysis"
        title="Open in Chess.com or Lichess"
        onClick={() => setOpen(v => !v)}
      >
        <span>Analyze</span>
        <Icon name="externalLink" size={13} />
      </button>
      {open && (
        <div className="open-in-menu" role="menu" aria-label="Open position in analysis">
          <span className="open-in-menu-heading">Open analysis in</span>
          <a
            role="menuitem"
            href={links?.chessCom}
            target="_blank"
            rel="noreferrer"
            onClick={() => setOpen(false)}
          >
            <span>Chess.com</span>
            <Icon name="externalLink" size={12} />
          </a>
          <a
            role="menuitem"
            href={links?.lichess}
            target="_blank"
            rel="noreferrer"
            onClick={() => setOpen(false)}
          >
            <span>Lichess</span>
            <Icon name="externalLink" size={12} />
          </a>
        </div>
      )}
    </div>
  );
}

function ArrowChip({
  arrow,
  activeKey,
  badge,
  active,
  onFocusArrow,
}: {
  arrow: SessionArrow;
  activeKey: string;
  badge?: string;
  active: boolean;
  onFocusArrow: (id: string | null) => void;
}) {
  return (
    <button
      className={`agent-chip ${active ? 'is-active' : ''}`}
      onMouseEnter={() => onFocusArrow(activeKey)}
      onMouseLeave={() => onFocusArrow(null)}
      onFocus={() => onFocusArrow(activeKey)}
      onBlur={() => onFocusArrow(null)}
    >
      <i style={{ background: arrow.color }} />
      <span>{arrow.label || `${arrow.from} → ${arrow.to}`}</span>
      {badge && <em className="chip-badge">{badge}</em>}
    </button>
  );
}

function HighlightChip({
  highlight,
  activeKey,
  badge,
  active,
  onFocusHighlight,
}: {
  highlight: SessionHighlight;
  activeKey: string;
  badge?: string;
  active: boolean;
  onFocusHighlight: (id: string | null) => void;
}) {
  const showCoord =
    !!highlight.label && !new RegExp(`\\b${highlight.square}\\b`, 'i').test(highlight.label);
  return (
    <button
      type="button"
      className={`agent-chip ${active ? 'is-active' : ''}`}
      title={highlight.label ? `${highlight.square} — ${highlight.label}` : highlight.square}
      onMouseEnter={() => onFocusHighlight(activeKey)}
      onMouseLeave={() => onFocusHighlight(null)}
      onFocus={() => onFocusHighlight(activeKey)}
      onBlur={() => onFocusHighlight(null)}
    >
      <i className="is-square" style={{ background: highlight.color }} />
      {showCoord && <code className="chip-coord">{highlight.square}</code>}
      <span>{highlight.label || highlight.square}</span>
      {badge && <em className="chip-badge">{badge}</em>}
    </button>
  );
}

const LineCard = memo(function LineCard(props: {
  line: SessionLine;
  deferInitialParse: boolean;
  startFen?: string;
  moves: readonly string[];
  contextLines: readonly ProseContextLine[];
  activePreviewId: string | null;
  onHoverMention: (preview: MentionPreview | null) => void;
  onTogglePinMention: (id: string, preview: MentionPreview) => void;
  onExploreLine: (label: string, target: ProseExploreTarget) => void;
  activeStep: number | null;
  /**
   * The mainline ply the board is on when that ply is on the way to this line's start, the start
   * itself included (`line.basePly`); null when the board is anywhere else.
   */
  leadUpPly: number | null;
  onSelectStep: (lineId: string, step: number) => void;
}) {
  const {
    line,
    deferInitialParse,
    startFen,
    moves,
    contextLines,
    activePreviewId,
    onHoverMention,
    onTogglePinMention,
    onExploreLine,
    activeStep,
    leadUpPly,
    onSelectStep,
  } = props;
  const isActive = activeStep !== null;
  const atBase = leadUpPly === line.basePly;
  // Preview arrows are drawn on the shown position, so they need a path from it: the board is
  // stepping through this line, at its start, or on the mainline moves that lead to its start.
  const canPreview = isActive || leadUpPly !== null;
  const baseMove = line.basePly > 0 ? moves[line.basePly - 1] : undefined;
  const baseLabel =
    line.baseLabel ??
    (baseMove
      ? formatMoveLabel(startFen ?? STANDARD_START_FEN, line.basePly - 1, baseMove).replace(
          '… ',
          '...',
        )
      : undefined);
  const baseText = baseLabel ? `after ${baseLabel}` : line.basePly === 0 ? 'from start' : null;

  const lineContext = useMemo<ProsePositionContext>(
    () => ({
      baseFen: line.baseFen,
      basePly: line.basePly,
      startFen,
      moves,
      lines: contextLines,
    }),
    [line.baseFen, line.basePly, startFen, moves, contextLines],
  );

  const handleTitlePreview = () => {
    if (!canPreview) return;
    const startStep = isActive && activeStep > 0 ? activeStep : 0;
    const remaining = line.moves.slice(startStep, startStep + LINE_PREVIEW_MAX);
    if (remaining.length === 0) return;
    const fromFen =
      startStep > 0 ? replayFrom(line.baseFen, line.moves.slice(0, startStep)).fen() : line.baseFen;
    const arrows = previewMovesFromFen(fromFen, remaining);
    if (arrows.length === 0) return;
    // Before the line's start: draw the game moves that lead there first, faint, then the line.
    const leadUp = !isActive && leadUpPly !== null ? moves.slice(leadUpPly, line.basePly) : [];
    if (leadUp.length === 0) {
      onHoverMention({ arrows, highlights: [] });
      return;
    }
    const shown = replayFrom(startFen ?? STANDARD_START_FEN, moves.slice(0, leadUpPly!)).fen();
    const setup = previewMovesFromFen(shown, leadUp).map(arrow => ({ ...arrow, setup: true }));
    if (setup.length !== leadUp.length) return;
    onHoverMention({
      arrows: [...setup, ...arrows].map((arrow, i) => ({ ...arrow, step: i + 1 })),
      highlights: [],
    });
  };

  return (
    <article
      className={`agent-line ${isActive ? 'is-active' : ''}`}
      style={{ borderLeftColor: line.color }}
    >
      <div className="agent-line-header">
        <button
          type="button"
          className="agent-line-title"
          title={
            canPreview
              ? 'Hover to preview arrows · click to step through line'
              : 'Click to step through line'
          }
          onMouseEnter={handleTitlePreview}
          onMouseLeave={() => onHoverMention(null)}
          onFocus={handleTitlePreview}
          onBlur={() => onHoverMention(null)}
          onClick={() => {
            onHoverMention(null);
            onSelectStep(line.id, isActive ? Math.min(activeStep + 1, line.moves.length) : 1);
          }}
        >
          <strong>{line.label}</strong>
        </button>
        {baseText &&
          (atBase ? (
            <span className="line-base is-synced" title={`Board is ${baseText}`}>
              <i className="reply-pos-dot" aria-hidden="true" />
              <span>{baseText}</span>
            </span>
          ) : (
            <button
              type="button"
              className="line-base"
              title={`Set board to the position ${baseText}`}
              onClick={() => {
                onHoverMention(null);
                onSelectStep(line.id, 0);
              }}
            >
              {baseText}
            </button>
          ))}
      </div>
      {line.note && (
        <div className="agent-line-note">
          <NotesMarkdown
            markdown={line.note}
            context={lineContext}
            activePreviewId={activePreviewId}
            onHoverMention={onHoverMention}
            onTogglePinMention={onTogglePinMention}
            onExploreLine={onExploreLine}
            deferInitialParse={deferInitialParse}
          />
        </div>
      )}
      <div className="agent-line-moves">
        {line.moves.map((san, index) => {
          const step = index + 1;
          return (
            <button
              key={index}
              aria-current={activeStep === step ? 'step' : undefined}
              onClick={() => onSelectStep(line.id, step)}
            >
              {formatMoveLabel(line.baseFen, index, san)}
            </button>
          );
        })}
      </div>
    </article>
  );
});

/** Most arrows a line's hover preview draws; beyond this the board is unreadable. */
const LINE_PREVIEW_MAX = 8;

/** Placement, side to move, castling rights and en passant square: a FEN without its move counters. */
function positionKey(fen: string): string {
  return fen.split(' ', 4).join(' ');
}

/**
 * The mainline ply the board is on when hovering `line` can be previewed from it: a ply at or
 * before the line's start, on a mainline that still reaches that start. Null otherwise.
 */
function leadUpPly(
  line: SessionLine,
  mainlineKeys: readonly string[],
  shownKey: string,
): number | null {
  const baseKey = positionKey(line.baseFen);
  // The mainline has moved on from this line's start: only the start position itself previews.
  if (mainlineKeys[line.basePly] !== baseKey) return shownKey === baseKey ? line.basePly : null;
  const ply = mainlineKeys.lastIndexOf(shownKey, line.basePly);
  return ply < 0 ? null : ply;
}

function formatMoveLabel(baseFen: string, index: number, san: string): string {
  const parts = baseFen.split(' ');
  const startsBlack = parts[1] === 'b';
  const startMove = Number(parts[5]) || 1;
  const isWhite = startsBlack ? index % 2 === 1 : index % 2 === 0;
  const moveNumber = startMove + Math.floor((index + (startsBlack ? 1 : 0)) / 2);
  if (isWhite) return `${moveNumber}. ${san}`;
  if (index === 0) return `${moveNumber}… ${san}`;
  return san;
}

function describeTurn(game: Chess, result: string | null, interactive: boolean): string {
  if (result) return result;
  const check = game.isCheck() ? ' · Check' : '';
  const side = game.turn() === 'w' ? 'White to move' : 'Black to move';
  return interactive ? `${side}${check}` : `${side}${check} · Read-only`;
}
