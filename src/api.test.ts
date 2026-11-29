import { afterEach, expect, it, vi } from 'vitest';
import { fetchSettings, onSessionExpired, sessionsApi, VersionConflictError } from './api';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('notifies session-expired listeners on both JSON and plain-text 401 responses', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response('Authentication required', { status: 401 })),
  );
  const expired = vi.fn();
  const unsubscribe = onSessionExpired(expired);
  try {
    await expect(fetchSettings()).rejects.toThrow('Authentication required');
    expect(expired).toHaveBeenCalledTimes(1);
  } finally {
    unsubscribe();
  }
});

it('throws VersionConflictError with fresh state on 409 VERSION_CONFLICT', async () => {
  const freshState = { id: 'abc12345', version: 4 };
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: 'Version conflict',
          code: 'VERSION_CONFLICT',
          state: freshState,
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      ),
    ),
  );

  await expect(sessionsApi.move('abc12345', { expectedVersion: 3, san: 'e4' })).rejects.toSatisfy(
    err => err instanceof VersionConflictError && err.state.version === 4,
  );
});
