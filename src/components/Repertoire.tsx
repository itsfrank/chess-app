import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Chess } from 'chess.js';
import type { Finding } from '../../shared/consolidation';
import {
  RATING_BUCKETS,
  type Annotation,
  type PlayerColor,
  type RepertoireReport,
} from '../../shared/protocol';
import { exportGraphToPgn, positionKey } from '../../shared/repertoire';
import { auditRulesAgainstGraph } from '../../shared/repertoire-audit';
import { REPERTOIRE_RULESETS } from '../../shared/repertoire-rules';
import { isCommon } from '../../shared/habits';
import { auditMoves, verdictOf } from '../../shared/soundness';
import { useRepertoire, type RepertoireState } from '../hooks/useRepertoire';
import { replay } from '../chess';
import { EvalBar } from './AnalysisPanel';
import { Board } from './Board';
import {
  AcceptedList,
  AuditList,
  GapList,
  HabitList,
  ProposalList,
  RuleList,
  WhatIfPanel,
  AUDIT_THRESHOLD,
  numbered,
  type Proposal,
} from './RepertoireLists';

const TOLERANCE_KEY = 'chess-app.repertoire-tolerance';
const CURRENT_COLOR = '#d9c48a';
const PROPOSED_COLOR = '#60a5fa';
/** Order of proposals by what the engine made of them. */
const RANK = { sound: 0, pending: 1, unsound: 2 };
type Tab = 'proposals' | 'gaps' | 'whatif' | 'habits' | 'unsound' | 'rules' | 'accepted';

/** What the board is showing: a line from the start, and the moves to draw from its end. */
export type View = { path: string[]; current?: string; proposed?: string };

function arrowsFor(fen: string, view: View): Annotation[] {
  const arrow = (san: string | undefined, color: string, id: string): Annotation[] => {
    if (!san) return [];
    try {
      const move = new Chess(fen).move(san);
      return [{ id, from: move.from, to: move.to, color }];
    } catch {
      return [];
    }
  };
  return [
    ...arrow(view.current, CURRENT_COLOR, 'repertoire-current'),
    ...arrow(view.proposed, PROPOSED_COLOR, 'repertoire-proposed'),
  ];
}

/**
 * The repertoire screen: the board on the left shows the position a proposal
 * is about, and the panel on the right lists proposals to simplify the
 * imported repertoire, coverage gaps, what-if rule tests, moves the engine distrusts,
 * rules, and accepted changes.
 */
