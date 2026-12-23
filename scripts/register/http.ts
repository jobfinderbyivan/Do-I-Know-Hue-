/**
 * The polite fetcher: the ONLY code in this repository that talks to the register website.
 *
 * Rules it enforces (docs/ORCN_EXTRACTION_SPEC.md "Respect the website's terms, robots restrictions, access controls,
 * and reasonable request limits. Do not bypass authentication, CAPTCHAs, paywalls, or other restrictions"; DECISIONS.md section 4):
 *  - robots.txt is fetched first and every path is checked against it (Disallow and Crawl-delay honoured).
 *  - Requests are strictly sequential (concurrency 1) with at least 1,000 ms between them (MIN_DELAY_MS), more if
 *    robots.txt asks for a longer Crawl-delay. The floor cannot be lowered by an option.
 *  - Identifying User-Agent "DoIKnowHueBot/0.1" plus an optional contact (environment variable REGISTER_CONTACT).
 *  - 429 and 503 are retried with exponential backoff and honour Retry-After; a request for a very long wait stops the run
 *    (the on-disk cache makes the next run resume where this one stopped).
 *  - 401, 403, a login redirect or a CAPTCHA/challenge page STOPS the whole run (AbortCrawl). Nothing here tries to get around them.
 *  - Redirects are followed by hand, same site only (www or not), and re-checked against robots.txt.
 *  - Every response worth keeping is written to an on-disk cache, so a re-run never fetches a page twice.
 *
 * Network access is injectable (fetchImpl, sleep, now) so the rules are unit-tested without a network and without waiting.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crawlDelayMs, isAllowed, parseRobots, type Robots, type RobotsRule } from './robots';

/** Hard floor between two requests. Not configurable below this value. */
export const MIN_DELAY_MS = 1000;
export const USER_AGENT_NAME = 'DoIKnowHueBot/0.1';

