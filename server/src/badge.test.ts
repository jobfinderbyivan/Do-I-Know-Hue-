import { createHash } from 'node:crypto';
import { addDays, deriveStats, type Progress } from '@shared';
import { makeTinyDeck } from '../../shared/__fixtures__/reference-deck';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app';
import { SERIAL_PATTERN, signBadge } from './crypto';
import { START, SIGNING_KEY, bearer, handBody, joinOk, json, playHonest, put, rowCounts, startServer, syncBody, type Player, type TestServer } from './test-helpers';

let s: TestServer;
let anna: Player; // reaches Level 3
let early: Player; // does not
let final: Progress;
const DAYS = 70;

beforeAll(async () => {
  s = await startServer({ deck: makeTinyDeck(12), publicUrl: 'https://hue.example.com' });
  anna = await joinOk(s.app, s.deck, 'Anna_Blue');
  early = await joinOk(s.app, s.deck, 'Early');
  // Anna plays a perfect game for 70 days and syncs every ten days; Level 3 needs 30 days from the first answer.
  final = await playHonest(s.deck, DAYS, 1, 3, async (progress, today, d) => {
    if (d % 10 !== 0 && d !== DAYS - 1) return;
    s.clock.setDay(today);
    const res = await put(s.app, anna.secret, syncBody(progress, s.deck, { today, rev: 0, full: true }));
    expect(res.statusCode, `day ${d}: ${res.body}`).toBe(200);
    if (d === 10) {
      // Early syncs a copy of day 10 (Level 3 is out of reach there) and then stays behind.
      const e = await put(s.app, early.secret, syncBody(progress, s.deck, { today, rev: 0, full: true }));
      expect(e.statusCode).toBe(200);
      expect(json(e).levels.level3).toBe(false);
    }
  });
});
afterAll(() => s.close());

const post = (p: Player, payload: unknown) => s.app.inject({ method: 'POST', url: '/api/badge', headers: bearer(p.secret), payload: payload as Record<string, unknown> });
const rowOf = async (serial: string) => (await s.db.query<Record<string, any>>('select b.*, b.user_id::text as uid from badges b where serial = $1', [serial])).rows[0]!;

describe('POST /api/badge: only when the server\'s own count shows Level 3', () => {
  it('refuses before Level 3 (403) and stores nothing', async () => {
    const res = await post(early, { style: 'classic' });
    expect(res.statusCode).toBe(403);
    expect(json(res).code).toBe('level-3-required');
    expect((await rowCounts(s.db)).badges).toBe(0);
    // a joined player who never synced is refused too
    const nobody = await joinOk(s.app, s.deck, 'Nobody');
    expect((await post(nobody, { style: 'classic' })).statusCode).toBe(403);
  });

  it('needs the secret and a known style', async () => {
    expect((await s.app.inject({ method: 'POST', url: '/api/badge', payload: { style: 'classic' } })).statusCode).toBe(401);
    expect((await post(anna, { style: 'gold-plated' })).statusCode).toBe(400);
    expect((await post(anna, {})).statusCode).toBe(400);
  });

  it('the server does not believe its own stats table: a row edited to say Level 3 does not help', async () => {
    await s.db.query(`update stats set level = 3, out3 = deck_size where user_id = (select id from users where username = 'Early')`);
    expect((await post(early, { style: 'neon' })).statusCode).toBe(403);
    expect((await rowCounts(s.db)).badges).toBe(0);
  });

  it('issues a serial and an honest certificate once the recomputed state is Level 3', async () => {
    const mine = deriveStats(final, s.deck, addDays(START, DAYS - 1));
    expect(mine.levels.level3).toBe(true);
    s.clock.setDay(addDays(START, DAYS - 1));
    const res = await post(anna, { style: 'regal' });
    expect(res.statusCode, res.body).toBe(201);
    const b = json(res);
    expect(b.serial).toMatch(SERIAL_PATTERN);
    expect(b).toMatchObject({
      style: 'regal',
      title: 'Certified Color Knower',
      displayName: 'Anna_Blue',
      colorsMemorized: 12,
      deckSize: 12,
      deckName: 'Provisional deck, 12 colors',
      memorySpanDays: mine.memorySpanDays,
      issuedAt: `${addDays(START, DAYS - 1)}T12:00:00.000Z`,
      verifyPath: `/verify/${b.serial}`,
      verifyUrl: `https://hue.example.com/verify/${b.serial}`,
    });
    expect(b.memorySpanDays).toBeGreaterThanOrEqual(16);
    expect(JSON.stringify(b)).not.toMatch(/official/i);
    const row = await rowOf(b.serial);
    expect(row).toMatchObject({ style: 'regal', colors_memorized: 12, deck_size: 12, deck_id: s.deck.manifest.deckId, display_name: 'Anna_Blue' });
    // the signature is the HMAC-SHA256 from section 9 over serial|userId|colors|span|deckId|issuedAt
    const expected = signBadge({ serial: b.serial, userId: row.uid, colors: 12, memorySpanDays: b.memorySpanDays, deckId: s.deck.manifest.deckId, issuedAt: new Date(row.issued_at) }, SIGNING_KEY);
    expect(row.signature).toBe(expected);
  });

  it('a display name must pass the username rules because it is printed on a public page', async () => {
    const bad = await post(anna, { style: 'classic', displayName: 'Dr Who <b>' });
    expect(bad.statusCode).toBe(400);
    expect(json(bad).code).toBe('bad-display-name');
    expect((await post(anna, { style: 'classic', displayName: 'admin' })).statusCode).toBe(400);
    // somebody else's name cannot be printed on your certificate
    const taken = await post(anna, { style: 'classic', displayName: 'early' });
    expect(taken.statusCode).toBe(400);
    expect(json(taken).code).toBe('display-name-taken');
    // your own name in another capitalisation is fine
    expect((await post(anna, { style: 'classic', displayName: 'ANNA_BLUE' })).statusCode).toBe(201);
    const ok = await post(anna, { style: 'minimal', displayName: 'Anna_B' });
    expect(ok.statusCode).toBe(201);
    expect(json(ok).displayName).toBe('Anna_B');
  });

  it('at most 20 certificates per player', async () => {
    let last = 0;
    for (let i = 0; i < 25; i++) {
      last = (await post(anna, { style: 'retro' })).statusCode;
      if (last !== 201) break;
    }
    expect(last).toBe(409);
    const n = (await s.db.query<{ n: number }>(`select count(*)::int as n from badges`)).rows[0]!.n;
    expect(n).toBe(20);
  });
});