export function RepertoireScreen({
  modeSwitch,
  onOpenRules,
}: {
  modeSwitch: ReactNode;
  onOpenRules?: (side: PlayerColor) => void;
}) {
  const state = useRepertoire();
  const { report } = state;
  const [view, setView] = useState<View>({ path: [] });
  const [tab, setTab] = useState<Tab>('proposals');
  const [tolerance, setTolerance] = useState(
    () => Number(localStorage.getItem(TOLERANCE_KEY)) || 25,
  );

  /** A finding with the engine's verdict on it and what the user has decided about it. */
  const judge = useMemo(() => {
    const dismissed = new Set(report?.dismissed);
    return (finding: Finding): Proposal => {
      const verdict = report ? verdictOf(report.graph, report.evals, finding) : null;
      return {
        finding,
        verdict,
        status: !verdict ? 'pending' : verdict.delta >= -tolerance ? 'sound' : 'unsound',
        saved: finding.decisionsBefore - finding.decisionsAfter,
        reach: report?.reach[finding.key] ?? 0,
        dismissed: dismissed.has(finding.id),
      };
    };
  }, [report, tolerance]);
  const proposals = useMemo<Proposal[]>(() => {
    if (!report) return [];
    return report.findings.map(judge).sort(
      (a, b) =>
        Number(a.dismissed) - Number(b.dismissed) ||
        RANK[a.status] - RANK[b.status] ||
        // A saving that depends on lines not yet prepared is only an upper bound.
        Number(a.finding.openLines > 0) - Number(b.finding.openLines > 0) ||
        b.saved - a.saved ||
        b.reach - a.reach,
    );
  }, [report, judge]);
  /** Moves from the player's own games, the ones worth adopting first. */
  const habits = useMemo<Proposal[]>(() => {
    const suggested = (item: Proposal) => isCommon(item.habit!) && item.status !== 'unsound';
    return (report?.habits?.habits ?? [])
      .map(habit => ({ ...judge(habit.finding), habit }))
      .sort(
        (a, b) =>
          Number(a.dismissed) - Number(b.dismissed) ||
          Number(suggested(b)) - Number(suggested(a)) ||
          b.habit.count - a.habit.count ||
          RANK[a.status] - RANK[b.status],
      );
  }, [report, judge]);
  const audits = useMemo(
    () => (report ? auditMoves(report.graph, report.evals, AUDIT_THRESHOLD) : []),
    [report],
  );

  const game = useMemo(() => {
    try {
      return replay(view.path);
    } catch {
      return new Chess();
    }
  }, [view.path]);
  const fen = game.fen();
  const key = positionKey(fen);
  const node = report?.graph.nodes[key];
  const flipped = report?.side === 'black';

  const [gapCutoff, setGapCutoff] = useState<number>(150);

  const gapCount = useMemo(
    () => (report?.gaps ?? []).filter(gap => gap.reach >= 1 / gapCutoff).length,
    [report?.gaps, gapCutoff],
  );
  const playbookRuleCount = useMemo(() => {
    if (!report) return 0;
    const ruleset = REPERTOIRE_RULESETS[report.side ?? report.graph.side];
    return Object.keys(auditRulesAgainstGraph(ruleset, report.graph)).length;
  }, [report]);

  const tabs: [Tab, string, number | null][] = report
    ? [
        ['proposals', 'Proposals', proposals.filter(item => !item.dismissed).length],
        ['gaps', 'Gaps', gapCount],
        ['whatif', 'What-If', null],
        ['habits', 'Your games', habits.filter(item => !item.dismissed).length],
        ['unsound', 'Unsound', audits.length],
        ['rules', 'Rules', playbookRuleCount + report.rules.length],
        ['accepted', 'Accepted', report.changes.length],
      ]
    : [];

  return (
    <main className="repertoire">
      <div className="workspace">
        <section className="board-section" aria-label="Repertoire position">
          <div className="stage">
            <PathLine
              path={view.path}
              onSelect={ply => setView({ path: view.path.slice(0, ply) })}
            />
            <Board
              id="repertoire-board"
              position={game}
              flipped={flipped}
              interactive={false}
              onMove={() => false}
              arrows={arrowsFor(fen, view)}
              activeArrow={null}
              candidates={[]}
              evalBar={<EvalBar score={report?.evals[key]?.evaluation} flipped={flipped} />}
            />
            <div className="continuations">
              <span className="label">
                {!report
                  ? ''
                  : node
                    ? node.moves.length
                      ? 'Continues'
                      : 'Line ends'
                    : 'Not in repertoire'}
              </span>
              {node?.moves.map(move => (
                <button key={move.san} onClick={() => setView({ path: [...view.path, move.san] })}>
                  {numbered(view.path.length, move.san)}
                </button>
              ))}
              {(view.current || view.proposed) && (
                <span className="arrow-legend">
                  <i style={{ background: CURRENT_COLOR }} /> current
                  <i style={{ background: PROPOSED_COLOR }} />{' '}
                  {tab === 'unsound' ? 'engine' : tab === 'gaps' ? 'suggested' : 'proposed'}
                </span>
              )}
            </div>
          </div>
        </section>
        <section className="repertoire-panel" aria-label="Repertoire">
          <Header state={state} tolerance={tolerance} onTolerance={setTolerance} />
          {state.error && (
            <p className="repertoire-error" role="alert">
              {state.error}
            </p>
          )}
          {report ? (
            <>
              <div className="analysis-tabs" role="tablist" aria-label="Repertoire views">
                {tabs.map(([name, title, count]) => (
                  <button
                    key={name}
                    role="tab"
                    aria-selected={tab === name}
                    onClick={() => setTab(name)}
                  >
                    {title} {count !== null && <span className="count">{count}</span>}
                  </button>
                ))}
              </div>
              <div className="repertoire-list" role="tabpanel">
                {tab === 'proposals' && (
                  <ProposalList
                    report={report}
                    proposals={proposals}
                    tolerance={tolerance}
                    busy={state.busy}
                    onView={setView}
                    onAccept={state.accept}
                    onDismiss={state.dismiss}
                  />
                )}
                {tab === 'gaps' && (
                  <GapList
                    report={report}
                    onView={setView}
                    cutoff={gapCutoff}
                    onCutoffChange={setGapCutoff}
                  />
                )}
                {tab === 'whatif' && (
                  <WhatIfPanel key={report.id} report={report} currentKey={key} onView={setView} />
                )}
                {tab === 'habits' && (
                  <HabitList
                    report={report}
                    proposals={habits}
                    tolerance={tolerance}
                    busy={state.busy}
                    onView={setView}
                    onAccept={state.accept}
                    onDismiss={state.dismiss}
                    onSync={state.syncGames}
                  />
                )}
                {tab === 'unsound' && (
                  <AuditList report={report} audits={audits} onView={setView} />
                )}
                {tab === 'rules' && (
                  <RuleList report={report} onView={setView} onOpenRules={onOpenRules} />
                )}
                {tab === 'accepted' && (
                  <AcceptedList
                    report={report}
                    busy={state.busy}
                    onView={setView}
                    onRevert={state.revert}
                  />
                )}
              </div>
            </>
          ) : (
            <p className="repertoire-empty">
              {state.list === null
                ? 'Loading…'
                : state.list.length
                  ? 'Loading repertoire…'
                  : 'Import a PGN export of your repertoire, for example from Chessbook, to look for ways to simplify it.'}
            </p>
          )}
        </section>
      </div>
      <footer className="status-bar">
        {modeSwitch}
        <span>FEN</span>
        <code>{fen}</code>
        {report && <span className="usage">{progressText(report)}</span>}
      </footer>
    </main>
  );
}

