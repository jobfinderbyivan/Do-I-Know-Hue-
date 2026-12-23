/**
 * CONTRACT TEST: the web client and the server must keep agreeing about the wire format.
 *
 * The leaderboard client (web/src/social) was first written against ASSUMED answers because the server did not exist.
 * This file runs the CLIENT's own code (createApi and its exported response parsers, buildSyncBody, the error mapping)
 * against REAL answers from the real application (buildApp on PGlite, requests through app.inject). Two guards:
 *
 *  1. every parser is run with a `problems` list, which must stay EMPTY: a field the client reads but the server does not
 *     send (or sends as another type) shows up here;
 *  2. the raw key sets of every answer are pinned, so a server change (a rename, a removed field) fails here even when
 *     the client happens not to read that field yet.
 *
 * Findings that this file keeps fixed are listed in docs: the `me` object of the board for a player without a row, the
 * error `code` words, the 409 and 422 shapes, the ignored client `rev`, the 429 wait (header AND body), the badge answer.
 */
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addDays, type Deck, type Progress } from '@shared';
import { makeTinyDeck } from '../../shared/__fixtures__/reference-deck';
import {
  createApi,
  parseAvailability,
  parseBadge,
  parseEntry,
  parseJoin,
  parseLeaderboard,
  parseMe,
  parseSync,
  type FetchLike,
  type Problems,
  type SocialApi,
} from '../../web/src/social/api';
import { buildSyncBody } from '../../web/src/social/delta';
import { rejectedSyncText } from '../../web/src/social/messages';
import { ApiError, type BoardId, type SyncBody } from '../../web/src/social/types';
import { START, bearer, joinOk, json, newSecret, playHonest, startServer, type Player, type TestServer } from './test-helpers';

/** The client's fetch, answered by the real server. Headers (retry-after) and statuses pass through unchanged. */
function injectFetch(app: FastifyInstance): FetchLike {
  return async (url, init) => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init?.headers ?? {}) as Record<string, string>)) headers[k.toLowerCase()] = v;
    const res = await app.inject({ method: (init?.method ?? 'GET') as 'GET', url, headers, ...(typeof init?.body === 'string' ? { payload: init.body } : {}) });
    const outHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(res.headers)) outHeaders[k] = Array.isArray(v) ? v.join(', ') : String(v);
    return new Response(res.statusCode === 204 ? null : res.body, { status: res.statusCode, headers: outHeaders });
  };
}

async function failure(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ApiError) return e;
    throw e;
  }
  throw new Error('expected the request to fail');
}

const keys = (o: unknown): string[] => Object.keys(o as object).sort();

let s: TestServer;
let api: SocialApi;
let deck: Deck;
let anna: Player;
let finalProgress: Progress;
let lastDay: string;

beforeAll(async () => {
  s = await startServer({ deck: makeTinyDeck(20) });
  deck = s.deck;
  api = createApi({ fetchImpl: injectFetch(s.app) });
  // An honest player: perfect play on the tiny deck until every card is at five in a row (Level 3).
  finalProgress = await playHonest(deck, 60, 1, 11, () => undefined);
  lastDay = addDays(START, 59);
});
afterAll(() => s.close());
beforeEach(async () => {
  await s.db.exec('truncate users cascade');
  s.clock.setDay(lastDay);
  anna = await joinOk(s.app, deck, 'Anna');
});

const fullBody = (progress: Progress, rev = 1): SyncBody => buildSyncBody({ progress, deck, today: lastDay, rev, full: true, baseline: null, sinceDate: null }).body;

describe('username availability', () => {
  it('available, taken, reserved and too short: parsed with no problems, with the server sentence', async () => {
    const cases: Array<[string, boolean, string | null]> = [
      ['Bertha', true, null],
      ['anna', false, 'taken'],
      ['admin', false, 'reserved'],
      ['ab', false, 'too-short'],
    ];
    for (const [name, available, reason] of cases) {
      const raw = json(await s.app.inject({ method: 'GET', url: `/api/username/available?name=${name}` }));
      const problems: Problems = [];
      const parsed = parseAvailability(raw, name, problems);
      expect(problems, name).toEqual([]);
      expect(parsed.available, name).toBe(available);
      expect(parsed.reason, name).toBe(reason);
      if (!available) expect(parsed.message, `${name} has a sentence for the player`).toEqual(expect.any(String));
      expect(keys(raw), name).toEqual(available ? ['available', 'normalized'] : ['available', 'message', 'normalized', 'reason']);
      expect(await api.checkUsername(name)).toEqual(parsed);
    }
  });
});

