# Deploying `chess-app` to `chess.frk.gg`

This app is wired for the `frkgg` Caddy forward-auth gateway:

- **Single port (`:4001`)** serves the built Vite frontend (`dist/`), `/api/*`, SSE (`/api/agent/stream`), and `/healthz`.
- **Forward-auth enforced in production (`NODE_ENV=production`)**: every request except `/healthz` requires valid `X-Auth-Id`, `X-Auth-User`, and `X-Auth-Role` (`owner` | `member`) headers injected by `frkgg` Caddy, returning `401` otherwise.
- **No host ports exposed**: `docker-compose.yml` joins only the external `frkgg` Docker network so traffic must pass through Caddy + `apps/auth`.
- **Persistent state** lives in `/data` (`DATA_DIR=/data`, mounted to the `chess_data` volume).
- **Origin guard** accepts `ALLOWED_ORIGINS` (default `https://chess.frk.gg`).

---

## Option A: Image-based deploy on `frk-server` (recommended)

Keep `~/dev/chess-app` strictly for development and run production out of `/srv/stacks/chess`:

1. **Copy compose & env template to `/srv/stacks/chess/`:**

   ```bash
   mkdir -p /srv/stacks/chess
   cp docker-compose.yml /srv/stacks/chess/
   cp .env.prod.tpl /srv/stacks/chess/.env.tpl
   ```

2. **Render secrets from 1Password** (uncomment any optional API keys in `.env.tpl` first):

   ```bash
   # On frk-server with the sync-secrets wrapper:
   sudo /srv/bin/sync-secrets chess

   # Or push from your Mac via Touch ID:
   op inject -i .env.prod.tpl | ssh frk-server 'umask 077 && cat > /srv/stacks/chess/.env'
   ```

3. **Log into GHCR once (if the image is private) and start:**

   ```bash
   cd /srv/stacks/chess
   docker compose pull && docker compose up -d
   ```

   Pushes to the default branch (`main`) run `npm run check`, build the image in `.github/workflows/release.yml`, and publish `ghcr.io/itsfrank/chess-app:latest` (plus `:<branch>` and `:<sha>`). Non-default branches such as `v2-frkgg` publish `:<branch>` and `:<sha>` without moving `:latest` (change `image:` to `:v2-frkgg` if you want to deploy the branch before merging).

   The `com.centurylinklabs.watchtower.enable=true` label lets Watchtower pick up new releases automatically. If the GHCR package is private, make sure Watchtower also has registry credentials (e.g. mounting Docker's `config.json` into the Watchtower container); `docker login` on the host alone only covers manual `docker compose pull`.

4. **Sign in to the AI chat companion (one-time):**

   The container sets `PI_CODING_AGENT_DIR=/data/pi-agent` so Pi stores its credentials in the `chess_data` volume. Either:
   - **ChatGPT / Codex login (default `openai-codex` provider):** run a fresh login inside the container rather than copying `~/.pi/agent/auth.json` from your Mac (sharing one refresh token across two machines can sign each other out):

     ```bash
     docker compose exec -it chess ./node_modules/.bin/pi
     # inside pi: /login
     ```

   - **API keys:** uncomment `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `GEMINI_API_KEY` in `.env.tpl`, re-sync `.env`, restart `chess`, and pick a matching `openai/...`, `anthropic/...`, or `google/...` model in the app's Settings.

## Option B: Direct build from checkout

Build with a local image tag and disable Watchtower so Watchtower doesn't overwrite your local build with the registry image. For example, create a local `docker-compose.override.yml`:

```yaml
services:
  chess:
    image: chess-app:local
    build: .
    labels:
      - 'com.centurylinklabs.watchtower.enable=false'
```

Then run `docker compose up -d --build`.

---

## Connect `frkgg` Caddy & Dashboard

1. In `/srv/stacks/frkgg/.env` (or `frkgg/.env.prod.tpl`), point Caddy at the container:

   ```env
   CHESS_UPSTREAM=chess:4001
   ```

2. Reload Caddy:

   ```bash
   cd /srv/stacks/frkgg && docker compose up -d caddy
   ```

3. In `https://frk.gg` (signed in as owner):
   - **Subdomain Apps:** add subdomain `chess`, name `Chess`, and choose **Owner only** or **Shareable**.
   - **Users & Friends:** grant `chess` access to any invited GitHub users.

---

## Notes

- **Standalone local development:** `npm run server` sets `DEV_AUTH_BYPASS=true` automatically (ignored whenever `NODE_ENV=production`), so `npm run server` + `npm run dev` keeps working without `frkgg`.
- **Migrating existing local `.data/` (drills, repertoires, caches):** copy `.data/drills.json`, `.data/repertoires/`, `.data/settings.json`, etc. into `/data` in the `chess_data` volume if you want your local progress on `chess.frk.gg`. Skip `.data/maia3-spike/` (it contains a macOS Python venv) and fix ownership afterwards since `docker cp` writes files as `root`:

  ```bash
  docker compose exec -u root chess chown -R node:node /data
  ```

- **Shared state:** settings, drills, and repertoires currently live in one shared `/data` directory rather than per-user subdirectories; if multiple people want separate drill decks later, scope storage paths by `X-Auth-Id`.
- **Maia3 sparring:** Stockfish is baked into the Docker image (`/usr/games/stockfish`). The slim Node image does not bundle Python, so Maia3 (`maia3-uci`) is unavailable by default and Spar mode degrades gracefully unless you build a custom image with Python/Maia3 and set `MAIA3_PATH`.
