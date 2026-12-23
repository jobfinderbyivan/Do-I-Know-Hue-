/**
 * `--crawl`: collect every color entry the register publishes, in the priority order of docs/ORCN_EXTRACTION_SPEC.md Step 2:
 * (a downloadable export or an API would come first: the probe reports such endpoints and a human decides) then the
 * sitemap and the complete alphabetical index, the color-family listings, and finally the individual entry pages.
 *
 * Every fetch goes through the PoliteFetcher (robots, 1 request per second, retries, abort rules, on-disk cache), so the
 * crawl is resumable: run it again after any stop and cached pages are not fetched twice.
 *
 * Nothing is invented. An entry the site lists but whose data cannot be read stays in the output with the fields that
 * are known and a `fetch` status explaining why the rest is missing.
 */

import { AbortCrawl, NotCached, PoliteFetcher, RequestLimitReached, RobotsDisallowed } from './http';
import { classifyListPage, parseColorPage, parseIndexPage, parseSitemap, DEFAULT_PATTERNS, type CountCandidate, type ListKind, type UrlPatterns } from './parse';
import type { Confidence, Rgb } from './types';

export type EntryPagesMode = 'auto' | 'all' | 'missing';

export interface RawRecord {
  entryUrl: string;
  /** Pages that supplied data for this record: the listings it appeared on, then its own page. */
  sourceUrls: string[];
  name: string | null;
  hex: string | null;
  /** RGB exactly as the register shows it (null when it shows none; conversion happens in validate). */
  rgb: Rgb | null;
  family: string | null;
  extra: Record<string, string>;
  confidence: Confidence;
  evidence: { name: string | null; hex: string | null; rgb: string | null; family: string | null };
  warnings: string[];
  origin: 'entry-page' | 'index-only' | 'sitemap-only';
  fetch: 'ok' | 'failed' | 'not-fetched' | 'robots-disallowed';
  fetchDetail: string | null;
  listed: { name: string | null; hex: string | null; family: string | null };
  listKinds: ListKind[];
}

export interface CrawlSummary {
  schema: 1;
  baseUrl: string;
  startedAt: string;
  finishedAt: string;
  /** True only when the crawl ran to the end: no abort, no request limit, no list-page cap, every discovered entry attempted. */
  complete: boolean;
  stoppedBecause: { kind: string; message: string; url: string } | null;
  entryPagesMode: EntryPagesMode;
  requests: { network: number; cache: number; retries: number; robotsDenied: number };
  listPages: { url: string; kind: ListKind; status: number; entries: number; links: number; fromCache: boolean }[];
  listPageCapHit: boolean;
  sitemap: { files: string[]; urls: number; entryLike: number };
  entryUrlsDiscovered: number;
  entryPagesFetched: number;
  entryPagesFailed: { url: string; reason: string }[];
  advertisedCounts: (CountCandidate & { pageUrl: string })[];
  reconciliation: {
    alphabetical: number | null;
    family: number | null;
    sitemap: number | null;
    onlyInAlphabetical: string[];
    onlyInFamily: string[];
    onlyInSitemap: string[];
    notInSitemap: string[];
  };
  warnings: string[];
}

export interface CrawlOptions {
  fetcher: PoliteFetcher;
  baseUrl: string;
  patterns?: UrlPatterns;
  /** Absolute URLs to start from. */
  seeds: string[];
  entryPages?: EntryPagesMode;
  maxListPages?: number;
  /** In 'auto' mode, how many entries to cross-check against their own pages even when the listings already gave name and hex. */
  verifySample?: number;
  log?: (line: string) => void;
  now?: () => Date;
}

interface Discovered {
  url: string;
  name: string | null;
  hex: string | null;
  family: string | null;
  evidence: string;
  seenOn: Set<string>;
  kinds: Set<ListKind>;
  families: Set<string>;
  inSitemap: boolean;
}

const sameText = (a: string, b: string): boolean => a.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase() === b.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();

