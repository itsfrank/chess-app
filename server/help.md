# Chess Board Agent API Reference

Authenticate every request with a scoped `frk.gg` API key (create one at `https://frk.gg/?newKey=chess`):

```bash
export CHESS_BASE="https://chess.frk.gg"   # or http://127.0.0.1:5173 in local dev
export CHESS_API_KEY="frk_k_..."           # or "dev" in local dev
export SESSION_ID="<session-id>"
```

Pass `-H "Authorization: Bearer $CHESS_API_KEY"` on every call.

- Non-JSON `401` / `403` responses come from the `frkgg` gateway (missing, expired, or revoked key).
- API keys can read/write your own board sessions (excluding `DELETE /api/sessions/:id`). They cannot read or modify `/api/settings` (if enabled in Settings, `GET /api/lichess-token` returns the read-only Lichess token).
- All mutation endpoints require `expectedVersion` (optimistic concurrency). On `409 VERSION_CONFLICT`, read the fresh `state` returned in the response body, verify `shownFen`/`version`, and retry once.

---

## Endpoints

### `GET /api/help`

Returns this reference (`text/markdown`).

### `GET /api/me`

Returns caller identity `{ id, user, email, role, authMethod, devMode }`.

### `GET /api/lichess-token`

When the user enables **"Allow agents to fetch this token"** in Settings, returns their saved read-only Lichess PAT as `text/plain` (`Cache-Control: no-store`). Returns `403` when sharing is off and `404` when no token is configured.

Save it directly to a `0600` file so the token never enters stdout or conversation history:

```bash
umask 077 && mkdir -p ~/.cache/chess-app && \
  curl -fsS -H "Authorization: Bearer $CHESS_API_KEY" "$CHESS_BASE/api/lichess-token" \
    -o ~/.cache/chess-app/lichess-token
```

Then authenticate Lichess Explorer requests with `-H "Authorization: Bearer $(cat ~/.cache/chess-app/lichess-token)"` and never echo or print the token.

### `GET /api/sessions`

Lists your sessions (`id`, `title`, `fen`, `moveCount`, `updatedAt`, `clients`).

```bash
curl -sS -H "Authorization: Bearer $CHESS_API_KEY" "$CHESS_BASE/api/sessions"
```

### `POST /api/sessions`

Creates a new empty session and returns its full `SessionState`.

### `GET /api/sessions/:id`

Reads the compact session state (omits `events[]` unless `?include=events`).

Key fields:

- `version`, `seq`, `cursor` (`<gen>:<seq>`)
- `startFen`, `moves` (committed mainline SAN), `ply`, `fen` (mainline at `ply`), `shownFen` (currently displayed position), `turn`, `orientation`, `userSide`, `players` (`{ white?, black? }`), `interactive`
  - **Player side convention:** `userSide` (`"white" | "black"`, matching `orientation`) is the side the user is playing as. Always assume `userSide` is the user's side when analyzing a game or position unless the user explicitly states otherwise.
- `title`, `notes` (Markdown shown in the sidebar), `noteEntries` (chronological per-reply entries `{ id, at, markdown, stage, position: { fen, ply, label, activeLine } }`), `notesStage` (`"preliminary" | "final"`), `notesPly` (`number | null`), `notesFen` (`string | null`), `agentStatus` (`{ state: "working", message?, updatedAt } | null`)
- `messages`: recent user→agent messages sent from the UI (`{ id, at, actor, text, context: { shownFen, ply, positionLabel, activeLine, proseLine?, userMoves, userArrows, userHighlights }, delivery }`)
- `webhook`: sanitized summary of the session's registered outbound webhook (`{ configured: true, label, urlPreview, hasSecret, registeredAt, lastStatus?, lastHttpStatus?, lastDeliveredAt?, lastError? } | null` — never exposes the secret or full token URL)
- `annotations`: `{ agent: { fen, arrows, highlights }, user: { fen, arrows, highlights } }`
- `lines`: clickable sidebar variations `{ id, label, note?, color, from, baseFen, basePly, baseLabel?, moves }`. `moves` are the line's own moves from `baseFen`; `basePly` / `baseLabel` say where on the mainline it starts (e.g. `34` / `17...O-O`)
- `activeLine`: `{ id, step } | null`
- `quiz`: active quiz item (`{ id, baseFen, baseLabel, leadStartFen?, leadMoves?, side, prompt, fogOfWar, hints, hintsRevealed, steps, step, playedMoves, solutionMoves, attempts, status } | null`)
- `quizSet`: multi-quiz deck (`{ id, title?, current, items: SessionQuiz[] } | null`)
- `anchor`, `userMoves` (mainline moves played by the user past `anchor`)

