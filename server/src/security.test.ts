import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { addDays } from '@shared';
import { makeTinyDeck } from '../../shared/__fixtures__/reference-deck';
import { afterAll, describe, expect, it } from 'vitest';
import { ADDRESS_WRITES_PER_MINUTE, GLOBAL_JOINS_PER_HOUR } from './app';
import { START, bearer, handBody, join as joinRequest, joinOk, json, newSecret, put, rowCounts, startServer, type TestServer } from './test-helpers';

const servers: TestServer[] = [];
async function server(opts: Parameters<typeof startServer>[0] = {}): Promise<TestServer> {
  const s = await startServer(opts);
  servers.push(s);
  return s;
}
afterAll(async () => {
  for (const s of servers) await s.close();
});

describe('rate limits (section 9) with client addresses kept in memory only', () => {
  it('join: 5 per hour per client address, then 429 with a retry hint; another address is unaffected', async () => {
    const s = await server({ rateLimit: {} });
    const join = (i: number, ip: string) =>
      s.app.inject({
        method: 'POST',
        url: '/api/join',
        headers: { 'x-forwarded-for': ip },
        payload: { username: `Player${i}`, secret: newSecret(), consent: true, policyVersion: 'v1', deckId: s.deck.manifest.deckId },
      });
    for (let i = 1; i <= 5; i++) expect((await join(i, '198.51.100.1')).statusCode, `join ${i}`).toBe(201);
    const sixth = await join(6, '198.51.100.1');
    expect(sixth.statusCode).toBe(429);
    expect(json(sixth)).toMatchObject({ code: 'rate-limited' });
    expect(json(sixth).retryAfterSeconds).toBeGreaterThan(0);
    expect(Number(sixth.headers['retry-after'])).toBeGreaterThan(0);
    expect((await rowCounts(s.db)).users).toBe(5); // the refused request created nothing
    expect((await join(7, '198.51.100.2')).statusCode).toBe(201); // trustProxy: the address comes from X-Forwarded-For
  });

  it('username check: 30 per minute; leaderboard: 60 per minute', async () => {
    const s = await server({ rateLimit: {} });
    const check = () => s.app.inject({ method: 'GET', url: '/api/username/available?name=someone' });
    for (let i = 0; i < 30; i++) expect((await check()).statusCode).toBe(200);
    expect((await check()).statusCode).toBe(429);
    const board = () => s.app.inject({ method: 'GET', url: '/api/leaderboard' });
    for (let i = 0; i < 60; i++) expect((await board()).statusCode).toBe(200);
    expect((await board()).statusCode).toBe(429);
  });

  it('sync: limited per user, not per address', async () => {
    const s = await server({ rateLimit: { sync: { max: 2, windowMs: 60_000 }, join: { max: 100, windowMs: 60_000 } } });
    s.clock.setDay(addDays(START, 40));
    const a = await joinOk(s.app, s.deck, 'Aaron');
    const b = await joinOk(s.app, s.deck, 'Bella');
    const body = handBody(s.deck, [1], { today: s.clock.day() });
    expect((await put(s.app, a.secret, body)).statusCode).toBe(200);
    expect((await put(s.app, a.secret, { ...body, rev: 1 })).statusCode).toBe(200);
    const third = await put(s.app, a.secret, { ...body, rev: 2 });
    expect(third.statusCode).toBe(429);
    expect(json(third).code).toBe('rate-limited');
    expect((await put(s.app, b.secret, body)).statusCode).toBe(200); // same address, another user
  });
});

describe('/health', () => {
  it('is 200 {ok:true} while the database answers and 503 once it does not', async () => {
    const s = await server();
    const ok = await s.app.inject({ method: 'GET', url: '/health' });
    expect(ok.statusCode).toBe(200);
    expect(json(ok)).toEqual({ ok: true });
    await s.db.close();
    const down = await s.app.inject({ method: 'GET', url: '/health' });
    expect(down.statusCode).toBe(503);
    expect(json(down)).toEqual({ ok: false });
  });

  it('a database failure elsewhere is a clean 500 without internals', async () => {
    const s = await server();
    await s.db.close();
    const res = await s.app.inject({ method: 'GET', url: '/api/leaderboard' });
    expect(res.statusCode).toBe(500);
    expect(json(res)).toEqual({ code: 'internal', message: 'Something went wrong on the server.' });
  });
});

