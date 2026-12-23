import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApi } from './api';
import { jsonResponse } from './testkit';
import { ApiError } from './types';

async function kindOf(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ApiError) return e;
    throw e;
  }
  throw new Error('expected an ApiError');
}

describe('api client', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sends a bearer secret, no cookies, JSON bodies, and keepalive only when asked', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, { rev: 3, issues: [] }));
    const api = createApi({ fetchImpl });
    await api.sync('S3CRET', { deckId: 'd', rev: 3, today: '2026-12-23', startedOn: '2026-11-01', full: true, cards: {}, stats: { answers: 0, correct: 0, dayStreak: 0, longestDayStreak: 0 } }, { keepalive: true });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/sync');
    expect(init.method).toBe('PUT');
    expect(init.credentials).toBe('omit');
    expect(init.keepalive).toBe(true);
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer S3CRET');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    await api.getMe('S3CRET');
    expect((fetchImpl.mock.calls[1] as unknown as [string, RequestInit])[1].keepalive).toBeUndefined();
  });

  it('the join request carries the literal consent true, the policy version and the deck id', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(201, { username: 'hue_hunter' }));
    await createApi({ fetchImpl }).join({ username: 'hue_hunter', secret: 'abc', policyVersion: '2026-12-23', deckId: 'deck1' });
    const body = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body).toEqual({ username: 'hue_hunter', secret: 'abc', consent: true, policyVersion: '2026-12-23', deckId: 'deck1' });
  });

  it('maps HTTP statuses to error kinds', async () => {
    const cases: Array<[number, string]> = [[401, 'unauthorized'], [403, 'forbidden'], [404, 'not-found'], [409, 'conflict'], [422, 'invalid'], [400, 'invalid'], [429, 'rate-limited'], [500, 'server'], [503, 'server']];
    for (const [status, kind] of cases) {
      const api = createApi({ fetchImpl: async () => jsonResponse(status, { error: 'x' }) });
      expect((await kindOf(api.getMe('s'))).kind, String(status)).toBe(kind);
    }
  });

  it('reads the server issue codes from a 422', async () => {
    const api = createApi({ fetchImpl: async () => jsonResponse(422, { issues: [{ code: 'too-fast', message: 'm', cardId: 'abc' }, { nope: 1 }] }) });
    const e = await kindOf(api.sync('s', {} as never));
    expect(e.issues).toEqual([{ code: 'too-fast', message: 'm', cardId: 'abc' }]);
  });

  it('reads Retry-After (seconds, capped, header first then retryAfterSeconds in the body) and the { code, message } error body', async () => {
    let api = createApi({ fetchImpl: async () => jsonResponse(429, { code: 'slow-down', message: 'Slow down' }, { 'retry-after': '30' }) });
    let e = await kindOf(api.getMe('s'));
    expect(e).toMatchObject({ kind: 'rate-limited', retryAfterMs: 30_000, code: 'slow-down', message: 'Slow down' });
    api = createApi({ fetchImpl: async () => jsonResponse(429, { code: 'rate-limited', message: 'Too many requests.', retryAfterSeconds: 61 }) });
    e = await kindOf(api.getMe('s'));
    expect(e).toMatchObject({ kind: 'rate-limited', retryAfterMs: 61_000, code: 'rate-limited' });
    api = createApi({ fetchImpl: async () => jsonResponse(409, { code: 'username-taken' }) });
    e = await kindOf(api.join({ username: 'a', secret: 'b', policyVersion: 'c', deckId: 'd' }));
    expect(e).toMatchObject({ kind: 'conflict', code: 'username-taken' });
  });

  it('a network failure is "offline" with a friendly message', async () => {
    const api = createApi({ fetchImpl: async () => Promise.reject(new TypeError('Failed to fetch')) });
    const e = await kindOf(api.getMe('s'));
    expect(e.kind).toBe('offline');
    expect(e.message).not.toMatch(/TypeError|Failed to fetch/);
    expect(e.transient).toBe(true);
  });

  it('times out instead of hanging', async () => {
    const api = createApi({
      timeoutMs: 5_000,
      fetchImpl: (_u, init) => new Promise((_res, rej) => init?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))),
    });
    const p = kindOf(api.getMe('s'));
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await p).kind).toBe('timeout');
  });

  it('an external abort is "aborted", not an error to show', async () => {
    const ctl = new AbortController();
    const api = createApi({ fetchImpl: (_u, init) => new Promise((_res, rej) => init?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))) });
    const p = kindOf(api.checkUsername('abc', ctl.signal));
    ctl.abort();
    expect((await p).kind).toBe('aborted');
  });

  it('a 200 with an unreadable body is a bad-response; a 204 delete succeeds', async () => {
    const bad = createApi({ fetchImpl: async () => new Response('<html>', { status: 200 }) });
    expect((await kindOf(bad.getMe('s'))).kind).toBe('bad-response');
    const ok = createApi({ fetchImpl: async () => jsonResponse(204, null) });
    await expect(ok.deleteMe('s')).resolves.toBeUndefined();
  });

  it('parses leaderboard rows defensively and drops malformed ones', async () => {
    const api = createApi({
      fetchImpl: async () =>
        jsonResponse(200, { entries: [{ rank: 1, username: 'a', out1: 3, out2: 2, out3: 1, level: 1, memorySpanDays: 4, dayStreak: 2, accuracy: 0.9 }, { rank: 2 }, 'x'], deckSize: 10, total: 2, me: { rank: 5, username: 'me' } }),
    });
    const page = await api.leaderboard('weekly', { limit: 25, offset: 0, secret: 's' });
    expect(page.entries).toHaveLength(1);
    expect(page.deckSize).toBe(10);
    expect(page.me).toMatchObject({ rank: 5, username: 'me', out1: 0 });
  });

  it('builds the leaderboard and username URLs', async () => {
    const fetchImpl = vi.fn(async (url: string) => (url.includes('username') ? jsonResponse(200, { available: true, normalized: 'a b' }) : jsonResponse(200, { entries: [], total: 0, deckSize: 1 })));
    const api = createApi({ fetchImpl });
    await api.leaderboard('monthly', { limit: 10, offset: 20 });
    await api.checkUsername('a b');
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('/api/leaderboard?board=monthly&limit=10&offset=20');
    expect(fetchImpl.mock.calls[1]?.[0]).toBe('/api/username/available?name=a%20b');
  });
});
