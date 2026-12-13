import { useEffect, useMemo, useState } from 'react';
import { Chess, DEFAULT_POSITION, type Square } from 'chess.js';
import { Chessboard } from 'react-chessboard';
import type { Analysis, Annotation, Evaluation } from '../../shared/protocol';
import { Board } from '../components/Board';
import { browserStockfish } from '../engine';
import { board, legalMove, type Book, type Question } from './plan';
import { log, type Entry } from './journal';
import { Icon, Moves, Piece, useHistoryKeys } from './ui';

function score(v: Evaluation) {
  if (v.type === 'mate')
    return v.value === 0 ? 'Mate' : (v.value < 0 ? '-M' : 'M') + Math.abs(v.value);
  return (v.value > 0 ? '+' : '') + (v.value / 100).toFixed(2);
}
function positionMap(game: Chess) {
  const pieces: Record<string, { pieceType: string }> = {};
  for (const row of game.board())
    for (const p of row) if (p) pieces[p.square] = { pieceType: p.color + p.type.toUpperCase() };
  return pieces;
}
function placement(pieces: ReturnType<typeof positionMap>) {
  return [...'87654321']
    .map(rank =>
      [...'abcdefgh']
        .map(file => {
          const code = pieces[file + rank]?.pieceType;
          return !code ? '1' : code[0] === 'w' ? code[1] : code[1].toLowerCase();
        })
        .join('')
        .replace(/1+/g, s => String(s.length)),
    )
    .join('/');
}
export function validPosition(input: string) {
  const game = new Chess(input.trim());
  for (const color of ['w', 'b'] as const) {
    const men = game
      .board()
      .flat()
      .filter(p => p?.color === color);
    const king = men.find(p => p?.type === 'k');
    if (!king || men.length > 16 || men.filter(p => p?.type === 'p').length > 8)
      throw Error('Check your pieces.');
    if (
      game.turn() === color &&
      game.isAttacked(game.findPiece({ type: 'k', color: color === 'w' ? 'b' : 'w' })[0], color)
    )
      throw Error('The side that just moved cannot be in check.');
    const rank = color === 'w' ? '1' : '8';
    const rights = game.getCastlingRights(color);
    for (const wing of ['k', 'q'] as const)
      if (rights[wing]) {
        const rook = game.get(((wing === 'k' ? 'h' : 'a') + rank) as Square);
        if (king.square !== 'e' + rank || rook?.type !== 'r' || rook.color !== color)
          throw Error('Check castling rights.');
      }
  }
  return game.fen();
}

