import { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import type { Finding } from '../../shared/consolidation';
import { isCommon, type Habit } from '../../shared/habits';
import type { Analysis, PlayerColor, RepertoireReport } from '../../shared/protocol';
import { formatPath, formatSyncPgn, isMine, playMove } from '../../shared/repertoire';
import {
  BIG_EVAL_FLIP_CP,
  auditRulesAgainstGraph,
  simulatePattern,
  simulateSingleMove,
  type CoverageGap,
} from '../../shared/repertoire-audit';
import { REPERTOIRE_RULESETS } from '../../shared/repertoire-rules';
import { scoreFor, type Audit, type Verdict } from '../../shared/soundness';
import { fetchAnalysis } from '../api';
import { useSettings } from '../settings';
import type { View } from './Repertoire';

/** Repertoire moves losing at least this many centipawns to the engine's choice are listed. */
export const AUDIT_THRESHOLD = 50;

export type Proposal = {
  finding: Finding;
  /** Null until the engine has searched every position involved. */
  verdict: Verdict | null;
  status: 'sound' | 'pending' | 'unsound';
  /** Positions that would no longer have to be known; negative when the change adds some. */
  saved: number;
  reach: number;
  dismissed: boolean;
  /** Set when the proposal comes from the player's own games rather than the repertoire's shape. */
  habit?: Habit;
};

/** A move with its number, given the half-moves played before it: "3. Nf3" or "3… d5". */
export const numbered = (ply: number, san: string) =>
  `${Math.floor(ply / 2) + 1}${ply % 2 === 0 ? '.' : '…'} ${san}`;

/** Centipawns from the player's side as pawns: "+0.35", "−1.20", or "mate". */
function pawns(centipawns: number): string {
  if (Math.abs(centipawns) >= 9000) return centipawns > 0 ? 'winning mate' : 'mated';
  const sign = centipawns > 0 ? '+' : centipawns < 0 ? '−' : '';
  return sign + (Math.abs(centipawns) / 100).toFixed(2);
}

function share(report: RepertoireReport, key: string): string {
  const reach = report.reach[key] ?? 0;
  const text = reach >= 0.001 ? `${(reach * 100).toFixed(1)}%` : 'under 0.1%';
  return `${report.reachComplete ? '' : '≈ '}${text} of games`;
}

const pathOf = (report: RepertoireReport, key: string) => report.graph.nodes[key]?.path ?? [];

type ListProps = { report: RepertoireReport; onView: (view: View) => void };

export function ProposalList(
  props: ListProps & {
    proposals: Proposal[];
    tolerance: number;
    busy: boolean;
    onAccept: (findingId: string) => void;
    onDismiss: (findingId: string, dismissed: boolean) => void;
  },
) {
  const { report, proposals, tolerance, busy, onView, onAccept, onDismiss } = props;
  const [open, setOpen] = useState('');
  const [knownOnly, setKnownOnly] = useState(false);
  const [showDismissed, setShowDismissed] = useState(false);
  const [showUnsound, setShowUnsound] = useState(true);
  const hidden = proposals.filter(item => item.dismissed).length;
  const shown = proposals.filter(
    item =>
      (showDismissed || !item.dismissed) &&
      (!knownOnly || item.finding.openLines === 0) &&
      (showUnsound || item.status !== 'unsound'),
  );

  return (
    <>
      <div className="list-filters">
        <label className="switch-label">
          <input
            type="checkbox"
            className="switch"
            checked={knownOnly}
            onChange={event => setKnownOnly(event.target.checked)}
          />
          Only known positions
        </label>
        <label className="switch-label">
          <input
            type="checkbox"
            className="switch"
            checked={showUnsound}
            onChange={event => setShowUnsound(event.target.checked)}
          />
          Show unsound
        </label>
        {hidden > 0 && (
          <label className="switch-label">
            <input
              type="checkbox"
              className="switch"
              checked={showDismissed}
              onChange={event => setShowDismissed(event.target.checked)}
            />
            Dismissed ({hidden})
          </label>
        )}
      </div>
      {!shown.length && <p className="repertoire-empty">No proposals match.</p>}
      {shown.map(item => {
        const { finding, verdict, saved } = item;
        const path = pathOf(report, finding.key);
        const view = { path, current: finding.current, proposed: finding.proposed };
        const expanded = open === finding.id;
        return (
          <article
            key={finding.id}
            className={`finding ${item.status}${item.dismissed ? ' dismissed' : ''}`}
            aria-expanded={expanded}
          >
            <button
              className="finding-summary"
              onClick={() => {
                setOpen(expanded ? '' : finding.id);
                onView(view);
              }}
            >
              {item.habit ? (
                <span className="finding-saved" title="Games in which you played this move here">
                  ×{item.habit.count}
                </span>
              ) : (
                <span
                  className="finding-saved"
                  title="Change in positions you have to know; an upper bound while new lines are needed"
                >
                  {finding.openLines > 0 && saved > 0 && '≤ '}
                  {saved > 0 ? `−${saved}` : saved < 0 ? `+${-saved}` : '0'}
                </span>
              )}
              <span className="finding-move">
                <s>{numbered(path.length, finding.current)}</s> → {finding.proposed}
              </span>
              <span className="finding-eval">
                {verdict ? pawns(verdict.delta) : '…'}
                {item.status === 'unsound' && ' ⚠'}
              </span>
              <span className="finding-path">{formatPath(path) || 'First move'}</span>
              <span className="finding-tags">
                {item.habit && isCommon(item.habit) && item.status === 'sound' && (
                  <i className="suggested">suggested</i>
                )}
                {item.habit && (
                  <i>
                    repertoire move played {item.habit.followed}
                    {item.habit.followed === 1 ? ' time' : ' times'}
                  </i>
                )}
                {finding.peers && <i>usual move ×{finding.peers.count}</i>}
                {finding.direct && <i>known position</i>}
                {finding.openLines > 0 && (
                  <i className="warn">
                    {finding.openLines} new line{finding.openLines > 1 ? 's' : ''}
                  </i>
                )}
              </span>
            </button>
            {expanded && (
              <div className="finding-detail">
                {item.habit && (
                  <p>
                    You played {finding.proposed} here in{' '}
                    {item.habit.games.slice(0, 5).map((game, index) => (
                      <a key={game.url} href={game.url} target="_blank" rel="noreferrer">
                        {index > 0 && ', '}
                        {new Date(game.playedAt).toLocaleDateString(undefined, {
                          day: 'numeric',
                          month: 'short',
                        })}
                      </a>
                    ))}
                    {item.habit.count > 5 && ` and ${item.habit.count - 5} more`}, and the
                    repertoire&rsquo;s {finding.current} in {item.habit.followed}{' '}
                    {item.habit.followed === 1 ? 'game' : 'games'}.
                  </p>
                )}
                <p>
                  Positions to know: {finding.decisionsBefore} → {finding.decisionsAfter}. This
                  position arises in {share(report, finding.key)}.
                </p>
                {verdict ? (
                  <p>
                    Stockfish scores your {finding.current} at {pawns(verdict.current)} and{' '}
                    {finding.proposed} at {pawns(verdict.proposed)}:{' '}
                    {item.status === 'sound'
                      ? `within your ${(tolerance / 100).toFixed(2)}-pawn tolerance.`
                      : `${pawns(verdict.delta)} pawns, outside your tolerance.`}
                  </p>
                ) : (
                  <p>Not yet checked by Stockfish.</p>
                )}
                {finding.peers && (
                  <p>
                    With your pieces arranged like this you play {finding.proposed} in{' '}
                    {finding.peers.count} positions and {finding.current} in{' '}
                    {finding.peers.currentCount}.
                  </p>
                )}
                {finding.direct && (
                  <p>
                    {finding.proposed} reaches a position you already know from{' '}
                    <em>{formatPath(pathOf(report, finding.after.key))}</em>.
                  </p>
                )}
                {finding.plan.length > 0 && (
                  <ul className="plan">
                    {finding.plan.map(line => {
                      const reply = numbered(path.length + 1, line.reply);
                      const answer = line.move && numbered(path.length + 2, line.move);
                      const moves = [
                        ...path,
                        finding.proposed,
                        line.reply,
                        ...(line.move ? [line.move] : []),
                      ];
                      return (
                        <li key={line.reply}>
                          <button onClick={() => onView({ path: moves })}>
                            {reply}
                            {answer && ` ${answer}`}
                          </button>{' '}
                          {line.joins ? (
                            <>
                              rejoins <em>{formatPath(pathOf(report, line.joins))}</em>
                            </>
                          ) : (
                            <span className="warn">needs a new line</span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
                <div className="finding-actions">
                  <button className="primary" disabled={busy} onClick={() => onAccept(finding.id)}>
                    Accept
                  </button>
                  <button disabled={busy} onClick={() => onDismiss(finding.id, !item.dismissed)}>
                    {item.dismissed ? 'Restore' : 'Dismiss'}
                  </button>
                  <button onClick={() => onView({ path: [...path, finding.proposed] })}>
                    Show after {finding.proposed}
                  </button>
                </div>
              </div>
            )}
          </article>
        );
      })}
    </>
  );
}

/**
 * The player's own games against the repertoire: a form to fetch them, how
 * they left it, and each move played instead of the repertoire's as a
 * proposal to adopt it.
 */
export function HabitList(
  props: Parameters<typeof ProposalList>[0] & { onSync: (username: string) => void },
) {
  const { report, busy, onSync } = props;
  const { habits } = report;
  const { settings, open: openSettings } = useSettings();
  const username = settings.chesscomUsername;
  return (
    <>
      <div className="games-form habit-form">
        <span>
          {username ? (
            <>
              Compared with the chess.com games of <strong>{username}</strong>.
            </>
          ) : (
            <>
              Set your chess.com username in <button onClick={openSettings}>Settings</button>.
            </>
          )}
        </span>
        {username && (
          <button className="primary" disabled={busy} onClick={() => onSync(username)}>
            {busy ? 'Working…' : habits ? 'Refresh games' : 'Check my games'}
          </button>
        )}
      </div>
      {habits ? (
        <>
          <p className="repertoire-note">
            {habits.games} recent games
            {habits.username.toLowerCase() !== username.toLowerCase() &&
              ` of ${habits.username}`}{' '}
            as {report.side}, checked {new Date(habits.fetchedAt).toLocaleDateString()}: you left
            the repertoire first in {habits.exits.deviation}, your opponent in{' '}
            {habits.exits.uncovered}, and {habits.exits['line-end'] + habits.exits['game-end']}{' '}
            stayed in it to the end of the line. Below are the moves you played instead of the
            repertoire&rsquo;s. One is suggested when you played it more than once, at least as
            often as the repertoire move, and Stockfish scores it within your tolerance.
          </p>
          {habits.habits.length ? (
            <ProposalList {...props} />
          ) : (
            <p className="repertoire-empty">You never left the repertoire by your own move.</p>
          )}
        </>
      ) : (
        <p className="repertoire-empty">
          Fetch your recent chess.com games to see where you leave this repertoire, and which of
          your own moves are sound enough to adopt instead.
        </p>
      )}
    </>
  );
}

export function AuditList({ report, audits, onView }: ListProps & { audits: Audit[] }) {
  if (!Object.keys(report.evals).length) {
    return <p className="repertoire-empty">Run the analysis to check your moves with Stockfish.</p>;
  }
  if (!audits.length) {
    return (
      <p className="repertoire-empty">
        No repertoire move checked so far loses {AUDIT_THRESHOLD / 100} pawns or more to the
        engine's choice.
      </p>
    );
  }
  return audits.map(audit => {
    const path = pathOf(report, audit.key);
    return (
      <article key={audit.key + audit.san} className="finding unsound">
        <button
          className="finding-summary"
          onClick={() => onView({ path, current: audit.san, proposed: audit.best ?? undefined })}
        >
          <span className="finding-saved">{pawns(-audit.loss)}</span>
          <span className="finding-move">{numbered(path.length, audit.san)}</span>
          <span className="finding-eval">{pawns(audit.score)}</span>
          <span className="finding-path">{formatPath(path) || 'First move'}</span>
          <span className="finding-tags">
            {audit.best && <i>engine: {audit.best}</i>}
            <i>{share(report, audit.key)}</i>
          </span>
        </button>
      </article>
    );
  });
}

export function RuleList({
  report,
  onView,
  onOpenRules,
}: ListProps & { onOpenRules?: (side: PlayerColor) => void }) {
  const side = report.side ?? report.graph.side;
  const ruleset = REPERTOIRE_RULESETS[side];
  const compliance = useMemo(
    () => auditRulesAgainstGraph(ruleset, report.graph, report.evals),
    [ruleset, report.graph, report.evals],
  );
  const playbookRows = useMemo(() => {
    const rows: {
      id: string;
      trigger: string;
      action: string;
      followed: number;
      exceptions: NonNullable<(typeof compliance)[string]>['exceptions'];
    }[] = [];
    for (const section of ruleset.sections) {
      for (const rule of section.rules) {
        const audit = compliance[rule.id];
        if (!audit) continue;
        rows.push({
          id: rule.id,
          trigger: rule.trigger,
          action: rule.action,
          followed: audit.followed.length,
          exceptions: audit.exceptions,
        });
      }
    }
    return rows.sort(
      (a, b) => b.exceptions.length - a.exceptions.length || b.followed - a.followed,
    );
  }, [ruleset.sections, compliance]);

  const totalExceptions = playbookRows.reduce((sum, row) => sum + row.exceptions.length, 0);

  // Auto-discovered setup patterns: rules with exceptions first.
  const discovered = [...report.rules].sort(
    (a, b) => Number(b.moves.length > 1) - Number(a.moves.length > 1),
  );

  return (
    <>
      {playbookRows.length > 0 && (
        <section className="rules-unified-block">
          <div className="rules-unified-head">
            <div>
              <span className="label">Playbook audit · {ruleset.name}</span>
              <p className="repertoire-note">
                {playbookRows.length} rules matched in this PGN ·{' '}
                {totalExceptions === 0
                  ? '0 exceptions'
                  : `${totalExceptions} ${totalExceptions === 1 ? 'exception' : 'exceptions'}`}
              </p>
            </div>
            {onOpenRules && (
              <button onClick={() => onOpenRules(side)}>Open Playbook &amp; Quiz →</button>
            )}
          </div>
          {playbookRows.map(row => {
            const total = row.followed + row.exceptions.length;
            return (
              <article key={row.id} className="rule">
                <h3>
                  {row.trigger} <span>→</span> {row.action}
                  <span className={`count${row.exceptions.length ? ' warn' : ' ok'}`}>
                    {row.followed}/{total}
                  </span>
                </h3>
                {row.exceptions.length > 0 ? (
                  row.exceptions.map(ex => (
                    <p key={ex.key}>
                      <strong>{ex.actual.join(' / ')}</strong>{' '}
                      <span className="muted">(rule: {ex.recommended})</span>{' '}
                      {ex.deltaCp !== null && <span className="muted">({pawns(ex.deltaCp)})</span>}{' '}
                      <button
                        onClick={() =>
                          onView({
                            path: ex.path,
                            current: ex.actual[0],
                            proposed: ex.recommended,
                          })
                        }
                      >
                        {formatPath(ex.path) || 'First move'}
                      </button>
                    </p>
                  ))
                ) : (
                  <p>
                    <button
                      onClick={() => {
                        const sample = compliance[row.id]?.followed[0];
                        if (sample) onView({ path: sample.path, current: sample.move });
                      }}
                    >
                      All {row.followed} match
                    </button>
                  </p>
                )}
              </article>
            );
          })}
        </section>
      )}

      {discovered.length > 0 && (
        <section className="rules-unified-block">
          {playbookRows.length > 0 && (
            <div className="rules-unified-head">
              <span className="label">Discovered setup patterns in PGN</span>
            </div>
          )}
          {discovered.map(rule => {
            const [usual, ...exceptions] = rule.moves;
            return (
              <article key={rule.signature} className="rule">
                <h3>
                  {rule.setup} <span>→</span> {usual.san}
                  <span className="count">
                    {usual.keys.length} of {rule.total}
                  </span>
                </h3>
                {rule.description && <p className="rule-description">{rule.description}</p>}
                {exceptions.map(exception => (
                  <p key={exception.san}>
                    <strong>{exception.san}</strong>
                    {exception.keys.map(key => {
                      const path = pathOf(report, key);
                      const proposal = report.findings.find(
                        finding => finding.key === key && finding.proposed === usual.san,
                      );
                      return (
                        <button
                          key={key}
                          onClick={() =>
                            onView({ path, current: exception.san, proposed: proposal?.proposed })
                          }
                        >
                          {formatPath(path) || 'First move'}
                        </button>
                      );
                    })}
                  </p>
                ))}
                {!exceptions.length && (
                  <p>
                    <button
                      onClick={() =>
                        onView({ path: pathOf(report, usual.keys[0]), current: usual.san })
                      }
                    >
                      No exceptions
                    </button>
                  </p>
                )}
              </article>
            );
          })}
        </section>
      )}
    </>
  );
}

const GAP_CUTOFFS = [100, 150, 200, 300] as const;

export function GapList({
  report,
  onView,
  cutoff: controlledCutoff,
  onCutoffChange,
}: ListProps & { cutoff?: number; onCutoffChange?: (cutoff: number) => void }) {
  const [localCutoff, setLocalCutoff] = useState<number>(150);
  const cutoff = controlledCutoff ?? localCutoff;
  const setCutoff = onCutoffChange ?? setLocalCutoff;
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [liveEval, setLiveEval] = useState<Record<string, Analysis | 'loading' | string>>({});
  const abortRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );

  const shown = useMemo(
    () => (report.gaps ?? []).filter(gap => gap.reach >= 1 / cutoff),
    [report.gaps, cutoff],
  );

  const checkGap = async (gap: CoverageGap) => {
    abortRef.current ??= new AbortController();
    const signal = abortRef.current.signal;
    setLiveEval(prev => ({ ...prev, [gap.afterKey]: 'loading' }));
    try {
      const result = await fetchAnalysis(gap.afterFen, signal);
      if (signal.aborted) return;
      setLiveEval(prev => ({ ...prev, [gap.afterKey]: result }));
    } catch (err) {
      if (signal.aborted) return;
      setLiveEval(prev => ({
        ...prev,
        [gap.afterKey]: err instanceof Error ? err.message : 'Engine error',
      }));
    }
  };

  const copyGapPgn = async (gap: CoverageGap, reply?: string | null) => {
    const line = reply ? formatSyncPgn(gap.path, gap.path.length, reply) : formatPath(gap.path);
    try {
      await navigator.clipboard?.writeText(line);
      setCopiedId(gap.id);
      setTimeout(() => setCopiedId(prev => (prev === gap.id ? null : prev)), 1500);
    } catch {
      // Clipboard may be unavailable outside secure contexts.
    }
  };

  if (report.job.frequencyDone === 0) {
    return (
      <p className="repertoire-empty">
        Run Analyse to fetch Lichess move frequencies and surface uncovered opponent replies (e.g. ≥
        1 in 150 games).
      </p>
    );
  }

  return (
    <>
      <div className="list-filters gap-filters">
        <span className="label">Cutoff</span>
        <div className="segmented" role="group" aria-label="Coverage gap frequency cutoff">
          {GAP_CUTOFFS.map(n => (
            <button key={n} aria-pressed={cutoff === n} onClick={() => setCutoff(n)}>
              1/{n}
            </button>
          ))}
        </div>
        {!report.reachComplete && (
          <span className="repertoire-note">
            Partial Lichess data ({report.job.frequencyDone}/{report.job.frequencyTotal})
          </span>
        )}
      </div>

      {!shown.length && (
        <p className="repertoire-empty">
          No uncovered opponent replies occur in at least 1 in {cutoff} games.
        </p>
      )}

      {shown.map(gap => {
        const fetched = liveEval[gap.afterKey];
        const fetchedAnalysis = fetched && typeof fetched === 'object' ? fetched : null;
        const evalData = fetchedAnalysis?.evaluation ?? gap.evaluation;
        const engineBest = fetchedAnalysis?.moves[0]?.san ?? gap.engineBest;
        const suggested = gap.ruleSuggestion?.move ?? engineBest ?? undefined;
        const score = evalData ? scoreFor(report.side, evalData) : null;

        return (
          <article key={gap.id} className="finding">
            <button
              className="finding-summary"
              onClick={() => onView({ path: gap.path, proposed: suggested })}
            >
              <span className="finding-saved" title="Estimated frequency per game">
                1/{gap.gamesOneIn}
              </span>
              <span className="finding-move">
                {numbered(gap.path.length - 1, gap.opponentMove)}
                {suggested && <> → {suggested}</>}
              </span>
              <span className="finding-eval">{score !== null ? pawns(score) : '…'}</span>
              <span className="finding-path">{formatPath(gap.path)}</span>
              <span className="finding-tags">
                {gap.ruleSuggestion && <i className="suggested">rule: {gap.ruleSuggestion.move}</i>}
                {engineBest && <i>SF: {engineBest}</i>}
                <i>{(gap.frequency * 100).toFixed(0)}% here</i>
              </span>
            </button>
            <div className="gap-actions">
              {gap.ruleSuggestion && (
                <span className="gap-reason">{gap.ruleSuggestion.reason}</span>
              )}
              <div className="finding-actions">
                {!evalData && (
                  <button disabled={fetched === 'loading'} onClick={() => void checkGap(gap)}>
                    {fetched === 'loading' ? 'Checking…' : 'Check SF'}
                  </button>
                )}
                <button onClick={() => void copyGapPgn(gap, suggested)}>
                  {copiedId === gap.id ? 'Copied PGN' : 'Copy PGN'}
                </button>
              </div>
              {typeof fetched === 'string' && fetched !== 'loading' && (
                <p className="repertoire-error">{fetched}</p>
              )}
            </div>
          </article>
        );
      })}
    </>
  );
}

const WHITE_PRESETS = [
  {
    label: '…Bg4 → Ne5',
    lastOpponentMove: 'Bg4',
    ownPiece: 'Nf3',
    oppPiece: '',
    playedEarlier: '',
    candidateMove: 'Ne5',
  },
  {
    label: '…Bb4+ → Bd2',
    lastOpponentMove: 'Bb4+',
    ownPiece: '',
    oppPiece: '',
    playedEarlier: '',
    candidateMove: 'Bd2',
  },
  {
    label: '2×2 box → cxd5',
    lastOpponentMove: '',
    ownPiece: 'c4,d4',
    oppPiece: 'c5,d5',
    playedEarlier: '',
    candidateMove: 'cxd5',
  },
  {
    label: 'Catalan → Qc2',
    lastOpponentMove: '',
    ownPiece: 'Bg2',
    oppPiece: 'd5',
    playedEarlier: '',
    candidateMove: 'Qc2',
  },
];

const BLACK_PRESETS = [
  {
    label: 'd4 → …cxd4',
    lastOpponentMove: 'd4',
    ownPiece: 'c5',
    oppPiece: '',
    playedEarlier: '',
    candidateMove: 'cxd4',
  },
  {
    label: 'Bc4 → …e6',
    lastOpponentMove: 'Bc4',
    ownPiece: '',
    oppPiece: '',
    playedEarlier: '',
    candidateMove: 'e6',
  },
  {
    label: 'Bg5 → …h6',
    lastOpponentMove: 'Bg5',
    ownPiece: 'Bg7',
    oppPiece: '',
    playedEarlier: '',
    candidateMove: 'h6',
  },
  {
    label: 'After …e6 → …Nf6',
    lastOpponentMove: '',
    ownPiece: '',
    oppPiece: '',
    playedEarlier: 'e6',
    candidateMove: 'Nf6',
  },
];

export function WhatIfPanel({ report, currentKey, onView }: ListProps & { currentKey: string }) {
  const presets = report.side === 'white' ? WHITE_PRESETS : BLACK_PRESETS;
  const [candidateMove, setCandidateMove] = useState(presets[0].candidateMove);
  const [lastOpponentMove, setLastOpponentMove] = useState(presets[0].lastOpponentMove);
  const [ownPiece, setOwnPiece] = useState(presets[0].ownPiece);
  const [oppPiece, setOppPiece] = useState(presets[0].oppPiece);
  const [playedEarlier, setPlayedEarlier] = useState(presets[0].playedEarlier);

  const [singleMove, setSingleMove] = useState('');
  const [liveEval, setLiveEval] = useState<Record<string, Analysis | 'loading' | string>>({});
  const abortRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );

  const simulation = useMemo(
    () =>
      simulatePattern(report.graph, report.evals, {
        candidateMove,
        lastOpponentMove,
        ownPiece,
        oppPiece,
        playedEarlier,
      }),
    [
      report.graph,
      report.evals,
      candidateMove,
      lastOpponentMove,
      ownPiece,
      oppPiece,
      playedEarlier,
    ],
  );

  const currentNode = report.graph.nodes[currentKey];
  const canTestSingle =
    !!currentNode && isMine(report.graph, currentNode) && currentNode.moves.length > 0;
  const legalMoves = useMemo(
    () => (canTestSingle ? new Chess(currentNode.fen).moves() : []),
    [canTestSingle, currentNode],
  );
  const activeSingleMove = legalMoves.includes(singleMove) ? singleMove : '';
  const singleResult = useMemo(
    () =>
      canTestSingle && activeSingleMove
        ? simulateSingleMove(report.graph, report.evals, currentKey, activeSingleMove)
        : null,
    [canTestSingle, report.graph, report.evals, currentKey, activeSingleMove],
  );

  const checkFen = async (key: string, fen: string) => {
    abortRef.current ??= new AbortController();
    const signal = abortRef.current.signal;
    setLiveEval(prev => ({ ...prev, [key]: 'loading' }));
    try {
      const result = await fetchAnalysis(fen, signal);
      if (signal.aborted) return;
      setLiveEval(prev => ({ ...prev, [key]: result }));
    } catch (err) {
      if (signal.aborted) return;
      setLiveEval(prev => ({
        ...prev,
        [key]: err instanceof Error ? err.message : 'Engine error',
      }));
    }
  };

  return (
    <div className="whatif-panel">
      <section className="whatif-block">
        <span className="label">Test a rule across your PGN</span>
        <div className="whatif-presets">
          {presets.map(preset => (
            <button
              key={preset.label}
              onClick={() => {
                setCandidateMove(preset.candidateMove);
                setLastOpponentMove(preset.lastOpponentMove);
                setOwnPiece(preset.ownPiece);
                setOppPiece(preset.oppPiece);
                setPlayedEarlier(preset.playedEarlier);
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <div className="whatif-grid">
          <label>
            <span className="label">Play move (SAN)</span>
            <input
              value={candidateMove}
              onChange={e => setCandidateMove(e.target.value)}
              placeholder="e.g. cxd4, e6, Ne5"
            />
          </label>
          <label>
            <span className="label">Opponent just played</span>
            <input
              value={lastOpponentMove}
              onChange={e => setLastOpponentMove(e.target.value)}
              placeholder="any (e.g. d4, Bc4)"
            />
          </label>
          <label>
            <span className="label">Your piece on</span>
            <input
              value={ownPiece}
              onChange={e => setOwnPiece(e.target.value)}
              placeholder="e.g. c5, c4,d4, Nf3"
            />
          </label>
          <label>
            <span className="label">Opp piece on</span>
            <input
              value={oppPiece}
              onChange={e => setOppPiece(e.target.value)}
              placeholder="e.g. d5, c5,d5, Bg4"
            />
          </label>
          <label>
            <span className="label">Played earlier</span>
            <input
              value={playedEarlier}
              onChange={e => setPlayedEarlier(e.target.value)}
              placeholder="e.g. e6, g6"
            />
          </label>
        </div>

        <p className="repertoire-note whatif-summary">
          <strong>{simulation.matched}</strong> matching positions ·{' '}
          <strong>{simulation.alreadyPlays}</strong> already play{' '}
          {simulation.results[0]?.proposedSan ?? (candidateMove.trim() || '…')} ·{' '}
          <strong>{simulation.wouldSwitch}</strong> would switch
          {simulation.wouldSwitch > 0 && (
            <>
              {' '}
              ({simulation.wouldSwitch > 1 ? 'up to ' : ''}
              {simulation.totalDecisionsSaved >= 0
                ? `−${simulation.totalDecisionsSaved}`
                : `+${-simulation.totalDecisionsSaved}`}{' '}
              decisions, {simulation.totalOpenLines} open lines)
            </>
          )}
          {simulation.evalFlipCount > 0 && (
            <span className="warn">
              {' '}
              · {simulation.evalFlipCount} eval flip{simulation.evalFlipCount > 1 ? 's' : ''} ≥{' '}
              {(BIG_EVAL_FLIP_CP / 100).toFixed(2)}
            </span>
          )}
        </p>

        {simulation.results.map(item => {
          const afterKey = item.finding?.after.key;
          const afterFen = item.finding?.after.fen;
          const live = afterKey ? liveEval[afterKey] : undefined;
          const liveData = live && typeof live === 'object' ? live : null;
          let deltaCp = item.verdict?.delta ?? null;
          if (deltaCp === null && liveData && item.finding) {
            const curChild = report.graph.nodes[item.key]?.moves.find(
              m => m.san === item.finding!.current,
            );
            const curEval = curChild ? report.evals[curChild.to] : undefined;
            if (curEval) {
              deltaCp =
                scoreFor(report.side, liveData.evaluation) -
                scoreFor(report.side, curEval.evaluation);
            }
          }
          const isFlip = deltaCp !== null && deltaCp <= -BIG_EVAL_FLIP_CP;
          const saved = item.finding
            ? item.finding.decisionsBefore - item.finding.decisionsAfter
            : 0;

          return (
            <article
              key={item.key}
              className={`finding${isFlip ? ' unsound' : item.status === 'already' ? ' sound' : ''}`}
            >
              <button
                className="finding-summary"
                onClick={() =>
                  onView({
                    path: item.path,
                    current: item.currentMoves[0],
                    proposed: item.status === 'switch' ? item.proposedSan : undefined,
                  })
                }
              >
                <span className="finding-saved">
                  {item.status === 'already'
                    ? '✓'
                    : saved > 0
                      ? `−${saved}`
                      : saved < 0
                        ? `+${-saved}`
                        : '0'}
                </span>
                <span className="finding-move">
                  {item.status === 'already' ? (
                    numbered(item.path.length, item.proposedSan)
                  ) : (
                    <>
                      <s>{numbered(item.path.length, item.currentMoves[0])}</s> → {item.proposedSan}
                    </>
                  )}
                </span>
                <span className="finding-eval">
                  {deltaCp !== null ? pawns(deltaCp) : item.status === 'already' ? '' : '…'}
                  {isFlip && ' ⚠'}
                </span>
                <span className="finding-path">{formatPath(item.path) || 'First move'}</span>
                <span className="finding-tags">
                  {item.status === 'already' && <i>follows pattern</i>}
                  {isFlip && <i className="warn">eval flip</i>}
                  {item.finding && item.finding.openLines > 0 && (
                    <i className="warn">{item.finding.openLines} open</i>
                  )}
                </span>
              </button>
              {item.status === 'switch' && deltaCp === null && afterKey && afterFen && (
                <div className="gap-actions">
                  <button
                    disabled={live === 'loading'}
                    onClick={() => void checkFen(afterKey, afterFen)}
                  >
                    {live === 'loading' ? 'Checking…' : 'Check SF delta'}
                  </button>
                </div>
              )}
            </article>
          );
        })}
      </section>

      <section className="whatif-block">
        <span className="label">Test any move at current board position</span>
        {canTestSingle ? (
          <>
            <p className="repertoire-note">
              At <strong>{formatPath(currentNode.path) || 'Start'}</strong> (book:{' '}
              {currentNode.moves.map(m => m.san).join(', ')})
            </p>
            <div className="whatif-single-row">
              <select
                aria-label="Candidate move at current position"
                value={activeSingleMove}
                onChange={e => {
                  setSingleMove(e.target.value);
                  if (e.target.value) {
                    onView({
                      path: currentNode.path,
                      current: currentNode.moves[0].san,
                      proposed: e.target.value,
                    });
                  }
                }}
              >
                <option value="">Choose a legal move…</option>
                {legalMoves.map(san => (
                  <option key={san} value={san}>
                    {san}
                  </option>
                ))}
              </select>
              {activeSingleMove && singleResult?.finding && (
                <button
                  disabled={liveEval[singleResult.finding.after.key] === 'loading'}
                  onClick={() => {
                    const played = playMove(currentNode.fen, activeSingleMove);
                    if (played) void checkFen(played.move.to, played.fen);
                  }}
                >
                  {liveEval[singleResult.finding.after.key] === 'loading'
                    ? 'Checking…'
                    : 'Check SF'}
                </button>
              )}
            </div>
            {singleResult && (
              <p className="repertoire-note">
                {singleResult.alreadyPlayed ? (
                  <>Your repertoire already plays {activeSingleMove} here.</>
                ) : singleResult.finding ? (
                  <>
                    Decisions: {singleResult.finding.decisionsBefore} →{' '}
                    {singleResult.finding.decisionsAfter} · Open lines:{' '}
                    {singleResult.finding.openLines}
                    {singleResult.verdict && (
                      <>
                        {' '}
                        · Stockfish delta: <strong>{pawns(singleResult.verdict.delta)}</strong>
                      </>
                    )}
                    {!singleResult.verdict &&
                      (() => {
                        const live = liveEval[singleResult.finding.after.key];
                        if (live && typeof live === 'object') {
                          return (
                            <>
                              {' '}
                              · Live SF:{' '}
                              <strong>{pawns(scoreFor(report.side, live.evaluation))}</strong>
                            </>
                          );
                        }
                        return null;
                      })()}
                  </>
                ) : (
                  <>
                    Cannot apply {activeSingleMove} here (would create a cycle or invalid branch).
                  </>
                )}
              </p>
            )}
          </>
        ) : (
          <p className="repertoire-note">
            Select a position on the board where it is your turn to test any alternative move.
          </p>
        )}
      </section>
    </div>
  );
}

export function AcceptedList(
  props: ListProps & { busy: boolean; onRevert: (changeId: string) => void },
) {
  const { report, busy, onView, onRevert } = props;
  const [copiedId, setCopiedId] = useState<string | null>(null);
  if (!report.changes.length) {
    return (
      <p className="repertoire-empty">
        Changes you accept are recorded here as deviations from the imported PGN, so you can apply
        them to the original later.
      </p>
    );
  }
  const copyChange = async (id: string, path: string[], to: string) => {
    try {
      await navigator.clipboard?.writeText(formatSyncPgn(path, path.length, to));
      setCopiedId(id);
      setTimeout(() => setCopiedId(prev => (prev === id ? null : prev)), 1500);
    } catch {
      // Ignore clipboard permission errors.
    }
  };
  return report.changes.map(change => (
    <article key={change.id} className={`finding${change.active ? '' : ' dismissed'}`}>
      <div className="finding-summary">
        <span className="finding-saved" />
        <button
          className="finding-move"
          onClick={() => onView({ path: change.path, current: change.to })}
        >
          <s>{numbered(change.path.length, change.from)}</s> → {change.to}
        </button>
        <button className="finding-eval" disabled={busy} onClick={() => onRevert(change.id)}>
          Revert
        </button>
        <span className="finding-path">{formatPath(change.path) || 'First move'}</span>
        <span className="finding-tags">
          <i>{new Date(change.acceptedAt).toLocaleDateString()}</i>
          {!change.active && <i className="warn">no longer applies</i>}
          <button
            className="coach-link"
            onClick={() => void copyChange(change.id, change.path, change.to)}
          >
            {copiedId === change.id ? 'Copied PGN' : 'Copy PGN'}
          </button>
        </span>
      </div>
    </article>
  ));
}
