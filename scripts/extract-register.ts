/**
 * Register extractor.  Run:  npm run extract:register -- <actions> [options]
 *
 * Actions (run in this order when several are given):
 *   --probe      look at the site (robots.txt, start pages, terms links, advertised count) and write data/register/probe.json.
 *                Stops with exit code 2 if the host is unreachable, blocked, needs a login, shows a CAPTCHA or robots.txt forbids us.
 *   --crawl      list pages, then entry pages; resumable (every page is cached under data/register/cache/). Needs a good probe
 *                and --terms-reviewed (a human read the site's terms). Writes records.raw.json and crawl-summary.json.
 *   --validate   check the records, count everything the spec asks for, write ORCN_All_Colors.json and ORCN_All_Colors.csv.
 *   --report     write ORCN_Extraction_Report.md.
 *
 * Options:
 *   --base-url <url>        default https://color-register.org (the user's spec says color-registry.org: a different domain; pass it here to use it)
 *   --advertised <n>        the entry count the site advertises, if you read it yourself (otherwise guessed from page text)
 *   --entry-pages <mode>    auto (default: entries whose listing data is incomplete + a 60-entry check sample), all, missing
 *   --limit <n>             stop gracefully after n NETWORK requests (use for a trial run, then run again to continue)
 *   --max-list-pages <n>    safety cap on listing pages (default 400)
 *   --offline               use only the cache, never the network (re-parse after changing parse.ts)
 *   --refresh               ignore cached copies
 *   --seed <path-or-url>    extra start page (repeatable)
 *   --entry-pattern <re>    path regex identifying an entry page   --list-pattern <re>   path regex identifying listing pages
 *   --delay-ms <n>          spacing between requests (never below 1000)
 *   --data-dir <dir>        default data/register
 * Environment: REGISTER_CONTACT adds a contact to the User-Agent. If your network needs a proxy, Node needs NODE_USE_ENV_PROXY=1
 * (and NODE_EXTRA_CA_CERTS pointing at the proxy's CA bundle when it re-signs TLS).
 *
 * Exit codes: 0 ok, 1 usage or I/O error, 2 probe says stop, 3 crawl aborted (access control, rate limit, unreachable), 4 gate not met.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { crawl, type CrawlSummary, type EntryPagesMode, type RawRecord } from './register/crawl';
import { PoliteFetcher, buildUserAgent } from './register/http';
import { DEFAULT_PATTERNS, SEED_PATHS, type UrlPatterns } from './register/parse';
import { runProbe, type ProbeResult } from './register/probe';
import { renderReport } from './register/report';
import type { OrcnFile } from './register/types';
import { toOrcnCsv, toOrcnFile, validate, type ValidateInput, type Validation } from './register/validate';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const DEFAULT_BASE_URL = 'https://color-register.org';

export interface CliDeps {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  dnsLookup?: (host: string) => Promise<string[]>;
  env?: NodeJS.ProcessEnv;
  root?: string;
  out?: (line: string) => void;
}

const readJson = <T>(path: string): T | null => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null);

/** Pick the advertised count: the operator's number, else the most frequent plausible number the site's own text showed. */
export function chooseAdvertised(flag: string | undefined, crawlSummary: CrawlSummary | null, probe: ProbeResult | null): { count: number | null; source: string | null } {
  if (flag !== undefined) {
    const count = Number(flag.replace(/[,_ ]/g, ''));
    if (!Number.isInteger(count) || count < 0) throw new Error(`--advertised must be a whole number, got ${flag}`);
    return { count, source: '--advertised (entered by the operator; check it against the site)' };
  }
  const cands = [...(crawlSummary?.advertisedCounts ?? []), ...(probe?.advertisedCountCandidates ?? [])].filter((c) => c.value >= 100);
  if (cands.length === 0) return { count: null, source: null };
  const freq = new Map<number, { n: number; first: (typeof cands)[number] }>();
  for (const c of cands) freq.set(c.value, { n: (freq.get(c.value)?.n ?? 0) + 1, first: freq.get(c.value)?.first ?? c });
  const best = [...freq].sort((a, b) => b[1].n - a[1].n || b[0] - a[0])[0]!;
  return { count: best[0], source: `guessed from text on ${best[1].first.pageUrl}: "${best[1].first.snippet}" (seen ${best[1].n} time(s); confirm on the site)` };
}

