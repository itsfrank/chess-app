import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Chess } from 'chess.js';
import type { OpponentMoveResponse, PlayerColor } from '../shared/protocol.ts';
import { SPAR_ELO_LIMITS } from '../shared/spar.ts';
import { STANDARD_START_FEN } from '../shared/session.ts';
import { MAIA_DIR } from './config.ts';
import { HttpError } from './http.ts';

const START_TIMEOUT_MS = 30_000;
const MOVE_TIMEOUT_MS = 15_000;
const MAX_PENDING = 8;

type ResolvedMaiaPaths = {
  executable: string;
  hfHome?: string;
};

/**
 * Discovers a locally installed `maia3-uci` binary and HuggingFace cache without spawning a child
 * process. Supports `MAIA3_PATH`, `<DATA_DIR>/maia3-spike`, and `~/.local/share/chess-app/maia3-spike`.
 */
export function resolveMaiaPaths(): ResolvedMaiaPaths | null {
  if (process.env.MAIA3_PATH) {
    if (!existsSync(process.env.MAIA3_PATH)) return null;
    const hfHome =
      process.env.HF_HOME || join(dirname(dirname(dirname(process.env.MAIA3_PATH))), 'huggingface');
    return {
      executable: process.env.MAIA3_PATH,
      ...(existsSync(hfHome) ? { hfHome } : {}),
    };
  }

  const candidateDirs = [MAIA_DIR, join(homedir(), '.local/share/chess-app/maia3-spike')];
  for (const dir of candidateDirs) {
    const bin = join(dir, 'venv/bin/maia3-uci');
    if (existsSync(bin)) {
      const cache = join(dir, 'huggingface');
      return {
        executable: bin,
        ...(existsSync(cache) ? { hfHome: cache } : {}),
      };
    }
  }
  return null;
}

export type ValidatedOpponentPosition = {
  board: Chess;
  startFen: string;
  uciMoves: string[];
  elo: number;
};

/** Validates an opponent move request: legal replay, valid Elo, live game, and engine's turn. */
export function parseOpponentRequest(input: unknown): ValidatedOpponentPosition {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'Opponent request must be a JSON object');
  }
  const body = input as Record<string, unknown>;
  const elo = body.elo;
  if (
    typeof elo !== 'number' ||
    !Number.isInteger(elo) ||
    elo < SPAR_ELO_LIMITS.min ||
    elo > SPAR_ELO_LIMITS.max
  ) {
    throw new HttpError(400, 'Choose a supported opponent rating');
  }
  const playerColor = body.playerColor;
  if (playerColor !== 'white' && playerColor !== 'black') {
    throw new HttpError(400, 'playerColor must be "white" or "black"');
  }
  if (!Array.isArray(body.moves) || body.moves.some(m => typeof m !== 'string')) {
    throw new HttpError(400, 'moves must be an array of SAN/UCI strings');
  }
  if (typeof body.fen !== 'string' || !body.fen.trim()) {
    throw new HttpError(400, 'fen must be a non-empty string');
  }

  let startFen = STANDARD_START_FEN;
  if (body.startFen !== undefined) {
    if (typeof body.startFen !== 'string') throw new HttpError(400, 'startFen must be a string');
    try {
      startFen = new Chess(body.startFen).fen();
    } catch {
      throw new HttpError(400, 'Invalid startFen');
    }
  }

  let expectedFen: string;
  try {
    expectedFen = new Chess(body.fen).fen();
  } catch {
    throw new HttpError(400, 'Invalid fen');
  }

  const board = new Chess(startFen);
  const uciMoves: string[] = [];
  for (const rawMove of body.moves as string[]) {
    try {
      const played = board.move(rawMove);
      uciMoves.push(`${played.from}${played.to}${played.promotion ?? ''}`);
    } catch {
      throw new HttpError(400, `Illegal move in opponent history: ${rawMove}`);
    }
  }

  if (board.fen() !== expectedFen) {
    throw new HttpError(400, 'Replayed moves do not match provided fen');
  }
  if (board.isGameOver()) {
    throw new HttpError(400, 'The game has ended');
  }
  const humanTurn = (playerColor as PlayerColor) === 'white' ? 'w' : 'b';
  if (board.turn() === humanTurn) {
    throw new HttpError(400, 'It is your turn');
  }

  return { board, startFen, uciMoves, elo };
}

type Waiting = {
  accept: (line: string) => boolean;
  resolve: (line: string) => void;
  reject: (error: Error) => void;
};

/**
 * Persistent single-threaded Maia3-5M UCI subprocess started on first use and restarted after
 * any failure. Supports both standard startpos and arbitrary custom starting FENs.
 */