export async function crawl(opts: CrawlOptions): Promise<{ records: RawRecord[]; summary: CrawlSummary }> {
  const { fetcher } = opts;
  const patterns = opts.patterns ?? DEFAULT_PATTERNS;
  const log = opts.log ?? ((): void => {});
  const mode = opts.entryPages ?? 'auto';
  const maxListPages = opts.maxListPages ?? 400;
  const now = opts.now ?? ((): Date => new Date());
  const origin = new URL(opts.baseUrl).origin;
  const startedAt = now().toISOString();
  const warnings: string[] = [];
  const found = new Map<string, Discovered>();
  const listPages: CrawlSummary['listPages'] = [];
  const advertised: CrawlSummary['advertisedCounts'] = [];
  const failed: CrawlSummary['entryPagesFailed'] = [];
  let stopped: CrawlSummary['stoppedBecause'] = null;
  let listPageCapHit = false;
  let limitReached = false;
  let entryPagesFetched = 0;
  const sitemapFiles: string[] = [];
  let sitemapUrlCount = 0;

  const entryOf = (url: string): Discovered => {
    let d = found.get(url);
    if (!d) {
      d = { url, name: null, hex: null, family: null, evidence: '', seenOn: new Set(), kinds: new Set(), families: new Set(), inSitemap: false };
      found.set(url, d);
    }
    return d;
  };

  const records = new Map<string, RawRecord>();
  const pageData = new Map<string, ReturnType<typeof parseColorPage>>();
  const fetchState = new Map<string, { fetch: RawRecord['fetch']; detail: string | null }>();
  /** Entries the entry-page phase chose to fetch; null until that phase starts. */
  let wantedSet: Set<string> | null = null;
  const NOT_REQUESTED = 'not requested (the listings already gave name and hex)';

  try {
    // 1. sitemap(s): robots.txt lists them; /sitemap.xml is the convention.
    const robots = await fetcher.robots(origin).catch((e: unknown) => {
      if (e instanceof NotCached) return null; // offline and robots.txt was never cached: the sitemap step just finds nothing
      throw e; // an access control on robots.txt itself (403, CAPTCHA, outage) must stop the run
    });
    const queue = [...new Set([...(robots?.sitemaps ?? []), new URL('/sitemap.xml', origin).toString()])];
    for (let i = 0; i < queue.length && i < 20; i += 1) {
      let page;
      try {
        page = await fetcher.get(queue[i]!);
      } catch (e) {
        if (e instanceof AbortCrawl || e instanceof RequestLimitReached) throw e;
        if (e instanceof RobotsDisallowed || e instanceof NotCached || /off-site/.test((e as Error).message)) continue;
        throw e;
      }
      if (page.status !== 200) continue;
      const parsed = parseSitemap(page.body);
      sitemapFiles.push(queue[i]!);
      for (const child of parsed.sitemaps) if (!queue.includes(child)) queue.push(child);
      for (const u of parsed.urls) {
        sitemapUrlCount += 1;
        try {
          const url = fetcher.normalize(u);
          if (patterns.entry.test(new URL(url).pathname)) entryOf(url).inSitemap = true;
        } catch {
          /* off-site URL in a sitemap: ignore */
        }
      }
    }
    log(`sitemap: ${sitemapFiles.length} file(s), ${sitemapUrlCount} URL(s), ${[...found.values()].filter((d) => d.inSitemap).length} look like color entries`);

    // 2. listing pages: breadth first, in a fixed order
    const toVisit = opts.seeds.map((s) => fetcher.normalize(s));
    const visited = new Set<string>();
    while (toVisit.length > 0) {
      const url = toVisit.shift()!;
      if (visited.has(url)) continue;
      if (visited.size >= maxListPages) {
        listPageCapHit = true;
        warnings.push(`stopped following listing pages at the cap of ${maxListPages} (--max-list-pages); the index may be incomplete`);
        break;
      }
      visited.add(url);
      let page;
      try {
        page = await fetcher.get(url);
      } catch (e) {
        if (e instanceof AbortCrawl || e instanceof RequestLimitReached) throw e;
        if (e instanceof RobotsDisallowed) {
          warnings.push(`listing page skipped (robots.txt): ${url}`);
          continue;
        }
        if (e instanceof NotCached) {
          warnings.push(`listing page not in the cache (offline): ${url}`);
          continue;
        }
        throw e;
      }
      if (page.status !== 200) {
        listPages.push({ url, kind: classifyListPage(url), status: page.status, entries: 0, links: 0, fromCache: page.fromCache });
        if (page.status !== 404) warnings.push(`listing page ${url} answered ${page.status}`);
        continue;
      }
      if (!/html/i.test(page.contentType || 'text/html')) {
        warnings.push(`listing page ${url} is ${page.contentType}, not HTML: possible machine-readable data, see the probe report (not parsed automatically)`);
        continue;
      }
      const parsed = parseIndexPage(page.body, page.finalUrl, patterns);
      listPages.push({ url, kind: parsed.kind, status: page.status, entries: parsed.entries.length, links: parsed.listLinks.length, fromCache: page.fromCache });
      for (const c of parsed.advertisedCounts) advertised.push({ ...c, pageUrl: url });
      for (const w of parsed.warnings) warnings.push(`${url}: ${w}`);
      for (const e of parsed.entries) {
        const d = entryOf(e.url);
        d.name ??= e.name;
        d.hex ??= e.hex;
        if (!d.evidence) d.evidence = e.evidence;
        d.seenOn.add(url);
        d.kinds.add(parsed.kind);
        if (parsed.familyHint) d.families.add(parsed.familyHint);
      }
      for (const l of parsed.listLinks) if (!visited.has(l) && !toVisit.includes(l)) toVisit.push(l);
      log(`[list ${visited.size}] ${new URL(url).pathname}${new URL(url).search}: ${parsed.entries.length} entries, ${parsed.listLinks.length} links (${found.size} entries known, ${toVisit.length} pages queued)`);
    }

    // 3. entry pages
    const all = [...found.values()].sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
    const step = Math.max(1, Math.floor(all.length / Math.max(1, opts.verifySample ?? 60)));
    const wanted = all.filter((d, i) => mode === 'all' || !d.name || !d.hex || (mode === 'auto' && i % step === 0));
    wantedSet = new Set(wanted.map((d) => d.url));
    log(`entry pages: ${found.size} entries known; fetching ${wanted.length} (${mode} mode)`);
    let n = 0;
    for (const d of wanted) {
      n += 1;
      try {
        const page = await fetcher.get(d.url);
        if (page.status === 200) {
          pageData.set(d.url, parseColorPage(page.body, page.finalUrl));
          fetchState.set(d.url, { fetch: 'ok', detail: null });
          entryPagesFetched += 1;
        } else {
          fetchState.set(d.url, { fetch: 'failed', detail: `HTTP ${page.status}` });
          failed.push({ url: d.url, reason: `HTTP ${page.status}` });
        }
      } catch (e) {
        if (e instanceof AbortCrawl || e instanceof RequestLimitReached) throw e;
        if (e instanceof RobotsDisallowed) {
          fetchState.set(d.url, { fetch: 'robots-disallowed', detail: e.message });
          failed.push({ url: d.url, reason: 'disallowed by robots.txt' });
        } else if (e instanceof NotCached) fetchState.set(d.url, { fetch: 'not-fetched', detail: 'not in the cache (offline mode)' });
        else throw e;
      }
      if (n % 25 === 0 || n === wanted.length) log(`[entry ${n}/${wanted.length}] ${new URL(d.url).pathname} (${fetcher.stats.network} network requests, ${fetcher.stats.cache} from cache)`);
    }
  } catch (e) {
    if (e instanceof AbortCrawl) {
      stopped = { kind: e.kind, message: e.message, url: e.url };
      log(`STOPPED: ${e.kind}: ${e.message}`);
    } else if (e instanceof RequestLimitReached) {
      limitReached = true;
      stopped = { kind: 'request-limit', message: `${e.message}; run the same command again (without --limit, or with a larger one) to continue from the cache`, url: '' };
      log(`STOPPED: ${stopped.message}`);
    } else throw e;
  }

  // 4. merge into records (every discovered entry yields a record, whatever is known about it)
  for (const d of [...found.values()].sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0))) {
    const page = pageData.get(d.url);
    const state = fetchState.get(d.url) ?? { fetch: 'not-fetched' as const, detail: wantedSet && !wantedSet.has(d.url) ? NOT_REQUESTED : null };
    const listFamily = d.families.size > 0 ? [...d.families].sort()[0]! : null;
    const w: string[] = page ? [...page.warnings] : [];
    if (d.families.size > 1) w.push(`appears in several family listings: ${[...d.families].sort().join(', ')}`);
    let name = page?.name ?? d.name;
    let hex = page?.hex ?? d.hex;
    if (page && d.name && page.name && !sameText(d.name, page.name)) w.push(`index and entry page disagree on the name: "${d.name}" vs "${page.name}"`);
    if (page && d.hex && page.hex && d.hex.toLowerCase() !== page.hex.toLowerCase()) w.push(`index and entry page disagree on the hex: ${d.hex} vs ${page.hex}`);
    if (page && page.family && listFamily && !sameText(page.family, listFamily)) w.push(`entry page family "${page.family}" differs from the family listing "${listFamily}"`);
    let confidence: Confidence;
    if (page) confidence = w.some((x) => x.includes('disagree')) ? 'low' : page.confidence;
    else confidence = name && hex ? 'medium' : 'low';
    if (!page && (!name || !hex)) w.push('data incomplete: no entry page could be read for this entry');
    if (name === null && hex === null) [name, hex] = [null, null];
    const origin2: RawRecord['origin'] = page ? 'entry-page' : d.seenOn.size > 0 ? 'index-only' : 'sitemap-only';
    const rec: RawRecord = {
      entryUrl: d.url,
      sourceUrls: [...[...d.seenOn].sort(), ...(page ? [d.url] : [])],
      name,
      hex,
      rgb: page?.rgb ?? null,
      family: page?.family ?? listFamily,
      extra: page?.extra ?? {},
      confidence,
      evidence: {
        name: page?.nameEvidence ?? (d.name ? `index:${d.evidence}` : null),
        hex: page?.hexEvidence ?? (d.hex ? `index:${d.evidence}` : null),
        rgb: page?.rgbEvidence ?? null,
        family: page?.familyEvidence ?? (listFamily ? 'family-listing-url' : null),
      },
      warnings: w,
      origin: origin2,
      fetch: page ? 'ok' : state.fetch,
      fetchDetail: state.detail,
      listed: { name: d.name, hex: d.hex, family: listFamily },
      listKinds: [...d.kinds].sort(),
    };
    records.set(d.url, rec);
  }

  // 5. reconcile the three collections
  const urlsOfKind = (k: ListKind): Set<string> => new Set([...found.values()].filter((d) => d.kinds.has(k)).map((d) => d.url));
  const A = urlsOfKind('alphabetical');
  const F = urlsOfKind('family');
  const S = new Set([...found.values()].filter((d) => d.inSitemap).map((d) => d.url));
  const diff = (x: Set<string>, y: Set<string>): string[] => [...x].filter((u) => !y.has(u)).sort().slice(0, 20);
  const haveA = listPages.some((p) => p.kind === 'alphabetical' && p.status === 200);
  const haveF = listPages.some((p) => p.kind === 'family' && p.status === 200);
  if (!haveA) warnings.push('no alphabetical index page (colors-by-name) was read: the index/family reconciliation is not possible');
  if (!haveF) warnings.push('no color-family listing page (colors-by-colors) was read: the index/family reconciliation is not possible');

  const unfinished = [...records.values()].filter((r) => r.fetch === 'not-fetched' && r.fetchDetail !== NOT_REQUESTED).length;
  const summary: CrawlSummary = {
    schema: 1,
    baseUrl: opts.baseUrl,
    startedAt,
    finishedAt: now().toISOString(),
    complete: stopped === null && !listPageCapHit && !limitReached && unfinished === 0,
    stoppedBecause: stopped,
    entryPagesMode: mode,
    requests: { network: fetcher.stats.network, cache: fetcher.stats.cache, retries: fetcher.stats.retries, robotsDenied: fetcher.stats.robotsDenied },
    listPages,
    listPageCapHit,
    sitemap: { files: sitemapFiles, urls: sitemapUrlCount, entryLike: S.size },
    entryUrlsDiscovered: found.size,
    entryPagesFetched,
    entryPagesFailed: failed,
    advertisedCounts: advertised,
    reconciliation: {
      alphabetical: haveA ? A.size : null,
      family: haveF ? F.size : null,
      sitemap: sitemapFiles.length > 0 ? S.size : null,
      onlyInAlphabetical: haveA && haveF ? diff(A, F) : [],
      onlyInFamily: haveA && haveF ? diff(F, A) : [],
      onlyInSitemap: sitemapFiles.length > 0 ? diff(S, new Set([...A, ...F])) : [],
      notInSitemap: sitemapFiles.length > 0 ? diff(new Set([...A, ...F]), S) : [],
    },
    warnings,
  };
  return { records: [...records.values()], summary };
}