function progressText({ job, engineDepth }: RepertoireReport): string {
  // While a deeper pass runs, count the positions that have reached the configured depth.
  const done = job.evalDone - (job.running ? job.evalStale : 0);
  const engine = `Stockfish depth ${engineDepth} · ${done}/${job.evalTotal} positions`;
  const lichess = `Lichess ${job.frequencyDone}/${job.frequencyTotal}`;
  return `${job.running ? 'Analysing · ' : ''}${engine} · ${lichess}`;
}

/** The moves leading to the shown position; selecting one steps back to it. */
function PathLine({ path, onSelect }: { path: string[]; onSelect: (ply: number) => void }) {
  return (
    <div className="path-line">
      <button aria-current={path.length === 0 ? 'step' : undefined} onClick={() => onSelect(0)}>
        Start
      </button>
      {path.map((san, index) => (
        <button
          key={index}
          aria-current={index === path.length - 1 ? 'step' : undefined}
          onClick={() => onSelect(index + 1)}
        >
          {index % 2 === 0 ? `${index / 2 + 1}. ` : ''}
          {san}
        </button>
      ))}
    </div>
  );
}

/** Upper edge of a rating bucket as text: "1599", or "2500+" for the last one. */
const bucketEnd = (bucket: number) => {
  const next = RATING_BUCKETS[RATING_BUCKETS.indexOf(bucket) + 1];
  return next ? String(next - 1) : `${bucket}+`;
};

