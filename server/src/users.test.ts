import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, join, joinOk, json, newSecret, rowCounts, startServer, type TestServer } from './test-helpers';

let s: TestServer;
beforeAll(async () => {
  s = await startServer();
});
afterAll(() => s.close());
beforeEach(async () => {
  await s.db.exec('truncate users cascade');
});

const available = async (name: string) => json(await s.app.inject({ method: 'GET', url: `/api/username/available?name=${encodeURIComponent(name)}` }));

describe('GET /api/username/available', () => {
  it('a free, valid name is available and comes back normalised', async () => {
    expect(await available('  Anna_Blue ')).toEqual({ available: true, normalized: 'Anna_Blue' });
  });

  it('is case-insensitive: a taken name blocks every capitalisation', async () => {
    await joinOk(s.app, s.deck, 'Anna');
    for (const n of ['Anna', 'anna', 'ANNA', 'aNNa']) expect(await available(n)).toMatchObject({ available: false, reason: 'taken' });
  });

  it('explains invalid names with the shared rules', async () => {
    expect(await available('ab')).toMatchObject({ available: false, reason: 'too-short' });
    expect(await available('a'.repeat(21))).toMatchObject({ available: false, reason: 'too-long' });
    expect(await available('no spaces')).toMatchObject({ available: false, reason: 'bad-chars' });
    expect(await available('_leading')).toMatchObject({ available: false });
    expect(await available('a__b')).toMatchObject({ available: false, reason: 'double-separator' });
  });

  it('refuses reserved names, also disguised', async () => {
    for (const n of ['admin', 'Admin', 'adm1n', 'a_d_m_i_n', 'claude', 'hueknew', 'official']) {
      expect(await available(n), n).toMatchObject({ available: false, reason: 'reserved' });
    }
    expect(await available('fuck_you')).toMatchObject({ available: false, reason: 'blocked' });
  });

  it('needs a name query', async () => {
    const res = await s.app.inject({ method: 'GET', url: '/api/username/available' });
    expect(res.statusCode).toBe(400);
    expect(json(res).code).toBe('bad-request');
  });
});

describe('POST /api/join', () => {
  it('joins with consent, stores only the hash of the secret, and records consent time and policy version', async () => {
    const { player, res } = await join(s.app, s.deck, 'Anna');
    expect(res.statusCode).toBe(201);
    expect(json(res)).toMatchObject({ username: 'Anna', visible: true, policyVersion: '2026-12', deckId: s.deck.manifest.deckId });
    const row = (await s.db.query<Record<string, unknown>>('select username, username_key, secret_hash, consent_at, policy_version, visible from users')).rows[0]!;
    expect(row).toMatchObject({ username: 'Anna', username_key: 'anna', policy_version: '2026-12', visible: true });
    expect(new Date(row.consent_at as Date).toISOString()).toBe('2026-01-01T12:00:00.000Z');
    expect(Buffer.from(row.secret_hash as Uint8Array)).toHaveLength(32);
    // The secret itself is nowhere in the database.
    const everything = JSON.stringify((await s.db.query('select * from users')).rows);
    expect(everything).not.toContain(player.secret);
  });

  it('consent must be literally true', async () => {
    for (const consent of [false, 'true', 1, null, undefined]) {
      const res = await s.app.inject({
        method: 'POST',
        url: '/api/join',
        payload: { username: 'Anna', secret: newSecret(), consent, policyVersion: 'v1', deckId: s.deck.manifest.deckId },
      });
      expect(res.statusCode, String(consent)).toBe(400);
    }
    const res = await s.app.inject({ method: 'POST', url: '/api/join', payload: { username: 'Anna', secret: newSecret(), consent: false, policyVersion: 'v1', deckId: s.deck.manifest.deckId } });
    expect(json(res).code).toBe('consent-required');
    expect((await rowCounts(s.db)).users).toBe(0);
  });

  it('rejects a secret that is too short or not base64url', async () => {
    for (const secret of ['short', 'a'.repeat(42), 'a'.repeat(43) + '!', '']) {
      const { res } = await join(s.app, s.deck, 'Anna', secret);
      expect(res.statusCode, secret).toBe(400);
      expect(json(res).code === 'bad-secret' || json(res).code === 'bad-request').toBe(true);
    }
    const { res } = await join(s.app, s.deck, 'Anna', 'short');
    expect(json(res).code).toBe('bad-secret');
    expect((await rowCounts(s.db)).users).toBe(0);
  });

  it('a duplicate name (any capitalisation) answers 409 and the first player is untouched', async () => {
    await joinOk(s.app, s.deck, 'Anna');
    const { res } = await join(s.app, s.deck, 'ANNA');
    expect(res.statusCode).toBe(409);
    expect(json(res).code).toBe('username-taken');
    expect((await rowCounts(s.db)).users).toBe(1);
    expect((await s.db.query<{ username: string }>('select username from users')).rows[0]!.username).toBe('Anna');
  });

  it('the SAME device asking again (same name, same secret) is answered like the first time and changes nothing: a join whose answer was lost can be repeated', async () => {
    const secret = newSecret();
    const first = await join(s.app, s.deck, 'Anna', secret);
    expect(first.res.statusCode).toBe(201);
    const before = (await s.db.query<{ consent_at: Date; policy_version: string }>('select consent_at, policy_version from users')).rows[0]!;
    s.clock.setDay('2026-03-01'); // later, so a rewritten consent time would show
    const again = await join(s.app, s.deck, 'anna', secret, { policyVersion: '2099-01' });
    expect(again.res.statusCode).toBe(200);
    expect(json(again.res)).toMatchObject({ username: 'Anna', visible: true, policyVersion: before.policy_version, deckId: s.deck.manifest.deckId });
    expect(json(again.res).joinedAt).toBe(json(first.res).joinedAt);
    const after = (await s.db.query<{ consent_at: Date; policy_version: string }>('select consent_at, policy_version from users')).rows;
    expect(after).toHaveLength(1);
    expect(new Date(after[0]!.consent_at).toISOString()).toBe(new Date(before.consent_at).toISOString());
    expect(after[0]!.policy_version).toBe(before.policy_version);
    // someone else with that name, or that secret under another name, is still a conflict
    expect((await join(s.app, s.deck, 'Anna', newSecret())).res.statusCode).toBe(409);
    expect(json((await join(s.app, s.deck, 'Bob', secret)).res).code).toBe('secret-in-use');
  });

  it('a reused secret answers 409 (secrets are unique)', async () => {
    const secret = newSecret();
    await join(s.app, s.deck, 'Anna', secret);
    const { res } = await join(s.app, s.deck, 'Bob', secret);
    expect(res.statusCode).toBe(409);
    expect(json(res).code).toBe('secret-in-use');
  });

  it('invalid and reserved names answer 400 with the reason', async () => {
    for (const [name, reason] of [['ab', 'too-short'], ['admin', 'reserved'], ['bad name', 'bad-chars']] as const) {
      const { res } = await join(s.app, s.deck, name);
      expect(res.statusCode, name).toBe(400);
      expect(json(res)).toMatchObject({ code: 'invalid-username', reason });
    }
  });

  it('a different deck id is refused with a clear code that names the active deck', async () => {
    const { res } = await join(s.app, s.deck, 'Anna', newSecret(), { deckId: 'some-old-deck' });
    expect(res.statusCode).toBe(409);
    expect(json(res)).toMatchObject({ code: 'deck-mismatch', activeDeckId: s.deck.manifest.deckId });
  });

  it('rejects unknown fields and bad policy versions (zod strict)', async () => {
    const { res } = await join(s.app, s.deck, 'Anna', newSecret(), { isAdmin: true });
    expect(res.statusCode).toBe(400);
    const bad = await join(s.app, s.deck, 'Bob', newSecret(), { policyVersion: 'has spaces!' });
    expect(bad.res.statusCode).toBe(400);
  });
});