describe('join', () => {
  it('201 answer: parsed; the client sends the literal consent true and the server stores consent time and policy version', async () => {
    const secret = newSecret();
    const joined = await api.join({ username: 'Bertha', secret, policyVersion: '2026-12-23', deckId: deck.manifest.deckId });
    expect(joined).toEqual({ username: 'Bertha', deckId: deck.manifest.deckId });
    const { rows } = await s.db.query<{ consent_at: Date | null; policy_version: string }>(`select consent_at, policy_version from users where username_key = 'bertha'`);
    expect(rows[0]?.consent_at).not.toBeNull();
    expect(rows[0]?.policy_version).toBe('2026-12-23');
    const raw = json((await s.app.inject({ method: 'POST', url: '/api/join', payload: { username: 'Cyril', secret: newSecret(), consent: true, policyVersion: 'p1', deckId: deck.manifest.deckId } })));
    const problems: Problems = [];
    parseJoin(raw, problems);
    expect(problems).toEqual([]);
    expect(keys(raw)).toEqual(['deckId', 'joinedAt', 'policyVersion', 'username', 'visible']);
  });

  it('the same device asking again (same name, same secret) gets 200 with the same answer shape, so a join whose answer was lost can be repeated', async () => {
    const secret = newSecret();
    const first = await s.app.inject({ method: 'POST', url: '/api/join', payload: { username: 'Fiona', secret, consent: true, policyVersion: 'p1', deckId: deck.manifest.deckId } });
    const again = await s.app.inject({ method: 'POST', url: '/api/join', payload: { username: 'fiona', secret, consent: true, policyVersion: 'p2', deckId: deck.manifest.deckId } });
    expect([first.statusCode, again.statusCode]).toEqual([201, 200]);
    const problems: Problems = [];
    parseJoin(json(again), problems);
    expect(problems).toEqual([]);
    expect(keys(json(again))).toEqual(keys(json(first)));
    expect(json(again)).toMatchObject({ username: 'Fiona', policyVersion: 'p1', joinedAt: json(first).joinedAt });
    expect(await api.join({ username: 'Fiona', secret, policyVersion: 'p1', deckId: deck.manifest.deckId })).toEqual({ username: 'Fiona', deckId: deck.manifest.deckId });
  });

  it('409 username-taken, 409 deck-mismatch, 400 invalid-username, 400 consent-required: each has its own code', async () => {
    const dup = await failure(api.join({ username: 'ANNA', secret: newSecret(), policyVersion: 'p1', deckId: deck.manifest.deckId }));
    expect(dup).toMatchObject({ kind: 'conflict', status: 409, code: 'username-taken' });
    const wrongDeck = await failure(api.join({ username: 'Dora', secret: newSecret(), policyVersion: 'p1', deckId: 'some-other-deck' }));
    expect(wrongDeck).toMatchObject({ kind: 'conflict', status: 409, code: 'deck-mismatch' });
    expect(wrongDeck.body?.activeDeckId).toBe(deck.manifest.deckId);
    const bad = await failure(api.join({ username: 'ab', secret: newSecret(), policyVersion: 'p1', deckId: deck.manifest.deckId }));
    expect(bad).toMatchObject({ kind: 'invalid', status: 400, code: 'invalid-username' });
    expect(bad.message).toMatch(/at least 3/);
    const noConsent = json(await s.app.inject({ method: 'POST', url: '/api/join', payload: { username: 'Dora', secret: newSecret(), consent: false, policyVersion: 'p1', deckId: deck.manifest.deckId } }));
    expect(noConsent.code).toBe('consent-required');
    const sameSecret = await failure(api.join({ username: 'Dora', secret: anna.secret, policyVersion: 'p1', deckId: deck.manifest.deckId }));
    expect(sameSecret).toMatchObject({ kind: 'conflict', code: 'secret-in-use' });
  });
});