describe('verification', () => {
  let serial: string;
  beforeAll(async () => {
    serial = (await s.db.query<{ serial: string }>(`select serial from badges where style = 'regal'`)).rows[0]!.serial;
  });

  it('GET /api/verify/:serial recomputes the signature and shows only the honest fields', async () => {
    const res = await s.app.inject({ method: 'GET', url: `/api/verify/${serial}` });
    expect(res.statusCode).toBe(200);
    const v = json(res);
    expect(v).toMatchObject({ valid: true, serial, title: 'Certified Color Knower', displayName: 'Anna_Blue', colorsMemorized: 12, deckSize: 12, deckName: 'Provisional deck, 12 colors', style: 'regal' });
    expect(Object.keys(v).sort()).toEqual(['colorsMemorized', 'deckName', 'deckSize', 'displayName', 'issuedAt', 'memorySpanDays', 'serial', 'style', 'title', 'valid']);
    expect(JSON.stringify(v)).not.toMatch(/secret|hash|user_?id|signature/i);
    // the serial is looked up case-blind and trimmed
    expect((await s.app.inject({ method: 'GET', url: `/api/verify/${serial.toLowerCase()}` })).statusCode).toBe(200);
  });

  it('GET /verify/:serial is a self-contained HTML page whose style is allowed by hash, not by unsafe-inline', async () => {
    const res = await s.app.inject({ method: 'GET', url: `/verify/${serial}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    const html = res.body;
    expect(html).toContain('Certified Color Knower');
    expect(html).toContain(serial);
    expect(html).toContain('Anna_Blue');
    expect(html).toMatch(/12 of 12/);
    expect(html).toMatch(/Memory span<\/dt><dd>\d+ days?</);
    expect(html).toContain('Provisional deck, 12 colors');
    expect(html).toContain(`${addDays(START, DAYS - 1)}`);
    expect(html).toMatch(/plain list/);
    expect(html).toMatch(/recalled correctly five times in a row/);
    expect(html).not.toMatch(/official/i); // section 6: never "official"
    expect(html).not.toMatch(/no cards for a month/i); // the honesty rule of section 5
    // no scripts, no external assets of any kind
    expect(html).not.toMatch(/<script|<link|<img|<iframe|src=|href=|https?:\/\/|@import|url\(/i);
    const csp = res.headers['content-security-policy'] as string;
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;
    expect(csp).toContain(`style-src 'sha256-${createHash('sha256').update(style).digest('base64')}'`);
    expect(csp).toMatch(/default-src 'none'/);
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval/);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('page text is HTML-escaped (the display name is player-chosen)', async () => {
    await s.db.query(`update badges set display_name = $1 where serial = $2`, ['<b>x</b>&"', serial]);
    const html = (await s.app.inject({ method: 'GET', url: `/verify/${serial}` })).body;
    await s.db.query(`update badges set display_name = 'Anna_Blue' where serial = $1`, [serial]);
    // display_name is not covered by the signature (section 9), so the page still verifies; what matters is the escaping
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;&amp;&quot;');
    expect(html).not.toContain('<b>x</b>');
  });

  it('an unknown or malformed serial is 404 (a mistyped or tampered serial fails)', async () => {
    const flipped = serial.slice(0, -1) + (serial.endsWith('A') ? 'B' : 'A');
    for (const bad of [flipped, 'HUE-AAAA-AAAA', 'nonsense', 'HUE-0000-1111', '../etc/passwd']) {
      const api = await s.app.inject({ method: 'GET', url: `/api/verify/${encodeURIComponent(bad)}` });
      expect(api.statusCode, bad).toBe(404);
      expect(json(api)).toEqual({ valid: false, reason: 'unknown-serial' });
      const page = await s.app.inject({ method: 'GET', url: `/verify/${encodeURIComponent(bad)}` });
      expect(page.statusCode, bad).toBe(404);
      expect(page.body).toContain('Not verified');
    }
  });

  it('a database value changed after issuing fails the signature check (409), and the page says so', async () => {
    const original = await rowOf(serial);
    const attacks: Array<[string, string, unknown]> = [
      ['colors_memorized', 'colors_memorized = $1', 11],
      ['memory_span_days', 'memory_span_days = $1', original.memory_span_days + 100],
      ['issued_at', 'issued_at = $1::timestamptz', '2020-01-01T00:00:00.000Z'],
      ['deck_id', 'deck_id = $1', 'other-deck-id'],
      ['user_id', `user_id = (select id from users where username = $1)`, 'Early'],
      ['signature', 'signature = $1', 'A'.repeat(43)],
    ];
    for (const [label, assignment, value] of attacks) {
      await s.db.query(`update badges set ${assignment} where serial = '${serial}'`, [value]);
      const api = await s.app.inject({ method: 'GET', url: `/api/verify/${serial}` });
      expect(api.statusCode, label).toBe(409);
      expect(json(api)).toEqual({ valid: false, reason: 'signature-mismatch' });
      const page = await s.app.inject({ method: 'GET', url: `/verify/${serial}` });
      expect(page.statusCode, label).toBe(409);
      expect(page.body).toContain('Not verified');
      expect(page.body).not.toContain('Signature checked: valid');
      await s.db.query(
        'update badges set colors_memorized = $1, memory_span_days = $2, issued_at = $3::timestamptz, deck_id = $4, user_id = $5::uuid, signature = $6 where serial = $7',
        [original.colors_memorized, original.memory_span_days, new Date(original.issued_at).toISOString(), original.deck_id, original.uid, original.signature, serial],
      );
    }
    expect((await s.app.inject({ method: 'GET', url: `/api/verify/${serial}` })).statusCode).toBe(200); // restored
  });

  it('a different signing key (a rotated or guessed key) verifies nothing', async () => {
    const other = await buildApp({ db: s.db, deck: s.deck, signingKey: 'a-completely-different-key-0123456789ab', now: s.clock.now, rateLimit: false, staticDir: null });
    try {
      const res = await other.inject({ method: 'GET', url: `/api/verify/${serial}` });
      expect(res.statusCode).toBe(409);
    } finally {
      await other.close();
    }
  });

  it('a hidden player\'s name is not shown on the public page', async () => {
    await s.app.inject({ method: 'PATCH', url: '/api/me', headers: bearer(anna.secret), payload: { visible: false } });
    const html = (await s.app.inject({ method: 'GET', url: `/verify/${serial}` })).body;
    expect(html).not.toContain('Anna_Blue');
    expect(html).toContain('hidden their name');
    expect(json(await s.app.inject({ method: 'GET', url: `/api/verify/${serial}` })).displayName).toBeNull();
    await s.app.inject({ method: 'PATCH', url: '/api/me', headers: bearer(anna.secret), payload: { visible: true } });
  });

  it('deleting the account deletes the certificates: the serial stops verifying', async () => {
    const throwaway = await joinOk(s.app, s.deck, 'Throwaway');
    // give the throwaway player the same perfect history (a hand-built Level 3 with a legal 30-day span)
    const day = addDays(START, DAYS - 1);
    const res = await put(s.app, throwaway.secret, handBody(s.deck, Array.from({ length: 12 }, () => 5), { today: day, first: addDays(day, -45) }));
    expect(res.statusCode, res.body).toBe(200);
    const made = json(await post(throwaway, { style: 'playful' }));
    expect(made.serial).toMatch(SERIAL_PATTERN);
    expect((await s.app.inject({ method: 'GET', url: `/api/verify/${made.serial}` })).statusCode).toBe(200);
    expect((await s.app.inject({ method: 'DELETE', url: '/api/me', headers: bearer(throwaway.secret) })).statusCode).toBe(204);
    expect((await s.app.inject({ method: 'GET', url: `/api/verify/${made.serial}` })).statusCode).toBe(404);
    expect((await s.app.inject({ method: 'GET', url: `/verify/${made.serial}` })).statusCode).toBe(404);
  });
});
