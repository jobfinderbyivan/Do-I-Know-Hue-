import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AbortCrawl, MIN_DELAY_MS, NotCached, PoliteFetcher, RequestLimitReached, RobotsDisallowed, buildUserAgent, detectBlock, parseRetryAfter } from './http';
import { SyntheticSite, fakeClock, syntheticColors } from './synthetic-site';

/** All tests here use a SYNTHETIC site and a fake clock: they prove the politeness and abort RULES, not the real site's behaviour. */
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orcn-http-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup(site = new SyntheticSite(syntheticColors(6)), extra: Partial<ConstructorParameters<typeof PoliteFetcher>[0]> = {}) {
  const clock = fakeClock();
  const times: number[] = [];
  const base = site.fetch;
  const fetchImpl = (async (...a: Parameters<typeof fetch>) => {
    times.push(clock.now());
    return base(...a);
  }) as typeof fetch;
  const fetcher = new PoliteFetcher({ baseUrl: site.origin, cacheDir: dir, userAgent: buildUserAgent(), fetchImpl, sleep: clock.sleep, now: clock.now, ...extra });
  return { site, clock, times, fetcher };
}

describe('politeness (synthetic site, fake clock)', () => {
  it('spaces consecutive requests at least 1,000 ms apart, robots.txt fetch included', async () => {
    const { fetcher, times } = setup();
    for (const p of ['/', '/terms', '/list/', '/color/', '/list/colors-by-name']) await fetcher.get(p);
    expect(times.length).toBe(6); // robots.txt + 5 pages
    for (let i = 1; i < times.length; i += 1) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(MIN_DELAY_MS);
  });

  it('cannot be configured below the 1,000 ms floor', async () => {
    const { fetcher, times } = setup(undefined, { minDelayMs: 10 });
    await fetcher.get('/');
    await fetcher.get('/terms');
    expect(fetcher.currentDelayMs).toBe(1000);
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(1000);
  });

  it('honours a longer Crawl-delay from robots.txt', async () => {
    const site = new SyntheticSite(syntheticColors(3), { robots: 'User-agent: *\nCrawl-delay: 4\n' });
    const { fetcher, times } = setup(site);
    await fetcher.get('/');
    await fetcher.get('/terms');
    expect(fetcher.currentDelayMs).toBe(4000);
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(4000);
  });

  it('never requests a path that robots.txt disallows', async () => {
    const { fetcher, site } = setup();
    await expect(fetcher.get('/admin/secret')).rejects.toBeInstanceOf(RobotsDisallowed);
    expect(site.requests.some((r) => r.url.includes('/admin/'))).toBe(false);
    expect(fetcher.stats.robotsDenied).toBe(1);
  });

  it('identifies itself with the DoIKnowHueBot/0.1 User-Agent, plus a contact when one is given', async () => {
    const a = setup();
    await a.fetcher.get('/');
    expect(a.site.requests.every((r) => r.userAgent === 'DoIKnowHueBot/0.1')).toBe(true);
    expect(buildUserAgent('me@example.org')).toBe('DoIKnowHueBot/0.1 (+me@example.org)');
    expect(buildUserAgent('a\nb (x)')).toBe('DoIKnowHueBot/0.1 (+a b x)');
  });

  it('refuses URLs on other hosts and non-http schemes', async () => {
    const { fetcher } = setup();
    await expect(fetcher.get('https://evil.test/x')).rejects.toThrow(/off-site/);
    await expect(fetcher.get('ftp://example.test/x')).rejects.toThrow(/non-http/);
  });
});

