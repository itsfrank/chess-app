// A loopback-only companion. Never expose the Vite dev filesystem or coach data directory.
import { createServer } from 'node:http';
import { readFileSync, mkdirSync, appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, join, extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';

const port = Number(process.env.DRILL_PORT || 4321);
const dir = resolve(process.env.DRILL_DATA || '.data/opening-drill');
const coach = await import(
  pathToFileURL(resolve(process.env.CHESS_COACH_DIR || '../chess-coach', 'src/index.ts')).href
);
mkdirSync(join(dir, 'books'), { recursive: true });
const books = coach.listRulesetFiles().flatMap(({ id }) => {
  const rules = coach.loadRuleset(id);
  if (!rules.repertoire) return [];
  const { graph, side, stored, reach } = coach.openRepertoire(rules.repertoire);
  const questions = [];
  const seen = new Set();
  function visit(key, line) {
    if (seen.has(key)) return;
    seen.add(key);
    const n = graph.nodes[key];
    const moves = [...n.moves].sort((a, b) => (reach[b.to] ?? 0) - (reach[a.to] ?? 0));
    if (!moves.length) return;
    if (n.fen.split(' ')[1] === side[0]) {
      // An answer has to lead into its own subtree, never jump across alternatives.
      if (moves.length !== 1)
        throw new Error(
          'Resolve conflicting book answers in ' + stored.name + ': ' + line.join(' '),
        );
      const answer = moves[0];
      const matches = coach
        .matchRulesForPosition(rules, line)
        .filter(m => m.recommendedMove === answer.san)
        .map(({ rule, reason }) => ({
          id: rule.id,
          trigger: rule.trigger,
          reason: reason || rule.summary || rule.action,
        }));
      questions.push({
        key,
        line,
        san: answer.san,
        uci: answer.uci,
        rules: matches,
        reach: reach[key] ?? null,
      });
    }
    for (const m of moves) visit(m.to, [...line, m.san]);
  }
  visit(graph.root, []);
  if (!questions.length) return [];
  const name = id
    .replace(/^(white|black)-/, '')
    .replace(/(^|-)(.)/g, (_, sep, c) => (sep ? ' ' : '') + c.toUpperCase());
  const version = createHash('sha256').update(JSON.stringify(questions)).digest('hex').slice(0, 16);
  const book = { id, version, name, source: stored.name, side, questions };
  writeFileSync(join(dir, 'books', version + '.json'), JSON.stringify(book));
  console.log(stored.name, questions.length, 'decisions');
  return [book];
});
if (!books.length) throw new Error('No rulebooks with repertoires found.');
const outDir = resolve('.data/drill-web-' + port);
await build({
  configFile: false,
  logLevel: 'warn',
  publicDir: false,
  build: { outDir, emptyOutDir: true, rollupOptions: { input: 'drill.html' } },
});
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain',
};
const comments = join(dir, 'comments.jsonl');
const ids = new Set();
const server = createServer(async (req, res) => {
  const reply = (status, value) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(value));
  };
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  const host = req.headers.host;
  if (
    !['127.0.0.1:' + port, 'localhost:' + port].includes(host) ||
    (req.headers.origin && req.headers.origin !== 'http://' + host)
  )
    return reply(403, 'Local only');
  try {
    const url = req.url.split('?')[0];
    if (req.method === 'POST' && url === '/events') {
      if (req.headers['content-type'] !== 'application/json') return reply(415, 'JSON required');
      let data = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        data += chunk;
        if (data.length > 500000) return reply(413, 'Too large');
      }
      const e = JSON.parse(data);
      if (
        !/^[a-f0-9-]{36}$/.test(e.session) ||
        !/^[a-f0-9-]{36}$/.test(e.id) ||
        typeof e.type !== 'string'
      )
        return reply(400, 'Invalid record');
      if (!ids.has(e.id)) {
        appendFileSync(
          e.type === 'comment' ? comments : join(dir, e.session + '.jsonl'),
          JSON.stringify({ ...e, received: new Date().toISOString() }) + '\n',
        );
        ids.add(e.id);
      }
      return reply(200, true);
    }
    if (req.method !== 'GET') return reply(405, 'GET only');
    if (url === '/books') return reply(200, books);
    if (url === '/comments')
      return reply(
        200,
        existsSync(comments)
          ? readFileSync(comments, 'utf8')
              .split('\n')
              .filter(Boolean)
              .map(s => JSON.parse(s))
              .reverse()
          : [],
      );
    const file =
      url === '/'
        ? join(outDir, 'drill.html')
        : /^\/(engine|fonts|assets)\/[\w.-]+$/.test(url)
          ? join(url.startsWith('/assets/') ? outDir : 'public', url)
          : null;
    if (!file || !types[extname(file)] || !existsSync(file)) return reply(404, 'Not found');
    res.setHeader('Content-Type', types[extname(file)]);
    res.end(readFileSync(file));
  } catch (error) {
    console.error(error.message);
    reply(500, 'Could not process request');
  }
});
server.listen(port, '127.0.0.1', () =>
  console.log('Opening drills at http://127.0.0.1:' + port + ' · Logs in ' + dir),
);