/** "DoIKnowHueBot/0.1" or "DoIKnowHueBot/0.1 (+contact)" with the contact stripped of control characters. */
export function buildUserAgent(contact?: string): string {
  const clean = (contact ?? '').replace(/[\u0000-\u001f\u007f()]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  return clean === '' ? USER_AGENT_NAME : `${USER_AGENT_NAME} (+${clean})`;
}

export type AbortKind = 'unreachable' | 'blocked' | 'login-required' | 'access-denied' | 'captcha' | 'robots-unavailable' | 'rate-limited' | 'too-many-errors' | 'off-site-redirect';

/** Fatal: the run must stop and the human must decide. Never caught and retried by the crawler. */
export class AbortCrawl extends Error {
  constructor(readonly kind: AbortKind, message: string, readonly url: string) {
    super(message);
    this.name = 'AbortCrawl';
  }
}
/** The URL is disallowed by robots.txt: not fetched, not fatal; the caller records it as skipped. */
export class RobotsDisallowed extends Error {
  constructor(readonly url: string, readonly rule: RobotsRule | undefined) {
    super(`robots.txt disallows ${url}${rule ? ` (${rule.type === 'allow' ? 'Allow' : 'Disallow'}: ${rule.pattern})` : ''}`);
    this.name = 'RobotsDisallowed';
  }
}
/** Offline mode and the page is not in the cache. */
export class NotCached extends Error {
  constructor(readonly url: string) {
    super(`not in the cache (offline mode): ${url}`);
    this.name = 'NotCached';
  }
}
/** The per-run request cap was reached (a graceful stop, used for trial runs). */
export class RequestLimitReached extends Error {
  constructor(readonly limit: number) {
    super(`request limit of ${limit} reached`);
    this.name = 'RequestLimitReached';
  }
}
class TransientNetworkError extends Error {}

export interface FetchedPage {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  body: string;
  /** ISO time the page was fetched from the network (kept in the cache). */
  fetchedAt: string;
  fromCache: boolean;
  redirects: string[];
}

export interface FetcherOptions {
  baseUrl: string;
  cacheDir: string;
  userAgent: string;
  /** Minimum gap between requests in ms; values below MIN_DELAY_MS are raised to it. */
  minDelayMs?: number;
  maxRetries?: number;
  backoffBaseMs?: number;
  maxBackoffMs?: number;
  /** A Retry-After longer than this stops the run instead of sleeping. */
  maxRetryAfterMs?: number;
  timeoutMs?: number;
  /** Never touch the network: serve the cache only. */
  offline?: boolean;
  /** Ignore cached copies (still writes the cache). */
  refresh?: boolean;
  /** Stop gracefully (RequestLimitReached) after this many network requests. */
  maxRequests?: number;
  maxConsecutiveFailures?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (line: string) => void;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

/** Seconds or an HTTP date, as milliseconds from now; null when absent or unreadable. */
export function parseRetryAfter(value: string | null, nowMs: number): number | null {
  if (value === null) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : Math.max(0, t - nowMs);
}

const CHALLENGE_STRONG = /cf-chl|challenge-platform|cf-turnstile|<title>\s*just a moment|attention required!? \| cloudflare|checking your browser before accessing|verify you are (a )?human|ddos protection by/i;
const CAPTCHA_WORDS = /g-recaptcha|grecaptcha|h-captcha|hcaptcha|captcha|are you a robot|unusual traffic/i;
const LOGIN_PATH = /(^|\/)(log-?in|sign-?in|auth|authenticate|sso|account\/login|session\/new)(\/|$)/i;

export interface BlockInput {
  status: number;
  contentType: string;
  body: string;
  originalUrl: string;
  finalUrl: string;
  headers: { get(name: string): string | null };
}

/**
 * Looks for the signs of an access control: a CAPTCHA or bot-challenge page, or a login wall. Returns what it saw or null.
 * A page that merely contains a CAPTCHA widget (for example a contact form) is NOT a challenge: the CAPTCHA words only count
 * when the page is tiny (a challenge page) or the status is an error status.
 */
export function detectBlock(i: BlockInput): 'captcha' | 'login' | null {
  if ((i.headers.get('cf-mitigated') ?? '').toLowerCase() === 'challenge') return 'captcha';
  const htmlish = i.contentType === '' || /html|xml|text/i.test(i.contentType);
  const sample = htmlish ? i.body.slice(0, 200_000) : '';
  if (sample !== '') {
    if (CHALLENGE_STRONG.test(sample)) return 'captcha';
    const visible = sample.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/gi, ' ').replace(/\s+/g, ' ');
    if (CAPTCHA_WORDS.test(sample) && (i.status === 401 || i.status === 403 || i.status === 429 || i.status === 503 || visible.length < 1500)) return 'captcha';
  }
  const original = new URL(i.originalUrl);
  const final = new URL(i.finalUrl);
  if (final.pathname !== original.pathname && LOGIN_PATH.test(final.pathname) && !LOGIN_PATH.test(original.pathname)) return 'login';
  if (sample !== '' && /<input[^>]+type=["']?password/i.test(sample) && /log ?in|sign ?in/i.test(sample) && sample.length < 20_000 && i.status !== 404) return 'login';
  return null;
}

function classifyNetworkError(err: unknown, url: string): AbortCrawl | TransientNetworkError {
  const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  const code = e.cause?.code ?? '';
  const text = `${e.message ?? ''} ${e.cause?.message ?? ''} ${code}`.trim();
  const proxy = /Proxy response \((40[37])\)/.exec(text);
  if (proxy) return new AbortCrawl('blocked', `the network policy blocks this host (proxy answered ${proxy[1]}). Do NOT bypass it: ask for the host to be allowed. (${text})`, url);
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH/.test(code + text)) return new AbortCrawl('unreachable', `host unreachable (${text})`, url);
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|certificate/i.test(code + text)) return new AbortCrawl('unreachable', `TLS verification failed (${text}). Never disable verification; point NODE_EXTRA_CA_CERTS at the right CA bundle.`, url);
  return new TransientNetworkError(text || 'network error');
}

export class PoliteFetcher {
  readonly stats = { network: 0, cache: 0, retries: 0, robotsDenied: 0, redirects: 0 };
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly allowedHosts: Set<string>;
  private readonly robotsByOrigin = new Map<string, Robots>();
  private delayMs: number;
  private lastRequestEnd = Number.NEGATIVE_INFINITY;
  private consecutiveFailures = 0;

  constructor(readonly opts: FetcherOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? Date.now;
    this.delayMs = Math.max(MIN_DELAY_MS, opts.minDelayMs ?? MIN_DELAY_MS);
    const host = new URL(opts.baseUrl).hostname.toLowerCase();
    const bare = host.replace(/^www\./, '');
    this.allowedHosts = new Set([bare, `www.${bare}`, host]);
    mkdirSync(opts.cacheDir, { recursive: true });
  }

  /** The spacing currently enforced between requests (at least MIN_DELAY_MS). */
  get currentDelayMs(): number {
    return this.delayMs;
  }

  private log(line: string): void {
    this.opts.log?.(line);
  }

  /** Absolute URL without fragment; refuses other hosts and non-http(s) schemes. */
  normalize(raw: string): string {
    const u = new URL(raw, this.opts.baseUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(`refusing non-http URL: ${raw}`);
    if (!this.allowedHosts.has(u.hostname.toLowerCase())) throw new Error(`refusing off-site URL: ${raw}`);
    u.hash = '';
    return u.toString();
  }

  // ---- cache ----------------------------------------------------------------------------------------------------------

  private cachePath(url: string): string {
    const u = new URL(url);
    const slug = `${u.hostname}${u.pathname}${u.search}`.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
    return join(this.opts.cacheDir, `${slug}-${createHash('sha1').update(url).digest('hex').slice(0, 12)}.json`);
  }

  private readCache(url: string): FetchedPage | null {
    const p = this.cachePath(url);
    if (this.opts.refresh || !existsSync(p)) return null;
    try {
      const c = JSON.parse(readFileSync(p, 'utf8')) as Omit<FetchedPage, 'fromCache'>;
      return c.url === url ? { ...c, fromCache: true } : null;
    } catch {
      return null; // a damaged cache file is simply fetched again
    }
  }

  private writeCache(page: FetchedPage): void {
    const { fromCache: _drop, ...rest } = page;
    writeFileSync(this.cachePath(page.url), JSON.stringify(rest), 'utf8');
  }

  // ---- robots ---------------------------------------------------------------------------------------------------------

  /** Parsed robots.txt of an origin (fetched once, cached on disk). A missing file (404) means "everything allowed". */
  async robots(origin: string): Promise<Robots> {
    const known = this.robotsByOrigin.get(origin);
    if (known) return known;
    const page = await this.fetchUrl(`${origin}/robots.txt`, false);
    let robots: Robots;
    if (page.status >= 200 && page.status < 300) robots = parseRobots(page.body);
    else if (page.status >= 500) throw new AbortCrawl('robots-unavailable', `robots.txt answered ${page.status}; treating the whole site as off limits until it is readable`, page.url);
    else robots = { groups: [], sitemaps: [] };
    this.robotsByOrigin.set(origin, robots);
    const wanted = crawlDelayMs(robots, this.opts.userAgent);
    if (wanted !== null && wanted > this.delayMs) {
      this.delayMs = wanted;
      this.log(`robots.txt asks for Crawl-delay ${wanted / 1000}s: spacing requests ${wanted} ms apart`);
    }
    return robots;
  }

  async robotsDecision(url: string): Promise<{ allowed: boolean; rule?: RobotsRule }> {
    const u = new URL(url);
    return isAllowed(await this.robots(u.origin), this.opts.userAgent, u.pathname + u.search);
  }

  // ---- fetching -------------------------------------------------------------------------------------------------------

  /** Fetch a page (from the cache when possible). Throws AbortCrawl, RobotsDisallowed, NotCached or RequestLimitReached. */
  async get(rawUrl: string): Promise<FetchedPage> {
    return this.fetchUrl(this.normalize(rawUrl), true);
  }

  private async fetchUrl(url: string, checkRobots: boolean): Promise<FetchedPage> {
    const cached = this.readCache(url);
    if (cached) {
      this.stats.cache += 1;
      return cached;
    }
    if (this.opts.offline) throw new NotCached(url);
    if (checkRobots) {
      const d = await this.robotsDecision(url);
      if (!d.allowed) {
        this.stats.robotsDenied += 1;
        throw new RobotsDisallowed(url, d.rule);
      }
    }
    const max = this.opts.maxRetries ?? 5;
    for (let attempt = 0; ; attempt += 1) {
      let res: { status: number; headers: Headers; body: string; contentType: string; finalUrl: string; redirects: string[] };
      try {
        res = await this.requestFollowingRedirects(url);
      } catch (err) {
        if (!(err instanceof TransientNetworkError)) throw err;
        if (attempt >= max) throw new AbortCrawl('unreachable', `network errors persisted after ${max} retries (${err.message})`, url);
        await this.backoff(attempt, null, `${err.message}`, url);
        continue;
      }
      const block = detectBlock({ status: res.status, contentType: res.contentType, body: res.body, originalUrl: url, finalUrl: res.finalUrl, headers: res.headers });
      if (block === 'captcha') throw new AbortCrawl('captcha', `a CAPTCHA or bot-challenge page was served for ${url}. Stopping: this run does not try to get past it.`, url);
      if (res.status === 401 || block === 'login') throw new AbortCrawl('login-required', `${url} requires a login (status ${res.status}, final URL ${res.finalUrl}). Stopping: this run does not authenticate.`, url);
      if (res.status === 403) throw new AbortCrawl('access-denied', `${url} answered 403 Forbidden. Stopping: this run does not try to get around access controls.`, url);
      if (res.status === 429 || res.status === 503) {
        const retryAfter = parseRetryAfter(res.headers.get('retry-after'), this.now());
        const limit = this.opts.maxRetryAfterMs ?? 15 * 60_000;
        if (retryAfter !== null && retryAfter > limit) throw new AbortCrawl('rate-limited', `the server asked to wait ${Math.round(retryAfter / 1000)} s (status ${res.status}); stopping. Re-run later: the cache resumes the crawl.`, url);
        if (attempt >= max) throw new AbortCrawl('rate-limited', `still ${res.status} after ${max} retries; stopping. Re-run later: the cache resumes the crawl.`, url);
        await this.backoff(attempt, retryAfter, `status ${res.status}`, url);
        continue;
      }
      if (res.status >= 500) {
        if (attempt < max) {
          await this.backoff(attempt, null, `status ${res.status}`, url);
          continue;
        }
        this.consecutiveFailures += 1;
        if (this.consecutiveFailures >= (this.opts.maxConsecutiveFailures ?? 5)) throw new AbortCrawl('too-many-errors', `${this.consecutiveFailures} pages in a row failed with server errors; stopping.`, url);
        return { url, finalUrl: res.finalUrl, status: res.status, contentType: res.contentType, body: res.body, fetchedAt: new Date(this.now()).toISOString(), fromCache: false, redirects: res.redirects };
      }
      this.consecutiveFailures = 0;
      const page: FetchedPage = { url, finalUrl: res.finalUrl, status: res.status, contentType: res.contentType, body: res.body, fetchedAt: new Date(this.now()).toISOString(), fromCache: false, redirects: res.redirects };
      this.writeCache(page);
      this.log(`GET ${new URL(url).pathname}${new URL(url).search} -> ${res.status} ${res.contentType.split(';')[0] ?? ''} ${res.body.length} chars${attempt > 0 ? ` (after ${attempt} retr${attempt === 1 ? 'y' : 'ies'})` : ''}`);
      return page;
    }
  }

  private async backoff(attempt: number, retryAfterMs: number | null, why: string, url: string): Promise<void> {
    const exp = Math.min((this.opts.backoffBaseMs ?? 2000) * 2 ** attempt, this.opts.maxBackoffMs ?? 5 * 60_000);
    const wait = Math.max(exp, retryAfterMs ?? 0);
    this.stats.retries += 1;
    this.log(`${why} for ${new URL(url).pathname}: waiting ${wait} ms before retry ${attempt + 1}${retryAfterMs !== null ? ` (Retry-After ${retryAfterMs} ms)` : ''}`);
    await this.sleep(wait);
  }

  private async requestFollowingRedirects(startUrl: string): Promise<{ status: number; headers: Headers; body: string; contentType: string; finalUrl: string; redirects: string[] }> {
    let current = startUrl;
    const redirects: string[] = [];
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const res = await this.requestOnce(current);
      if (!REDIRECT_STATUSES.has(res.status)) return { ...res, finalUrl: current, redirects };
      const location = res.headers.get('location');
      if (!location) return { ...res, finalUrl: current, redirects };
      const next = new URL(location, current);
      next.hash = '';
      if (!this.allowedHosts.has(next.hostname.toLowerCase())) throw new AbortCrawl('off-site-redirect', `${current} redirects to another site (${next.origin}); not following. Re-run with --base-url pointing at the right host if that is intended.`, current);
      const nextUrl = next.toString();
      if (LOGIN_PATH.test(next.pathname) && !LOGIN_PATH.test(new URL(startUrl).pathname)) throw new AbortCrawl('login-required', `${startUrl} redirects to a login page (${nextUrl}). Stopping: this run does not authenticate.`, startUrl);
      if (next.pathname !== '/robots.txt') {
        const d = await this.robotsDecision(nextUrl);
        if (!d.allowed) throw new RobotsDisallowed(nextUrl, d.rule);
      }
      this.stats.redirects += 1;
      redirects.push(nextUrl);
      current = nextUrl;
    }
    throw new AbortCrawl('too-many-errors', `more than ${MAX_REDIRECTS} redirects starting at ${startUrl}`, startUrl);
  }

  /** One HTTP request, after waiting out the minimum spacing. */
  private async requestOnce(url: string): Promise<{ status: number; headers: Headers; body: string; contentType: string }> {
    if (this.opts.maxRequests !== undefined && this.stats.network >= this.opts.maxRequests) throw new RequestLimitReached(this.opts.maxRequests);
    const wait = this.lastRequestEnd + this.delayMs - this.now();
    if (wait > 0) await this.sleep(wait);
    this.stats.network += 1;
    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': this.opts.userAgent, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,text/plain;q=0.5', 'accept-language': 'en' },
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 30_000),
      });
      const contentType = res.headers.get('content-type') ?? '';
      let body = '';
      if (REDIRECT_STATUSES.has(res.status)) await res.body?.cancel();
      else body = await res.text();
      return { status: res.status, headers: res.headers, body, contentType };
    } catch (err) {
      if (err instanceof AbortCrawl) throw err;
      throw classifyNetworkError(err, url);
    } finally {
      this.lastRequestEnd = this.now();
    }
  }
}
