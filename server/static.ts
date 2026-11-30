import { existsSync, statSync, createReadStream } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

function sendFile(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  cacheControl: string,
) {
  const ext = extname(filePath).toLowerCase();
  const stat = statSync(filePath);
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': cacheControl,
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(500).end();
    else res.destroy();
  });
  stream.pipe(res);
}

/**
 * Serves the built Vite frontend from `staticDir`, with path-traversal protection
 * and SPA fallback to `index.html` for extensionless routes (including `/s/:id`).
 */
export function serveStatic(req: IncomingMessage, res: ServerResponse, staticDir: string): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end();
    return true;
  }
  if (pathname.startsWith('/api/')) return false;

  const root = resolve(staticDir);
  const rel = pathname.replace(/^\/+/, '');
  const candidate = resolve(root, rel || 'index.html');
  if (candidate !== root && !candidate.startsWith(root + sep)) {
    res.writeHead(403).end();
    return true;
  }

  if (existsSync(candidate) && statSync(candidate).isFile()) {
    const cacheControl = pathname.startsWith('/assets/')
      ? 'public, max-age=31536000, immutable'
      : pathname.startsWith('/fonts/') || pathname.startsWith('/engine/')
        ? 'public, max-age=86400'
        : 'no-cache';
    sendFile(req, res, candidate, cacheControl);
    return true;
  }

  // Missing asset or dotted file should 404 rather than return index.html.
  if (pathname.startsWith('/assets/') || pathname.startsWith('/engine/') || extname(pathname)) {
    return false;
  }

  const indexPath = join(root, 'index.html');
  if (!existsSync(indexPath)) return false;
  sendFile(req, res, indexPath, 'no-cache');
  return true;
}