/** Repertoire choice and import, its size, and the controls for the background analysis. */
function Header(props: {
  state: RepertoireState;
  tolerance: number;
  onTolerance: (centipawns: number) => void;
}) {
  const { state, tolerance, onTolerance } = props;
  const { report, list } = state;
  const file = useRef<HTMLInputElement>(null);
  /** A rating range chosen but not yet applied by running the analysis. */
  const [draft, setDraft] = useState<{ id: string; ratings: number[] } | null>(null);
  const ratings = (draft?.id === report?.id && draft?.ratings) || report?.settings.ratings || [];
  const [low, high] = [ratings[0], ratings.at(-1)!];
  const setRange = (from: number, to: number) =>
    report &&
    setDraft({
      id: report.id,
      ratings: RATING_BUCKETS.filter(
        bucket => bucket >= Math.min(from, to) && bucket <= Math.max(from, to),
      ),
    });
  const changed = !!report && ratings.join() !== report.settings.ratings.join();
  const job = report?.job;
  const complete =
    !!job && job.evalDone === job.evalTotal && job.frequencyDone === job.frequencyTotal;

  return (
    <header className="repertoire-header">
      <div className="repertoire-choice">
        {list && list.length > 0 && (
          <select
            aria-label="Repertoire"
            value={state.id}
            onChange={event => state.select(event.target.value)}
          >
            {list.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        )}
        <button disabled={state.busy} onClick={() => file.current?.click()}>
          Import PGN
        </button>
        {report && (
          <button
            disabled={state.busy}
            title="Download updated PGN (including accepted changes) for Chessbook"
            onClick={() => {
              const pgn = exportGraphToPgn(report.graph, report.name);
              const blob = new Blob([pgn], { type: 'application/x-chess-pgn' });
              const url = URL.createObjectURL(blob);
              const link = document.createElement('a');
              link.href = url;
              link.download = `${report.name.replace(/[^\w-]+/g, '-').toLowerCase()}.pgn`;
              link.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}
          >
            Export PGN
          </button>
        )}
        {report && (
          <button
            disabled={state.busy}
            onClick={() =>
              window.confirm(`Remove “${report.name}” and its accepted changes?`) && state.remove()
            }
          >
            Remove
          </button>
        )}
        <input
          ref={file}
          type="file"
          accept=".pgn,text/plain"
          hidden
          onChange={async event => {
            const chosen = event.target.files?.[0];
            event.target.value = '';
            if (chosen) await state.importPgn(await chosen.text());
          }}
        />
      </div>
      {report && job && (
        <>
          <p className="repertoire-size">
            <strong>{report.decisions}</strong> positions to know as {report.side}
            {report.decisions !== report.imported.decisions &&
              ` · ${report.imported.decisions} as imported`}
            <span> · {Object.keys(report.graph.nodes).length} positions in all</span>
          </p>
          <div className="repertoire-settings">
            <label>
              <span className="label">Opponents</span>
              <select
                aria-label="Lowest opponent rating"
                value={low}
                onChange={event => setRange(Number(event.target.value), high)}
              >
                {RATING_BUCKETS.map(bucket => (
                  <option key={bucket} value={bucket}>
                    {bucket}
                  </option>
                ))}
              </select>
              –
              <select
                aria-label="Highest opponent rating"
                value={high}
                onChange={event => setRange(low, Number(event.target.value))}
              >
                {RATING_BUCKETS.map(bucket => (
                  <option key={bucket} value={bucket}>
                    {bucketEnd(bucket)}
                  </option>
                ))}
              </select>
            </label>
            <label title="A proposal counts as sound when it scores at most this much worse than your current move.">
              <span className="label">Tolerance</span>
              <input
                type="number"
                min={0}
                max={2}
                step={0.05}
                value={tolerance / 100}
                onChange={event => {
                  const centipawns = Math.round(Number(event.target.value) * 100);
                  localStorage.setItem(TOLERANCE_KEY, String(centipawns));
                  onTolerance(centipawns);
                }}
              />
              pawns
            </label>
            {job.running ? (
              <button disabled={state.busy} onClick={state.stop}>
                Stop
              </button>
            ) : (
              (!complete || changed) && (
                <button
                  className="primary"
                  disabled={state.busy}
                  onClick={() => state.analyze(changed ? ratings : undefined)}
                >
                  {changed ? 'Apply range' : job.evalDone ? 'Resume analysis' : 'Analyse'}
                </button>
              )
            )}
          </div>
          {job.error && <p className="repertoire-error">{job.error}</p>}
          {!job.running && job.evalStale > 0 && (
            <p className="depth-warning">
              <span>
                {job.evalStale === job.evalDone
                  ? 'Analysed'
                  : `${job.evalStale} positions analysed`}{' '}
                at a lower depth than the {report.engineDepth} in Settings.
              </span>
              <button disabled={state.busy} onClick={() => state.analyze()}>
                Re-analyse
              </button>
            </p>
          )}
          {!job.running && !complete && !job.error && (
            <p className="repertoire-note">
              Proposals are structural until analysed: Stockfish has not checked them and line
              frequencies are estimates.
            </p>
          )}
        </>
      )}
    </header>
  );
}