describe('retries and backoff', () => {
  it('retries a 429 after the Retry-After delay and then succeeds', async () => {
    const site = new SyntheticSite(syntheticColors(3));
    site.routes.set('/slow', (hit) => (hit === 1 ? { status: 429, headers: { 'retry-after': '7' }, body: 'slow down' } : { body: '<html><body>ok</body></html>' }));
    const { fetcher, clock } = setup(site);
    const page = await fetcher.get('/slow');
    expect(page.status).toBe(200);
    expect(clock.sleeps.some((s) => s >= 7000)).toBe(true);
    expect(fetcher.stats.retries).toBe(1);
  });

  it('backs off exponentially on 503 without Retry-After (2 s, then 4 s)', async () => {
    const site = new SyntheticSite(syntheticColors(3));
    site.routes.set('/flaky', (hit) => (hit <= 2 ? { status: 503, body: 'busy' } : { body: '<html>fine</html>' }));
    const { fetcher, clock } = setup(site);
    expect((await fetcher.get('/flaky')).status).toBe(200);
    const backoffs = clock.sleeps.filter((s) => s >= 2000);
    expect(backoffs).toEqual([2000, 4000]);
  });

  it('stops instead of sleeping when the server asks for a very long wait, and when retries run out', async () => {
    const site = new SyntheticSite(syntheticColors(3));
    site.routes.set('/long', { status: 429, headers: { 'retry-after': '86400' } });
    site.routes.set('/never', { status: 503 });
    const { fetcher } = setup(site, { maxRetries: 2 });
    await expect(fetcher.get('/long')).rejects.toMatchObject({ kind: 'rate-limited' });
    await expect(fetcher.get('/never')).rejects.toMatchObject({ kind: 'rate-limited' });
  });

  it('parses Retry-After as seconds or as an HTTP date', () => {
    expect(parseRetryAfter('120', 0)).toBe(120_000);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4_000)).toBe(6_000);
    expect(parseRetryAfter(null, 0)).toBeNull();
    expect(parseRetryAfter('soon', 0)).toBeNull();
  });

  it('aborts after several server errors in a row', async () => {
    const site = new SyntheticSite(syntheticColors(3));
    for (let i = 0; i < 6; i += 1) site.routes.set(`/e${i}`, { status: 500 });
    const { fetcher } = setup(site, { maxRetries: 0, maxConsecutiveFailures: 3 });
    expect((await fetcher.get('/e0')).status).toBe(500);
    expect((await fetcher.get('/e1')).status).toBe(500);
    await expect(fetcher.get('/e2')).rejects.toMatchObject({ kind: 'too-many-errors' });
  });
});