describe('/api/me', () => {
  it('needs a known secret: missing, malformed and unknown all answer 401 alike', async () => {
    for (const headers of [{}, { authorization: 'Bearer nope' }, { authorization: `Bearer ${newSecret()}` }, { authorization: `Basic ${newSecret()}` }]) {
      const res = await s.app.inject({ method: 'GET', url: '/api/me', headers });
      expect(res.statusCode).toBe(401);
      expect(json(res).code).toBe('unauthorized');
    }
  });

  it('shows the profile, and PATCH hides and restores the player', async () => {
    const p = await joinOk(s.app, s.deck, 'Anna');
    const me = json(await s.app.inject({ method: 'GET', url: '/api/me', headers: bearer(p.secret) }));
    expect(me).toMatchObject({ username: 'Anna', visible: true, policyVersion: '2026-12', rev: 0, stats: null, rank: null, badges: [] });
    expect(JSON.stringify(me)).not.toMatch(/secret|hash|"id"/i);

    const hide = await s.app.inject({ method: 'PATCH', url: '/api/me', headers: bearer(p.secret), payload: { visible: false } });
    expect(json(hide)).toEqual({ username: 'Anna', visible: false });
    expect(json(await s.app.inject({ method: 'GET', url: '/api/me', headers: bearer(p.secret) })).visible).toBe(false);
    const show = await s.app.inject({ method: 'PATCH', url: '/api/me', headers: bearer(p.secret), payload: { visible: true } });
    expect(json(show).visible).toBe(true);

    const bad = await s.app.inject({ method: 'PATCH', url: '/api/me', headers: bearer(p.secret), payload: { visible: 'no' } });
    expect(bad.statusCode).toBe(400);
  });

  it('DELETE answers 204, removes the secret, and frees the name', async () => {
    const p = await joinOk(s.app, s.deck, 'Anna');
    const del = await s.app.inject({ method: 'DELETE', url: '/api/me', headers: bearer(p.secret) });
    expect(del.statusCode).toBe(204);
    expect(del.body).toBe('');
    expect((await s.app.inject({ method: 'GET', url: '/api/me', headers: bearer(p.secret) })).statusCode).toBe(401);
    expect((await available('Anna')).available).toBe(true);
    expect((await rowCounts(s.db)).users).toBe(0);
  });
});