function Editor({
  game,
  flipped,
  apply,
  close,
}: {
  game: Chess;
  flipped: boolean;
  apply: (fen: string) => void;
  close: () => void;
}) {
  const [pieces, setPieces] = useState(() => positionMap(game));
  const [tool, setTool] = useState('');
  const [turn, setTurn] = useState(game.turn());
  const [fen, setFen] = useState(game.fen());
  const [error, setError] = useState('');
  function typeFen(value: string) {
    setFen(value);
    try {
      const next = new Chess(value.trim());
      setPieces(positionMap(next));
      setTurn(next.turn());
      setError('');
    } catch {
      setError('Incomplete FEN. The board shows the last valid position.');
    }
  }
  function edit(p: typeof pieces, t = turn) {
    setPieces(p);
    setTurn(t);
    setFen(placement(p) + ' ' + t + ' - - 0 1');
    setError('');
  }
  return (
    <main>
      <section className="play">
        <div className="boardtitle">
          <b>Set up a position</b>
        </div>
        <Chessboard
          options={{
            id: 'editor',
            position: pieces,
            boardOrientation: flipped ? 'black' : 'white',
            allowDrawingArrows: false,
            showAnimations: false,
            allowDragging: false,
            darkSquareStyle: { backgroundColor: '#b5a688' },
            lightSquareStyle: { backgroundColor: '#e6ddc9' },
            onSquareClick: ({ square }) => {
              const next = { ...pieces };
              if (!tool || next[square]?.pieceType === tool) delete next[square];
              else next[square] = { pieceType: tool };
              edit(next);
            },
          }}
        />
      </section>
      <aside>
        <h2>Position setup</h2>
        <p>Select a piece, then tap squares to place or remove it.</p>
        {['w', 'b'].map(c => (
          <div key={c} className="palette">
            {[...'KQRBNP'].map(p => (
              <button
                key={p}
                title={c + p}
                className={tool === c + p ? 'active' : ''}
                onClick={() => setTool(c + p)}
              >
                <Piece code={c + p} />
              </button>
            ))}
          </div>
        ))}
        <div className="actions">
          <button className={!tool ? 'active' : ''} onClick={() => setTool('')}>
            Erase
          </button>
          <button onClick={() => edit({})}>Clear board</button>
          <button
            onClick={() => {
              edit(positionMap(new Chess()), 'w');
              setFen(DEFAULT_POSITION);
            }}
          >
            Start
          </button>
        </div>
        <div className="row block">
          To move{' '}
          <div className="segment">
            {(['w', 'b'] as const).map(c => (
              <button
                key={c}
                className={turn === c ? 'active' : ''}
                onClick={() => edit(pieces, c)}
              >
                {c === 'w' ? 'White' : 'Black'}
              </button>
            ))}
          </div>
        </div>
        <label>
          FEN
          <textarea value={fen} onChange={e => typeFen(e.target.value)} />
        </label>
        <p>Editing pieces clears castling and en passant rights. Set them in the FEN if needed.</p>
        {error && <p className="gold">{error}</p>}
        <div className="actions">
          <button
            className="primary"
            onClick={() => {
              try {
                apply(validPosition(fen));
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            Load position
          </button>
          <button onClick={close}>Cancel</button>
        </div>
      </aside>
    </main>
  );
}
type Study = { line: string[]; start: string; arrows: Annotation[]; flipped: boolean };
export function AnalysisView({
  book,
  session,
  original,
  originalArrows,
  context,
  journal,
  changeMode,
}: {
  book: Book;
  session: string;
  original: string[];
  originalArrows: Annotation[];
  context: {
    index: number;
    pending: boolean;
    attempts: number;
    hint: number;
    elapsedMs: number;
    question: Question | null;
  };
  journal: boolean;
  changeMode: (m: 'drill' | 'analysis' | 'journal') => void;
}) {
  const initial = {
    line: original,
    start: DEFAULT_POSITION,
    arrows: originalArrows,
    flipped: book.side === 'black',
  };
  const storage = 'branch:study:' + session;
  const [snapshot] = useState<{ state: Study; future: string[]; source?: Entry } | null>(() =>
    JSON.parse(sessionStorage.getItem(storage) || 'null'),
  );
  const [state, setState] = useState<Study>(snapshot?.state ?? initial);
  const [source, setSource] = useState<Entry | undefined>(snapshot?.source);

  const [future, setFuture] = useState<string[]>(snapshot?.future ?? []);
  useEffect(() => {
    sessionStorage.setItem(storage, JSON.stringify({ state, future, source }));
  }, [state, future, source, storage]);
  const [editing, setEditing] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [color, setColor] = useState('#168554');
  const [text, setText] = useState(() => localStorage.getItem('branch:draft:' + session) || '');
  const [saved, setSaved] = useState(false);
  const [notes, setNotes] = useState<Entry[]>([]);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Analysis>();
  const { line, start, arrows, flipped } = state;
  const game = useMemo(() => board(line, start), [line, start]);
  const fen = game.fen();
  const analysis = result?.fen === fen ? result : undefined;
  useEffect(() => {
    const abort = new AbortController();
    if (journal)
      fetch('/comments', { cache: 'no-store', signal: abort.signal })
        .then(r => {
          if (!r.ok) throw Error();
          return r;
        })
        .then(r => r.json())
        .then(entries => {
          if (!abort.signal.aborted)
            setNotes(previous => [
              ...previous.filter(n => !entries.some((e: Entry) => e.id === n.id)),
              ...entries,
            ]);
        })
        .catch(() => {
          if (!abort.signal.aborted) setError('Could not load comments.');
        });
    else if (!editing) {
      browserStockfish
        .analyze(
          fen,
          {
            targetDepth: 18,
            movetimeMs: 3500,
            multiPv: 2,
            onUpdate: a => {
              if (!abort.signal.aborted) setResult({ ...a, fen });
            },
          },
          abort.signal,
        )
        .catch(() => {
          if (!abort.signal.aborted) setError('Stockfish unavailable. Reload to try again.');
        });
    }
    return () => abort.abort();
  }, [journal, editing, fen]);
  function update(s: Study, redo: string[] = []) {
    setState(s);
    setFuture(redo);
    setSaved(false);
    setError('');
    setDrawing(false);
  }
  function jump(i: number) {
    update({ ...state, line: line.slice(0, i), arrows: [] }, line.slice(i).concat(future));
  }
  function redo() {
    if (future.length)
      update({ ...state, line: [...line, future[0]], arrows: [] }, future.slice(1));
  }
  useHistoryKeys(!journal && !editing, dir => {
    if (dir > 0) redo();
    else if (line.length) jump(line.length - 1);
  });
  function draft(s: string) {
    setText(s);
    localStorage.setItem('branch:draft:' + session, s);
    setSaved(false);
  }
  function toggle(from: Square, to: Square) {
    const id = from + to;
    const next = arrows.some(a => a.id === id)
      ? arrows.filter(a => a.id !== id)
      : [...arrows, { id, from, to, color }];
    setState({ ...state, arrows: next });
    setSaved(false);
  }
  function save() {
    if (!analysis || !text.trim()) return;
    const entry = log(book, session, 'comment', {
      ...state,
      text: text.trim(),
      analysis,
      fen,
      drillLine: original,
      drill: context,
      bookName: book.name,
      parentComment: source?.id,
      engine: 'Stockfish 19 lite',
    });
    setNotes([entry, ...notes]);
    draft('');
    setSaved(true);
  }
  if (journal)
    return (
      <article>
        <div className="row">
          <h2>Comments</h2>
          <button onClick={() => changeMode('drill')}>Return to drill</button>
        </div>
        {error && <p>{error}</p>}
        {!notes.length && <p>No comments yet. Open Analysis to save a position for review.</p>}
        {notes.map(n => (
          <button
            className="entry"
            key={n.id}
            onClick={() => {
              update({ line: n.line, start: n.start, arrows: n.arrows, flipped: n.flipped });
              setSource(n);
              setEditing(false);
              changeMode('analysis');
            }}
          >
            <span>
              <small>
                {new Date(n.at).toLocaleString()} · {n.bookName ?? n.book} · White{' '}
                {score(n.analysis.evaluation)} at depth {n.analysis.depth}
              </small>
              <b>{n.text}</b>
              <small>
                {n.start === DEFAULT_POSITION
                  ? n.line.map((m, i) => (i % 2 ? m : i / 2 + 1 + '. ' + m)).join(' ') ||
                    'Starting position'
                  : n.fen}
              </small>
            </span>
            <Icon name="next" />
          </button>
        ))}
      </article>
    );
  if (editing)
    return (
      <Editor
        game={game}
        flipped={flipped}
        close={() => setEditing(false)}
        apply={start => {
          update({ ...state, line: [], start, arrows: [] });
          setEditing(false);
        }}
      />
    );
  return (
    <main>
      <section className="play">
        <div className="boardtitle">
          <span className="side">
            <Piece code={game.turn() + 'K'} />
            {game.turn() === 'w' ? 'White' : 'Black'} to move
          </span>
          <button
            title="Flip board"
            className="icon"
            onClick={() => setState({ ...state, flipped: !flipped })}
          >
            <Icon name="flip" />
          </button>
          <button
            className="icon"
            title="Undo"
            disabled={!line.length}
            onClick={() => jump(line.length - 1)}
          >
            <Icon name="back" />
          </button>
          <button className="icon" title="Redo" disabled={!future.length} onClick={redo}>
            <Icon name="next" />
          </button>
        </div>
        <Board
          id="study"
          position={game}
          flipped={flipped}
          interactive
          arrows={arrows}
          activeArrow={null}
          candidates={[]}
          evalBar={null}
          annotateMode={drawing}
          onToggleArrow={toggle}
          onClearUserAnnotations={() => {
            if (arrows.length) {
              setState({ ...state, arrows: [] });
              setSaved(false);
            }
          }}
          onMove={(from, to, promotion) => {
            const m = legalMove(game, from, to, promotion);
            if (!m) return false;
            update({ ...state, line: [...line, m.san], arrows: [] });
            return true;
          }}
        />
        <Moves game={game} jump={jump} />
      </section>
      <aside>
        <div className="row">
          <h2>Analysis</h2>
          <button onClick={() => changeMode('drill')}>Return to drill</button>
        </div>
        <div className="actions">
          <button onClick={() => setEditing(true)}>Set up position</button>
          <button
            onClick={() => {
              setSource(undefined);
              update(initial);
            }}
          >
            Back to drill line
          </button>
        </div>
        {context.pending && <p>Analysis marks this drill decision for review.</p>}
        {source && (
          <div className="coach">
            <small>
              Saved comment · {score(source.analysis.evaluation)} at depth {source.analysis.depth}
            </small>
            <div className="quote">{source.text}</div>
          </div>
        )}
        <div className="block">
          <div className="row">
            <b>Stockfish 19</b>
            <small>White’s view · {analysis ? 'Depth ' + analysis.depth : 'Thinking…'}</small>
          </div>
          {error && <p className="gold">{error}</p>}
          {analysis && !analysis.moves.length && <p>{game.isCheckmate() ? 'Checkmate' : 'Draw'}</p>}
          {analysis?.moves.map(m => (
            <div className="pv" key={m.move}>
              <strong>{score(m.evaluation)}</strong> {m.continuation.slice(0, 6).join(' ')}
            </div>
          ))}
        </div>
        <div className="row">
          <button className={drawing ? 'active' : ''} onClick={() => setDrawing(!drawing)}>
            <Icon name="arrow" />
            {drawing ? 'Drawing' : 'Arrows'}
          </button>
          {['#168554', '#d64d3b', '#306fd4'].map((c, i) => (
            <button
              key={c}
              title={['Green', 'Red', 'Blue'][i]}
              className={'swatch ' + (color === c ? 'picked' : '')}
              style={{ background: c }}
              onClick={() => setColor(c)}
            />
          ))}
          <button
            className="subtle"
            disabled={!arrows.length}
            onClick={() => setState({ ...state, arrows: [] })}
          >
            Clear
          </button>
        </div>
        <p>
          {drawing
            ? 'Tap the start and end squares. Turn off Drawing to move.'
            : 'Right-drag to draw, or use Arrows for touch.'}
        </p>
        <label>
          Comment
          <textarea
            maxLength={8000}
            rows={4}
            placeholder="What would you like to review?"
            value={text}
            onChange={e => draft(e.target.value)}
          />
        </label>
        <button className="primary wide" disabled={!text.trim() || !analysis} onClick={save}>
          <Icon name={saved ? 'check' : 'note'} />
          {saved ? 'Comment saved' : 'Save comment'}
        </button>
        <p>Saves this position, arrows and current evaluation to Comments.</p>
      </aside>
    </main>
  );
}