/** True for our own synthetic test servers (localhost, 127.x, ::1). Real registry hosts are never loopback. */
export function isLoopbackHost(baseUrl: string): boolean {
  const host = new URL(baseUrl).hostname.toLowerCase();
  return host === 'localhost' || host === '::1' || host === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

export async function runCli(argv: string[], deps: CliDeps = {}): Promise<number> {
  const out = deps.out ?? ((l: string): void => console.log(l));
  const env = deps.env ?? process.env;
  const root = deps.root ?? ROOT;
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        probe: { type: 'boolean' }, crawl: { type: 'boolean' }, validate: { type: 'boolean' }, report: { type: 'boolean' }, help: { type: 'boolean' },
        'base-url': { type: 'string', default: DEFAULT_BASE_URL }, advertised: { type: 'string' }, 'entry-pages': { type: 'string', default: 'auto' },
        limit: { type: 'string' }, 'max-list-pages': { type: 'string' }, 'verify-sample': { type: 'string' }, offline: { type: 'boolean' }, refresh: { type: 'boolean' },
        'terms-reviewed': { type: 'boolean' }, seed: { type: 'string', multiple: true }, 'entry-pattern': { type: 'string' }, 'list-pattern': { type: 'string' },
        'delay-ms': { type: 'string' }, 'data-dir': { type: 'string' }, 'written-permission': { type: 'string' },
      },
      strict: true,
    }));
  } catch (e) {
    out(`error: ${(e as Error).message}\nrun with --help for usage`);
    return 1;
  }
  if (values.help || !(values.probe || values.crawl || values.validate || values.report)) {
    out('usage: npm run extract:register -- [--probe] [--crawl --terms-reviewed] [--validate] [--report] [--base-url URL] [--advertised N] [--limit N] [--entry-pages auto|all|missing] [--offline] ...\nsee the header of scripts/extract-register.ts and docs/DATA_PIPELINE.md');
    return values.help ? 0 : 1;
  }

  const dataDir = resolve(root, values['data-dir'] ?? 'data/register');
  mkdirSync(dataDir, { recursive: true });
  const logFile = join(dataDir, 'crawl.log');
  const log = (line: string): void => {
    out(line);
    try {
      appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
    } catch {
      /* logging must never stop a run */
    }
  };
  const baseUrl = new URL(values['base-url']).toString().replace(/\/$/, '');
  const userAgent = buildUserAgent(env.REGISTER_CONTACT);
  const paths = {
    probe: join(dataDir, 'probe.json'),
    raw: join(dataDir, 'records.raw.json'),
    crawl: join(dataDir, 'crawl-summary.json'),
    csv: join(dataDir, 'ORCN_All_Colors.csv'),
    json: join(dataDir, 'ORCN_All_Colors.json'),
    report: join(dataDir, 'ORCN_Extraction_Report.md'),
    validation: join(dataDir, 'validation.json'),
  };
  const wantsNetwork = !values.offline && (values.probe || values.crawl);

  // ---- hard permission gate (real hosts only) ----
  // The Terms of Service of color-register.org (RTOC v2.6, checked 2026-12-23), section 4, say the site licence "does not include
  // downloading or copying data from the Register for the benefit of another vendor or third party" nor "any use of data mining,
  // robots, or similar data-gathering and extraction tools"; section 11 forbids copying or using Content "for commercial or public
  // purposes" without written permission. robots.txt allows crawling, but the Terms govern. So this tool refuses to contact a real
  // host unless the operator supplies the written permission it was granted. Loopback hosts (our own synthetic test servers) and
  // injected test fetchers are exempt.
  if (wantsNetwork && !deps.fetchImpl && !isLoopbackHost(baseUrl)) {
    const permissionFile = values['written-permission'];
    const granted = permissionFile !== undefined && existsSync(resolve(root, permissionFile)) && statSync(resolve(root, permissionFile)).size > 20;
    if (!granted) {
      out(
        `REFUSED: this tool will not contact ${baseUrl} without written permission from its owner.\n` +
          'The site\'s Terms of Service forbid data mining, robots and copying data for third parties, and forbid using its content for\n' +
          'commercial or public purposes without written permission. Ask the register for a licence or an export, save their written\n' +
          'reply in a file, and pass it with --written-permission <file>. Nothing was requested from the network.',
      );
      return 5;
    }
  }
  if (wantsNetwork && !deps.fetchImpl && (env.HTTPS_PROXY || env.https_proxy) && env.NODE_USE_ENV_PROXY !== '1') {
    log('note: HTTPS_PROXY is set but NODE_USE_ENV_PROXY=1 is not: Node will NOT use the proxy. If the host is reachable only through it, re-run with NODE_USE_ENV_PROXY=1.');
  }

  const delay = values['delay-ms'] !== undefined ? Number(values['delay-ms']) : undefined;
  const limit = values.limit !== undefined ? Number(values.limit) : undefined;
  const fetcher = new PoliteFetcher({
    baseUrl,
    cacheDir: join(dataDir, 'cache'),
    userAgent,
    ...(delay !== undefined && Number.isFinite(delay) ? { minDelayMs: delay } : {}),
    ...(limit !== undefined && Number.isFinite(limit) ? { maxRequests: limit } : {}),
    ...(values.offline ? { offline: true } : {}),
    ...(values.refresh ? { refresh: true } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    log,
  });
  const nowDate = (): Date => new Date(deps.now ? deps.now() : Date.now());

  // ---- --probe ----
  if (values.probe) {
    log(`probing ${baseUrl} as "${userAgent}"`);
    const probe = await runProbe({ fetcher, baseUrl, now: nowDate, ...(deps.dnsLookup ? { dnsLookup: deps.dnsLookup } : {}), log });
    writeFileSync(paths.probe, JSON.stringify(probe, null, 2) + '\n');
    log(`probe verdict: ${probe.verdict}. ${probe.verdictDetail}`);
    for (const p of probe.pages) log(`  ${p.path}: ${p.error ?? `HTTP ${p.status} ${p.contentType ?? ''}${p.analysis?.title ? ` "${p.analysis.title}"` : ''}`}`);
    if (probe.advertisedCountCandidates.length > 0) log(`  advertised-count candidates: ${[...new Set(probe.advertisedCountCandidates.map((c) => c.value))].join(', ')} (see probe.json for the text)`);
    for (const t of probe.termsPages) log(`  terms-like page: ${t.url} (HTTP ${t.status ?? 'n/a'}); read it before --crawl`);
    log(`wrote ${paths.probe}`);
    if (probe.verdict !== 'ok') {
      log('STOP: the probe did not come back clean. Nothing was crawled. This tool does not try to get around blocks, logins or CAPTCHAs; fix the cause (allow the host, ask the owner) and probe again.');
      return 2;
    }
  }

  // ---- --crawl ----
  if (values.crawl) {
    if (!values.offline) {
      const probe = readJson<ProbeResult>(paths.probe);
      if (!probe || probe.verdict !== 'ok' || new URL(probe.baseUrl).origin !== new URL(baseUrl).origin) {
        log(`GATE: no clean probe for ${baseUrl}. Run --probe first and resolve its verdict (found: ${probe ? `${probe.verdict} for ${probe.baseUrl}` : 'no probe.json'}).`);
        return 4;
      }
      if (!values['terms-reviewed']) {
        log('GATE: a human must read the site\'s terms before the crawl. Terms-like pages found by the probe:');
        for (const t of probe.termsPages) log(`  ${t.url}`);
        if (probe.termsPages.length === 0) log('  (none found automatically: look for them by hand; silence is not permission)');
        log('Then re-run with --terms-reviewed to confirm that automated, rate-limited access is allowed.');
        return 4;
      }
    }
    const mode = values['entry-pages'] as EntryPagesMode;
    if (!['auto', 'all', 'missing'].includes(mode)) {
      log(`--entry-pages must be auto, all or missing, got ${mode}`);
      return 1;
    }
    const patterns: UrlPatterns = {
      entry: values['entry-pattern'] ? new RegExp(values['entry-pattern'], 'i') : DEFAULT_PATTERNS.entry,
      list: values['list-pattern'] ? new RegExp(values['list-pattern'], 'i') : DEFAULT_PATTERNS.list,
    };
    const seeds = [...SEED_PATHS.map((p) => new URL(p, baseUrl).toString()), ...(values.seed ?? []).map((s) => new URL(s, baseUrl).toString())];
    const { records, summary } = await crawl({
      fetcher, baseUrl, patterns, seeds, entryPages: mode, now: nowDate, log,
      ...(values['max-list-pages'] ? { maxListPages: Number(values['max-list-pages']) } : {}),
      ...(values['verify-sample'] ? { verifySample: Number(values['verify-sample']) } : {}),
    });
    writeFileSync(paths.raw, JSON.stringify({ schema: 1, baseUrl, records }, null, 1) + '\n');
    writeFileSync(paths.crawl, JSON.stringify(summary, null, 2) + '\n');
    log(`crawl: ${summary.entryUrlsDiscovered} entries discovered, ${summary.entryPagesFetched} entry pages read, ${summary.requests.network} network requests, complete: ${summary.complete}`);
    log(`wrote ${paths.raw} and ${paths.crawl}`);
    if (summary.stoppedBecause && summary.stoppedBecause.kind !== 'request-limit') {
      log(`STOPPED (${summary.stoppedBecause.kind}): ${summary.stoppedBecause.message}\nProgress is saved in the cache; fix the cause and run the same command again to resume.`);
      return 3;
    }
  }

  // ---- --validate / --report ----
  if (values.validate || values.report) {
    const rawFile = readJson<{ baseUrl: string; records: RawRecord[] }>(paths.raw);
    if (!rawFile) {
      log(`no ${paths.raw}: run --crawl first`);
      return 1;
    }
    const crawlSummary = readJson<CrawlSummary>(paths.crawl);
    const probe = readJson<ProbeResult>(paths.probe);
    const existing = readJson<OrcnFile>(paths.json);
    const extractedAt = values.validate || !existing ? nowDate().toISOString() : existing.meta.extractedAt;
    const input: ValidateInput = { raw: rawFile.records, baseUrl: rawFile.baseUrl, advertised: chooseAdvertised(values.advertised, crawlSummary, probe), crawl: crawlSummary, extractedAt };
    const v: Validation = validate(input);
    const c = v.summary.counts;
    if (values.validate) {
      writeFileSync(paths.json, JSON.stringify(toOrcnFile(v, input), null, 2) + '\n');
      writeFileSync(paths.csv, toOrcnCsv(v));
      writeFileSync(paths.validation, JSON.stringify({ summary: v.summary, duplicates: v.duplicates, issues: v.records.map((r, i) => ({ url: r.official_entry_url, issues: v.flags[i]!.issues })).filter((x) => x.issues.length > 0) }, null, 2) + '\n');
      log(`validate: ${c.retrieved} retrieved of ${v.summary.advertised.count ?? 'unknown'} advertised; ${c.withValidHex} valid hex, ${c.uniqueHex} unique hex, ${c.duplicateNameGroups} duplicate-name groups, ${c.duplicateHexGroups} duplicate-hex groups, ${c.unretrievable} unretrievable; complete: ${v.summary.complete}`);
      for (const r of v.summary.completeReasons) log(`  - ${r}`);
      log(`wrote ${paths.json}, ${paths.csv}, ${paths.validation}`);
    }
    if (values.report) {
      writeFileSync(paths.report, renderReport({ validation: v, probe, crawl: crawlSummary, baseUrl: rawFile.baseUrl, extractedAt, userAgent }));
      log(`wrote ${paths.report}`);
    }
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      console.error(e instanceof Error ? e.stack : e);
      process.exit(1);
    },
  );
}
