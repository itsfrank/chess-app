import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Chess, type Square } from 'chess.js';
import type {
  Annotation,
  DrillCard,
  DrillInput,
  PlayerColor,
  RepertoireReport,
} from '../../shared/protocol';
import { formatPath, formatSyncPgn } from '../../shared/repertoire';
import { auditRulesAgainstGraph, auditSyncChecklist } from '../../shared/repertoire-audit';
import {
  REPERTOIRE_RULESETS,
  buildRuleQuiz,
  matchRulesForPosition,
  type RepertoireRule,
  type RuleExample,
  type RuleQuizItem,
  type SideRuleset,
  type SyncItem,
} from '../../shared/repertoire-rules';
import { drills as drillsApi, repertoires as repertoiresApi } from '../api';
import { replay, sanForMove, type Promotion } from '../chess';
import type { SparRequest } from '../spar';
import { Board } from './Board';
import { Icon } from './Icon';
import { numbered } from './RepertoireLists';

const SIDE_KEY = 'chess-app.rules-side';
const SYNC_KEY = 'chess-app.repertoire-rules-sync';

const RULE_COLOR = '#d9c48a';
const AVOID_COLOR = '#dc5a50';
const CORRECT_COLOR = '#86b86b';

type Tab = 'rules' | 'quiz' | 'sync';

type QuizAttempt = {
  itemId: string;
  status: 'answering' | 'correct' | 'wrong' | 'revealed';
  played?: string;
};

type SelectedTarget =
  | { kind: 'example'; rule: RepertoireRule; example: RuleExample }
  | { kind: 'sync'; item: SyncItem }
  | null;

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(key) : null;
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key: string, value: unknown): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

function sanArrow(fen: string, san: string | undefined, color: string, id: string): Annotation[] {
  if (!san) return [];
  try {
    const move = new Chess(fen).move(san);
    return [{ id, from: move.from, to: move.to, color }];
  } catch {
    return [];
  }
}

function firstExampleOf(ruleset: SideRuleset): SelectedTarget {
  for (const section of ruleset.sections) {
    for (const rule of section.rules) {
      if (rule.examples[0]) return { kind: 'example', rule, example: rule.examples[0] };
    }
  }
  return null;
}

function shuffleItems<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Interactive Repertoire Rules screen: board on the left for stepping through
 * rule lines, testing moves live against the ruleset, or taking a board quiz;
 * structured White/Black cheatsheet, quiz, and Chessbook sync checklist on the right.
 */