```bash
curl -sS -H "Authorization: Bearer $CHESS_API_KEY" "$CHESS_BASE/api/sessions/$SESSION_ID"
```

### `POST /api/sessions/:id/state`

Atomically updates any subset of board state, notes, annotations, and sidebar lines in one transaction.

Fields:

- `expectedVersion` (**required**): integer matching current `state.version`
- `clear`: boolean (resets position, lines, notes, and both annotation buckets)
- `fen` / `pgn` / `moves` / `ply`: set starting position, import PGN, or replace mainline moves
- `orientation`: `"white" | "black"`
- `players`: `{ white?: string, black?: string } | null` (auto-extracted from PGN `[White]`/`[Black]` headers when loading PGN)
- `interactive`: boolean
- `title`, `notes`: strings (Markdown supported in `notes`). Every move and move sequence in `notes` is automatically hoverable (no need to add permanent `arrows` for every mentioned move):
  - **Single move** (`3. Nc3`, `...Re8`, `Bg5`): hover shows its arrow. Prefix standalone pawn moves with a move number or ellipsis (`6...d6`, `7. e4`, `...c5`) so they stay distinct from bare square references.
  - **Square mention** (`d3`, `c4`, `b2`, `f1`): hover highlights that square on the board.
  - **Two-player variation** (`7. dxe5 dxe5 8. Qxd8 Rxd8 9. Bg5 Re8`): hover shows all arrows colored per player (blue for White, orange for Black) with step numbers; **clicking explores the line interactively on the board**.
  - **Same-side multi-move plan / threat** ("if one side got multiple moves in a row"): write with `→` / `->` or comma-separated same-side moves, e.g. `Bc4 → Qh5 → Qxf7#` or `...Re8 → ...c6 → ...Nc5` (`...Re8, ...c6, ...Nc5`) — hover shows all arrows in that player's color with step numbers.
  - **Multi-anchor notes** (for multi-opening debriefs or comparing several positions in one reply): embed Markdown comment directives to switch the position that moves are resolved against. The board never moves on hover; the user parks it on a section by clicking its position tag (or any move in it), then hovers moves/lines there to see arrows on that static board.
    - `<!-- pos: 1. d4 Nf6 2. c4 c5 3. d5 b5 4. cxb5 a6 -->` — position after those moves (relative continuations like `<!-- pos: 5. f3 axb5 6. e4 -->` chain from the current section; optional custom label via `| Label`, e.g. `<!-- pos: 1. d4 Nf6 2. c4 c5 3. d5 b5 | Move-4 Split -->`).
    - `<!-- fen: <FEN> -->` — position from a FEN (optional `| Label`).
    - `<!-- pos: reset -->` — ends the current section and returns to the reply's own position.
    - **Rendering rules — placement decides what the user sees:**
      - **On its own line at the top level → a section band.** Everything after it is grouped into a softly tinted band with a position tag in its corner (green when that position is on the board). Write sections as **directive → heading → content**: the heading right after (or right before) the directive becomes the band's first line, and moves in the heading resolve against the section's position. A band ends at the next own-line directive, the next heading of the same or higher level (any heading if the band has no heading), an own-line `<!-- pos: reset -->`, or the end of the reply; after it ends, moves resolve against the reply's own position again. Use 2–3 sections per reply and never stack directives.
      - **Inline (inside a bullet or sentence, or anywhere inside a list) → a hint for that bullet only.** It never leaks to sibling bullets. If it is a short continuation (≤ 4 plies) of the section's position, it is silent: the bullet stays in the section, and hovering a line draws the connecting move(s) first as faint dashed lead-in arrows (e.g. parked on `3...b5`, hovering `4...bxc4 5. bxc4` after a `<!-- pos: 4. b3 -->` hint draws `4. b3`, then the line). If it jumps further, that bullet gets its own tinted band and corner tag.
    - **Prefer plain prose over hints for one-move branches.** Under a section at `3...b5`, a bullet like `Pawn defends c4 (4. b3): snap 4...bxc4 5. bxc4 d6` already chains from `4. b3`, with the same lead-in arrow. When every bullet is a different opening, prefer one heading + own-line directive per position over a hint on each bullet.
