import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SessionState } from '../shared/session.ts';
import { createApp } from './app.ts';
import { SessionManager } from './sessions.ts';
import { UserSettingsStore } from './settings.ts';

const FRANK_SESSION = {
  'X-Auth-Id': '42',
  'X-Auth-User': 'itsfrank',
  'X-Auth-Email': 'frank@frk.gg',
  'X-Auth-Role': 'owner',
  'X-Auth-Method': 'session',
};

const FRANK_KEY = {
  'X-Auth-Id': '42',
  'X-Auth-User': 'itsfrank',
  'X-Auth-Email': 'frank@frk.gg',
  'X-Auth-Role': 'owner',
  'X-Auth-Method': 'key',
  'X-Auth-Key-Id': 'key_1',
};

const BROTHER_SESSION = {
  'X-Auth-Id': '77',
  'X-Auth-User': 'brother',
  'X-Auth-Email': 'bro@frk.gg',
  'X-Auth-Role': 'member',
  'X-Auth-Method': 'session',
};

const ORIGIN = 'https://chess.frk.gg';

describe('createApp (production forward-auth mode)', () => {
  let dir: string;
  let staticDir: string;
  let url: string;
  let close: () => void;
  let sessions: SessionManager;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'chess-app-prod-'));
    staticDir = join(dir, 'dist');
    const fs = await import('node:fs');
    fs.mkdirSync(staticDir, { recursive: true });
    writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>Chess</title>');

    sessions = new SessionManager({ usersDir: join(dir, 'users') });
    const server = createApp({
      settings: new UserSettingsStore(join(dir, 'users')),
      sessions,
      auth: { required: true },
      allowedOrigins: new Set([ORIGIN]),
      allowLoopbackOrigin: false,
      staticDir,
      strictSessionCsrf: true,
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => {
      sessions.dispose();
      server.close();
      server.closeAllConnections();
    };
  });

  afterAll(() => {
    close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('serves spar records to the owner only', async () => {
    const member = await fetch(`${url}/api/spar/games`, { headers: BROTHER_SESSION });
    expect(member.status).toBe(403);
    expect(((await member.json()) as { code: string }).code).toBe('OWNER_ONLY');

    const start = await fetch(`${url}/api/spar/games`, {
      method: 'POST',
      headers: { ...FRANK_SESSION, Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'ranked',
        playerColor: 'white',
        sessionId: 'abc',
        engine: 'maia3',
      }),
    });
    expect(start.status).toBe(200);
    const { game } = (await start.json()) as { game: { id: string } };
    const active = await fetch(`${url}/api/spar/games/active?sessionId=abc`, {
      headers: FRANK_KEY,
    });
    expect(((await active.json()) as { game: { id: string } }).game.id).toBe(game.id);
    const rating = await fetch(`${url}/api/spar/rating`, { headers: FRANK_SESSION });
    expect(((await rating.json()) as { maia3: { nextBotElo: number } }).maia3.nextBotElo).toBe(
      1500,
    );
  });

  it('documents the spar endpoints in /api/help for the owner only', async () => {
    const owner = await (await fetch(`${url}/api/help`, { headers: FRANK_KEY })).text();
    expect(owner).toContain('GET /api/spar/games');
    expect(owner).not.toContain('owner-only -->');
    const member = await (await fetch(`${url}/api/help`, { headers: BROTHER_SESSION })).text();
    expect(member).not.toContain('/api/spar');
    expect(member).not.toContain('owner-only');
    expect(member).toContain('### `PUT /api/sessions/:id/webhook`');
  });

  it('serves /healthz unauthenticated and rejects missing auth or disallowed origins', async () => {
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
    expect((await fetch(`${url}/api/me`)).status).toBe(401);
    expect((await fetch(`${url}/`)).status).toBe(401);

    // Loopback origin rejected in production
    expect(
      (
        await fetch(`${url}/api/me`, {
          headers: { ...FRANK_SESSION, Origin: 'http://localhost:5173' },
        })
      ).status,
    ).toBe(403);
  });

  it('enforces same-origin + JSON on cookie session mutations and isolates settings from API keys', async () => {
    // Missing Origin on browser PUT -> 403
    expect(
      (
        await fetch(`${url}/api/settings`, {
          method: 'PUT',
          headers: { ...FRANK_SESSION, 'Content-Type': 'application/json' },
          body: JSON.stringify({ chesscomUsername: 'frank' }),
        })
      ).status,
    ).toBe(403);

    // Wrong Content-Type on browser PUT -> 415
    expect(
      (
        await fetch(`${url}/api/settings`, {
          method: 'PUT',
          headers: { ...FRANK_SESSION, Origin: ORIGIN, 'Content-Type': 'text/plain' },
          body: JSON.stringify({ chesscomUsername: 'frank' }),
        })
      ).status,
    ).toBe(415);

    // Valid browser PUT + GET succeeds
    const put = await fetch(`${url}/api/settings`, {
      method: 'PUT',
      headers: { ...FRANK_SESSION, Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ chesscomUsername: 'itsfrank', lichessToken: 'lip_secret' }),
    });
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({
      chesscomUsername: 'itsfrank',
      lichessToken: 'lip_secret',
    });

    // API key cannot read or modify settings (403)
    expect((await fetch(`${url}/api/settings`, { headers: FRANK_KEY })).status).toBe(403);
    expect(
      (
        await fetch(`${url}/api/settings`, {
          method: 'PUT',
          headers: { ...FRANK_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({ chesscomUsername: 'pwned' }),
        })
      ).status,
    ).toBe(403);

    // Lichess token endpoint is blocked by default until opt-in sharing is enabled
    expect((await fetch(`${url}/api/lichess-token`, { headers: FRANK_KEY })).status).toBe(403);

    // Enabling shareLichessTokenWithAgents in browser settings lets API key fetch raw text/plain token
    const enableShare = await fetch(`${url}/api/settings`, {
      method: 'PUT',
      headers: { ...FRANK_SESSION, Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ shareLichessTokenWithAgents: true }),
    });
    expect(enableShare.status).toBe(200);

    const tokenRes = await fetch(`${url}/api/lichess-token`, { headers: FRANK_KEY });
    expect(tokenRes.status).toBe(200);
    expect(tokenRes.headers.get('content-type')).toContain('text/plain');
    expect(tokenRes.headers.get('cache-control')).toBe('no-store');
    expect(await tokenRes.text()).toBe('lip_secret');

    // Another account cannot read Frank's token (isolated to brother's own disabled settings -> 403)
    expect((await fetch(`${url}/api/lichess-token`, { headers: BROTHER_SESSION })).status).toBe(
      403,
    );

    // Clearing token while sharing is enabled yields 404
    await fetch(`${url}/api/settings`, {
      method: 'PUT',
      headers: { ...FRANK_SESSION, Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ lichessToken: '' }),
    });
    expect((await fetch(`${url}/api/lichess-token`, { headers: FRANK_KEY })).status).toBe(404);
  });

  it('supports browser + agent session collaboration, enforces cross-user 404, and blocks key deletion', async () => {
    // Browser creates session
    const createdRes = await fetch(`${url}/api/sessions`, {
      method: 'POST',
      headers: { ...FRANK_SESSION, Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'QGD Study' }),
    });
    expect(createdRes.status).toBe(200);
    const created = (await createdRes.json()) as SessionState;

    // Agent (API key, no Origin) updates state + lines + arrows
    const patchRes = await fetch(`${url}/api/sessions/${created.id}/state`, {
      method: 'POST',
      headers: { ...FRANK_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedVersion: created.version,
        moves: ['d4', 'd5', 'c4'],
        arrows: [{ san: 'e6', color: 'blue', label: 'QGD' }],
        lines: [
          { id: 'qgd', label: '2...e6', moves: ['e6', 'Nc3'] },
          { id: 'slav', label: '2...c6', moves: ['c6', 'Nf3'] },
        ],
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as SessionState;
    expect(patched.moves).toEqual(['d4', 'd5', 'c4']);
    expect(patched.lines).toHaveLength(2);
    expect(patched.annotations.agent.arrows).toHaveLength(1);

    // Another account gets 404
    expect(
      (await fetch(`${url}/api/sessions/${created.id}`, { headers: BROTHER_SESSION })).status,
    ).toBe(404);

    // API key cannot delete session (403)
    expect(
      (
        await fetch(`${url}/api/sessions/${created.id}?expectedVersion=${patched.version}`, {
          method: 'DELETE',
          headers: FRANK_KEY,
        })
      ).status,
    ).toBe(403);

    // Browser can delete with valid Origin and expectedVersion
    const del = await fetch(
      `${url}/api/sessions/${created.id}?expectedVersion=${patched.version}`,
      {
        method: 'DELETE',
        headers: { ...FRANK_SESSION, Origin: ORIGIN },
      },
    );
    expect(del.status).toBe(200);
    expect(
      (await fetch(`${url}/api/sessions/${created.id}`, { headers: FRANK_SESSION })).status,
    ).toBe(404);
  });

  it('serves /api/help markdown documenting all supported routes and SPA fallback for /s/:id', async () => {
    const help = await fetch(`${url}/api/help`, { headers: FRANK_KEY });
    expect(help.status).toBe(200);
    const text = await help.text();
    for (const route of [
      '/api/help',
      '/api/me',
      '/api/lichess-token',
      '/api/sessions',
      '/api/sessions/:id/state',
      '/api/sessions/:id/move',
      '/api/sessions/:id/navigate',
      '/api/sessions/:id/events',
      '/api/sessions/:id/message',
      '/api/sessions/:id/quiz',
      '/api/sessions/:id/webhook',
      '/api/opponent/status',
      '/api/opponent/move',
    ]) {
      expect(text).toContain(route);
    }

    const spa = await fetch(`${url}/s/abc12345`, { headers: FRANK_SESSION });
    expect(spa.status).toBe(200);
    expect(await spa.text()).toContain('<title>Chess</title>');
  });

  it('streams SSE with no-transform/no-buffering headers and frees long-poll wait slots on disconnect', async () => {
    const s = sessions.create('42');
    const sseController = new AbortController();
    const sseRes = await fetch(`${url}/api/sessions/${s.id}/stream`, {
      headers: FRANK_SESSION,
      signal: sseController.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
    expect(sseRes.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(sseRes.headers.get('x-accel-buffering')).toBe('no');
    sseController.abort();

    // Open and abort 5 sequential waits (cap is 4) to prove res.on('close') frees slots immediately
    for (let i = 0; i < 5; i++) {
      const ac = new AbortController();
      const pending = fetch(`${url}/api/sessions/${s.id}/events?since=${s.cursor}&wait=15000`, {
        headers: FRANK_KEY,
        signal: ac.signal,
      }).catch(() => null);
      await new Promise(r => setTimeout(r, 25));
      ac.abort();
      await pending;
    }
    const finalWait = await fetch(`${url}/api/sessions/${s.id}/events?since=${s.cursor}&wait=0`, {
      headers: FRANK_KEY,
    });
    expect(finalWait.status).toBe(200);
  });

  it('supports webhook registration/disconnect and UI message posting over HTTP', async () => {
    const s = sessions.create('42');

    // Agent registers webhook via API key
    const regRes = await fetch(`${url}/api/sessions/${s.id}/webhook`, {
      method: 'PUT',
      headers: { ...FRANK_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: 'https://hooks.example.com/wh/abcdef1234567890',
        secret: 's3cr3t',
        label: 'T3 Code',
      }),
    });
    expect(regRes.status).toBe(200);
    const regState = (await regRes.json()) as SessionState;
    expect(regState.webhook).toMatchObject({
      configured: true,
      label: 'T3 Code',
      urlPreview: 'https://hooks.example.com/wh/…7890',
      hasSecret: true,
    });

    // Browser disconnects webhook
    const delHookRes = await fetch(`${url}/api/sessions/${s.id}/webhook`, {
      method: 'DELETE',
      headers: { ...FRANK_SESSION, Origin: ORIGIN },
    });
    expect(delHookRes.status).toBe(200);
    const delHookState = (await delHookRes.json()) as SessionState;
    expect(delHookState.webhook).toBeNull();

    // Browser sends a queued message (no webhook registered)
    const msgRes = await fetch(`${url}/api/sessions/${s.id}/message`, {
      method: 'POST',
      headers: { ...FRANK_SESSION, Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedVersion: delHookState.version,
        text: 'Walk me through the main plan here.',
      }),
    });
    expect(msgRes.status).toBe(200);
    const msgState = (await msgRes.json()) as SessionState;
    expect(msgState.messages).toHaveLength(1);
    expect(msgState.messages[0]).toMatchObject({
      text: 'Walk me through the main plan here.',
      delivery: { status: 'queued' },
    });

    // Opponent status route responds cleanly
    const oppStatus = await fetch(`${url}/api/opponent/status`, { headers: FRANK_SESSION });
    expect(oppStatus.status).toBe(200);
    expect(await oppStatus.json()).toMatchObject({
      maiaAvailable: expect.any(Boolean),
      elos: expect.arrayContaining([1000, 1600, 2000]),
    });

    // Quiz HTTP round-trip: agent publishes quiz, user solves via POST /quiz
    const quizSetRes = await fetch(`${url}/api/sessions/${s.id}/state`, {
      method: 'POST',
      headers: { ...FRANK_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedVersion: msgState.version,
        quiz: { prompt: 'Open the center.', solution: ['e4'] },
      }),
    });
    expect(quizSetRes.status).toBe(200);
    const quizState = (await quizSetRes.json()) as SessionState;
    expect(quizState.quiz?.status).toBe('active');

    const solveRes = await fetch(`${url}/api/sessions/${s.id}/quiz`, {
      method: 'POST',
      headers: { ...FRANK_SESSION, Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expectedVersion: quizState.version,
        action: 'attempt',
        from: 'e2',
        to: 'e4',
      }),
    });
    expect(solveRes.status).toBe(200);
    const solvedState = (await solveRes.json()) as SessionState;
    expect(solvedState.quiz?.status).toBe('solved');
  });
});
