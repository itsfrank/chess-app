# Deploying `chess-app` to `chess.frk.gg`

`chess-app` v1 is a lean, single-screen interactive chess board built to pair with external coding agents (Claude Code, Codex, Antigravity, Pi, T3 Code) behind the `frkgg` Caddy forward-auth gateway:

- **Single port (`:4001`)** serves the built Vite frontend (`dist/` + versioned Stockfish 19 WASM assets), `/api/sessions/*`, `/api/settings`, `/api/me`, `/api/help`, and unauthenticated `/healthz`.
- **Single auth path (`frkgg` forward-auth):** in production (`NODE_ENV=production`), every request except `/healthz` requires valid `X-Auth-Id`, `X-Auth-User`, `X-Auth-Role` (`owner` | `member`), `X-Auth-Method` (`session` | `key`), and `X-Auth-Key-Id` (for `key`) injected by `frkgg` Caddy.
- **Per-user isolation:** sessions and settings live under `/data/users/<auth-id>/`. Cross-account session lookups return `404`. `GET`/`PUT /api/settings` (which holds each user's synced read-only Lichess token) and `DELETE /api/sessions/:id` require a browser session (`X-Auth-Method: session`).
- **Zero server engines & zero outbound server requests:** Stockfish 19 (`lite-single` WASM) runs locally in the browser; Lichess Opening Explorer and Chess.com recent games are fetched directly from the browser.
- **No host ports exposed:** `docker-compose.yml` joins only the external `frkgg` Docker network.

---

## Local Development → Production Parity

Run both backend and Vite frontend in one command (zero external binaries or tokens required):

```bash
npm install
npm run dev
```

- Browser traffic on `http://127.0.0.1:5173` authenticates as the local dev user (`id: "dev"`, `authMethod: "session"`).
- Local coding agents/CLI can authenticate with `-H "Authorization: Bearer dev"` (maps to `id: "dev"`, `authMethod: "key"`, `keyId: "dev"` — ignored automatically whenever `NODE_ENV=production`). Use `Authorization: Bearer dev-friend` to test multi-user `404` isolation locally.
- Click the **?** button in the top-right corner of the UI to copy a ready-to-paste **Getting Started** prompt (pre-filled with `http://127.0.0.1:5173` in dev and `https://chess.frk.gg` in prod).

---

## Deploying to `frk-server` (`/srv/stacks/chess`)

1. **Ensure `frkgg` gateway prerequisites are live:**
   - `apps.json` has `"apiKeys": true` for `chess`.
   - `Caddyfile` strips inbound `X-Auth-*`, forwards `X-Auth-Id/User/Email/Role/Method/Key-Id`, strips `Authorization` upstream, sets `flush_interval -1` (non-compressed SSE), and routes `CHESS_UPSTREAM=chess:4001`.

2. **Copy compose & env template to `/srv/stacks/chess/`:**

   ```bash
   mkdir -p /srv/stacks/chess
   cp docker-compose.yml /srv/stacks/chess/
   cp .env.prod.tpl /srv/stacks/chess/.env.prod.tpl
   sudo /srv/bin/sync-secrets chess
   ```

3. **Pull and start:**

   ```bash
   cd /srv/stacks/chess
   docker compose pull && docker compose up -d
   ```

   `docker-compose.yml` runs `:latest`, which only the `release` branch publishes.

## Releasing

Develop on `main`. Pushes to `main` run checks and publish a `:<sha>` image, but don't deploy. To release, fast-forward `release`:

```bash
git push origin main:release        # or: git push origin <sha>:release
```

`.github/workflows/release.yml` then publishes `:latest` and `:<sha>`, and its `deploy` job calls the HMAC-signed webhook `https://hooks.frk.gg/deploy/chess`. frk-server pulls and restarts `chess` within seconds. A systemd timer on frk-server re-runs the same pull about every 15 minutes as a backstop. The receiver, units and runbook live in the frkgg repo under `deploy/hooks/`.

- The hook secret `FRK_DEPLOY_HOOK_SECRET` is stored in the GitHub Environment `production`, which only the `release` branch can use. Forks skip the deploy job, and fork pull requests never run this workflow.
- A manual **Run workflow** on `release` redeploys; on `main` it only builds.
- Roll back by reverting on `main` and releasing again. `release` only accepts fast-forwards.