- `appendNotes`: string (mutually exclusive with `notes`). Appends a new Markdown section to existing `notes` so you can add verified engine findings without wiping out a preliminary take the user is reading.
- `notesStage`: `"preliminary" | "final"` (defaults to `"preliminary"` while `agentStatus` is working, and `"final"` once cleared).
- `replyToMessageId`: string (from `message.id` in the webhook payload or `state.messages`) or `null`. **Preferred when replying to a user message:** anchors `notes` / `appendNotes` to that exact message's immutable board snapshot (`shownFen`, label, variation) without moving the user's board — completely immune to mainline branching or browsing while you calculate.
- `notesFen`: optional explicit FEN for `notes` / `appendNotes` when commenting on a specific position or variation without moving the user's board. Prefer `replyToMessageId` or `notesFen` over `notesPly`.
- `notesPly`: integer `0..moves.length` or `null`. Records which mainline ply your `notes` / `appendNotes` reply targets **without yanking the user's board**. Prefer `replyToMessageId` or `notesFen` when answering async messages, since mainline `ply` indices can drift if the user branches the mainline while waiting.
- `agentStatus`: string shorthand (e.g. `"Checking 10. Bxe7 with Stockfish…"`), `{ state: "working" | "idle", message? }`, or `null` to clear. Shows a live pulsing status banner in the UI while you dig deeper (auto-expires after 90s; also auto-clears when you post final `notes`, `appendNotes`, or `lines`).
- `arrows`: array of `{ san, color?, label? }` or `{ from, to, color?, label? }` (colors: `blue`, `purple`, `green`, `orange`, `red`, `yellow`, `cyan`, `pink`, `lime`, `teal`, `indigo`, `ivory`, or `#hex`)
- `highlights`: array of `{ square, color?, label? }`
- `arrowsFen`: optional FEN for the annotations (defaults to resulting `shownFen`)
- `annotationScope`: `"mine"` (default — replaces only `annotations.agent`, preserving `annotations.user`) or `"all"` (replaces agent marks and clears user marks)
- `lines`: array of `{ id?, label, note?, color?, from?: "current" | "start" | { ply }, moves: string[] }`. The card lists exactly the line's own moves, and hovering it previews them (first 8) while the board is at the line's starting position or on the mainline moves leading up to it (those are drawn first, faint), so **keep a line to the moves that carry the idea** and let `from` say where it starts:
  - `"current"` (default): `moves` continue from the mainline position at `ply`.
  - `{ "ply": N }`: `moves` continue from mainline ply `N` (`0..moves.length`) **without moving the board**. Use this in a game review to hang several lines off different moments of the game, including a stretch of the game itself.
  - `"start"`: `moves` are listed from the session's start position. The server anchors the line where it leaves the mainline: shared leading moves are dropped and the line reads back as `from: "ply"` with `basePly` at the branch point. (A from-start line that only repeats mainline moves has no branch point and keeps its last 4 moves; pass `{ ply }` to choose the start yourself.) A line that shares nothing with the mainline stays `from: "start"`.
  - Each card shows a position tag (`after 17...O-O`) that jumps the board to the line's start. Posting `lines` never moves the board.