describe('access controls: the run stops and never tries to get around them', () => {
  const abortKind = async (setupSite: (s: SyntheticSite) => void, path = '/x'): Promise<string> => {
    const site = new SyntheticSite(syntheticColors(3));
    setupSite(site);
    const { fetcher } = setup(site);
    try {
      await fetcher.get(path);
    } catch (e) {
      expect(e).toBeInstanceOf(AbortCrawl);
      return (e as AbortCrawl).kind;
    }
    return 'no abort';
  };

  it('aborts on 401 and on 403, without retrying', async () => {
    expect(await abortKind((s) => s.routes.set('/x', { status: 401 }))).toBe('login-required');
    const site = new SyntheticSite(syntheticColors(3));
    site.routes.set('/x', { status: 403, body: 'Forbidden' });
    const { fetcher } = setup(site);
    await expect(fetcher.get('/x')).rejects.toMatchObject({ kind: 'access-denied' });
    expect(site.hits.get('/x')).toBe(1);
  });

  it('aborts on CAPTCHA and bot-challenge pages, whatever the status', async () => {
    expect(await abortKind((s) => s.routes.set('/x', { status: 200, body: '<html><head><title>Just a moment...</title></head><body><div id="cf-chl-widget"></div></body></html>' }))).toBe('captcha');
    expect(await abortKind((s) => s.routes.set('/x', { status: 503, headers: { 'cf-mitigated': 'challenge' }, body: 'x' }))).toBe('captcha');
    expect(await abortKind((s) => s.routes.set('/x', { status: 403, body: '<div class="g-recaptcha"></div>' }))).toBe('captcha');
    expect(await abortKind((s) => s.routes.set('/x', { status: 200, body: '<html><body><div class="h-captcha"></div><p>Please verify.</p></body></html>' }))).toBe('captcha');
  });

  it('does not mistake an ordinary long page that merely contains a CAPTCHA widget for a challenge', () => {
    const body = `<html><body>${'<p>A color page with plenty of real content. </p>'.repeat(80)}<form><div class="g-recaptcha"></div></form></body></html>`;
    expect(detectBlock({ status: 200, contentType: 'text/html', body, originalUrl: 'https://e.test/a', finalUrl: 'https://e.test/a', headers: new Headers() })).toBeNull();
  });

  it('aborts when a page redirects to a login page, but a color that is called "Sign In" is fine', async () => {
    expect(await abortKind((s) => {
      s.routes.set('/x', { status: 302, headers: { location: '/login?next=/x' } });
      s.routes.set('/login?next=/x', { body: '<html><body>Please log in</body></html>' });
    })).toBe('login-required');
    const site = new SyntheticSite(syntheticColors(3));
    site.routes.set('/color/sign-in', { body: '<html><body><h1>Sign In</h1></body></html>' });
    const { fetcher } = setup(site);
    expect((await fetcher.get('/color/sign-in')).status).toBe(200);
  });

  it('aborts on a redirect to another site and follows a redirect between www and the bare host', async () => {
    expect(await abortKind((s) => s.routes.set('/x', { status: 301, headers: { location: 'https://elsewhere.test/x' } }))).toBe('off-site-redirect');
    const site = new SyntheticSite(syntheticColors(3));
    site.routes.set('/moved', { status: 301, headers: { location: 'https://www.example.test/terms' } });
    const { fetcher } = setup(site);
    const page = await fetcher.get('/moved');
    expect(page.status).toBe(200);
    expect(page.redirects).toEqual(['https://www.example.test/terms']);
  });

  it('re-checks robots.txt for a redirect target', async () => {
    const site = new SyntheticSite(syntheticColors(3));
    site.routes.set('/x', { status: 302, headers: { location: '/admin/panel' } });
    const { fetcher } = setup(site);
    await expect(fetcher.get('/x')).rejects.toBeInstanceOf(RobotsDisallowed);
    expect(site.requests.some((r) => r.url.endsWith('/admin/panel'))).toBe(false);
  });

  it('classifies network failures: unreachable host, a proxy that denies the host, and TLS problems (never bypassed)', async () => {
    const make = (cause: { code?: string; message?: string }): typeof fetch => (async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause });
    }) as typeof fetch;
    const kind = async (cause: { code?: string; message?: string }): Promise<string> => {
      const clock = fakeClock();
      const f = new PoliteFetcher({ baseUrl: 'https://example.test', cacheDir: dir, userAgent: 'DoIKnowHueBot/0.1', fetchImpl: make(cause), sleep: clock.sleep, now: clock.now });
      return f.get('/').then(() => 'no abort', (e: AbortCrawl) => e.kind);
    };
    expect(await kind({ code: 'ENOTFOUND' })).toBe('unreachable');
    expect(await kind({ message: 'Proxy response (403) !== 200 when HTTP Tunneling' })).toBe('blocked');
    expect(await kind({ code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' })).toBe('unreachable');
  });
});

describe('cache, offline mode and request cap', () => {
  it('writes every page to the cache, so a second run makes no network request (resumable)', async () => {
    const a = setup();
    await a.fetcher.get('/');
    await a.fetcher.get('/terms');
    const first = a.site.requests.length;
    const b = setup(a.site);
    const page = await b.fetcher.get('/terms');
    expect(page.fromCache).toBe(true);
    expect(a.site.requests.length).toBe(first);
    expect(b.fetcher.stats.network).toBe(0);
  });

  it('serves only the cache in offline mode and says so for anything else', async () => {
    const a = setup();
    await a.fetcher.get('/');
    const off = setup(a.site, { offline: true });
    expect((await off.fetcher.get('/')).fromCache).toBe(true);
    await expect(off.fetcher.get('/terms')).rejects.toBeInstanceOf(NotCached);
  });

  it('ignores the cache with refresh', async () => {
    const a = setup();
    await a.fetcher.get('/');
    const n = a.site.requests.length;
    await setup(a.site, { refresh: true }).fetcher.get('/');
    expect(a.site.requests.length).toBeGreaterThan(n);
  });

  it('stops gracefully at the request cap', async () => {
    const { fetcher } = setup(undefined, { maxRequests: 2 });
    await fetcher.get('/'); // robots.txt + page = 2 requests
    await expect(fetcher.get('/terms')).rejects.toBeInstanceOf(RequestLimitReached);
  });
});
