/**
 * End-to-end test of the extractor CLI against a SYNTHETIC in-memory site: probe, gates, crawl, validate, report, and the
 * register deck build. It proves the stages fit together and the stop rules work. It does NOT prove anything about the real
 * register website (see docs/DATA_PIPELINE.md, "What is verified and what is not").
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildRegisterDeck } from './build-deck';
import { runCli } from './extract-register';
import { parseCsv } from './lib/csv';
import { ROOT } from './lib/test-support';
import type { CrawlSummary } from './register/crawl';
import type { ProbeResult } from './register/probe';
import { SyntheticSite, fakeClock, syntheticColors, type SiteOptions } from './register/synthetic-site';
import type { OrcnFile } from './register/types';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orcn-e2e-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const read = <T>(name: string): T => JSON.parse(readFileSync(join(dir, name), 'utf8')) as T;

function harness(colorCount = 120, siteOpts: SiteOptions = {}) {
  const site = new SyntheticSite(syntheticColors(colorCount), siteOpts);
  const clock = fakeClock();
  const lines: string[] = [];
  const run = (args: string[], fetchImpl: typeof fetch = site.fetch): Promise<number> =>
    runCli(['--base-url', 'https://example.test', '--data-dir', dir, ...args], { fetchImpl, sleep: clock.sleep, now: clock.now, env: {}, root: ROOT, out: (l) => lines.push(l), dnsLookup: async () => ['203.0.113.7'] });
  return { site, clock, lines, run };
}

describe('probe (synthetic site)', () => {
  it('reports status codes, robots rules, terms links, the advertised count and the sitemap, and writes probe.json', async () => {
    const { run } = harness();
    expect(await run(['--probe'])).toBe(0);
    const p = read<ProbeResult>('probe.json');
    expect(p.verdict).toBe('ok');
    expect(p.userAgent).toBe('DoIKnowHueBot/0.1');
    expect(p.dns.ok).toBe(true);
    expect(p.pages.map((x) => [x.path, x.status])).toEqual([['/', 200], ['/color/', 200], ['/list/', 200], ['/list/colors-by-name', 200], ['/list/colors-by-colors', 200]]);
    expect(p.robots.pathChecks.find((c) => c.path === '/color/')!.allowed).toBe(true);
    expect(p.robots.sitemaps).toEqual(['https://example.test/sitemap.xml']);
    expect(p.sitemap).toMatchObject({ status: 200, urlCount: 120 });
    expect(p.termsPages[0]).toMatchObject({ url: 'https://example.test/terms', status: 200 });
    expect(p.termsPages[0]!.mentionsLicense).toContain('cc by');
    expect(p.advertisedCountCandidates.map((c) => c.value)).toContain(120);
  });

  it('STOPS with exit code 2 and no further requests when the host is blocked by network policy', async () => {
    const { run } = harness();
    let calls = 0;
    const blocked = (async () => {
      calls += 1;
      throw Object.assign(new TypeError('fetch failed'), { cause: { message: 'Proxy response (403) !== 200 when HTTP Tunneling' } });
    }) as typeof fetch;
    expect(await run(['--probe'], blocked)).toBe(2);
    expect(calls).toBe(1);
    expect(read<ProbeResult>('probe.json')).toMatchObject({ verdict: 'blocked' });
  });

  it('STOPS when the host cannot be resolved', async () => {
    const { run } = harness();
    const down = (async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    }) as typeof fetch;
    expect(await run(['--probe'], down)).toBe(2);
    expect(read<ProbeResult>('probe.json').verdict).toBe('unreachable');
  });

  it('STOPS when robots.txt forbids both /color/ and /list/', async () => {
    const { run } = harness(10, { robots: 'User-agent: *\nDisallow: /color/\nDisallow: /list/\n' });
    expect(await run(['--probe'])).toBe(2);
    expect(read<ProbeResult>('probe.json').verdict).toBe('robots-disallowed');
  });

  it('STOPS when robots.txt itself answers 403 (an access control), without fetching any page', async () => {
    const { run, site } = harness();
    site.routes.set('/robots.txt', { status: 403, body: 'Forbidden' });
    expect(await run(['--probe'])).toBe(2);
    expect(read<ProbeResult>('probe.json').verdict).toBe('blocked');
    expect(site.requests.map((r) => new URL(r.url).pathname)).toEqual(['/robots.txt']);
  });

  it('STOPS on a CAPTCHA and on a login wall', async () => {
    const a = harness();
    a.site.routes.set('/', { status: 200, body: '<html><head><title>Just a moment...</title></head><body>cf-chl</body></html>' });
    expect(await a.run(['--probe'])).toBe(2);
    expect(read<ProbeResult>('probe.json').verdict).toBe('captcha');
    const b = harness();
    b.site.routes.set('/', { status: 401 });
    expect(await b.run(['--probe'])).toBe(2);
    expect(read<ProbeResult>('probe.json').verdict).toBe('login-required');
  });
});

describe('crawl gates', () => {
  it('refuses to crawl without a clean probe, and without --terms-reviewed', async () => {
    const { run, lines } = harness();
    expect(await run(['--crawl'])).toBe(4);
    expect(lines.join('\n')).toMatch(/GATE: no clean probe/);
    expect(await run(['--probe'])).toBe(0);
    expect(await run(['--crawl'])).toBe(4);
    expect(lines.join('\n')).toMatch(/must read the site's terms/);
    expect(existsSync(join(dir, 'records.raw.json'))).toBe(false);
  });
});

describe('full pipeline on the synthetic site', () => {
  it('crawls, validates and reports 120 of 120 entries, then builds a register deck that is flagged UNVERIFIED', async () => {
    const { run, site, clock } = harness(120);
    expect(await run(['--probe'])).toBe(0);
    expect(await run(['--crawl', '--terms-reviewed'])).toBe(0);
    const summary = read<CrawlSummary>('crawl-summary.json');
    expect(summary).toMatchObject({ complete: true, entryUrlsDiscovered: 120, entryPagesFetched: 120 });
    expect(summary.reconciliation).toMatchObject({ alphabetical: 120, family: 120, sitemap: 120, onlyInAlphabetical: [], onlyInFamily: [], onlyInSitemap: [] });

    expect(await run(['--validate', '--report'])).toBe(0);
    const file = read<OrcnFile>('ORCN_All_Colors.json');
    const rows = parseCsv(readFileSync(join(dir, 'ORCN_All_Colors.csv'), 'utf8'));
    expect(file.records).toHaveLength(120);
    expect(rows.length - 1).toBe(120); // CSV and JSON hold the same collection
    expect(file.meta).toMatchObject({ advertisedCount: 120, recordCount: 120, termsVerifiedForReuse: false, baseUrl: 'https://example.test' });
    expect(file.records.every((r) => r.source_verified)).toBe(true);

    // the original hex spelling and the register's own rgb and family are preserved
    for (const c of site.colors) {
      const r = file.records.find((x) => x.official_name === c.name)!;
      expect(r.hex).toBe(c.hex);
      expect(r.color_family).toBe(c.family);
      expect(r.rgb_source).toBe('register');
      expect(r.official_entry_url).toMatch(/^https:\/\/example\.test\/color\//);
    }
    expect(file.records.some((r) => r.hex !== r.hex.toLowerCase())).toBe(true);

    const report = readFileSync(join(dir, 'ORCN_Extraction_Report.md'), 'utf8');
    expect(report).toContain('**Complete extraction: YES, every check passed.**');
    expect(report).toContain('ORCN_All_Colors.xlsx is NOT generated');

    // politeness held across the whole run
    expect(clock.sleeps.every((s) => s >= 0)).toBe(true);
    expect(site.requests.every((r) => r.userAgent === 'DoIKnowHueBot/0.1')).toBe(true);

    // register deck build
    const deck = buildRegisterDeck(ROOT, { input: join(dir, 'ORCN_All_Colors.json') });
    expect(deck.deck.manifest).toMatchObject({ kind: 'register', size: 120, source: { license: 'UNVERIFIED: see report', url: 'https://example.test', commit: '' } });
    expect(deck.warnings[0]).toMatch(/NOT VERIFIED/);
    expect(deck.deck.manifest.attribution).toMatch(/NOT VERIFIED/);
  });

  it('resumes from the cache after a stop: a CAPTCHA mid-crawl aborts with exit code 3, and the re-run only fetches what is missing', async () => {
    const { run, site } = harness(120);
    await run(['--probe']);
    const original = site.routes.get('/list/colors-by-colors/blue');
    site.routes.set('/list/colors-by-colors/blue', { status: 200, body: '<html><body><div class="g-recaptcha"></div><p>verify</p></body></html>' });
    expect(await run(['--crawl', '--terms-reviewed'])).toBe(3);
    const stopped = read<CrawlSummary>('crawl-summary.json');
    expect(stopped.complete).toBe(false);
    expect(stopped.stoppedBecause?.kind).toBe('captcha');
    const before = site.requests.length;

    site.routes.set('/list/colors-by-colors/blue', original!);
    expect(await run(['--crawl', '--terms-reviewed'])).toBe(0);
    const finished = read<CrawlSummary>('crawl-summary.json');
    expect(finished.complete).toBe(true);
    expect(finished.requests.cache).toBeGreaterThan(0);
    expect(site.requests.length - before).toBeLessThan(finished.requests.network + 5);
    // pages cached before the stop were not fetched again
    expect(site.hits.get('/list/colors-by-name')).toBe(1);
  });

  it('does not call the extraction complete when entries are missing, and counts them as unretrievable', async () => {
    const names = syntheticColors(120).map((c) => c.name);
    const missing = [names[3]!, names[10]!];
    const h2 = harness(120, { missingEntries: missing });
    expect(await h2.run(['--probe'])).toBe(0);
    expect(await h2.run(['--crawl', '--terms-reviewed'])).toBe(0);
    expect(await h2.run(['--validate', '--report'])).toBe(0);
    const v = read<{ summary: { complete: string; counts: { unretrievable: number; retrieved: number; discovered: number } } }>('validation.json');
    expect(v.summary.counts).toMatchObject({ discovered: 120, retrieved: 118, unretrievable: 2 });
    expect(v.summary.complete).toBe('no');
    const report = readFileSync(join(dir, 'ORCN_Extraction_Report.md'), 'utf8');
    expect(report).toContain('**Complete extraction: NO.**');
    expect(report).toContain('/color/' + missing[0]!.toLowerCase().replace(/\W+/g, '-'));
  });

  it('uses the advertised count given with --advertised and then reports the difference', async () => {
    const h = harness(30);
    await h.run(['--probe']);
    await h.run(['--crawl', '--terms-reviewed']);
    await h.run(['--validate', '--advertised', '6838']);
    const v = read<{ summary: { differenceFromAdvertised: number; complete: string } }>('validation.json');
    expect(v.summary).toMatchObject({ differenceFromAdvertised: 30 - 6838, complete: 'no' });
  });

  it('with --limit stops gracefully after that many network requests and says it is incomplete', async () => {
    const h = harness(120);
    await h.run(['--probe']);
    expect(await h.run(['--crawl', '--terms-reviewed', '--limit', '20'])).toBe(0);
    const s = read<CrawlSummary>('crawl-summary.json');
    expect(s.complete).toBe(false);
    expect(s.stoppedBecause?.kind).toBe('request-limit');
    expect(s.requests.network).toBeLessThanOrEqual(20);
  });

  it('works in offline mode from the cache alone (re-parse after changing parse.ts)', async () => {
    const h = harness(30);
    await h.run(['--probe']);
    await h.run(['--crawl', '--terms-reviewed']);
    const before = h.site.requests.length;
    expect(await h.run(['--crawl', '--offline'])).toBe(0);
    expect(h.site.requests.length).toBe(before);
    expect(read<CrawlSummary>('crawl-summary.json')).toMatchObject({ complete: true, entryUrlsDiscovered: 30 });
  });
});