describe('privacy: no client address anywhere in the database, no secret in the logs', () => {
  it('stores no IP address after join, sync, hide and badge requests from a known address', async () => {
    const s = await server();
    s.clock.setDay(addDays(START, 40));
    const ips = { socket: '203.0.113.77', forwarded: '198.51.100.9' };
    const headers = { 'x-forwarded-for': ips.forwarded, 'user-agent': 'TestAgent/1.0 (secret-ua-marker)', 'x-real-ip': ips.forwarded };
    const secret = newSecret();
    const j = await s.app.inject({ method: 'POST', url: '/api/join', remoteAddress: ips.socket, headers, payload: { username: 'Anna', secret, consent: true, policyVersion: 'v1', deckId: s.deck.manifest.deckId } });
    expect(j.statusCode).toBe(201);
    const sync = await s.app.inject({ method: 'PUT', url: '/api/sync', remoteAddress: ips.socket, headers: { ...headers, ...bearer(secret) }, payload: handBody(s.deck, [1, 2, 3], { today: s.clock.day() }) });
    expect(sync.statusCode, sync.body).toBe(200);
    await s.app.inject({ method: 'PATCH', url: '/api/me', remoteAddress: ips.socket, headers: { ...headers, ...bearer(secret) }, payload: { visible: false } });
    await s.app.inject({ method: 'GET', url: '/api/leaderboard', remoteAddress: ips.socket, headers });

    const dump = JSON.stringify({
      users: (await s.db.query('select * from users')).rows,
      progress: (await s.db.query('select * from progress')).rows,
      stats: (await s.db.query('select * from stats')).rows,
      badges: (await s.db.query('select * from badges')).rows,
      migrations: (await s.db.query('select * from schema_migrations')).rows,
    });
    for (const needle of [ips.socket, ips.forwarded, 'secret-ua-marker', 'TestAgent']) expect(dump).not.toContain(needle);
    const cols = (await s.db.query<{ table_name: string; column_name: string }>(`select table_name, column_name from information_schema.columns where table_schema = 'public'`)).rows;
    expect(cols.length).toBeGreaterThan(30);
    expect(cols.filter((c) => /(^|_)(ip|addr|address|agent|email|host)(_|$)|remote/i.test(c.column_name))).toEqual([]);
  });

  it('the Authorization header (the device secret) never appears in the log, at debug level too', async () => {
    const lines: string[] = [];
    const stream = { write: (chunk: string) => void lines.push(chunk) };
    const s = await server({ logger: { level: 'debug', stream } });
    s.clock.setDay(addDays(START, 40));
    const secret = newSecret();
    await s.app.inject({ method: 'POST', url: '/api/join', headers: { 'x-forwarded-for': '198.51.100.9' }, payload: { username: 'Anna', secret, consent: true, policyVersion: 'v1', deckId: s.deck.manifest.deckId } });
    const body = handBody(s.deck, [1, 2], { today: s.clock.day() });
    await put(s.app, secret, body);
    await s.app.inject({ method: 'GET', url: '/api/me', headers: bearer(secret) });
    await s.app.inject({ method: 'GET', url: `/api/leaderboard?board=daily`, headers: bearer(secret) });
    await s.db.close();
    await s.app.inject({ method: 'GET', url: '/api/me', headers: bearer(secret) }); // a 500 is logged too
    const log = lines.join('');
    expect(lines.length).toBeGreaterThan(8);
    expect(log).toContain('request headers'); // the debug line that shows headers exists...
    expect(log).toContain('[Redacted]'); // ...and the authorization value in it is censored
    expect(log).not.toContain(secret);
    const digest = createHash('sha256').update(secret).digest();
    expect(log).not.toContain(digest.toString('hex'));
    expect(log).not.toContain(digest.toString('base64'));
    expect(log).not.toContain(digest.toString('base64url'));
    expect(log).not.toContain('198.51.100.9'); // no client addresses in logs either
    expect(log).not.toMatch(/remoteAddress/);
    expect(log).not.toContain('Bearer');
  });
});

describe('security headers', () => {
  it('sends a strict Content-Security-Policy (self only, data: and blob: images, no inline script) on every response', async () => {
    const s = await server();
    for (const url of ['/health', '/api/leaderboard', '/nope']) {
      const res = await s.app.inject({ method: 'GET', url });
      const csp = res.headers['content-security-policy'] as string;
      expect(csp, url).toBeTruthy();
      for (const d of ["default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data: blob:", "font-src 'self'", "connect-src 'self'", "object-src 'none'", "frame-ancestors 'none'", "base-uri 'self'"]) {
        expect(csp, `${url}: ${d}`).toContain(d);
      }
      expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|\*|http:|https:/);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['referrer-policy']).toBeTruthy();
      expect(res.headers['x-powered-by']).toBeUndefined();
    }
  });

  it('API and health answers are never cached', async () => {
    const s = await server();
    for (const url of ['/health', '/api/leaderboard', '/api/username/available?name=abc']) {
      expect((await s.app.inject({ method: 'GET', url })).headers['cache-control'], url).toBe('no-store');
    }
  });
});

