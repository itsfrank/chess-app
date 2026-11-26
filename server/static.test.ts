import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, get as httpGet } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serveStatic } from './static.ts';

describe('serveStatic', () => {
  let root: string;
  let dist: string;
  let port: number;
  let url: string;
  let close: () => void;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'chess-static-'));
    dist = join(root, 'dist');
    mkdirSync(join(dist, 'assets'), { recursive: true });
    mkdirSync(join(dist, 'fonts'), { recursive: true });
    writeFileSync(join(root, 'secret.txt'), 'nope');
    writeFileSync(join(dist, 'index.html'), '<!doctype html><div id="root"></div>');
    writeFileSync(join(dist, 'assets', 'app-abc.js'), 'console.log(1);');
    writeFileSync(join(dist, 'fonts', 'sans.ttf'), 'fake-ttf');

    const server = createServer((req, res) => {
      if (!serveStatic(req, res, dist)) res.writeHead(404).end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
    url = `http://127.0.0.1:${port}`;
    close = () => server.close();
  });

  afterAll(() => {
    close();
    rmSync(root, { recursive: true, force: true });
  });

  it('serves index.html, hashed assets, fonts, and SPA fallback with proper headers', async () => {
    const home = await fetch(`${url}/`);
    expect(home.status).toBe(200);
    expect(home.headers.get('content-type')).toContain('text/html');
    expect(home.headers.get('cache-control')).toBe('no-cache');
    expect(await home.text()).toContain('id="root"');

    const asset = await fetch(`${url}/assets/app-abc.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toContain('text/javascript');
    expect(asset.headers.get('cache-control')).toContain('immutable');

    const font = await fetch(`${url}/fonts/sans.ttf`);
    expect(font.status).toBe(200);
    expect(font.headers.get('content-type')).toBe('font/ttf');

    const spa = await fetch(`${url}/rules/white`);
    expect(spa.status).toBe(200);
    expect(await spa.text()).toContain('id="root"');
  });

  it('returns 404 for missing assets/files and blocks directory traversal', async () => {
    expect((await fetch(`${url}/assets/missing.js`)).status).toBe(404);
    expect((await fetch(`${url}/favicon.ico`)).status).toBe(404);
    expect((await fetch(`${url}/api/usage`)).status).toBe(404);

    const traversalStatus = await new Promise<number>((resolve, reject) => {
      httpGet({ hostname: '127.0.0.1', port, path: '/%2e%2e%2fsecret.txt' }, res => {
        res.resume();
        resolve(res.statusCode ?? 0);
      }).on('error', reject);
    });
    expect(traversalStatus).toBe(403);
    expect((await fetch(`${url}/%2e%2e/secret.txt`)).status).toBe(404);
  });
});
