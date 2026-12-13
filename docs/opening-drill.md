# Branch opening drills

From this repository run `npm run drill` and open <http://127.0.0.1:4321/>. Use Node 24+ with dependencies installed here and in the sibling chess-coach repository. The app uses local data and the browser Stockfish included with chess-app. No chess-app backend, credentials, cloud account or deployment is required. This is a single-user tool. Keep it on loopback.

- Choose a repertoire by its name above Tree coverage. Play by tapping two squares or dragging. A wrong legal move stays off the board and advances the hint. Illegal moves are ignored. Show move draws the answer, which you still play yourself.
- One pass follows each distinct book decision once. We visit children in descending order of estimated reach, following the imported order for ties. When a branch ends, both sides rewind a ply at a time to their common fork. The next opponent reply plays automatically. A transposition is drilled on its first route. An endpoint without a prepared answer is never a question.
- Session options lets you focus on an early branch or review misses. Both start at move one, including the lead-in decisions. Resume full pass restores your original progress. New full pass replaces the checkpoint, keeping all logs.
- Analysis freezes play. Explore either side, undo or redo, jump along the move list, flip or set up a position. Editing pieces resets castling rights and en passant. Paste a full FEN to specify them. Draw by right-dragging, or enable Arrows and tap two squares. Moving clears arrows. Save comment stores the current engine result. Click a comment to reopen the board. Return to drill restores play.
- First try means a correct first attempt without hints or opening Analysis on that question. Think time excludes hidden tabs, pause, animations and other modes. A clock measures active prompt time, including time spent looking at hints. A second tab waits until you close the active one. Leave one tab open and use the same browser profile and URL for checkpoints. Pending writes retry from browser storage on reconnect.

## Coach review

Run `npm run drill:review` to list recent passes. Run `npm run drill:review -- <id-prefix>` for misses, assisted answers, long decisions and notes. A pass has one UUID and may include several sittings. Split by start, resume, switch, hidden, pause or gaps in the timestamps for shorter sessions. Treat a repeated review lead-in separately from a review target. An off-book move is a recall mismatch, not necessarily a chess mistake.

Local data is ignored by Git, in `.data/opening-drill/`:

- Each pass has an append-only `<uuid>.jsonl`, one event per line. Use the event id for deduplication. Timestamps are UTC. The version links to `books/<version>.json`, the exact ordered prompts, FEN keys, paths, answers, matched rules and reach. Event indices are zero-based in the selected route. Start events record the target keys for a subset. Rebuild it by keeping the targets and every prefix of their paths.
- For each attempt inspect line, FEN, SAN and UCI, expected SAN, attempt number, correct, firstTry, hintBefore/After, hint text, rule ids, analysisOpened, elapsedMs (cumulative decision time) and thinkMs (since the previous interaction). Match by position key across passes. Separate events record hints, playback, view changes, pauses, replies, undos, completion and session changes.
- `comments.jsonl` contains the session, repertoire, original drill path, setup FEN, analysis path and final FEN, orientation, colored arrows, text, depth, White-perspective score and candidate lines. Scores are centipawns or mate distances. Review the saved position before interpreting a note.

Set `CHESS_COACH_DIR` to change the coach checkout, `CHESS_COACH_DATA` to change its data directory, `DRILL_DATA` for a separate log directory, or `DRILL_PORT` to use another port. Restart the drill server after book changes. It reads rulebooks with a repertoire reference and requires a single prepared answer at each decision. Conflicting answers must be resolved in the coach repertoire. Checkpoints are specific to a book version. Use a different port or browser profile to isolate test checkpoints.
