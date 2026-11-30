import { describe, expect, it } from 'vitest';
import {
  deliverWebhook,
  isPrivateOrReservedIp,
  redactWebhookUrl,
  signWebhookPayload,
  validateWebhookUrl,
  type WebhookMessagePayload,
} from './webhook.ts';

const SAMPLE_PAYLOAD: WebhookMessagePayload = {
  event: 'user.message',
  deliveryId: 'deadbeef0123456789abcdef',
  sessionId: 'abc12345',
  version: 5,
  seq: 12,
  sentAt: '2026-11-28T20:00:00.000Z',
  message: {
    id: 'msg-1',
    at: '2026-11-28T20:00:00.000Z',
    actor: 'user',
    text: 'Why not 6. e4 here?',
    shownFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    ply: 0,
    positionLabel: 'Start',
    activeLine: null,
    userMoves: [],
    userArrows: [],
    userHighlights: [],
  },
};

describe('webhook helpers and SSRF guardrails', () => {
  it('classifies private, loopback, link-local, and IPv4-mapped IPv6 addresses', () => {
    for (const priv of [
      '127.0.0.1',
      '10.0.0.5',
      '172.16.0.1',
      '192.168.1.10',
      '169.254.169.254',
      '100.64.0.1',
      '::1',
      'fc00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
    ]) {
      expect(isPrivateOrReservedIp(priv)).toBe(true);
    }
    for (const pub of ['1.1.1.1', '8.8.8.8', '93.184.216.34', '2606:4700:4700::1111']) {
      expect(isPrivateOrReservedIp(pub)).toBe(false);
    }
  });

  it('validates webhook URLs strictly in production and permits localhost only when allowed', () => {
    expect(
      validateWebhookUrl('https://hooks.example.com/wh/secret-token-1234', false).hostname,
    ).toBe('hooks.example.com');
    expect(() => validateWebhookUrl('http://hooks.example.com/wh', false)).toThrow(/https:\/\//);
    expect(() => validateWebhookUrl('https://localhost:3000/wh', false)).toThrow(/public host/);
    expect(() => validateWebhookUrl('https://169.254.169.254/latest/meta-data', false)).toThrow(
      /private/,
    );
    expect(() => validateWebhookUrl('https://user:pass@hooks.example.com/wh', false)).toThrow(
      /credentials/,
    );

    expect(validateWebhookUrl('http://127.0.0.1:4123/hook', true).hostname).toBe('127.0.0.1');
    expect(validateWebhookUrl('http://localhost:4123/hook', true).hostname).toBe('localhost');
    expect(() => validateWebhookUrl('http://hooks.example.com/wh', true)).toThrow(/https:\/\//);
  });

  it('redacts long token path segments and query strings', () => {
    expect(redactWebhookUrl('https://connect.t3.code/wh/supersecrettoken9f2a?key=abc')).toBe(
      'https://connect.t3.code/wh/…9f2a',
    );
    expect(redactWebhookUrl('http://127.0.0.1:4123/hook')).toBe('http://127.0.0.1:4123/hook');
  });

  it('signs and delivers webhook POSTs and blocks private DNS resolutions in production', async () => {
    let capturedHeaders: Record<string, string> = {};
    let capturedBody = '';
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = String(init?.body ?? '');
      return new Response('ok', { status: 202 });
    };

    const okRes = await deliverWebhook(
      { url: 'https://hooks.example.com/wh/tok1234567890', secret: 'top-secret' },
      SAMPLE_PAYLOAD,
      {
        allowLoopback: false,
        fetchImpl: mockFetch,
        lookupImpl: async () => [{ address: '93.184.216.34' }],
      },
    );
    expect(okRes).toEqual({ ok: true, httpStatus: 202 });
    expect(capturedHeaders['X-Chess-Event']).toBe('user.message');
    expect(capturedHeaders['X-Chess-Delivery']).toBe(SAMPLE_PAYLOAD.deliveryId);
    expect(capturedHeaders['X-Chess-Signature']).toBe(
      signWebhookPayload('top-secret', capturedBody),
    );
    expect(JSON.parse(capturedBody)).toEqual(SAMPLE_PAYLOAD);

    // DNS rebinding to internal metadata IP is rejected before fetch
    let fetchCalled = false;
    const blockedRes = await deliverWebhook(
      { url: 'https://rebind.example.com/wh' },
      SAMPLE_PAYLOAD,
      {
        allowLoopback: false,
        fetchImpl: async () => {
          fetchCalled = true;
          return new Response('nope', { status: 200 });
        },
        lookupImpl: async () => [{ address: '169.254.169.254' }],
      },
    );
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.error).toMatch(/private/i);
    expect(fetchCalled).toBe(false);
  });
});
