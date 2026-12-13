import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
const dir = resolve(process.env.DRILL_DATA || '.data/opening-drill');
function records(file) {
  const path = join(dir, file);
  if (!existsSync(path)) return [];
  const ids = new Set();
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(s => JSON.parse(s))
    .filter(e => {
      if (ids.has(e.id)) return false;
      ids.add(e.id);
      return true;
    });
}
const notes = records('comments.jsonl');
const prefix = process.argv[2] || '';
const sessions = (existsSync(dir) ? readdirSync(dir) : [])
  .filter(f => f.endsWith('.jsonl') && f !== 'comments.jsonl' && f.startsWith(prefix))
  .map(records)
  .filter(a => a.length)
  .sort((a, b) => b.at(-1).at.localeCompare(a.at(-1).at));
if (!sessions.length) console.log('No matching sessions in ' + dir);
for (const events of sessions.slice(0, prefix ? undefined : 12)) {
  const { session, book, version } = events[0];
  const attempts = events.filter(e => e.type === 'attempt');
  const done = attempts.filter(e => e.correct);
  const clean = done.filter(e => e.firstTry);
  const seconds = done.map(e => e.elapsedMs / 1000).sort((a, b) => a - b);
  const mid = Math.floor(seconds.length / 2);
  const median = seconds.length
    ? (seconds[mid] + seconds[Math.floor((seconds.length - 1) / 2)]) / 2
    : 0;
  const comments = notes.filter(e => e.session === session);
  console.log(
    events.at(-1).at,
    session.slice(0, 8),
    book,
    done.length + '/' + (events[0].total || '?') + ' decisions',
    clean.length + ' clean',
    attempts.length - done.length + ' wrong moves',
    seconds.length ? 'median ' + median.toFixed(1) + 's' : '',
    comments.length + ' comments',
  );
  if (!prefix) continue;
  console.log('Snapshot', version, '· started', events[0].at);
  for (const e of attempts.filter(e => !e.firstTry || e.elapsedMs >= 10000)) {
    console.log(
      e.at,
      e.line.join(' ') || 'start',
      '→',
      e.san,
      e.correct ? (e.firstTry ? 'slow' : 'assisted') : 'expected ' + e.expected,
      (e.elapsedMs / 1000).toFixed(1) + 's',
      'hint ' + e.hintAfter,
      e.analysisOpened ? 'analysis' : '',
      e.rules.map(r => r.id).join(','),
    );
  }
  for (const n of comments)
    console.log(
      n.at,
      n.text,
      '\n',
      n.fen,
      JSON.stringify(n.arrows),
      n.analysis.evaluation,
      'depth',
      n.analysis.depth,
    );
}