export function RepertoireRulesScreen(props: {
  modeSwitch: ReactNode;
  onSpar?: (request: Omit<SparRequest, 'id'>) => void;
  onDrillsAdded?: (cards: DrillCard[]) => void;
  /** Optional initial side (primarily useful in tests). */
  initialSide?: PlayerColor;
}) {
  const { modeSwitch, onSpar, onDrillsAdded, initialSide } = props;
  const [side, setSide] = useState<PlayerColor>(() => {
    if (initialSide) return initialSide;
    const stored = readStorage<string | null>(SIDE_KEY, null);
    return stored === 'black' ? 'black' : 'white';
  });
  const ruleset = REPERTOIRE_RULESETS[side];

  const [tab, setTab] = useState<Tab>('rules');
  const [flipped, setFlipped] = useState(side === 'black');
  const [query, setQuery] = useState('');
  const [copiedSyncId, setCopiedSyncId] = useState<string | null>(null);
  const [savedQuizDrills, setSavedQuizDrills] = useState<Set<string>>(() => new Set());
  const [quizDrillNotice, setQuizDrillNotice] = useState<string | null>(null);

  // Load matching imported repertoire PGN for live compliance & sync auto-verification.
  const [pgnReport, setPgnReport] = useState<RepertoireReport | null>(null);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let active = true;
    void (async () => {
      try {
        const list = await repertoiresApi.list();
        const match = list.filter(item => item.side === side).at(-1);
        if (!match) {
          if (active) setPgnReport(null);
          return;
        }
        const report = await repertoiresApi.get(match.id);
        if (active) setPgnReport(report);
      } catch {
        // Offline / unit-test mode: ruleset still works standalone.
      }
    })();
    return () => {
      active = false;
    };
  }, [side]);

  const activePgnReport = pgnReport?.side === side ? pgnReport : null;
  const syncAudit = useMemo(
    () =>
      activePgnReport
        ? auditSyncChecklist(ruleset, activePgnReport.importedGraph ?? activePgnReport.graph)
        : null,
    [ruleset, activePgnReport],
  );
  const workingSyncAudit = useMemo(
    () =>
      activePgnReport?.importedGraph ? auditSyncChecklist(ruleset, activePgnReport.graph) : null,
    [ruleset, activePgnReport],
  );
  const ruleCompliance = useMemo(
    () =>
      activePgnReport
        ? auditRulesAgainstGraph(ruleset, activePgnReport.graph, activePgnReport.evals)
        : null,
    [ruleset, activePgnReport],
  );

  // Explore board state (used in 'rules' and 'sync' tabs).
  const initialTarget = firstExampleOf(REPERTOIRE_RULESETS[side]);
  const [line, setLine] = useState<string[]>(() =>
    initialTarget?.kind === 'example' ? initialTarget.example.moves : [],
  );
  const [ply, setPly] = useState<number>(() =>
    initialTarget?.kind === 'example' ? initialTarget.example.decisionPly : 0,
  );
  const [selected, setSelected] = useState<SelectedTarget>(initialTarget);

  // Persistent Chessbook sync checkboxes.
  const [checkedSync, setCheckedSync] = useState<Record<string, boolean>>(() =>
    readStorage<Record<string, boolean>>(SYNC_KEY, {}),
  );

  // Interactive Quiz state.
  const baseQuiz = useMemo(() => buildRuleQuiz(ruleset), [ruleset]);
  const [quizOrder, setQuizOrder] = useState<string[]>(() => baseQuiz.map(q => q.id));
  const [quizIndex, setQuizIndex] = useState(0);
  const [quizAttempt, setQuizAttempt] = useState<QuizAttempt | null>(null);
  const [quizPly, setQuizPly] = useState<number | null>(null);
  const [quizScore, setQuizScore] = useState({ correct: 0, total: 0 });

  const quizDeck = useMemo<RuleQuizItem[]>(() => {
    if (!baseQuiz.length) return [];
    const byId = new Map(baseQuiz.map(item => [item.id, item]));
    const ordered = quizOrder.map(id => byId.get(id)).filter((q): q is RuleQuizItem => !!q);
    return ordered.length === baseQuiz.length ? ordered : baseQuiz;
  }, [baseQuiz, quizOrder]);

  const currentQuiz = quizDeck[quizIndex] ?? null;
  const activeQuizAttempt = useMemo<QuizAttempt | null>(
    () =>
      currentQuiz && quizAttempt?.itemId === currentQuiz.id
        ? quizAttempt
        : currentQuiz
          ? { itemId: currentQuiz.id, status: 'answering' }
          : null,
    [currentQuiz, quizAttempt],
  );

  const loadSide = useCallback((nextSide: PlayerColor) => {
    setSide(nextSide);
    writeStorage(SIDE_KEY, nextSide);
    setFlipped(nextSide === 'black');
    setQuery('');
    setQuizDrillNotice(null);
    const nextRuleset = REPERTOIRE_RULESETS[nextSide];
    const target = firstExampleOf(nextRuleset);
    setSelected(target);
    if (target?.kind === 'example') {
      setLine(target.example.moves);
      setPly(target.example.decisionPly);
    } else {
      setLine([]);
      setPly(0);
    }
    const nextQuiz = buildRuleQuiz(nextRuleset);
    setQuizOrder(nextQuiz.map(q => q.id));
    setQuizIndex(0);
    setQuizAttempt(null);
    setQuizPly(null);
    setQuizScore({ correct: 0, total: 0 });
    if (nextRuleset.status === 'pending') setTab('rules');
  }, []);

  const loadExample = useCallback((rule: RepertoireRule, example: RuleExample) => {
    setSelected({ kind: 'example', rule, example });
    setLine(example.moves);
    setPly(example.decisionPly);
  }, []);

  const loadSyncItem = useCallback((item: SyncItem) => {
    setSelected({ kind: 'sync', item });
    setLine(item.moves);
    setPly(item.decisionPly);
  }, []);

  const resetBoard = useCallback(() => {
    setSelected(null);
    setLine([]);
    setPly(0);
  }, []);

  // Determine the active move list & ply for the board depending on tab.
  const isQuizTab = tab === 'quiz' && !!currentQuiz;
  const boardLine = useMemo(() => {
    if (!isQuizTab || !currentQuiz) return line;
    if (activeQuizAttempt?.status === 'correct' || activeQuizAttempt?.status === 'revealed') {
      return currentQuiz.example.moves;
    }
    return currentQuiz.example.moves.slice(0, currentQuiz.example.decisionPly);
  }, [isQuizTab, currentQuiz, activeQuizAttempt, line]);

  const boardPly = useMemo(() => {
    if (!isQuizTab || !currentQuiz) return Math.min(ply, boardLine.length);
    if (quizPly !== null) return Math.min(quizPly, boardLine.length);
    if (activeQuizAttempt?.status === 'correct' || activeQuizAttempt?.status === 'revealed') {
      return Math.min(currentQuiz.example.decisionPly + 1, boardLine.length);
    }
    return currentQuiz.example.decisionPly;
  }, [isQuizTab, currentQuiz, quizPly, activeQuizAttempt, ply, boardLine.length]);

  const shownMoves = useMemo(() => boardLine.slice(0, boardPly), [boardLine, boardPly]);

  const game = useMemo(() => {
    try {
      return replay(shownMoves);
    } catch {
      return new Chess();
    }
  }, [shownMoves]);
  const fen = game.fen();

  // Live rule matching for the current board position (outside quiz answering).
  const liveMatches = useMemo(
    () => (isQuizTab ? [] : matchRulesForPosition(ruleset, shownMoves)),
    [isQuizTab, ruleset, shownMoves],
  );

  // Decide which arrows to render on the board.
  const { arrows, arrowLegend } = useMemo(() => {
    if (isQuizTab && currentQuiz && activeQuizAttempt) {
      const atDecision = boardPly === currentQuiz.example.decisionPly;
      if (activeQuizAttempt.status === 'wrong' && atDecision) {
        return {
          arrows: [
            ...sanArrow(fen, activeQuizAttempt.played, AVOID_COLOR, 'quiz-played'),
            ...sanArrow(fen, currentQuiz.acceptedMoves[0], RULE_COLOR, 'quiz-expected'),
          ],
          arrowLegend: [
            { color: AVOID_COLOR, label: `played (${activeQuizAttempt.played})` },
            { color: RULE_COLOR, label: `rule (${currentQuiz.acceptedMoves[0]})` },
          ],
        };
      }
      if (activeQuizAttempt.status === 'revealed' && atDecision) {
        return {
          arrows: sanArrow(fen, currentQuiz.acceptedMoves[0], RULE_COLOR, 'quiz-expected'),
          arrowLegend: [{ color: RULE_COLOR, label: `rule (${currentQuiz.acceptedMoves[0]})` }],
        };
      }
      return { arrows: [] as Annotation[], arrowLegend: [] as { color: string; label: string }[] };
    }

    // If viewing a sync item right at its decision ply, show old (red) vs new (gold).
    if (selected?.kind === 'sync' && boardPly === selected.item.decisionPly) {
      const list = [
        ...sanArrow(fen, selected.item.fromMove, AVOID_COLOR, 'sync-from'),
        ...sanArrow(fen, selected.item.toMove, RULE_COLOR, 'sync-to'),
      ];
      const legend = [
        ...(selected.item.fromMove
          ? [{ color: AVOID_COLOR, label: `old (${selected.item.fromMove})` }]
          : []),
        { color: RULE_COLOR, label: `book (${selected.item.toMove})` },
      ];
      return { arrows: list, arrowLegend: legend };
    }

    // If viewing a rule example right at its decision ply, show rule move + optional avoid move.
    if (selected?.kind === 'example' && boardPly === selected.example.decisionPly) {
      const ruleMove = selected.example.moves[selected.example.decisionPly];
      const list = [
        ...sanArrow(fen, selected.example.avoid, AVOID_COLOR, 'rule-avoid'),
        ...sanArrow(fen, ruleMove, RULE_COLOR, 'rule-move'),
      ];
      const legend = [
        ...(selected.example.avoid
          ? [{ color: AVOID_COLOR, label: `avoid (${selected.example.avoid})` }]
          : []),
        ...(ruleMove ? [{ color: RULE_COLOR, label: `rule (${ruleMove})` }] : []),
      ];
      return { arrows: list, arrowLegend: legend };
    }

    // Otherwise, use live position matching so dragging pieces lights up the matching rule!
    const top = liveMatches[0];
    if (top?.recommendedMove) {
      const list = [
        ...sanArrow(fen, top.avoidMove, AVOID_COLOR, 'match-avoid'),
        ...sanArrow(fen, top.recommendedMove, RULE_COLOR, 'match-rule'),
      ];
      const legend = [
        ...(top.avoidMove ? [{ color: AVOID_COLOR, label: `avoid (${top.avoidMove})` }] : []),
        { color: RULE_COLOR, label: `rule (${top.recommendedMove})` },
      ];
      return { arrows: list, arrowLegend: legend };
    }

    return { arrows: [] as Annotation[], arrowLegend: [] as { color: string; label: string }[] };
  }, [isQuizTab, currentQuiz, activeQuizAttempt, boardPly, fen, selected, liveMatches]);

  const setStep = useCallback(
    (nextPly: number) => {
      const clamped = Math.max(0, Math.min(nextPly, boardLine.length));
      if (isQuizTab) setQuizPly(clamped);
      else setPly(clamped);
    },
    [boardLine.length, isQuizTab],
  );

  // Keyboard navigation (Left/Right/Home/End) when not typing in an input.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setStep(boardPly - 1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setStep(boardPly + 1);
      } else if (event.key === 'Home') {
        event.preventDefault();
        setStep(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        setStep(boardLine.length);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [boardPly, boardLine.length, setStep]);

  const playSanOnExplore = useCallback(
    (san: string) => {
      if (line[ply] === san) {
        setPly(ply + 1);
        return;
      }
      const next = [...line.slice(0, ply), san];
      setLine(next);
      setPly(next.length);
      setSelected(null);
    },
    [line, ply],
  );

  const handleBoardMove = useCallback(
    (from: Square, to: Square, promotion?: Promotion): boolean => {
      const san = sanForMove(game, from, to, promotion);
      if (!san) return false;

      if (isQuizTab && currentQuiz && activeQuizAttempt) {
        if (activeQuizAttempt.status !== 'answering') return false;
        const ok = currentQuiz.acceptedMoves.includes(san);
        setQuizAttempt({
          itemId: currentQuiz.id,
          status: ok ? 'correct' : 'wrong',
          played: san,
        });
        setQuizScore(prev => ({
          correct: prev.correct + (ok ? 1 : 0),
          total: prev.total + 1,
        }));
        if (ok) setQuizPly(currentQuiz.example.decisionPly + 1);
        else setQuizPly(currentQuiz.example.decisionPly);
        return true;
      }

      playSanOnExplore(san);
      return true;
    },
    [game, isQuizTab, currentQuiz, activeQuizAttempt, playSanOnExplore],
  );

  const toggleSync = useCallback((id: string) => {
    setCheckedSync(prev => {
      const next = { ...prev, [id]: !prev[id] };
      writeStorage(SYNC_KEY, next);
      return next;
    });
  }, []);

  const resetSyncChecks = useCallback(() => {
    setCheckedSync({});
    writeStorage(SYNC_KEY, {});
  }, []);

  const advanceQuiz = useCallback(
    (delta: number) => {
      if (!quizDeck.length) return;
      const nextIndex = (quizIndex + delta + quizDeck.length) % quizDeck.length;
      setQuizIndex(nextIndex);
      setQuizAttempt(null);
      setQuizPly(null);
    },
    [quizDeck.length, quizIndex],
  );

  const shuffleQuiz = useCallback(() => {
    const shuffled = shuffleItems(baseQuiz);
    setQuizOrder(shuffled.map(q => q.id));
    setQuizIndex(0);
    setQuizAttempt(null);
    setQuizPly(null);
    setQuizScore({ correct: 0, total: 0 });
  }, [baseQuiz]);

  const filteredSections = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return ruleset.sections;
    return ruleset.sections
      .map(section => ({
        ...section,
        rules: section.rules.filter(rule => {
          const hay = [
            section.title,
            rule.trigger,
            rule.action,
            rule.summary,
            ...(rule.details ?? []),
            ...(rule.tags ?? []),
            ...rule.examples.map(ex => `${ex.label} ${ex.moves.join(' ')}`),
          ]
            .join(' ')
            .toLowerCase();
          return hay.includes(term);
        }),
      }))
      .filter(section => section.rules.length > 0);
  }, [ruleset.sections, query]);

  const syncedCount = useMemo(
    () =>
      ruleset.syncChecklist.filter(
        item => !!checkedSync[item.id] || syncAudit?.[item.id]?.status === 'synced',
      ).length,
    [ruleset.syncChecklist, checkedSync, syncAudit],
  );

  const copySyncItemPgn = useCallback(async (item: SyncItem) => {
    const pgn = formatSyncPgn(item.moves, item.decisionPly, item.toMove);
    try {
      await navigator.clipboard?.writeText(pgn);
      setCopiedSyncId(item.id);
      setTimeout(() => setCopiedSyncId(prev => (prev === item.id ? null : prev)), 1500);
    } catch {
      // Ignore clipboard errors.
    }
  }, []);

  const saveQuizMissToDrills = useCallback(
    async (item: RuleQuizItem, played: string) => {
      const best = item.acceptedMoves[0];
      if (!best || played === best) return;
      const input: DrillInput = {
        moves: item.example.moves.slice(0, item.example.decisionPly),
        playerColor: side,
        played,
        best,
        loss: 15,
        quality: 'mistake',
        opening: `Rule: ${item.rule.trigger} → ${item.rule.action}`,
        gameUrl: `rule://${item.id}`,
        playedAt: new Date().toISOString(),
        rating: 1500,
      };
      try {
        const result = await drillsApi.add([input]);
        onDrillsAdded?.(result.cards);
        setSavedQuizDrills(prev => new Set(prev).add(item.id));
        setQuizDrillNotice(
          result.added.length ? 'Saved to Drills queue.' : 'Already in Drills queue.',
        );
      } catch (err) {
        setQuizDrillNotice(err instanceof Error ? err.message : 'Could not save drill.');
      }
    },
    [side, onDrillsAdded],
  );

  const totalRules = useMemo(
    () => ruleset.sections.reduce((sum, s) => sum + s.rules.length, 0),
    [ruleset.sections],
  );

  const activeCaption = useMemo(() => {
    if (isQuizTab) return null;
    if (selected?.kind === 'sync') {
      return {
        label: 'Chessbook sync',
        title: selected.item.title,
        text: selected.item.note,
        actionMove: boardPly === selected.item.decisionPly ? selected.item.toMove : undefined,
      };
    }
    if (selected?.kind === 'example' && boardPly === selected.example.decisionPly) {
      return {
        label: selected.rule.trigger,
        title: selected.rule.action,
        text: selected.example.note ?? selected.rule.summary,
        actionMove: selected.example.moves[selected.example.decisionPly],
      };
    }
    const top = liveMatches[0];
    if (top) {
      return {
        label: `Rule match · §${top.section.step}`,
        title: `${top.rule.trigger} → ${top.rule.action}`,
        text: top.reason,
        actionMove: top.recommendedMove,
      };
    }
    return null;
  }, [isQuizTab, selected, boardPly, liveMatches]);

  const canInteractWithBoard =
    ruleset.status === 'consolidated' && (!isQuizTab || activeQuizAttempt?.status === 'answering');

  const sparFromBoard = () => {
    if (!onSpar) return;
    const label =
      selected?.kind === 'example'
        ? `${ruleset.name} · ${selected.example.label}`
        : selected?.kind === 'sync'
          ? `${ruleset.name} · ${selected.item.title}`
          : `${ruleset.name} · move ${Math.floor(shownMoves.length / 2) + 1}`;
    onSpar({
      moves: shownMoves,
      playerColor: side,
      elo: 1500,
      label,
    });
  };

  return (
    <main className="repertoire rules-screen">
      <div className="workspace">
        <section className="board-section" aria-label="Repertoire rules board">
          <div className="stage">
            <div className="path-line">
              <button aria-current={boardPly === 0 ? 'step' : undefined} onClick={() => setStep(0)}>
                Start
              </button>
              {boardLine.map((san, index) => (
                <button
                  key={`${index}-${san}`}
                  className={index >= boardPly ? 'future-move' : undefined}
                  aria-current={index === boardPly - 1 ? 'step' : undefined}
                  onClick={() => setStep(index + 1)}
                >
                  {index % 2 === 0 ? `${index / 2 + 1}. ` : ''}
                  {san}
                </button>
              ))}
            </div>

            <Board
              id="repertoire-rules-board"
              position={game}
              flipped={flipped}
              interactive={canInteractWithBoard}
              onMove={handleBoardMove}
              arrows={arrows}
              activeArrow={null}
              candidates={[]}
              evalBar={<div className="eval-bar eval-bar-spacer" aria-hidden="true" />}
            />

            <div className="board-toolbar">
              <div className="history-navigation">
                <button
                  aria-label="Start of line"
                  disabled={boardPly === 0}
                  onClick={() => setStep(0)}
                >
                  <Icon name="first" size={16} />
                </button>
                <button
                  aria-label="Previous move"
                  disabled={boardPly === 0}
                  onClick={() => setStep(boardPly - 1)}
                >
                  <Icon name="left" size={16} />
                </button>
                <span>
                  {boardPly} / {boardLine.length}
                </span>
                <button
                  aria-label="Next move"
                  disabled={boardPly >= boardLine.length}
                  onClick={() => setStep(boardPly + 1)}
                >
                  <Icon name="right" size={16} />
                </button>
                <button
                  aria-label="End of line"
                  disabled={boardPly >= boardLine.length}
                  onClick={() => setStep(boardLine.length)}
                >
                  <Icon name="last" size={16} />
                </button>
              </div>
              <div className="controls">
                <button onClick={() => setFlipped(f => !f)} title="Flip board">
                  <Icon name="flip" size={15} />
                  Flip
                </button>
                {!isQuizTab && (
                  <button
                    disabled={line.length === 0}
                    onClick={resetBoard}
                    title="Clear board to explore any opening"
                  >
                    <Icon name="undo" size={15} />
                    Reset
                  </button>
                )}
                {onSpar && ruleset.status === 'consolidated' && (
                  <button
                    className="new-game"
                    onClick={sparFromBoard}
                    title="Open this position on the Board tab to spar against Maia3"
                  >
                    Spar from here
                  </button>
                )}
              </div>
            </div>

            {arrowLegend.length > 0 && (
              <div className="continuations rules-legend-bar">
                <span className="label">
                  {isQuizTab
                    ? 'Quiz'
                    : boardPly < boardLine.length
                      ? 'Next in line'
                      : 'Drag or click pieces to test any line'}
                </span>
                {!isQuizTab && boardPly < boardLine.length && (
                  <button onClick={() => setStep(boardPly + 1)}>
                    {numbered(boardPly, boardLine[boardPly])}
                  </button>
                )}
                <span className="arrow-legend">
                  {arrowLegend.map(item => (
                    <span key={item.label} className="legend-item">
                      <i style={{ background: item.color }} /> {item.label}
                    </span>
                  ))}
                </span>
              </div>
            )}

            {activeCaption && (
              <div className="rules-board-callout" aria-live="polite">
                <div className="rules-callout-head">
                  <span className="label">{activeCaption.label}</span>
                  <strong>{activeCaption.title}</strong>
                  {activeCaption.actionMove && (
                    <button
                      className="rules-play-btn"
                      onClick={() => playSanOnExplore(activeCaption.actionMove!)}
                    >
                      Play {numbered(boardPly, activeCaption.actionMove)}
                    </button>
                  )}
                </div>
                <p>{activeCaption.text}</p>
              </div>
            )}
          </div>
        </section>

        <section className="repertoire-panel rules-panel" aria-label="Repertoire rules">
          <header className="repertoire-header rules-header">
            <div className="rules-title-row">
              <div>
                <span className="label">Playbook</span>
                <h2>{ruleset.name}</h2>
              </div>
              <div
                className="segmented rules-side-switch"
                role="group"
                aria-label="Repertoire side"
              >
                <button aria-pressed={side === 'white'} onClick={() => loadSide('white')}>
                  White
                </button>
                <button aria-pressed={side === 'black'} onClick={() => loadSide('black')}>
                  Black
                </button>
              </div>
            </div>
            <p className="repertoire-note">{ruleset.subtitle}</p>
          </header>

          {ruleset.status === 'pending' ? (
            <div className="rules-pending">
              <p className="rules-pending-lead">
                Black’s consolidated ruleset isn’t locked in yet.
              </p>
              <p>
                Once you finish consolidating your Black responses (against <code>1. e4</code>,{' '}
                <code>1. d4</code>, and flank openings), they will appear right here in the same
                decision-order cheatsheet, live board matcher, interactive quiz, and Chessbook sync
                checklist.
              </p>
              <button className="primary" onClick={() => loadSide('white')}>
                Back to White ({REPERTOIRE_RULESETS.white.name})
              </button>
            </div>
          ) : (
            <>
              <div className="analysis-tabs" role="tablist" aria-label="Repertoire rules views">
                <button role="tab" aria-selected={tab === 'rules'} onClick={() => setTab('rules')}>
                  Ruleset <span className="count">{totalRules}</span>
                </button>
                <button
                  role="tab"
                  aria-selected={tab === 'quiz'}
                  onClick={() => {
                    setTab('quiz');
                    setQuizPly(null);
                  }}
                >
                  Quiz me <span className="count">{quizDeck.length}</span>
                </button>
                <button role="tab" aria-selected={tab === 'sync'} onClick={() => setTab('sync')}>
                  Sync checklist{' '}
                  <span className="count">
                    {syncedCount}/{ruleset.syncChecklist.length}
                  </span>
                </button>
              </div>

              <div className="repertoire-list rules-body" role="tabpanel">
                {tab === 'rules' && (
                  <>
                    <div className="rules-search">
                      <input
                        type="search"
                        value={query}
                        onChange={event => setQuery(event.target.value)}
                        placeholder="Filter rules, openings, or moves (e.g. Catalan, Bg4, Qb3, Benoni)…"
                        aria-label="Filter repertoire rules"
                      />
                      {query && (
                        <button onClick={() => setQuery('')} aria-label="Clear filter">
                          Clear
                        </button>
                      )}
                    </div>

                    {!filteredSections.length && (
                      <p className="repertoire-empty">
                        No rules match “{query}”. Try an opening name (Catalan, Slav, KID, Englund)
                        or a move (Qc2, Ne5, Qb3, cxd5).
                      </p>
                    )}

                    {filteredSections.map(section => (
                      <section key={section.id} className="rules-section">
                        <header className="rules-section-head">
                          <span className="rules-step">{section.step}</span>
                          <div>
                            <h3>{section.title}</h3>
                            <p>{section.subtitle}</p>
                          </div>
                        </header>

                        <div className="rules-cards">
                          {section.rules.map(rule => {
                            const isActiveRule =
                              (selected?.kind === 'example' && selected.rule.id === rule.id) ||
                              (!selected && liveMatches.some(m => m.rule.id === rule.id));
                            const audit = ruleCompliance?.[rule.id];
                            const auditTotal = audit
                              ? audit.followed.length + audit.exceptions.length
                              : 0;
                            return (
                              <article
                                key={rule.id}
                                className={`rule-card${isActiveRule ? ' active' : ''}`}
                              >
                                <button
                                  className="rule-card-head"
                                  onClick={() =>
                                    rule.examples[0] && loadExample(rule, rule.examples[0])
                                  }
                                >
                                  <span className="rule-trigger">{rule.trigger}</span>
                                  <span className="rule-head-right">
                                    {auditTotal > 0 && audit && (
                                      <span
                                        className={`sync-badge ${audit.exceptions.length ? 'status-pending' : 'status-synced'}`}
                                        title={`Live audit against imported PGN “${activePgnReport?.name}”`}
                                      >
                                        {audit.followed.length}/{auditTotal} in PGN
                                      </span>
                                    )}
                                    <span className="rule-action">{rule.action}</span>
                                  </span>
                                </button>
                                <p className="rule-summary">{rule.summary}</p>
                                {rule.details && rule.details.length > 0 && (
                                  <ul className="rule-details">
                                    {rule.details.map(detail => (
                                      <li key={detail}>{detail}</li>
                                    ))}
                                  </ul>
                                )}
                                {audit && audit.exceptions.length > 0 && (
                                  <div className="rule-exceptions">
                                    <span className="label">PGN exceptions</span>
                                    {audit.exceptions.map(ex => (
                                      <button
                                        key={ex.key}
                                        className="rule-example-chip exception-chip"
                                        onClick={() => {
                                          setSelected(null);
                                          setLine(ex.path);
                                          setPly(ex.path.length);
                                        }}
                                        title={`PGN plays ${ex.actual.join('/')} instead of ${ex.recommended}`}
                                      >
                                        {formatPath(ex.path) || 'Start'} ({ex.actual[0]} ≠{' '}
                                        {ex.recommended})
                                      </button>
                                    ))}
                                  </div>
                                )}
                                <div className="rule-examples">
                                  {rule.examples.map(example => {
                                    const activeExample =
                                      selected?.kind === 'example' &&
                                      selected.example.id === example.id;
                                    return (
                                      <button
                                        key={example.id}
                                        className="rule-example-chip"
                                        aria-current={activeExample ? 'true' : undefined}
                                        onClick={() => loadExample(rule, example)}
                                      >
                                        {example.label}
                                      </button>
                                    );
                                  })}
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      </section>
                    ))}
                  </>
                )}

                {tab === 'quiz' && currentQuiz && activeQuizAttempt && (
                  <QuizPanel
                    item={currentQuiz}
                    attempt={activeQuizAttempt}
                    index={quizIndex}
                    total={quizDeck.length}
                    score={quizScore}
                    drillSaved={savedQuizDrills.has(currentQuiz.id)}
                    drillNotice={quizDrillNotice}
                    onSaveDrill={played => void saveQuizMissToDrills(currentQuiz, played)}
                    onReveal={() => {
                      setQuizAttempt({ itemId: currentQuiz.id, status: 'revealed' });
                      setQuizPly(currentQuiz.example.decisionPly);
                    }}
                    onRetry={() => {
                      setQuizAttempt({ itemId: currentQuiz.id, status: 'answering' });
                      setQuizPly(currentQuiz.example.decisionPly);
                      setQuizDrillNotice(null);
                    }}
                    onPlayRuleMove={() => {
                      setQuizAttempt({ itemId: currentQuiz.id, status: 'revealed' });
                      setQuizPly(currentQuiz.example.decisionPly + 1);
                    }}
                    onPrev={() => {
                      setQuizDrillNotice(null);
                      advanceQuiz(-1);
                    }}
                    onNext={() => {
                      setQuizDrillNotice(null);
                      advanceQuiz(1);
                    }}
                    onShuffle={() => {
                      setQuizDrillNotice(null);
                      shuffleQuiz();
                    }}
                  />
                )}

                {tab === 'sync' && (
                  <div className="sync-list">
                    <div className="sync-toolbar">
                      <span className="repertoire-note">
                        {activePgnReport
                          ? `Audited live against imported PGN “${activePgnReport.name}”. Click any line to inspect old (red) vs new (gold).`
                          : 'Click any line to inspect the old move (red) vs new move (gold) on the board while updating Chessbook.'}
                      </span>
                      {Object.values(checkedSync).some(Boolean) && (
                        <button className="coach-link" onClick={resetSyncChecks}>
                          Reset checks
                        </button>
                      )}
                    </div>

                    {ruleset.syncChecklist.map(item => {
                      const live = syncAudit?.[item.id];
                      const working = workingSyncAudit?.[item.id];
                      const autoSynced = live?.status === 'synced';
                      const acceptedInApp = !autoSynced && working?.status === 'synced';
                      const manualDone = !!checkedSync[item.id];
                      const done = autoSynced || manualDone;
                      const isActive = selected?.kind === 'sync' && selected.item.id === item.id;
                      const prefix = formatPath(item.moves.slice(0, item.decisionPly));
                      return (
                        <article
                          key={item.id}
                          className={`sync-row${done ? ' done' : ''}${isActive ? ' active' : ''}`}
                        >
                          <label
                            className="sync-check"
                            title={
                              autoSynced
                                ? 'Verified from imported PGN'
                                : 'Mark manually while updating Chessbook'
                            }
                          >
                            <input
                              type="checkbox"
                              checked={done}
                              disabled={autoSynced}
                              onChange={() => toggleSync(item.id)}
                              aria-label={`Mark “${item.title}” synced`}
                            />
                          </label>
                          <div className="sync-main-wrap">
                            <button className="sync-main" onClick={() => loadSyncItem(item)}>
                              <div className="sync-title-row">
                                <span className="sync-title">{item.title}</span>
                                {item.optional && <span className="sync-badge">optional</span>}
                                {autoSynced && (
                                  <span className="sync-badge status-synced">Synced in PGN</span>
                                )}
                                {acceptedInApp && (
                                  <span className="sync-badge">Accepted in app</span>
                                )}
                                {live?.status === 'pending' &&
                                  (manualDone ? (
                                    <span className="sync-badge">Old PGN had {item.fromMove}</span>
                                  ) : (
                                    <span className="sync-badge status-pending">
                                      Still plays {item.fromMove}
                                    </span>
                                  ))}
                                {live?.status === 'missing' && (
                                  <span className="sync-badge">Missing from PGN</span>
                                )}
                                {live?.status === 'other' && (
                                  <span className="sync-badge">
                                    Plays {live.actualMoves.join('/')}
                                  </span>
                                )}
                              </div>
                              <span className="sync-path">{prefix}</span>
                              <span className="sync-note">{item.note}</span>
                            </button>
                            <button
                              className="coach-link sync-copy"
                              onClick={() => void copySyncItemPgn(item)}
                            >
                              {copiedSyncId === item.id ? 'Copied PGN' : 'Copy PGN'}
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      <footer className="status-bar">
        {modeSwitch}
        <span>FEN</span>
        <code>{fen}</code>
        <span className="usage">
          {ruleset.status === 'consolidated'
            ? `${ruleset.name} · ${totalRules} rules`
            : 'Black · pending consolidation'}
        </span>
      </footer>
    </main>
  );
}

function QuizPanel(props: {
  item: RuleQuizItem;
  attempt: QuizAttempt;
  index: number;
  total: number;
  score: { correct: number; total: number };
  drillSaved: boolean;
  drillNotice: string | null;
  onSaveDrill: (played: string) => void;
  onReveal: () => void;
  onRetry: () => void;
  onPlayRuleMove: () => void;
  onPrev: () => void;
  onNext: () => void;
  onShuffle: () => void;
}) {
  const {
    item,
    attempt,
    index,
    total,
    score,
    drillSaved,
    drillNotice,
    onSaveDrill,
    onReveal,
    onRetry,
    onPlayRuleMove,
    onPrev,
    onNext,
    onShuffle,
  } = props;
  const expected = item.acceptedMoves[0];
  const expectedLabel = numbered(item.example.decisionPly, expected);

  return (
    <div className="rules-quiz">
      <div className="quiz-meta">
        <span className="label">
          Question {index + 1} of {total} · §{item.section.step} {item.section.title}
        </span>
        <span className="quiz-score">
          {score.total > 0 ? `${score.correct}/${score.total} correct` : 'Play on the board'}
        </span>
      </div>

      <div className="coach-card quiz-card">
        <p className="coach-prompt">{item.prompt}</p>
        <p className="quiz-line-path">
          Position after {formatPath(item.example.moves.slice(0, item.example.decisionPly))}
        </p>

        {attempt.status === 'answering' && (
          <div className="coach-actions">
            <span className="coach-hint">Drag or click a piece on the board to answer.</span>
            <button className="coach-link" onClick={onReveal}>
              Reveal rule
            </button>
          </div>
        )}

        {attempt.status === 'correct' && (
          <div className="quiz-feedback">
            <p className="coach-verdict coach-hit">
              Correct — {expectedLabel} ({item.rule.action})
            </p>
            <p className="rule-summary">{item.example.note ?? item.rule.summary}</p>
            <p className="coach-hint">
              Use the arrow keys or buttons under the board to step through the follow-up line.
            </p>
            <div className="finding-actions">
              <button className="primary" onClick={onNext}>
                Next question
              </button>
            </div>
          </div>
        )}

        {attempt.status === 'wrong' && (
          <div className="quiz-feedback">
            <p className="coach-verdict quiz-miss">
              You played {attempt.played}. Your rule here is <strong>{expectedLabel}</strong>.
            </p>
            <p className="rule-summary">
              <strong>{item.rule.trigger}:</strong> {item.example.note ?? item.rule.summary}
            </p>
            {drillNotice && <p className="coach-hint">{drillNotice}</p>}
            <div className="finding-actions">
              <button onClick={onRetry}>Try again</button>
              <button onClick={onPlayRuleMove}>Play {expectedLabel}</button>
              {attempt.played && (
                <button disabled={drillSaved} onClick={() => onSaveDrill(attempt.played!)}>
                  {drillSaved ? 'In Drills' : 'Save to Drills'}
                </button>
              )}
              <button className="primary" onClick={onNext}>
                Next question
              </button>
            </div>
          </div>
        )}

        {attempt.status === 'revealed' && (
          <div className="quiz-feedback">
            <p className="coach-verdict">
              Rule move: <strong style={{ color: CORRECT_COLOR }}>{expectedLabel}</strong> (
              {item.rule.action})
            </p>
            <p className="rule-summary">{item.example.note ?? item.rule.summary}</p>
            <div className="finding-actions">
              <button onClick={onPlayRuleMove}>Play {expectedLabel}</button>
              <button className="primary" onClick={onNext}>
                Next question
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="quiz-nav">
        <button onClick={onPrev}>← Previous</button>
        <button onClick={onShuffle}>Shuffle deck</button>
        <button onClick={onNext}>Next →</button>
      </div>
    </div>
  );
}