export class MaiaOpponent {
  private child?: ChildProcessWithoutNullStreams;
  private waiting?: Waiting;
  private tail: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private ready = false;
  private lastError = '';

  isAvailable(): boolean {
    return resolveMaiaPaths() !== null;
  }

  async move(input: unknown, signal?: AbortSignal): Promise<OpponentMoveResponse> {
    const position = parseOpponentRequest(input);
    if (!this.isAvailable()) {
      throw new HttpError(503, 'Maia3 is not installed on this server.', 'MAIA_UNAVAILABLE');
    }
    if (this.pending >= MAX_PENDING) {
      throw new HttpError(503, 'Maia3 is busy. Please retry shortly.');
    }

    this.pending++;
    const checkCancelled = () => {
      if (signal?.aborted) throw new Error('Opponent request cancelled');
    };

    const run = this.tail.then(async () => {
      checkCancelled();
      await this.start();
      checkCancelled();
      this.send(`setoption name Elo value ${position.elo}`);
      this.send('setoption name Temperature value 1');
      this.send('setoption name TopP value 1');
      const posPrefix =
        position.startFen === STANDARD_START_FEN
          ? 'position startpos'
          : `position fen ${position.startFen}`;
      const movesSuffix = position.uciMoves.length ? ` moves ${position.uciMoves.join(' ')}` : '';
      this.send(`${posPrefix}${movesSuffix}`);
      const reply = await this.wait(
        'go nodes 1',
        line => line.startsWith('bestmove '),
        MOVE_TIMEOUT_MS,
      );
      checkCancelled();
      const uci = reply.split(/\s+/)[1];
      if (!uci || uci === '0000' || uci === '(none)') {
        throw new Error('Maia3 did not return a legal move.');
      }
      const played = position.board.move(uci);
      return {
        move: uci,
        san: played.san,
        fen: position.board.fen(),
        engine: 'maia3' as const,
      };
    });

    this.tail = run.catch(() => {});
    try {
      return await run;
    } finally {
      this.pending--;
    }
  }

  close() {
    this.ready = false;
    const child = this.child;
    this.child = undefined;
    child?.kill();
  }

  private send(line: string) {
    this.child!.stdin.write(`${line}\n`);
  }

  private wait(command: string, accept: (line: string) => boolean, milliseconds: number) {
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = undefined;
        this.close();
        reject(new Error('Maia3 timed out. Please retry.'));
      }, milliseconds);
      this.waiting = {
        accept,
        resolve: line => {
          clearTimeout(timer);
          resolve(line);
        },
        reject: error => {
          clearTimeout(timer);
          reject(error);
        },
      };
      this.send(command);
    });
  }

  private async start() {
    if (this.ready) return;
    const resolved = resolveMaiaPaths();
    if (!resolved) {
      throw new HttpError(503, 'Maia3 is not installed on this server.', 'MAIA_UNAVAILABLE');
    }
    const env: NodeJS.ProcessEnv = { ...process.env, OMP_NUM_THREADS: '1', MKL_NUM_THREADS: '1' };
    if (!env.HF_HOME && resolved.hfHome) env.HF_HOME = resolved.hfHome;
    const args = [
      '--model',
      'maia3-5m',
      '--device',
      'cpu',
      '--no-use-amp',
      '--use-uci-history',
      '--local-files-only',
      '--multipv',
      '1',
    ];
    const child = spawn(resolved.executable, args, { env });
    this.child = child;
    this.lastError = '';

    const output = createInterface({ input: child.stdout });
    const errors = createInterface({ input: child.stderr });
    errors.on('line', line => {
      this.lastError = line.slice(0, 500);
    });
    output.on('line', line => {
      const waiting = this.waiting;
      if (!waiting?.accept(line)) return;
      this.waiting = undefined;
      waiting.resolve(line);
    });
    const failed = (message: string) => {
      if (this.child !== child) return;
      this.close();
      const waiting = this.waiting;
      this.waiting = undefined;
      waiting?.reject(new Error(message));
    };
    child.stdin.on('error', () => failed('Cannot communicate with Maia3. Please retry.'));
    child.on('error', () =>
      failed('Maia3 is unavailable. Check MAIA3_PATH and the cached 5M model.'),
    );
    child.on('exit', () => {
      output.close();
      errors.close();
      failed(`Maia3 exited. ${this.lastError || 'Check the cached 5M model and retry.'}`);
    });

    await this.wait('uci', line => line === 'uciok', START_TIMEOUT_MS);
    await this.wait('isready', line => line === 'readyok', START_TIMEOUT_MS);
    this.ready = true;
  }
}
