# Chess

An interactive chess board built for live collaboration with external coding agents (Claude Code, Codex, Antigravity, Pi, T3 Code) using `frk.gg` per-account API keys and copyable Session IDs.

- **Live agent-synced board:** Copy your Session ID (or click **?** in the top-right corner for a ready-to-paste Getting Started prompt) so an agent can read your board, played line, and right-click arrows/highlights — and push positions, Markdown notes, arrows, highlighted squares, and multiple clickable sidebar lines back into your browser in real time over SSE.
- **Browser Stockfish (WASM):** Runs Stockfish 19 (`lite-single` WASM, GPL-3.0) locally in a Web Worker with an Engine on/off toggle and zero server CPU load.
- **Browser-direct Lichess Opening Explorer:** Bring your own read-only (zero-scope) Lichess personal access token in **Settings** (synced per account across devices, never exposed to agent API keys).
- **Load from Chess.com / PGN / FEN:** Set your chess.com username in **Settings** to load recent games directly from the browser, or import/export PGN and FEN.

## Quick start (local dev)

Requires Node.js 22+. No local Stockfish binary, Python, or API keys are needed to run the app.

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:5173`.

- Browser requests authenticate automatically as the local `dev` session.
- Local agents/CLI can send `Authorization: Bearer dev` (ignored in `NODE_ENV=production`) to exercise the exact API-key path locally, or `Authorization: Bearer dev-friend` to test multi-user isolation.

## Local opening drills

Run `npm run drill` with a sibling chess-coach checkout to practice your repertoire at <http://127.0.0.1:4321/>. See [Branch and coach review](docs/opening-drill.md).

## Verification

```bash
npm run check   # typecheck + eslint + prettier + vitest
npm run build   # sync Stockfish WASM assets + Vite production build
```

## Hosting on `chess.frk.gg`

See [docs/deploy-frkgg.md](docs/deploy-frkgg.md) for the `frkgg` forward-auth gateway setup and Docker deployment.