describe('sync', () => {
  it('a full snapshot built by the client: accepted, counts recomputed by the server, parsed with no problems', async () => {
    const body = fullBody(finalProgress);
    const res = await api.sync(anna.secret, body);
    const raw = res.raw;
    const problems: Problems = [];
    parseSync(raw, problems);
    expect(problems).toEqual([]);
    expect(keys(raw)).toEqual(['counts', 'issues', 'levels', 'rank', 'rev', 'total']);
    expect(keys(raw.counts)).toEqual(['best1', 'best3', 'best5', 'deckSize', 'introduced', 'memorySpanDays', 'out1', 'out2', 'out3']);
    expect(keys(raw.levels)).toEqual(['level', 'level1', 'level1On', 'level2', 'level2On', 'level3', 'level3On', 'monthProven']);
    expect(res).toMatchObject({ rev: 1, issues: [], level: 3, rank: 1, counts: { out1: 20, out2: 20, out3: 20, introduced: 20, deckSize: 20 } });
  });

  it('REV: the server counts accepted syncs itself and ignores the rev the client sends (a stale or wild value is not a conflict)', async () => {
    await api.sync(anna.secret, fullBody(finalProgress, 1));
    const again = await api.sync(anna.secret, { ...fullBody(finalProgress, 1), rev: 999 });
    expect(again.rev).toBe(2); // not 999 and not an error
    const stale = await api.sync(anna.secret, { ...fullBody(finalProgress, 1), rev: 0 });
    expect(stale.rev).toBe(3);
  });

  it('a delta that changes nothing is accepted and merged; rank and total come back', async () => {
    await api.sync(anna.secret, fullBody(finalProgress));
    const delta = buildSyncBody({ progress: finalProgress, deck, today: lastDay, rev: 2, full: false, baseline: finalProgress.cards, sinceDate: null });
    expect(delta.ids).toEqual([]);
    const some = { ...delta.body, cards: Object.fromEntries(Object.entries(fullBody(finalProgress).cards).slice(0, 2)) };
    const res = await api.sync(anna.secret, some);
    expect(res).toMatchObject({ rev: 2, rank: 1, counts: { out3: 20 } });
  });

  it('422 implausible: a forged snapshot is refused with readable issue codes; the client words them, nothing is stored', async () => {
    const forged = fullBody(finalProgress);
    const firstId = Object.keys(forged.cards)[0] as string;
    forged.cards[firstId] = [5, 5, lastDay, lastDay, addDays(lastDay, 32), 16, 0];
    const e = await failure(api.sync(anna.secret, forged));
    expect(e).toMatchObject({ kind: 'invalid', status: 422, code: 'implausible' });
    expect(e.issues.length).toBeGreaterThan(0);
    expect(e.issues.map((i) => i.code)).toContain('too-fast');
    expect(e.issues[0]).toMatchObject({ code: expect.any(String), message: expect.any(String), cardId: firstId });
    const words = rejectedSyncText(e);
    expect(words).toMatch(/did not accept your progress: a color is marked as learned faster than the schedule allows/);
    expect(words).not.toContain('too-fast');
    expect((await s.db.query('select 1 from progress')).rows).toHaveLength(0);
  });

  it('422 clock-skew: a date more than a day away is refused with its own code and the server date', async () => {
    const e = await failure(api.sync(anna.secret, { ...fullBody(finalProgress), today: addDays(lastDay, 3) }));
    expect(e).toMatchObject({ kind: 'invalid', status: 422, code: 'clock-skew' });
    expect(e.body?.serverToday).toBe(lastDay);
    expect(rejectedSyncText(e)).toMatch(/date on this device is more than a day away/);
  });

  it('409 deck-mismatch (another deckId) and 409 full-required (a delta onto progress stored for an older deck)', async () => {
    const mismatch = await failure(api.sync(anna.secret, { ...fullBody(finalProgress), deckId: 'older-deck' }));
    expect(mismatch).toMatchObject({ kind: 'conflict', status: 409, code: 'deck-mismatch' });
    expect(mismatch.body?.activeDeckId).toBe(deck.manifest.deckId);

    await api.sync(anna.secret, fullBody(finalProgress));
    await s.db.query(`update progress set deck_id = 'older-deck'`);
    const delta = { ...fullBody(finalProgress), full: false };
    const needFull = await failure(api.sync(anna.secret, delta));
    expect(needFull).toMatchObject({ kind: 'conflict', status: 409, code: 'full-required' });
    expect(await api.sync(anna.secret, fullBody(finalProgress))).toMatchObject({ rev: 2 });
  });

  it('401 for an unknown or missing secret, 400 for a malformed body (issues without a code are skipped, not shown)', async () => {
    const unknown = await failure(api.sync(newSecret(), fullBody(finalProgress)));
    expect(unknown).toMatchObject({ kind: 'unauthorized', status: 401, code: 'unauthorized' });
    const badBody = await failure(api.sync(anna.secret, { deckId: deck.manifest.deckId } as unknown as SyncBody));
    expect(badBody).toMatchObject({ kind: 'invalid', status: 400, code: 'bad-request' });
    expect(badBody.issues).toEqual([]);
  });

  it('413 for a body over 1 MiB, with the code too-large', async () => {
    const huge = { ...fullBody(finalProgress), cards: { x: 'a'.repeat(1_100_000) } } as unknown as SyncBody;
    expect(await failure(api.sync(anna.secret, huge))).toMatchObject({ kind: 'invalid', status: 413, code: 'too-large' });
  });
});

