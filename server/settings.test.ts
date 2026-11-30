import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_USER_SETTINGS } from '../shared/protocol.ts';
import { mergeUserSettings, UserSettingsStore } from './settings.ts';

describe('mergeUserSettings', () => {
  it('merges valid partial updates and rejects invalid values', () => {
    const next = mergeUserSettings(DEFAULT_USER_SETTINGS, {
      chesscomUsername: ' hikaru ',
      lichessToken: ' lip_abc123 ',
      shareLichessTokenWithAgents: true,
      engineEnabled: false,
      engineDepth: 20,
      explorerRatings: [1600, 1400, 1600],
      explorerSpeeds: ['rapid', 'blitz'],
    });
    expect(next).toEqual({
      chesscomUsername: 'hikaru',
      lichessToken: 'lip_abc123',
      shareLichessTokenWithAgents: true,
      engineEnabled: false,
      engineDepth: 20,
      explorerRatings: [1400, 1600],
      explorerSpeeds: ['rapid', 'blitz'],
    });

    expect(() =>
      mergeUserSettings(DEFAULT_USER_SETTINGS, {
        shareLichessTokenWithAgents: 'yes',
      }),
    ).toThrow(/shareLichessTokenWithAgents/);

    expect(() => mergeUserSettings(DEFAULT_USER_SETTINGS, { engineDepth: 99 })).toThrow(
      /engineDepth/,
    );
    expect(() =>
      mergeUserSettings(DEFAULT_USER_SETTINGS, { chesscomUsername: 'bad name' }),
    ).toThrow(/username/);
    expect(() => mergeUserSettings(DEFAULT_USER_SETTINGS, { lichessToken: 'has space' })).toThrow(
      /lichessToken/,
    );
  });
});

describe('UserSettingsStore', () => {
  it('isolates and persists settings per user ID and recovers from corrupt JSON', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chess-settings-'));
    try {
      const store = new UserSettingsStore(dir);
      store.update('42', {
        chesscomUsername: 'itsfrank',
        lichessToken: 'lip_frank',
        engineDepth: 16,
      });
      store.update('99', { chesscomUsername: 'brother', engineEnabled: false });

      const reloaded = new UserSettingsStore(dir);
      expect(reloaded.get('42')).toMatchObject({
        chesscomUsername: 'itsfrank',
        lichessToken: 'lip_frank',
        engineDepth: 16,
        engineEnabled: true,
      });
      expect(reloaded.get('99')).toMatchObject({
        chesscomUsername: 'brother',
        lichessToken: '',
        engineEnabled: false,
      });

      // Corrupt settings file falls back cleanly to defaults instead of throwing 500
      const fs = await import('node:fs');
      fs.writeFileSync(join(dir, '99', 'settings.json'), '{not-valid-json');
      const afterCorrupt = new UserSettingsStore(dir);
      expect(afterCorrupt.get('99')).toEqual(DEFAULT_USER_SETTINGS);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