describe('static front end', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hue-static-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Do I Know Hue</title><div id="root"></div>');
  writeFileSync(join(dir, 'assets', 'index-a1b2c3d4.js'), 'console.log("app");');
  writeFileSync(join(dir, 'sw.js'), '// service worker');
  writeFileSync(join(dir, 'manifest.webmanifest'), '{}');
  const deck = makeTinyDeck(5);
  writeFileSync(join(dir, 'deck.json'), JSON.stringify({ manifest: deck.manifest, cards: deck.cards.map((c) => [c.id, c.name, c.hex, c.tier, c.fam]) }));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('serves files with the right cache policy: immutable hashed assets, no-cache index and sw.js, short cache and ETag for deck.json', async () => {
    const s = await server({ staticDir: dir });
    const asset = await s.app.inject({ method: 'GET', url: '/assets/index-a1b2c3d4.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(asset.body).toContain('console.log');
    for (const url of ['/', '/index.html', '/sw.js']) {
      const res = await s.app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(200);
      expect(res.headers['cache-control'], url).toBe('no-cache');
    }
    const first = await s.app.inject({ method: 'GET', url: '/deck.json' });
    expect(first.statusCode).toBe(200);
    expect(first.headers['cache-control']).toBe('public, max-age=300');
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();
    const again = await s.app.inject({ method: 'GET', url: '/deck.json', headers: { 'if-none-match': etag } });
    expect(again.statusCode).toBe(304);
    expect((await s.app.inject({ method: 'GET', url: '/manifest.webmanifest' })).headers['cache-control']).toBe('public, max-age=3600');
  });

  it('single-page-app fallback for client routes, but real 404s for missing files and unknown API routes', async () => {
    const s = await server({ staticDir: dir });
    for (const url of ['/stats', '/leaderboard/weekly', '/some/deep/route?x=1']) {
      const res = await s.app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/html/);
      expect(res.body).toContain('<div id="root">');
      expect(res.headers['cache-control']).toBe('no-cache');
    }
    for (const url of ['/assets/missing-ffff.js', '/favicon.ico', '/api/nope', '/api/leaderboard/extra', '/health/extra']) {
      const res = await s.app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(404);
      expect(res.headers['content-type'], url).toMatch(/json/);
      expect(json(res).code).toBe('not-found');
    }
    expect((await s.app.inject({ method: 'POST', url: '/stats' })).statusCode).toBe(404); // the fallback is for GET and HEAD only
    expect((await s.app.inject({ method: 'GET', url: '/verify/' })).statusCode).toBe(404); // no serial: never the app shell
  });

  it('a missing static directory means API only, without crashing', async () => {
    const s = await server({ staticDir: join(dir, 'does-not-exist') });
    expect((await s.app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
    expect((await s.app.inject({ method: 'GET', url: '/stats' })).statusCode).toBe(404);
  });
});

describe('delete removes every row', () => {
  it('DELETE /api/me leaves no row about the player in any table, and leaves other players alone', async () => {
    const s = await server();
    s.clock.setDay(addDays(START, 70));
    const keep = await joinOk(s.app, s.deck, 'Keeper');
    const gone = await joinOk(s.app, s.deck, 'Goner');
    const day = s.clock.day();
    const full = Array.from({ length: 20 }, () => 5);
    for (const p of [keep, gone]) expect((await put(s.app, p.secret, handBody(s.deck, full, { today: day, first: addDays(day, -45) }))).statusCode).toBe(200);
    expect((await s.app.inject({ method: 'POST', url: '/api/badge', headers: bearer(gone.secret), payload: { style: 'neon' } })).statusCode).toBe(201);
    expect((await s.app.inject({ method: 'POST', url: '/api/badge', headers: bearer(keep.secret), payload: { style: 'neon' } })).statusCode).toBe(201);
    const before = await rowCounts(s.db);
    expect(before).toMatchObject({ users: 2, progress: 2, stats: 2, badges: 2 });

    expect((await s.app.inject({ method: 'DELETE', url: '/api/me', headers: bearer(gone.secret) })).statusCode).toBe(204);
    const after = await rowCounts(s.db);
    expect(after).toMatchObject({ users: 1, progress: 1, stats: 1, badges: 1 });
    expect(after.schema_migrations).toBe(before.schema_migrations);
    const name = JSON.stringify({
      u: (await s.db.query('select * from users')).rows,
      s: (await s.db.query('select * from stats')).rows,
      p: (await s.db.query('select * from progress')).rows,
      b: (await s.db.query('select * from badges')).rows,
    });
    expect(name).not.toContain('Goner');
    expect(name).not.toContain('goner');
    expect((await s.app.inject({ method: 'GET', url: '/api/leaderboard' })).json().total).toBe(1);

    expect((await s.app.inject({ method: 'DELETE', url: '/api/me', headers: bearer(keep.secret) })).statusCode).toBe(204);
    for (const [table, n] of Object.entries(await rowCounts(s.db))) if (table !== 'schema_migrations') expect(n, table).toBe(0);
  });

  it('a second delete with the same secret is a 401, not a crash', async () => {
    const s = await server();
    const p = await joinOk(s.app, s.deck, 'Once');
    expect((await s.app.inject({ method: 'DELETE', url: '/api/me', headers: bearer(p.secret) })).statusCode).toBe(204);
    expect((await s.app.inject({ method: 'DELETE', url: '/api/me', headers: bearer(p.secret) })).statusCode).toBe(401);
    expect((await joinRequest(s.app, s.deck, 'Once')).res.statusCode).toBe(201); // the name is free again
  });
});

describe('rate-limit bucket of a client address', () => {
  it('IPv6 addresses are counted per /64 block, IPv4 per address', async () => {
    const { clientKey } = await import('./context');
    expect(clientKey('198.51.100.1')).toBe('198.51.100.1');
    expect(clientKey('::ffff:198.51.100.1')).toBe('::ffff:198.51.100.1');
    expect(clientKey('2001:db8:0:42:aaaa:bbbb:cccc:dddd')).toBe('2001:0db8:0000:0042::/64');
    expect(clientKey('2001:db8:0:42:1:2:3:4')).toBe(clientKey('2001:db8:0:42::9'));
    expect(clientKey('2001:db8:0:43::1')).not.toBe(clientKey('2001:db8:0:42::1'));
    expect(clientKey('fe80::1%eth0')).toBe('fe80:0000:0000:0000::/64');
    expect(clientKey('::1')).toBe('0000:0000:0000:0000::/64');
  });
});


describe('safety nets that do not depend on the proxy header being right', () => {
  it('the service-wide join ceiling stops sign-ups even when every request claims a different address', async () => {
    const s = await server({ rateLimit: {} });
    // 300 joins, each from a made-up address (5 per address would be fine): all accepted.
    let created = 0;
    for (let i = 0; i < GLOBAL_JOINS_PER_HOUR + 3; i++) {
      const r = await s.app.inject({
        method: 'POST',
        url: '/api/join',
        headers: { 'x-forwarded-for': `${(i % 250) + 1}.${Math.floor(i / 250) + 1}.9.9` },
        payload: { username: `Flood${i}`, secret: newSecret(), consent: true, policyVersion: 'v1', deckId: s.deck.manifest.deckId },
      });
      if (r.statusCode === 201) created++;
      else {
        expect(r.statusCode, `join ${i}`).toBe(429);
        expect(json(r)).toMatchObject({ code: 'rate-limited' });
        expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
      }
    }
    expect(created).toBe(GLOBAL_JOINS_PER_HOUR);
  });

  it('sync and badge requests are counted per address BEFORE the body is read, whatever bearer they carry', async () => {
    const s = await server({ rateLimit: {} });
    const hit = (i: number) =>
      s.app.inject({ method: 'PUT', url: '/api/sync', headers: { authorization: `Bearer ${newSecret()}`, 'content-type': 'application/json' }, payload: '{"junk":' + i + '}' });
    const codes: number[] = [];
    for (let i = 0; i < ADDRESS_WRITES_PER_MINUTE + 5; i++) codes.push((await hit(i)).statusCode);
    expect(codes.slice(0, ADDRESS_WRITES_PER_MINUTE).filter((c) => c === 429)).toEqual([]);
    expect(codes.slice(ADDRESS_WRITES_PER_MINUTE)).toEqual([429, 429, 429, 429, 429]);
  });

  it('the serial insert pattern: a taken serial is skipped without aborting the transaction', async () => {
    const s = await server();
    const me = await joinOk(s.app, s.deck, 'SerialOwner');
    const row = await s.db.query<{ id: string }>('select id::text as id from users where username_key = $1', ['serialowner']);
    const userId = row.rows[0]!.id;
    const sql = `insert into badges (serial, user_id, style, colors_memorized, deck_size, memory_span_days, deck_id, deck_name, display_name, issued_at, signature)
                 values ($1, $2, 'classic', 1, 1, 0, 'd', 'n', 'x', now(), 'sig') on conflict (serial) do nothing returning serial`;
    await s.db.transaction(async (tx) => {
      expect((await tx.query(sql, ['HUE-AAAA-AAAA', userId])).rows).toHaveLength(1);
      expect((await tx.query(sql, ['HUE-AAAA-AAAA', userId])).rows).toHaveLength(0); // no error, transaction still usable
      expect((await tx.query(sql, ['HUE-BBBB-BBBB', userId])).rows).toHaveLength(1);
    });
    void me;
  });
});