describe('leaderboard', () => {
  it('entries, total, deckSize and every board name parse with no problems; the key sets are pinned', async () => {
    await api.sync(anna.secret, fullBody(finalProgress));
    for (const board of ['overall', 'weekly', 'monthly', 'daily'] as BoardId[]) {
      const raw = json(await s.app.inject({ method: 'GET', url: `/api/leaderboard?board=${board}&limit=25&offset=0` }));
      const problems: Problems = [];
      const page = parseLeaderboard(raw, problems);
      expect(problems, board).toEqual([]);
      expect(keys(raw), board).toEqual(['board', 'deckId', 'deckSize', 'entries', 'limit', 'offset', 'total']);
      expect(keys(raw.entries[0]), board).toEqual(['accuracy', 'dayStreak', 'level', 'memorySpanDays', 'out1', 'out2', 'out3', 'rank', 'username']);
      expect(page).toMatchObject({ deckSize: 20, total: 1, meStatus: 'absent', me: null });
      expect(page.entries[0]).toMatchObject({ rank: 1, username: 'Anna', out1: 20, out2: 20, out3: 20, level: 3 });
      expect(await api.leaderboard(board, { limit: 25, offset: 0 })).toEqual(page);
    }
    expect(parseEntry({ rank: 1 }, [] as Problems)).toBeNull();
  });

  it("'me' for a player on the board is a full row (ranked)", async () => {
    await api.sync(anna.secret, fullBody(finalProgress));
    const raw = json(await s.app.inject({ method: 'GET', url: '/api/leaderboard', headers: bearer(anna.secret) }));
    const problems: Problems = [];
    const page = parseLeaderboard(raw, problems);
    expect(problems).toEqual([]);
    expect(keys(raw.me)).toEqual(['accuracy', 'dayStreak', 'level', 'memorySpanDays', 'out1', 'out2', 'out3', 'rank', 'username']);
    expect(page).toMatchObject({ meStatus: 'ranked', me: { username: 'Anna', rank: 1, out3: 20 } });
  });

  it("'me' for a known player WITHOUT a row is { username, rank: null, visible, onBoard: false } and is NOT a row of zeros", async () => {
    // joined, never synced
    const raw = json(await s.app.inject({ method: 'GET', url: '/api/leaderboard', headers: bearer(anna.secret) }));
    expect(raw.me).toEqual({ username: 'Anna', rank: null, visible: true, onBoard: false });
    const problems: Problems = [];
    expect(parseLeaderboard(raw, problems)).toMatchObject({ meStatus: 'unranked', meVisible: true, me: null });
    expect(problems).toEqual([]);
    // hidden after a sync
    await api.sync(anna.secret, fullBody(finalProgress));
    await api.setVisible(anna.secret, false);
    const page = await api.leaderboard('overall', { limit: 25, offset: 0, secret: anna.secret });
    expect(page).toMatchObject({ meStatus: 'unranked', meVisible: false, me: null, total: 0, entries: [] });
  });

  it("no 'me' at all for a secret the server does not know (the board does not answer 401): the client sees 'absent' and asks /api/me", async () => {
    const page = await api.leaderboard('overall', { limit: 25, offset: 0, secret: newSecret() });
    expect(page.meStatus).toBe('absent');
    expect(await failure(api.getMe(newSecret()))).toMatchObject({ kind: 'unauthorized', code: 'unauthorized' });
  });

  it('limits: the client page size (25) is accepted; 101 is a 400', async () => {
    expect((await s.app.inject({ method: 'GET', url: '/api/leaderboard?limit=25&offset=0' })).statusCode).toBe(200);
    expect((await s.app.inject({ method: 'GET', url: '/api/leaderboard?limit=101' })).statusCode).toBe(400);
  });
});

describe('profile: show, hide, delete', () => {
  it('GET and PATCH /api/me parse with no problems; DELETE answers 204 and the secret stops working', async () => {
    const raw = json(await s.app.inject({ method: 'GET', url: '/api/me', headers: bearer(anna.secret) }));
    const problems: Problems = [];
    expect(parseMe(raw, problems)).toEqual({ username: 'Anna', visible: true });
    expect(problems).toEqual([]);
    expect(keys(raw)).toEqual(['activeDeckId', 'badges', 'consentAt', 'createdAt', 'deckId', 'lastSyncAt', 'policyVersion', 'rank', 'rev', 'stats', 'username', 'visible']);
    expect(await api.setVisible(anna.secret, false)).toEqual({ username: 'Anna', visible: false });
    expect(await api.getMe(anna.secret)).toEqual({ username: 'Anna', visible: false });
    expect(await api.setVisible(anna.secret, true)).toEqual({ username: 'Anna', visible: true });
    await expect(api.deleteMe(anna.secret)).resolves.toBeUndefined();
    expect(await failure(api.getMe(anna.secret))).toMatchObject({ kind: 'unauthorized' });
    expect((await s.db.query('select 1 from users')).rows).toHaveLength(0);
  });
});

