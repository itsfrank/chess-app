import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  DEFAULT_USER_SETTINGS,
  ENGINE_DEPTH_LIMITS,
  EXPLORER_SPEEDS,
  RATING_BUCKETS,
  type ExplorerSpeed,
  type UserSettings,
} from '../shared/protocol.ts';
import { VALID_USER_ID } from './auth.ts';
import { HttpError } from './http.ts';

const VALID_RATINGS = new Set<number>(RATING_BUCKETS);
const VALID_SPEEDS = new Set<string>(EXPLORER_SPEEDS);

/**
 * Validates and merges a partial patch into `current`, returning a complete `UserSettings`.
 * Unknown fields are ignored; invalid values throw a 400 `HttpError`.
 */
export function mergeUserSettings(current: UserSettings, input: unknown): UserSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'Invalid settings payload');
  }
  const patch = input as Record<string, unknown>;
  const next: UserSettings = {
    ...current,
    explorerRatings: [...current.explorerRatings],
    explorerSpeeds: [...current.explorerSpeeds],
  };
  const invalid = (field: string) => new HttpError(400, `Invalid setting: ${field}`);

  if (patch.chesscomUsername !== undefined) {
    if (
      typeof patch.chesscomUsername !== 'string' ||
      !/^[A-Za-z0-9_-]{0,50}$/.test(patch.chesscomUsername.trim())
    ) {
      throw invalid('chess.com username');
    }
    next.chesscomUsername = patch.chesscomUsername.trim();
  }

  if (patch.lichessToken !== undefined) {
    if (typeof patch.lichessToken !== 'string') throw invalid('lichessToken');
    const trimmed = patch.lichessToken.trim();
    if (trimmed.length > 200 || /\s/.test(trimmed)) throw invalid('lichessToken');
    next.lichessToken = trimmed;
  }

  if (patch.shareLichessTokenWithAgents !== undefined) {
    if (typeof patch.shareLichessTokenWithAgents !== 'boolean') {
      throw invalid('shareLichessTokenWithAgents');
    }
    next.shareLichessTokenWithAgents = patch.shareLichessTokenWithAgents;
  }

  if (patch.engineEnabled !== undefined) {
    if (typeof patch.engineEnabled !== 'boolean') throw invalid('engineEnabled');
    next.engineEnabled = patch.engineEnabled;
  }

  if (patch.engineDepth !== undefined) {
    const depth = patch.engineDepth;
    if (
      typeof depth !== 'number' ||
      !Number.isInteger(depth) ||
      depth < ENGINE_DEPTH_LIMITS.min ||
      depth > ENGINE_DEPTH_LIMITS.max
    ) {
      throw invalid('engineDepth');
    }
    next.engineDepth = depth;
  }

  if (patch.explorerRatings !== undefined) {
    if (!Array.isArray(patch.explorerRatings) || patch.explorerRatings.length === 0) {
      throw invalid('explorerRatings');
    }
    const ratings = [...new Set(patch.explorerRatings)];
    if (!ratings.every((r): r is number => typeof r === 'number' && VALID_RATINGS.has(r))) {
      throw invalid('explorerRatings');
    }
    ratings.sort((a, b) => a - b);
    next.explorerRatings = ratings;
  }

  if (patch.explorerSpeeds !== undefined) {
    if (!Array.isArray(patch.explorerSpeeds) || patch.explorerSpeeds.length === 0) {
      throw invalid('explorerSpeeds');
    }
    const speeds = [...new Set(patch.explorerSpeeds)];
    if (!speeds.every((s): s is ExplorerSpeed => typeof s === 'string' && VALID_SPEEDS.has(s))) {
      throw invalid('explorerSpeeds');
    }
    next.explorerSpeeds = speeds;
  }

  return next;
}

/** Per-user settings persisted at `<usersDir>/<userId>/settings.json` (mode 0600). */
export class UserSettingsStore {
  private readonly usersDir?: string;
  private readonly cache = new Map<string, UserSettings>();

  constructor(usersDir?: string) {
    this.usersDir = usersDir;
  }

  get(userId: string): UserSettings {
    assertSafeUserId(userId);
    const cached = this.cache.get(userId);
    if (cached) return cloneSettings(cached);

    const file = this.fileOf(userId);
    let loaded = cloneSettings(DEFAULT_USER_SETTINGS);
    if (file) {
      try {
        loaded = mergeUserSettings(DEFAULT_USER_SETTINGS, JSON.parse(readFileSync(file, 'utf8')));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn(
            `Ignoring corrupt settings file for user ${userId}; falling back to defaults.`,
          );
        }
      }
    }
    this.cache.set(userId, loaded);
    return cloneSettings(loaded);
  }

  update(userId: string, input: unknown): UserSettings {
    const current = this.get(userId);
    const next = mergeUserSettings(current, input);
    const file = this.fileOf(userId);
    if (file) {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
      renameSync(tmp, file);
    }
    this.cache.set(userId, next);
    return cloneSettings(next);
  }

  private fileOf(userId: string): string | undefined {
    return this.usersDir ? join(this.usersDir, userId, 'settings.json') : undefined;
  }
}

function assertSafeUserId(userId: string) {
  if (!VALID_USER_ID.test(userId)) {
    throw new HttpError(400, 'Invalid user identity');
  }
}

function cloneSettings(settings: UserSettings): UserSettings {
  return {
    ...settings,
    explorerRatings: [...settings.explorerRatings],
    explorerSpeeds: [...settings.explorerSpeeds],
  };
}