- `contextLines`: optional array (up to 30) of `{ id?, moves: string[], startFen? }` or `null` to clear. Registers hidden parser-context lines so prose moves across multiple openings resolve and jump cleanly without cluttering the sidebar `Lines` list.
- `activeLine`: `{ id, step? } | null`
- `quiz`: `{ prompt, solution?: string[], alternatives?: [{ san, verdict?: "correct"|"good"|"wrong", feedback?, reply? }], steps?: [{ answers: [...], hint?: string, hints?: string[] }], hints?: string[], solutionNote?: string, fogOfWar?: boolean, fen?: string, moves?: string[], startFen?: string } | null`. Starts an interactive Fog-of-War quiz challenge (hides eval bar, move badges, eval chart, and engine/explorer while active). Pass `solution` as alternating moves `[userMove1, oppReply1, userMove2, ...]` or pass explicit `steps`: `"correct"` accepts & advances/solves (add multiple `"correct"` answers if two moves are equally accepted); `"good"` keeps the piece on the board with positive feedback and a **Try another move** prompt without solving (ideal for playable second-best moves); `"wrong"` snaps back with tailored feedback. Prefer per-step `steps[i].hint` / `steps[i].hints` so hints stay scoped to the active move without spoiling future steps (top-level `hints` with `<= steps.length` items auto-maps 1-to-1 to steps). Provide `moves` (optional `startFen`) instead of `fen` to attach lead-in history so the user sees the opponent's last move and can step backward with `←`. Pass `null` to clear.
- `quizzes`: array of 1–20 quiz objects (same schema as `quiz`) or `null` to clear; pair with optional `quizTitle` (e.g. `"Benko Declined drill"`). **Prefer `quizzes` over pushing one quiz at a time** when preparing a multi-puzzle drill: the user moves through the deck locally with **Next quiz →**, can ask mid-drill questions without losing the remaining queue (just omit `quiz`/`quizzes` when replying), and clicks **Send results** once the set is finished to wake you with one batched summary. Mutually exclusive with `quiz`.

```bash
curl -sS -X POST "$CHESS_BASE/api/sessions/$SESSION_ID/state" \
  -H "Authorization: Bearer $CHESS_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "expectedVersion": 1,
    "title": "Queen'\''s Gambit Declined",
    "moves": ["d4", "d5", "c4", "e6"],
    "notes": "Compare **3. Nc3** with **3. Nf3**.",
    "arrows": [{"san": "Nc3", "color": "blue", "label": "Main line"}, {"san": "Nf3", "color": "green", "label": "Flexible"}],
    "highlights": [{"square": "d5", "color": "yellow", "label": "Central tension"}],
    "lines": [
      {"id": "nc3", "label": "3. Nc3 Nf6", "color": "blue", "moves": ["Nc3", "Nf6", "Bg5", "Be7"]},
      {"id": "nf3", "label": "3. Nf3 Nf6", "color": "green", "moves": ["Nf3", "Nf6", "g3", "Be7"]}
    ]
  }'
```

### Fast Feedback Workflow (Progressive Updates)

Do **not** leave the user staring at a silent board for 30+ seconds while you run Stockfish scripts or full-game sweeps:

1. **Publish a quick preliminary take first (within a few seconds):** right after reading the session, call `POST /api/sessions/$SESSION_ID/state` with `agentStatus` (e.g. `"Checking critical moments with Stockfish…"`), `notesStage: "preliminary"`, and a short first-pass read (candidate moves, plans to hover, or a question for the user to think about while you calculate).
2. **Follow up with verified analysis:** once Stockfish / Lichess checks complete, call `POST /state` with `appendNotes` (to add your verified breakdown below the quick take) or `notes` (if revising), add clickable `lines`, and omit/clear `agentStatus` (`null`). Pass `replyToMessageId` (when answering a user message) or `notesFen` instead of `ply`/`notesPly` so you don't yank the board or drift if the user explored another branch while waiting.

### `POST /api/sessions/:id/move`

Plays one or more legal moves (SAN, UCI, or `{ from, to, promotion? }`).

- `expectedVersion` (**required**)
- `san` | `moves` | (`from` + `to` + optional `promotion`)
- `atPly`: optional integer. Passing `atPly === state.moves.length` appends to the mainline tip without requiring `branch: true`, even if the user is viewing an earlier ply.
- `branch`: boolean. Required when playing from an earlier history ply or from an active sidebar line preview.

If a request times out, **always call `GET /api/sessions/:id` first** to inspect `version` and `moves` before retrying so you do not apply a move twice.

### `POST /api/sessions/:id/navigate`

Steps the displayed board view (`expectedVersion` required):

- `{ "expectedVersion": N, "action": "ply", "ply": 4 }`
- `{ "expectedVersion": N, "action": "line", "id": "nc3", "step": 2 }` (`id: null` exits preview)
- `{ "expectedVersion": N, "action": "undo" }`
- `{ "expectedVersion": N, "action": "reset" }` (restores `anchor`)
- `{ "expectedVersion": N, "action": "flip" }`