describe('badge', () => {
  it('403 level-3-required for a player the server does not count at Level 3', async () => {
    const e = await failure(api.issueBadge(anna.secret, { style: 'classic' }));
    expect(e).toMatchObject({ kind: 'forbidden', status: 403, code: 'level-3-required' });
    await api.sync(anna.secret, fullBody(await playHonest(deck, 8, 1, 3, () => undefined)));
    expect(await failure(api.issueBadge(anna.secret, { style: 'classic' }))).toMatchObject({ kind: 'forbidden', code: 'level-3-required' });
  });

  it('201 certificate: serial, issuedAt, displayName and verifyPath parse; the verify answer carries the honest fields', async () => {
    await api.sync(anna.secret, fullBody(finalProgress));
    const res = await s.app.inject({ method: 'POST', url: '/api/badge', headers: bearer(anna.secret), payload: { style: 'neon' } });
    expect(res.statusCode).toBe(201);
    const raw = json(res);
    const problems: Problems = [];
    const cert = parseBadge(raw, problems);
    expect(problems).toEqual([]);
    expect(keys(raw)).toEqual(['colorsMemorized', 'deckName', 'deckSize', 'displayName', 'issuedAt', 'memorySpanDays', 'serial', 'style', 'title', 'verifyPath', 'verifyUrl']);
    expect(cert.serial).toMatch(/^HUE-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(cert).toMatchObject({ displayName: 'Anna', verifyPath: `/verify/${cert.serial}` });
    const viaClient = await api.issueBadge(anna.secret, { style: 'neon' });
    expect(viaClient.serial).not.toBe(cert.serial);
    const verify = json(await s.app.inject({ method: 'GET', url: `/api/verify/${cert.serial}` }));
    expect(keys(verify)).toEqual(['colorsMemorized', 'deckName', 'deckSize', 'displayName', 'issuedAt', 'memorySpanDays', 'serial', 'style', 'title', 'valid']);
    expect(verify).toMatchObject({ valid: true, title: 'Certified Color Knower' });
  });

  it('400 bad-display-name and display-name-taken: the name on the certificate follows the username rules (the client shows these)', async () => {
    await api.sync(anna.secret, fullBody(finalProgress));
    const spaced = await failure(api.issueBadge(anna.secret, { style: 'classic', displayName: 'Jane Doe' }));
    expect(spaced).toMatchObject({ kind: 'invalid', status: 400, code: 'bad-display-name' });
    expect(spaced.message).toMatch(/letters, digits/);
    await joinOk(s.app, deck, 'Bertha');
    expect(await failure(api.issueBadge(anna.secret, { style: 'classic', displayName: 'bertha' }))).toMatchObject({ kind: 'invalid', code: 'display-name-taken' });
  });
});

describe('rate limits', () => {
  it('429 carries Retry-After AND retryAfterSeconds in the body, and the client reads both', async () => {
    const strict = await startServer({ deck, rateLimit: { join: { max: 1, windowMs: 3_600_000 } } });
    try {
      const strictApi = createApi({ fetchImpl: injectFetch(strict.app) });
      await strictApi.join({ username: 'Eve', secret: newSecret(), policyVersion: 'p1', deckId: deck.manifest.deckId });
      const e = await failure(strictApi.join({ username: 'Eva', secret: newSecret(), policyVersion: 'p1', deckId: deck.manifest.deckId }));
      expect(e).toMatchObject({ kind: 'rate-limited', status: 429, code: 'rate-limited' });
      expect(e.retryAfterMs).toBeGreaterThan(0);
      expect(e.retryAfterMs).toBeLessThanOrEqual(3_600_000);
      const raw = await strict.app.inject({ method: 'POST', url: '/api/join', payload: { username: 'Eva', secret: newSecret(), consent: true, policyVersion: 'p1', deckId: deck.manifest.deckId } });
      expect(raw.headers['retry-after']).toEqual(expect.any(String));
      expect(json(raw).retryAfterSeconds).toBe(Number(raw.headers['retry-after']));
      expect(keys(json(raw))).toEqual(['code', 'message', 'retryAfterSeconds']);
    } finally {
      await strict.close();
    }
  });
});
