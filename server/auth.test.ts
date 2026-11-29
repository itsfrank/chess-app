import { describe, expect, it } from 'vitest';
import { DEV_AUTH_USER, extractAuthUser, resolveAuthUser } from './auth.ts';

describe('extractAuthUser', () => {
  it('parses valid frkgg session headers', () => {
    expect(
      extractAuthUser({
        'x-auth-id': '42',
        'x-auth-user': 'itsfrank',
        'x-auth-email': 'frank@frk.gg',
        'x-auth-role': 'owner',
        'x-auth-method': 'session',
      }),
    ).toEqual({
      id: '42',
      user: 'itsfrank',
      email: 'frank@frk.gg',
      role: 'owner',
      authMethod: 'session',
    });
  });

  it('parses valid frkgg API key headers with key id', () => {
    expect(
      extractAuthUser({
        'x-auth-id': '7',
        'x-auth-user': 'brother',
        'x-auth-role': 'member',
        'x-auth-method': 'key',
        'x-auth-key-id': 'key_123',
      }),
    ).toEqual({
      id: '7',
      user: 'brother',
      email: '',
      role: 'member',
      authMethod: 'key',
      keyId: 'key_123',
    });
  });

  it('rejects missing method, missing key id for key auth, invalid role, or unsafe user id', () => {
    expect(
      extractAuthUser({
        'x-auth-id': '42',
        'x-auth-user': 'itsfrank',
        'x-auth-role': 'owner',
      }),
    ).toBeNull();
    expect(
      extractAuthUser({
        'x-auth-id': '42',
        'x-auth-user': 'itsfrank',
        'x-auth-role': 'owner',
        'x-auth-method': 'key',
      }),
    ).toBeNull();
    expect(
      extractAuthUser({
        'x-auth-id': '../escape',
        'x-auth-user': 'bad',
        'x-auth-role': 'member',
        'x-auth-method': 'session',
      }),
    ).toBeNull();
    expect(
      extractAuthUser({
        'x-auth-id': '1',
        'x-auth-user': 'bad',
        'x-auth-role': 'admin',
        'x-auth-method': 'session',
      }),
    ).toBeNull();
  });
});

describe('resolveAuthUser', () => {
  it('returns null when auth is required and headers are missing or bearer dev is sent', () => {
    expect(resolveAuthUser({}, { required: true })).toBeNull();
    expect(resolveAuthUser({ authorization: 'Bearer dev' }, { required: true })).toBeNull();
  });

  it('supports dev bypass session fallback and local Bearer dev / dev-<friend> shortcuts', () => {
    expect(resolveAuthUser({}, { required: false })).toEqual(DEV_AUTH_USER);
    expect(resolveAuthUser({ authorization: 'Bearer dev' }, { required: false })).toEqual({
      id: 'dev',
      user: 'dev',
      email: 'dev@localhost',
      role: 'owner',
      authMethod: 'key',
      keyId: 'dev',
    });
    expect(resolveAuthUser({ authorization: 'Bearer dev-alice' }, { required: false })).toEqual({
      id: 'alice',
      user: 'alice',
      email: 'alice@localhost',
      role: 'member',
      authMethod: 'key',
      keyId: 'dev-alice',
    });
  });
});