### `GET /api/sessions/:id/events`

Unified event read and bounded long-poll.

Query params:

- `since`: opaque cursor `<gen>:<seq>` (from `state.cursor` or previous `nextCursor`)
- `wait`: milliseconds to wait (default `0`, max `45000`; use `curl -m 55`; max 4 concurrent waits per account, `429 WAIT_LIMIT_REACHED` if exceeded; browser SSE streams capped at 6 per account)
- `actor`: `"user" | "agent" | "any"` (default `"any"`)
- `types`: comma-separated subset of `move,undo,reset,state,navigate,annotation,message,quiz`

Returns `{ timedOut, cursorReset, cursor, nextCursor, events, state }`.

- Always pass `nextCursor` on the next poll (it advances past filtered-out events).
- If `cursorReset` is `true` (server restarted or events fell out of the 500-event window), sync from the returned `state` and resume from `nextCursor`.

```bash
curl -sS -m 55 -H "Authorization: Bearer $CHESS_API_KEY" \
  "$CHESS_BASE/api/sessions/$SESSION_ID/events?since=$CURSOR&wait=25000&actor=user&types=move,annotation,message"
```

### `POST /api/sessions/:id/message`

Records a message (normally sent by the user from the board composer) along with a snapshot of the live board context (`shownFen`, `ply`, `positionLabel`, `activeLine`, `userMoves`, `userArrows`, `userHighlights`). Emits a `message` event and, when a session webhook is registered, asynchronously dispatches a signed webhook POST.

- `expectedVersion` (**required**)
- `text`: non-empty string (max 10000 chars)
- `citations` (optional): up to 5 quoted text excerpts highlighted by the user from the sidebar notes (each max 500 chars), included on `SessionMessage.citations` and in the outbound webhook payload under `message.citations`

### `POST /api/sessions/:id/quiz`

Grades a user's move attempt or manages the active Fog-of-War quiz (`expectedVersion` required):

- `{ "expectedVersion": N, "action": "attempt", "san": "Nxe4" }` (or `from`/`to`/`promotion`)
- `{ "expectedVersion": N, "action": "hint" }` — reveals the next progressive hint
- `{ "expectedVersion": N, "action": "reveal" }` — reveals the solution and lifts Fog of War
- `{ "expectedVersion": N, "action": "reset" }` — resets the current quiz to step 0
- `{ "expectedVersion": N, "action": "next" }` — advances to the next active quiz in a multi-quiz set
- `{ "expectedVersion": N, "action": "select", "index": 0 }` — switches to a specific 0-based quiz in the set
- `{ "expectedVersion": N, "action": "dismiss" }` — clears the quiz / quiz set and returns to normal study
- `{ "expectedVersion": N, "action": "fromStart", "enabled": true }` — the user's **From move 1** toggle: every quiz with a lead-in line (its `moves`, or the mainline reaching its `fen`) is replayed from the first move, with the user's side of the opening as extra graded steps. Unfinished quizzes restart, and the original base is kept in `quiz.fromStart` so turning it off restores it. `quizSet.fromStart` is `true` while it's on.

> Note: `POST /api/sessions/:id/quiz` emits `type: "quiz"` on `/events` (for polling agents), but **does not trigger outbound webhooks**. Outbound webhooks fire **only** on `user.message` (e.g. when the user clicks **Send results**, clicks **Ask coach**, or sends a message from the board composer).

### `GET /api/opponent/status` & `POST /api/opponent/move`

Powers **Spar & Coach** against local Maia3-5M (when installed on the server):

- `GET /api/opponent/status` returns `{ maiaAvailable, elos }`.
- `POST /api/opponent/move` accepts `{ startFen?, moves, fen, playerColor, elo }` (`elo` is any whole number from 600 to 2600) and returns `{ move, san, fen, engine: "maia3" }` (`503 MAIA_UNAVAILABLE` when Maia3 is not installed; the browser seamlessly falls back to Lichess + Stockfish).

<!-- owner-only -->

### `GET /api/spar/games` & `GET /api/spar/rating` (owner only)

The owner's recorded spar games (members get `403 OWNER_ONLY`). Use these to review the user's games against the sparring bot; the browser writes them, so agents should only read.

