import { describe, expect, it } from 'vitest';
import { DEV_AUTH_USER, extractAuthUser, resolveAuthUser } from './auth.ts';

describe('frkgg forward-auth header resolution', () => {
  it('extracts valid owner and member headers', () => {
    expect(
      extractAuthUser({
        'x-auth-id': '42',
        'x-auth-user': 'itsfrank',
        'x-auth-email': 'frank@example.com',
        'x-auth-role': 'owner',
      }),
    ).toEqual({
      id: '42',
      user: 'itsfrank',
      email: 'frank@example.com',
      role: 'owner',
    });

    expect(
      extractAuthUser({
        'x-auth-id': '99',
        'x-auth-user': 'brother',
        'x-auth-role': 'member',
      }),
    ).toEqual({
      id: '99',
      user: 'brother',
      email: '',
      role: 'member',
    });
  });

  it('rejects missing required fields or unknown roles', () => {
    expect(extractAuthUser({})).toBeNull();
    expect(extractAuthUser({ 'x-auth-id': '1', 'x-auth-role': 'owner' })).toBeNull();
    expect(extractAuthUser({ 'x-auth-user': 'itsfrank', 'x-auth-role': 'owner' })).toBeNull();
    expect(
      extractAuthUser({
        'x-auth-id': '1',
        'x-auth-user': 'itsfrank',
        'x-auth-role': 'admin',
      }),
    ).toBeNull();
  });

  it('enforces required mode and falls back to devUser only when bypassed', () => {
    expect(resolveAuthUser({}, { required: true })).toBeNull();
    expect(resolveAuthUser({}, { required: false })).toEqual(DEV_AUTH_USER);
    expect(
      resolveAuthUser(
        {
          'x-auth-id': '7',
          'x-auth-user': 'itsfrank',
          'x-auth-email': 'f@frk.gg',
          'x-auth-role': 'owner',
        },
        { required: false },
      ),
    ).toEqual({
      id: '7',
      user: 'itsfrank',
      email: 'f@frk.gg',
      role: 'owner',
    });
  });
});
