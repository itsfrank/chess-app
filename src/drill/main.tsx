import { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Board } from '../components/Board';
import { Icon, Moves, Piece, useHistoryKeys } from './ui';
import type { Annotation } from '../../shared/protocol';
import { type Square } from 'chess.js';
import {
  legalMove,
  moveEffects,
  board,
  common,
  hints,
  plan,
  transition,
  type Book,
  type Question,
} from './plan';
import { log, monitor } from './journal';
import { AnalysisView } from './study';
import './style.css';

const speeds = { Fast: 135, Normal: 260, Slow: 480 };
type Speed = keyof typeof speeds;
const stamp = () => Date.now();
const clock = (ms: number) =>
  Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0');
function fresh(targets: string[] | null = null, focus = '') {
  return {
    id: crypto.randomUUID(),
    targets,
    focus,
    index: 0,
    boardEpoch: 0,
    line: [] as string[],
    ply: null as number | null,
    missed: [] as string[],
    arrows: [] as Annotation[],
    attempts: 0,
    hint: 0,
    assisted: false,
    elapsed: 0,
    time: 0,
    tries: 0,
    correction: null as { attempts: number; hint: number; elapsed: number } | null,
    feedback: '',
    updated: stamp(),
  };
}
type Run = ReturnType<typeof fresh>;
function Numbered({ line, san }: { line: string[]; san: string }) {
  return (
    <>
      {Math.floor(line.length / 2) + 1}
      {line.length % 2 ? '…' : '. '}
      {san}
    </>
  );
}
function Route({ questions, index }: { questions: Question[]; index: number }) {
  const q = questions[index];
  if (!q) return null;
  // Only opponent moves appear as branch labels. The student's answer stays hidden.
  const siblings = new Map<string, number>();
  for (let i = q.line.length - 1; i >= 0; i -= 2) {
    const fork = q.line.slice(0, i);
    for (const [j, p] of questions.entries())
      if (p.line.length === i + 1 && common(fork, p.line) === i) siblings.set(p.line[i], j);
    if (siblings.size > 1) break;
    siblings.clear();
  }
  if (!siblings.size) return <p className="quiet">Follow the line to the next fork.</p>;
  const active = [...siblings.values()].filter(j => j <= index).at(-1)!;
  return (
    <div className="branches">
      {[...siblings].map(([san, j]) => (
        <span key={san} className={j === active ? 'current' : j < active ? 'past' : ''}>
          {j < active && <Icon name="check" />}
          <Numbered line={questions[j].line.slice(0, -1)} san={san} />
        </span>
      ))}
    </div>
  );
}
function Drill({
  book,
  choose,
  books,
}: {
  book: Book;
  choose: (id: string) => void;
  books: Book[];
}) {
  const storage = 'branch:run:' + book.version;
  const [checkpoint] = useState<Run | null>(() =>
    JSON.parse(localStorage.getItem(storage) || 'null'),
  );
  const [run, setRun] = useState<Run>(() => checkpoint ?? fresh());
  const [savedPass, setSavedPass] = useState<Run | null>(() =>
    JSON.parse(localStorage.getItem(storage + ':main') || 'null'),
  );
  const [speed, setSpeed] = useState<Speed>(
    () => (localStorage.getItem('branch:speed') as Speed) || 'Fast',
  );
  const [mode, setMode] = useState<'drill' | 'analysis' | 'journal'>(() =>
    sessionStorage.getItem('branch:study:' + run.id) ? 'analysis' : 'drill',
  );
  const [paused, setPaused] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const arrows = run.arrows ?? [];
  const [hidden, setHidden] = useState(document.hidden);
  const [pending, setPending] = useState(0);
  const [options, setOptions] = useState(false);
  const [focus, setFocus] = useState('');
  const branches = useMemo(
    () =>
      book.questions.filter(
        q =>
          q.line.length > 0 &&
          q.line.length <= (book.side === 'white' ? 4 : 5) &&
          book.questions.some(
            p =>
              p.line.length === q.line.length &&
              p !== q &&
              common(p.line, q.line) === p.line.length - 1,
          ),
      ),
    [book],
  );
  const [now, setNow] = useState(stamp);
  const [since, setSince] = useState(stamp);
  const questions = useMemo(() => plan(book, run.targets), [book, run.targets]);
  const q = questions[run.index];
  const corrected = run.correction ? questions[run.index - 1] : undefined;
  const latest = useMemo(() => board(run.line), [run.line]);
  const ply = run.ply ?? run.line.length;
  const browsing = ply < run.line.length;
  const shown = useMemo(
    () => (browsing ? run.line.slice(0, ply) : run.line),
    [run.line, browsing, ply],
  );
  const game = useMemo(() => (browsing ? board(shown) : latest), [browsing, shown, latest]);
  const steps = useMemo(() => (q ? transition(run.line, q.line) : []), [run.line, q]);
  const step = steps[0];
  const ready = !!q && !step && !corrected;
  const live = mode === 'drill' && !paused && !hidden && !corrected && !browsing;
  const thinking = live && ready;
  const missed = run.missed.length;
  const clean = run.index - missed;
  const helped = run.assisted || run.hint > 0 || run.attempts > 0;
  const path = {
    index: corrected ? run.index - 1 : run.index,
    key: (corrected ?? q)?.key,
    fen: game.fen(),
    line: shown,
  };
  const save = useCallback(
    (next: Run) => {
      const nextRun = { ...next, updated: stamp() };
      localStorage.setItem(storage, JSON.stringify(nextRun));
      setRun(nextRun);
    },
    [storage],
  );
  function event(type: string, data: Record<string, unknown> = {}) {
    log(book, run.id, type, { ...path, speed, ...data });
  }
  function jump(to: number) {
    if (paused || to < 0 || to > run.line.length || to === ply) return;
    setDrawing(false);
    event('history', { fromPly: ply, toPly: to, latestPly: run.line.length });
    save({ ...tick(), ply: to === run.line.length ? null : to, arrows: [] });
  }
  useHistoryKeys(mode === 'drill' && !paused, dir => jump(ply + dir));
  function draw(from: Square, to: Square) {
    const id = from + to;
    const next = arrows.some(a => a.id === id)
      ? arrows.filter(a => a.id !== id)
      : [...arrows, { id, from, to, color: '#2472d6' }];
    event('draw', { arrows: next });
    save({ ...run, arrows: next });
  }
  function clearDrawing() {
    if (!arrows.length) return;
    event('draw', { arrows: [] });
    save({ ...run, arrows: [] });
  }
  function tick() {
    const at = stamp();
    setSince(at);
    setNow(at);
    const ms = thinking ? Math.max(0, at - since) : 0;
    return { ...run, elapsed: run.elapsed + ms, time: run.time + ms };
  }
  useEffect(() => {
    monitor(setPending);
    const timer = setInterval(() => setNow(stamp()), 500);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!q && !corrected) return;
    const info = { ...path, reviewing: !!corrected };
    if (!checkpoint) {
      log(book, run.id, 'start', { ...info, total: questions.length, targets: run.targets, speed });
      localStorage.setItem(storage, JSON.stringify(run));
    } else log(book, run.id, 'resume', info);
    // One mount per repertoire. The checkpoint may be in the middle of a rewind.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const visibility = () => {
      if (document.hidden === hidden) return;
      save(tick());
      setHidden(document.hidden);
      event(document.hidden ? 'hidden' : 'visible');
    };
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  });
  useEffect(() => {
    if (!live || !step) return;
    const delay = step.action === 'undo' ? Math.min(speeds[speed], 250) : speeds[speed] + 65;
    const timer = setTimeout(() => {
      const at = stamp();
      setSince(at);
      setNow(at);
      log(book, run.id, step.action, {
        line: step.line,
        index: run.index,
        fen: board(step.line).fen(),
        speed,
      });
      save({
        ...run,
        arrows: [],
        // Remount only on reset so pieces don't fly backwards across the whole board.
        boardEpoch: step.action === 'reset' ? run.index : run.boardEpoch,
        line: step.line,
        feedback: steps.length === 1 ? '' : run.feedback,
      });
    }, delay);
    return () => clearTimeout(timer);
  }, [live, step, run, steps.length, speed, book, save]);
  function changeMode(to: typeof mode) {
    const next = tick();
    if (to === 'analysis' && ready) next.assisted = true;
    save(next);
    event('view', {
      from: mode,
      to,
      elapsedMs: next.elapsed,
      pending: ready,
      attempts: run.attempts,
      hint: run.hint,
    });
    if (to === 'drill') sessionStorage.removeItem('branch:study:' + run.id);
    setMode(to);
    setOptions(false);
  }
  function pause() {
    const next = tick();
    save(next);
    event(paused ? 'resume' : 'pause', { elapsedMs: next.elapsed });
    setPaused(!paused);
  }
  function giveHint(level: number) {
    if (!thinking) return;
    const next = tick();
    event('hint', { level, hint: hints(q)[level - 1], elapsedMs: next.elapsed, rules: q.rules });
    save({ ...next, hint: level, feedback: '' });
  }
  function tryMove(san: string, uci: string) {
    const next = tick(),
      correct = san === q.san;
    const hint = correct ? run.hint : Math.min(run.hint + 1, 5);
    const text = hint ? hints(q)[hint - 1] : null;
    event('attempt', {
      san,
      uci,
      correct,
      expected: q.san,
      rules: q.rules,
      attempt: run.attempts + 1,
      elapsedMs: next.elapsed,
      thinkMs: next.elapsed - run.elapsed,
      firstTry: correct && !helped,
      hintBefore: run.hint,
      hintAfter: hint,
      hint: text,
      analysisOpened: run.assisted,
    });
    next.tries++;
    next.arrows = [];
    if (!correct) {
      save({ ...next, attempts: run.attempts + 1, hint, feedback: san + ' isn’t in this line.' });
      return false;
    }
    const index = run.index + 1,
      line = [...run.line, san];
    const result = {
      ...next,
      index,
      line,
      missed: helped ? [...run.missed, q.key] : run.missed,
      attempts: 0,
      hint: 0,
      elapsed: 0,
      assisted: false,
      correction:
        run.attempts > 0 ? { attempts: run.attempts, hint: run.hint, elapsed: next.elapsed } : null,
      feedback: san,
    };
    save(result);
    if (index === questions.length)
      log(book, run.id, 'complete', {
        line,
        fen: board(line).fen(),
        count: index,
        missed: result.missed,
        tries: result.tries,
        activeMs: result.time,
      });
    return true;
  }
  function advance() {
    if (!corrected) return;
    event('continue', { san: corrected.san });
    setDrawing(false);
    save({ ...run, arrows: [], correction: null });
  }
  useEffect(() => {
    if (!corrected || browsing || mode !== 'drill') return;
    function onKey(e: KeyboardEvent) {
      if (
        e.code !== 'Space' ||
        e.altKey ||
        e.metaKey ||
        e.ctrlKey ||
        e.target instanceof HTMLSelectElement
      )
        return;
      e.preventDefault();
      if (!e.repeat) advance();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
  function restore() {
    if (!savedPass) return;
    event('end', { next: savedPass.id, completed: run.index, missed: run.missed });
    log(book, savedPass.id, 'resume', {
      from: run.id,
      index: savedPass.index,
      line: savedPass.line,
    });
    save(savedPass);
    setSavedPass(null);
    localStorage.removeItem(storage + ':main');
    setSince(stamp());
    setNow(stamp());
    setDrawing(false);
    setPaused(false);
    setOptions(false);
  }
  function restart(targets: string[] | null, focusLine = '') {
    if (targets && !run.targets && q) {
      const backup = tick();
      setSavedPass(backup);
      localStorage.setItem(storage + ':main', JSON.stringify(backup));
    } else if (
      ((q && run.tries) || (!targets && savedPass)) &&
      !confirm('End this pass and start again? Your session log will be kept.')
    )
      return;
    const next = fresh(targets, focusLine);
    if (!targets) {
      setSavedPass(null);
      localStorage.removeItem(storage + ':main');
    }
    event(targets && !run.targets && q ? 'suspend' : 'end', {
      next: next.id,
      completed: run.index,
      missed: run.missed,
    });
    log(book, next.id, 'start', {
      total: plan(book, targets).length,
      targets,
      focusLine,
      previous: run.id,
      speed,
    });
    save(next);
    setSince(stamp());
    setDrawing(false);
    setPaused(false);
    setOptions(false);
  }
  const elapsed = run.time + (thinking ? Math.max(0, now - since) : 0);
  const replay = !corrected && (step?.action === 'reset' || step?.action === 'replay');
  const undo = !corrected && step?.action === 'undo';
  const hint = run.hint && q ? hints(q)[run.hint - 1] : null;
  return (
    <>
      <header>
        <div className="bar">
          <div className="logo">
            <Icon name="branch" />
            Branch
          </div>
          <nav>
            {(['drill', 'analysis', 'journal'] as const).map(m => (
              <button
                key={m}
                className={mode === m ? 'active' : ''}
                title={
                  m === 'analysis' && ready
                    ? 'Using the engine marks this decision for review.'
                    : undefined
                }
                onClick={() => {
                  if (m !== mode) changeMode(m);
                }}
              >
                <Icon name={m === 'drill' ? 'tree' : m === 'analysis' ? 'analyze' : 'note'} />
                {m === 'journal' ? 'Comments' : m === 'analysis' ? 'Analysis' : 'Drill'}
              </button>
            ))}
          </nav>
          <div className="status" title="Session logging">
            <i className={pending ? 'warn' : ''} />
            {pending ? pending + ' waiting to sync' : 'Local session'}
          </div>
        </div>
      </header>
      {pending > 0 && (
        <div className="warning">Offline · {pending} records waiting to sync. Retrying…</div>
      )}
      {mode !== 'drill' ? (
        <AnalysisView
          book={book}
          session={run.id}
          original={shown}
          originalArrows={arrows}
          context={{
            index: path.index,
            pending: ready,
            question: corrected ?? (ready ? q : null),
            attempts: run.correction?.attempts ?? run.attempts,
            hint: run.correction?.hint ?? run.hint,
            elapsedMs: run.correction?.elapsed ?? run.elapsed,
          }}
          journal={mode === 'journal'}
          changeMode={changeMode}
        />
      ) : (
        <main>
          <section className="play">
            <div className="boardtitle">
              <span className="side">
                <Piece code={book.side[0] + 'K'} />
                Playing {book.side}
              </span>
              <strong className={undo || replay ? 'gold' : ''}>
                <i />
                {browsing
                  ? 'History'
                  : corrected
                    ? 'Correct'
                    : paused
                      ? 'Paused'
                      : !q
                        ? 'Pass complete'
                        : replay
                          ? 'Replaying'
                          : undo
                            ? 'Rewinding'
                            : step
                              ? 'Next reply'
                              : 'Your move'}
              </strong>
              {!corrected && !browsing && (
                <button
                  className="icon"
                  disabled={!q}
                  aria-label={paused ? 'Resume' : 'Pause'}
                  title={paused ? 'Resume' : 'Pause'}
                  onClick={pause}
                >
                  <Icon name={paused ? 'play' : 'pause'} />
                </button>
              )}
            </div>
            <div className="surface">
              <Board
                key={run.boardEpoch}
                id="drill"
                position={game}
                flipped={book.side === 'black'}
                interactive={thinking}
                annotateMode={drawing}
                onToggleArrow={browsing || !step || corrected ? draw : undefined}
                onClearUserAnnotations={clearDrawing}
                arrows={
                  !browsing && q && run.hint >= 5
                    ? [
                        ...arrows,
                        {
                          id: 'answer',
                          from: q.uci.slice(0, 2) as Square,
                          to: q.uci.slice(2, 4) as Square,
                          color: '#219c71',
                        },
                      ]
                    : arrows
                }
                activeArrow={null}
                candidates={[]}
                evalBar={null}
                onMove={(from, to, promotion) => {
                  if (!thinking) return false;
                  const m = legalMove(game, from, to, promotion);
                  if (!m) return false;
                  return tryMove(m.san, m.lan);
                }}
              />
              {run.attempts > 0 && thinking && <div className="miss-flash" key={run.tries} />}
              {paused && (
                <div className="cover">
                  <button className="primary" onClick={pause}>
                    <Icon name="play" />
                    Resume drill
                  </button>
                </div>
              )}
            </div>
            <div className="notation">
              <Moves game={latest} ply={ply} jump={paused ? undefined : jump} />
              <button
                className="icon"
                disabled={paused || !ply}
                title="Previous move (←)"
                aria-label="Previous move"
                onClick={() => jump(ply - 1)}
              >
                <Icon name="back" />
              </button>
              <button
                className="icon"
                disabled={paused || !browsing}
                title="Next move (→)"
                aria-label="Next move"
                onClick={() => jump(ply + 1)}
              >
                <Icon name="next" />
              </button>
              <button
                className={drawing ? 'active' : 'subtle'}
                aria-pressed={drawing}
                disabled={paused || (!!step && !corrected && !browsing)}
                onClick={() => setDrawing(!drawing)}
                title="Right-drag to draw, or enable Arrows and tap two squares"
              >
                <Icon name="arrow" />
                {drawing ? 'Drawing' : 'Arrows'}
              </button>
            </div>
            {drawing && <small>Tap two squares to draw. Tap Drawing to return to moves.</small>}
          </section>
          <aside>
            <div className="eyebrow">Repertoire</div>
            <label className="picker">
              <span>{book.name}</span>
              <Icon name="down" />
              <select
                aria-label="Repertoire"
                value={book.id}
                onChange={e => {
                  save(tick());
                  event('switch', { to: e.target.value });
                  choose(e.target.value);
                }}
              >
                {books.map(b => (
                  <option value={b.id} key={b.id}>
                    {b.name} · {b.side} · {b.questions.length}
                  </option>
                ))}
              </select>
            </label>
            <div className="block progress">
              <div className="row">
                <b>{run.focus ? 'Focused pass' : run.targets ? 'Review pass' : 'Tree coverage'}</b>
                <span>
                  <b>{run.index}</b> / {questions.length}
                </span>
              </div>
              {run.focus && <small>{run.focus}</small>}
              {run.targets && !run.focus && (
                <small>{run.targets.length} to review · includes moves leading up to them</small>
              )}
              <div className="meter">
                <div style={{ width: (100 * run.index) / questions.length + '%' }} />
              </div>
              <div className="stats">
                <div>
                  <b>{run.index ? Math.round((clean / run.index) * 100) + '%' : '—'}</b>First try
                </div>
                <div>
                  <b>{missed}</b>To review
                </div>
                <div>
                  <b>{clock(elapsed)}</b>Active time
                </div>
              </div>
            </div>
            {browsing ? (
              <div className="coach">
                <b>Reviewing the line</b>
                <p>Use ← and → to step through the moves. The drill clock is stopped.</p>
                <button className="primary wide" onClick={() => jump(run.line.length)}>
                  Back to latest move
                </button>
              </div>
            ) : corrected ? (
              <div className="coach correction" aria-live="polite">
                <div className="row">
                  <b>
                    <Numbered line={corrected.line} san={corrected.san} />
                  </b>
                  <strong>{corrected.rules.length ? 'Your rule' : 'On the board'}</strong>
                </div>
                {corrected.rules.length ? (
                  corrected.rules.map(rule => (
                    <div key={rule.id}>
                      <div className="trigger">{rule.trigger}</div>
                      <p>{rule.reason}</p>
                    </div>
                  ))
                ) : (
                  <p>{moveEffects(corrected)}</p>
                )}
                <button className="primary wide" onClick={advance} title="Continue (Space)">
                  Continue <Icon name="next" />
                </button>
              </div>
            ) : q ? (
              <>
                <div className={'coach ' + (hint ? 'miss' : '')} aria-live="polite">
                  <div className="row">
                    <b>
                      {paused ? (
                        'On pause'
                      ) : replay ? (
                        'Replaying from the start'
                      ) : undo ? (
                        'Back to the fork'
                      ) : step ? (
                        'Playing the reply'
                      ) : hint ? (
                        run.feedback || 'Hint ' + run.hint
                      ) : (
                        <>
                          {game.moveNumber()}
                          {book.side === 'black' ? '…' : '.'}{' '}
                          {book.side === 'black' ? 'Black' : 'White'} to move
                        </>
                      )}
                    </b>
                    {hint && <span>{run.hint}/5</span>}
                  </div>
                  <p>
                    {paused
                      ? 'Resume when you’re ready.'
                      : hint ||
                        (replay
                          ? 'Follow the line to the next branch.'
                          : undo
                            ? 'Same line, different response.'
                            : step
                              ? 'Follow the move on the board.'
                              : run.assisted
                                ? 'Analysis used · this move will be reviewed.'
                                : run.index === 0
                                  ? 'Play your book move. We’ll handle the replies and rewind at each fork.'
                                  : 'Play the next move in your repertoire.')}
                  </p>
                  <div className="actions">
                    <button
                      disabled={!thinking || run.hint >= 5}
                      onClick={() => giveHint(run.hint + 1)}
                    >
                      <Icon name="light" />
                      {hint ? 'Next hint' : 'Hint'}
                    </button>
                    <button
                      className="subtle"
                      disabled={!thinking || run.hint >= 5}
                      onClick={() => giveHint(5)}
                    >
                      Show move
                    </button>
                  </div>
                </div>
                <div className="fork">
                  <div className="eyebrow">
                    <Icon name="tree" />
                    Opponent replies
                  </div>
                  <Route questions={questions} index={run.index} />
                </div>
              </>
            ) : (
              <div className="coach">
                <b>Pass complete</b>
                <p>
                  {clean} of {run.index} decisions on the first try.{' '}
                  {missed
                    ? 'Review your misses from the starting position.'
                    : 'Every move recalled without help.'}
                </p>
                <div className="actions">
                  {missed > 0 && (
                    <button className="primary" onClick={() => restart(run.missed)}>
                      Review {missed} · {plan(book, run.missed).length} moves
                    </button>
                  )}
                  {!savedPass && <button onClick={() => restart(null)}>New pass</button>}
                </div>
              </div>
            )}
            <div className="settings">
              <div className="row">
                <label>Playback</label>
                <div className="segment">
                  {(Object.keys(speeds) as Speed[]).map(s => (
                    <button
                      key={s}
                      className={speed === s ? 'active' : ''}
                      onClick={() => {
                        setSpeed(s);
                        localStorage.setItem('branch:speed', s);
                        event('speed', { to: s });
                      }}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
              <button className="subtle" onClick={() => setOptions(!options)}>
                <Icon name="settings" />
                Session options
              </button>
              {savedPass && (
                <button className="wide" onClick={restore}>
                  Resume full pass · {savedPass.index}/{book.questions.length}
                </button>
              )}
              {options && (
                <>
                  <div className="actions">
                    <button onClick={() => restart(null)}>New full pass</button>
                    <button disabled={!missed} onClick={() => restart(run.missed)}>
                      Review {missed} {missed === 1 ? 'miss' : 'misses'}
                    </button>
                  </div>
                  <div className="actions">
                    <select
                      className="focus"
                      aria-label="Focus branch"
                      onChange={e => setFocus(e.target.value)}
                      value={focus}
                    >
                      <option value="">Focus on a branch…</option>
                      {branches.map(b => (
                        <option value={b.line.join(' ')} key={b.key}>
                          {b.line.join(' ')}
                        </option>
                      ))}
                    </select>
                    <button
                      disabled={!focus}
                      onClick={() =>
                        restart(
                          book.questions
                            .filter(
                              p => common(focus.split(' '), p.line) === focus.split(' ').length,
                            )
                            .map(p => p.key),
                          focus,
                        )
                      }
                    >
                      Go
                    </button>
                  </div>
                  <p>Focus and review start from move one. Your full pass is kept.</p>
                </>
              )}
            </div>
          </aside>
        </main>
      )}
    </>
  );
}

function App({ books }: { books: Book[] }) {
  const [id, setId] = useState(localStorage.getItem('branch:book') || 'black-sicilian');
  const book = books.find(b => b.id === id) || books[0];
  return (
    <Drill
      key={book.id}
      book={book}
      books={books}
      choose={v => {
        localStorage.setItem('branch:book', v);
        setId(v);
      }}
    />
  );
}
const root = createRoot(document.getElementById('root')!);
// Only one writer may checkpoint a pass. Release on navigation, including bfcache.
function mount() {
  fetch('/books')
    .then(r => r.json())
    .then(books => root.render(<App books={books} />))
    .catch(() =>
      root.render(
        <p>Could not load the local repertoire server. Start npm run drill and reload.</p>,
      ),
    );
}
async function openTab() {
  if (!navigator.locks) {
    mount();
    return;
  }
  root.render(
    <article>
      <h2>Branch</h2>
      <p>Another tab is running your drill. Close it to continue here automatically.</p>
    </article>,
  );
  await navigator.locks.request('branch:writer', async () => {
    mount();
    await new Promise<void>(release =>
      window.addEventListener('pagehide', () => release(), { once: true }),
    );
  });
}
window.addEventListener('pageshow', event => {
  if (event.persisted) window.location.reload();
});
void openTab();