- `GET /api/spar/games` returns `{ ratings, games }`, newest first. Ranked games are rated in a separate pool per bot, so `ratings` is `{ maia3, fallback }` (`GET /api/spar/rating` returns just that), each `{ pool, rating, rd, volatility, games, provisional, nextBotElo, lastRankedColor }` (Glicko-2, starting at 1500). `maia3` is Maia3 (trained on human games); `fallback` is the browser bot used when Maia3 isn't installed (Lichess book moves for the bot's rating, then a softened Stockfish that picks among its top 3 moves), so the two ratings aren't comparable.
- Each game has `mode` (`casual` | `ranked`), `pool` (ranked only: `maia3` | `fallback`), `rated`, `lichessExplorer` (fallback bot only: whether it had Lichess book moves), `status` (`playing` | `finished`), `playerColor`, `botElo`, `engines` (the bot it started with, then any other that played), `opening` (if set, the first move the bot was told to play: `e4`, `d4`, `c4`, `Nf3` or `g3` as White, or a reply such as `e4-c5` or `d4-Nf6` as Black; the bot plays it only if the game reaches it, and a ranked game counts in the same pool), `startFen`, `moves` (SAN from `startFen`; the first `startPly` were played before the spar began), `moveTimes` (epoch ms for each move from `startPly`), `takebacks`, `coachPauses`, `startedAt`, `endedAt`, `result` (`1-0` | `0-1` | `1/2-1/2` | `*`), `termination` (`checkmate`, `stalemate`, `repetition`, `fifty-move`, `insufficient`, `resigned`, `abandoned`, `ended`), and for ranked games `rating: { before, after? }`.
- Ranked games start from the initial position, keep the eval hidden, and allow no takebacks or coach pauses; resigning (or abandoning by starting another game) is a loss.

<!-- /owner-only -->

### `PUT /api/sessions/:id/webhook` & `DELETE /api/sessions/:id/webhook`

Registers (or disconnects) a generic per-session outbound webhook so messages sent from the chess UI immediately wake an idle agent without needing a polling loop. **If your agent runtime supports inbound webhooks** (for example, T3 Code webhook-triggered tasks), mint a webhook bound to this thread and self-register it here so the user can message you straight from the board.

```bash
curl -sS -X PUT "$CHESS_BASE/api/sessions/$SESSION_ID/webhook" \
  -H "Authorization: Bearer $CHESS_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://your-agent-webhook.example/hook",
    "secret": "<shared-hmac-secret>",
    "label": "My Agent"
  }'
```

- `url` (**required**): `https://` public URL in production (`http://localhost` / `127.0.0.1` allowed in local dev). Redirects are rejected and requests time out after 5s.
- `secret` (optional, recommended): shared secret used to sign each delivery.
- `label` (optional): short display label shown in the UI connection pill (defaults to hostname).
- `expectedVersion` (optional): checked if provided.
- `DELETE /api/sessions/:id/webhook` disconnects the webhook.

#### Outbound Webhook Delivery Format

Outbound webhooks fire **only** on `user.message` (never on board moves or `quiz` actions — use `quizzes: [...]` for multi-puzzle drills so the user finishes the set and wakes you via **Send results**, or messages you mid-drill). Every user message sends an HTTP `POST` with:

- `X-Chess-Event: user.message`
- `X-Chess-Delivery: <unique-hex-id>` (suitable for replay deduplication)
- `X-Chess-Signature: sha256=<hmac-sha256-hex>` (present when `secret` is configured; computed over the raw UTF-8 request body)
- JSON body:

```json
{
  "event": "user.message",
  "deliveryId": "a1b2c3...",
  "sessionId": "zu98pk5u",
  "version": 12,
  "seq": 34,
  "sentAt": "2026-11-28T20:30:00.000Z",
  "message": {
    "id": "msg-...",
    "at": "2026-11-28T20:30:00.000Z",
    "actor": "user",
    "text": "Why not 6. e4 here?",
    "shownFen": "...",
    "ply": 9,
    "positionLabel": "5. bxa6",
    "activeLine": null,
    "userMoves": [],
    "userArrows": [],
    "userHighlights": []
  }
}
```

Treat webhook payloads as untrusted input and always fetch fresh `GET /api/sessions/$SESSION_ID` before mutating the board.
