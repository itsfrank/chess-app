import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const srcDir = join(root, 'node_modules', 'stockfish');
const outDir = join(root, 'public', 'engine');

const FILES = [
  [join('bin', 'stockfish-19-lite-single.js'), 'stockfish-19-lite-single.js'],
  [join('bin', 'stockfish-19-lite-single.wasm'), 'stockfish-19-lite-single.wasm'],
  ['Copying.txt', 'stockfish-LICENSE.txt'],
];

if (!existsSync(srcDir)) {
  console.warn('stockfish package not installed; skipping public/engine sync.');
  process.exit(0);
}

mkdirSync(outDir, { recursive: true });
for (const [fromRel, toName] of FILES) {
  const from = join(srcDir, fromRel);
  if (!existsSync(from)) {
    throw new Error(`Missing expected stockfish asset: ${from}`);
  }
  copyFileSync(from, join(outDir, toName));
}
