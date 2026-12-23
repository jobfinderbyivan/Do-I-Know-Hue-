/**
 * The same politeness rules, but with the REAL `fetch` talking to a throw-away HTTP server on 127.0.0.1 (no other host is
 * contacted). Covers what the in-memory tests cannot: real headers, manual redirect handling, real Response bodies.
 * The clock and sleeping are still fake, so the test does not wait.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PoliteFetcher } from './http';
import { fakeClock } from './synthetic-site';

let server: Server;
let base: string;
let dir: string;
const seen: { path: string; ua: string | undefined; at: number }[] = [];
const hits = new Map<string, number>();

const handler = (req: IncomingMessage, res: ServerResponse): void => {
  const path = req.url ?? '/';
  seen.push({ path, ua: req.headers['user-agent'], at: Date.now() });
  hits.set(path, (hits.get(path) ?? 0) + 1);
  const n = hits.get(path)!;
  if (path === '/robots.txt') res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *\nDisallow: /private/\n');
  else if (path === '/ok') res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<html><body><h1>Caf\u00e9 \u2013 ok</h1></body></html>');
  else if (path === '/moved') res.writeHead(302, { location: '/ok' }).end();
  else if (path === '/throttled') (n === 1 ? res.writeHead(429, { 'retry-after': '3' }).end('slow down') : res.writeHead(200, { 'content-type': 'text/html' }).end('<html><body>fine</body></html>'));
  else if (path === '/forbidden') res.writeHead(403).end('no');
  else res.writeHead(404, { 'content-type': 'text/html' }).end('<html><body>missing</body></html>');
};

beforeAll(async () => {
  server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  dir = mkdtempSync(join(tmpdir(), 'orcn-local-'));
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

describe('PoliteFetcher with the real fetch against a local server', () => {
  const make = (sub: string) => {
    const clock = fakeClock();
    return { clock, f: new PoliteFetcher({ baseUrl: base, cacheDir: join(dir, sub), userAgent: 'DoIKnowHueBot/0.1 (+test)', sleep: clock.sleep, now: clock.now }) };
  };

  it('sends the identifying User-Agent, reads text bodies as UTF-8, follows a same-site redirect and caches the result', async () => {
    const { f } = make('a');
    const page = await f.get('/moved');
    expect(page).toMatchObject({ status: 200, finalUrl: `${base}/ok`, redirects: [`${base}/ok`] });
    expect(page.body).toContain('Caf\u00e9 \u2013 ok');
    expect(seen.filter((s) => s.path !== '/robots.txt').every((s) => s.ua === 'DoIKnowHueBot/0.1 (+test)')).toBe(true);
    const again = make('a');
    expect((await again.f.get('/moved')).fromCache).toBe(true);
  });

  it('fetches robots.txt before anything else and never requests a disallowed path', async () => {
    const { f } = make('b');
    await f.get('/ok');
    expect(seen.find((s) => s.path === '/robots.txt')).toBeDefined();
    await expect(f.get('/private/x')).rejects.toThrow(/robots\.txt disallows/);
    expect(hits.get('/private/x')).toBeUndefined();
  });

  it('retries a real 429 after its Retry-After, and aborts on a real 403', async () => {
    const { f, clock } = make('c');
    expect((await f.get('/throttled')).status).toBe(200);
    expect(clock.sleeps.some((s) => s >= 3000)).toBe(true);
    await expect(f.get('/forbidden')).rejects.toMatchObject({ kind: 'access-denied' });
    expect(hits.get('/forbidden')).toBe(1);
  });

  it('caches a 404 so a resumed run does not ask again', async () => {
    const { f } = make('d');
    expect((await f.get('/nothing-here')).status).toBe(404);
    const n = hits.get('/nothing-here');
    expect((await make('d').f.get('/nothing-here')).fromCache).toBe(true);
    expect(hits.get('/nothing-here')).toBe(n);
  });
});
