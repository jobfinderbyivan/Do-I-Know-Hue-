/**
 * `--probe`: look at the site without extracting anything, and decide whether it is safe and sensible to go on.
 *
 * It fetches robots.txt and a handful of start pages (spaced at least 1 second apart, robots-checked like every other
 * request), then writes everything a human needs for the "may we use this?" decision to data/register/probe.json:
 * status codes, content types, titles, the robots rules that apply to our paths, links to terms/licence/API/export pages,
 * any advertised count, pagination hints, JSON-LD and candidate JSON endpoints, and excerpts of the terms pages.
 *
 * It STOPS (verdict other than "ok") when the host is unreachable or blocked, a login is required, a CAPTCHA appears, or
 * robots.txt forbids our paths. It never tries to get around any of these.
 */

import { lookup } from 'node:dns/promises';
import { analyzePage, findAdvertisedCounts, parseSitemap, type CountCandidate, type PageAnalysis } from './parse';
import { AbortCrawl, RobotsDisallowed, type PoliteFetcher } from './http';
import { describeGroup, isAllowed } from './robots';
import { findFirst, parseHtml, textOf } from './html';

export type ProbeVerdict = 'ok' | 'unreachable' | 'blocked' | 'login-required' | 'captcha' | 'robots-disallowed' | 'no-pages-found';

export interface ProbedPage {
  path: string;
  url: string;
  allowedByRobots: boolean;
  robotsRule: string | null;
  status: number | null;
  finalUrl: string | null;
  contentType: string | null;
  chars: number | null;
  analysis: PageAnalysis | null;
  error: string | null;
}

export interface TermsExcerpt {
  url: string;
  category: string;
  status: number | null;
  excerpt: string;
  /** Keyword hints to help the human find the relevant sentences. NOT a legal reading. */
  mentionsLicense: string[];
  mentionsRestrictions: string[];
  error: string | null;
}

export interface ProbeResult {
  schema: 1;
  probedAt: string;
  baseUrl: string;
  userAgent: string;
  verdict: ProbeVerdict;
  verdictDetail: string;
  dns: { host: string; ok: boolean; addresses: string[]; error: string | null; note: string };
  requestsMade: number;
  robots: {
    status: number | null;
    sitemaps: string[];
    crawlDelaySeconds: number | null;
    effectiveDelayMs: number;
    appliedGroup: string[];
    pathChecks: { path: string; allowed: boolean; rule: string | null }[];
  };
  pages: ProbedPage[];
  sitemap: { url: string; status: number | null; urlCount: number; childSitemaps: number; sample: string[] } | null;
  termsPages: TermsExcerpt[];
  advertisedCountCandidates: (CountCandidate & { pageUrl: string })[];
  notes: string[];
}

/** Paths probed (from docs/ORCN_EXTRACTION_SPEC.md "SOURCE PRIORITY"). */
export const PROBE_PATHS = ['/', '/color/', '/list/', '/list/colors-by-name', '/list/colors-by-colors'] as const;
/** Paths whose robots status decides the verdict. */
const KEY_PATHS = ['/color/', '/list/'] as const;

const LICENSE_WORDS = /creative commons|cc[- ]by|cc0|mit license|apache license|open data|public domain|open database|gpl/gi;
const RESTRICTION_WORDS = /all rights reserved|may not|must not|prohibited|forbidden|without (?:prior )?(?:written )?(?:permission|consent)|scrap(?:e|ing)|crawl|robot|automated|bulk|commercial|redistribut/gi;

function keywordHits(text: string, re: RegExp): string[] {
  return [...new Set([...text.matchAll(re)].map((m) => m[0].toLowerCase()))].sort();
}

function mapAbort(e: AbortCrawl): { verdict: ProbeVerdict; detail: string } {
  const verdict: ProbeVerdict =
    e.kind === 'login-required' ? 'login-required' : e.kind === 'captcha' ? 'captcha' : e.kind === 'blocked' || e.kind === 'access-denied' ? 'blocked' : 'unreachable';
  return { verdict, detail: e.message };
}

