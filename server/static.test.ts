import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, get as httpGet } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { serveStatic } from './static.ts';

let dir: string;
let url: string;
let close: () => void;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'chess-static-'));
  mkdirSync(join(dir, 'assets'), { recursive: true });
  mkdirSync(join(dir, 'engine'), { recursive: true });
  mkdirSync(join(dir, 'fonts'), { recursive: true });
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Chess</title>');
  writeFileSync(join(dir, 'assets', 'app-abc.js'), 'console.log(1);');
  writeFileSync(join(dir, 'engine', 'stockfish-19-lite-single.wasm'), 'wasm');
  writeFileSync(join(dir, 'fonts', 'test.ttf'), 'font');

  const server = createServer((req, res) => {
    if (!serveStatic(req, res, dir)) res.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

afterAll(() => {
  close();
  rmSync(dir, { recursive: true, force: true });
});

it('serves static assets with appropriate cache headers and SPA fallback for /s/:id', async () => {
  const index = await fetch(`${url}/`);
  expect(index.status).toBe(200);
  expect(index.headers.get('cache-control')).toBe('no-cache');

  const sessionRoute = await fetch(`${url}/s/k7m2p9x4`);
  expect(sessionRoute.status).toBe(200);
  expect(await sessionRoute.text()).toContain('<title>Chess</title>');

  const asset = await fetch(`${url}/assets/app-abc.js`);
  expect(asset.status).toBe(200);
  expect(asset.headers.get('cache-control')).toContain('immutable');

  const wasm = await fetch(`${url}/engine/stockfish-19-lite-single.wasm`);
  expect(wasm.status).toBe(200);
  expect(wasm.headers.get('content-type')).toBe('application/wasm');
  expect(wasm.headers.get('cache-control')).toBe('public, max-age=86400');

  expect((await fetch(`${url}/assets/missing.js`)).status).toBe(404);
  expect((await fetch(`${url}/api/sessions`)).status).toBe(404);

  const parsedUrl = new URL(url);
  const traversalStatus = await new Promise<number>((resolve, reject) => {
    httpGet(
      { hostname: parsedUrl.hostname, port: Number(parsedUrl.port), path: '/..%2fsecret' },
      res => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    ).on('error', reject);
  });
  expect(traversalStatus).toBe(403);
});