export interface ProbeDeps {
  fetcher: PoliteFetcher;
  baseUrl: string;
  now?: () => Date;
  dnsLookup?: (host: string) => Promise<string[]>;
  log?: (line: string) => void;
}

async function defaultDns(host: string): Promise<string[]> {
  return (await lookup(host, { all: true })).map((a) => a.address);
}

export async function runProbe(deps: ProbeDeps): Promise<ProbeResult> {
  const { fetcher, baseUrl } = deps;
  const log = deps.log ?? ((): void => {});
  const origin = new URL(baseUrl).origin;
  const host = new URL(baseUrl).hostname;
  const ua = fetcher.opts.userAgent;
  const result: ProbeResult = {
    schema: 1,
    probedAt: (deps.now?.() ?? new Date()).toISOString(),
    baseUrl,
    userAgent: ua,
    verdict: 'ok',
    verdictDetail: '',
    dns: { host, ok: false, addresses: [], error: null, note: 'Informational only. Behind an HTTP proxy the local resolver may fail even though requests work; the HTTP requests below are decisive.' },
    requestsMade: 0,
    robots: { status: null, sitemaps: [], crawlDelaySeconds: null, effectiveDelayMs: fetcher.currentDelayMs, appliedGroup: [], pathChecks: [] },
    pages: [],
    sitemap: null,
    termsPages: [],
    advertisedCountCandidates: [],
    notes: [],
  };
  const finish = (verdict: ProbeVerdict, detail: string): ProbeResult => {
    result.verdict = verdict;
    result.verdictDetail = detail;
    result.requestsMade = fetcher.stats.network;
    return result;
  };

  try {
    result.dns.addresses = await (deps.dnsLookup ?? defaultDns)(host);
    result.dns.ok = result.dns.addresses.length > 0;
  } catch (e) {
    result.dns.error = (e as { code?: string; message?: string }).code ?? (e as Error).message;
  }
  log(`DNS ${host}: ${result.dns.ok ? result.dns.addresses.join(', ') : `failed (${result.dns.error})`}`);

  // 1. robots.txt: the gate for everything else.
  try {
    const robots = await fetcher.robots(origin);
    const page = await fetcher.get(`${origin}/robots.txt`);
    result.robots.status = page.status;
    result.robots.sitemaps = robots.sitemaps;
    result.robots.effectiveDelayMs = fetcher.currentDelayMs;
    result.robots.appliedGroup = describeGroup(robots, ua);
    const group = robots.groups.length > 0 ? describeGroup(robots, ua) : [];
    result.robots.crawlDelaySeconds = group.find((l) => l.startsWith('Crawl-delay'))?.split(':')[1]?.trim() ? Number(group.find((l) => l.startsWith('Crawl-delay'))!.split(':')[1]!.trim()) : null;
    for (const path of [...PROBE_PATHS, '/sitemap.xml', '/color/example-entry']) {
      const d = isAllowed(robots, ua, path);
      result.robots.pathChecks.push({ path, allowed: d.allowed, rule: d.rule ? `${d.rule.type === 'allow' ? 'Allow' : 'Disallow'}: ${d.rule.pattern}` : null });
    }
    if (page.status === 404) result.notes.push('robots.txt answered 404: no restrictions are published, so everything is allowed by robots (terms may still apply).');
    if (KEY_PATHS.every((p) => !result.robots.pathChecks.find((c) => c.path === p)!.allowed)) {
      return finish('robots-disallowed', 'robots.txt disallows both /color/ and /list/ for this crawler. Not crawling. Ask the site owner for permission or an export.');
    }
  } catch (e) {
    if (e instanceof AbortCrawl) {
      const m = mapAbort(e);
      return finish(m.verdict, m.detail);
    }
    throw e;
  }

  // 2. start pages
  for (const path of PROBE_PATHS) {
    const url = new URL(path, origin).toString();
    const check = result.robots.pathChecks.find((c) => c.path === path)!;
    const entry: ProbedPage = { path, url, allowedByRobots: check.allowed, robotsRule: check.rule, status: null, finalUrl: null, contentType: null, chars: null, analysis: null, error: null };
    result.pages.push(entry);
    if (!check.allowed) {
      entry.error = 'skipped: disallowed by robots.txt';
      continue;
    }
    try {
      const page = await fetcher.get(url);
      Object.assign(entry, { status: page.status, finalUrl: page.finalUrl, contentType: page.contentType, chars: page.body.length });
      if (page.status === 200 && /html|xml/i.test(page.contentType || 'html')) entry.analysis = analyzePage(page.body, page.finalUrl);
      for (const c of entry.analysis?.advertisedCounts ?? []) result.advertisedCountCandidates.push({ ...c, pageUrl: url });
      if (page.redirects.length > 0) result.notes.push(`${path} redirected to ${page.finalUrl}`);
    } catch (e) {
      if (e instanceof AbortCrawl) {
        const m = mapAbort(e);
        return finish(m.verdict, m.detail);
      }
      if (e instanceof RobotsDisallowed) entry.error = `skipped: ${e.message}`;
      else throw e;
    }
  }

  // 3. sitemap (robots.txt may list several; the conventional /sitemap.xml is always tried)
  const sitemapUrl = result.robots.sitemaps[0] ?? new URL('/sitemap.xml', origin).toString();
  try {
    const sm = await fetcher.get(sitemapUrl);
    const parsed = sm.status === 200 ? parseSitemap(sm.body) : { urls: [], sitemaps: [] };
    result.sitemap = { url: sitemapUrl, status: sm.status, urlCount: parsed.urls.length, childSitemaps: parsed.sitemaps.length, sample: [...parsed.urls, ...parsed.sitemaps].slice(0, 10) };
  } catch (e) {
    if (e instanceof AbortCrawl) {
      const m = mapAbort(e);
      return finish(m.verdict, m.detail);
    }
    if (!(e instanceof RobotsDisallowed)) throw e;
    result.sitemap = { url: sitemapUrl, status: null, urlCount: 0, childSitemaps: 0, sample: [] };
    result.notes.push('sitemap skipped: disallowed by robots.txt');
  }

  const reached = result.pages.filter((p) => p.status === 200);
  if (reached.length === 0) {
    return finish('no-pages-found', 'none of the expected start pages answered 200. The site layout may differ from docs/ORCN_EXTRACTION_SPEC.md, or the base URL is wrong (the spec says color-registry.org; the build prompt says color-register.org). Check --base-url.');
  }

  // 4. terms, licence and about pages (at most 4), so a human can read what the site says about reuse
  const seen = new Set<string>();
  const candidates = result.pages.flatMap((p) => p.analysis?.interestingLinks ?? []).filter((l) => ['terms', 'license', 'about'].includes(l.category));
  for (const l of candidates) {
    if (result.termsPages.length >= 4 || seen.has(l.href)) continue;
    seen.add(l.href);
    let fetched;
    try {
      fetched = await fetcher.get(l.href);
    } catch (e) {
      if (e instanceof AbortCrawl) {
        const m = mapAbort(e);
        return finish(m.verdict, m.detail);
      }
      if (e instanceof RobotsDisallowed || /off-site/.test((e as Error).message)) {
        result.termsPages.push({ url: l.href, category: l.category, status: null, excerpt: '', mentionsLicense: [], mentionsRestrictions: [], error: (e as Error).message });
        continue;
      }
      throw e;
    }
    const body = findFirst(parseHtml(fetched.body), (e) => e.tag === 'body');
    const text = body ? textOf(body) : '';
    result.termsPages.push({ url: l.href, category: l.category, status: fetched.status, excerpt: text.slice(0, 6000), mentionsLicense: keywordHits(text, LICENSE_WORDS), mentionsRestrictions: keywordHits(text, RESTRICTION_WORDS), error: null });
    for (const c of findAdvertisedCounts(text)) result.advertisedCountCandidates.push({ ...c, pageUrl: l.href });
  }
  if (result.termsPages.length === 0) result.notes.push('No terms, licence or about link was found on the probed pages. Look for the terms by hand: silence is NOT permission.');
  return finish('ok', 'The host answered, robots.txt permits at least one of /color/ and /list/, and no login or CAPTCHA was seen. A human still has to read the terms before `--crawl` (pass --terms-reviewed afterwards).');
}
