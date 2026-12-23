/**
 * `--report`: write ORCN_Extraction_Report.md (docs/ORCN_EXTRACTION_SPEC.md Step 5, item 4).
 * The report states what was and was NOT verified. It never says "complete" unless `validate` found every check clean.
 */

import type { CrawlSummary } from './crawl';
import type { ProbeResult } from './probe';
import type { Validation } from './validate';

export interface ReportInput {
  validation: Validation;
  probe: ProbeResult | null;
  crawl: CrawlSummary | null;
  baseUrl: string;
  extractedAt: string;
  userAgent: string;
}

const n = (x: number): string => x.toLocaleString('en-US');
const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function renderReport(i: ReportInput): string {
  const { summary: s, duplicates } = i.validation;
  const c = s.counts;
  const out: string[] = [];
  const line = (t = ''): void => void out.push(t);

  line('# Extraction report: color register');
  line();
  line(`**Extraction date:** ${i.extractedAt}  `);
  line(`**Source:** ${i.baseUrl}  `);
  line(`**Crawler:** \`${i.userAgent}\` (scripts/extract-register.ts; at most 1 request per second, robots.txt honoured)  `);
  line();
  line('## Result');
  line();
  const verdict = s.complete === 'yes' ? 'YES, every check passed' : s.complete === 'no' ? 'NO' : 'CANNOT BE CONFIRMED';
  line(`**Complete extraction: ${verdict}.**`);
  line();
  for (const r of s.completeReasons) line(`- ${r}`);
  line();
  line('| | Count |');
  line('|---|---:|');
  line(`| Advertised by the site | ${s.advertised.count === null ? 'unknown' : n(s.advertised.count)} |`);
  line(`| Entries discovered | ${n(c.discovered)} |`);
  line(`| Records retrieved (own page read, or the listing gave name and hex) | ${n(c.retrieved)} |`);
  line(`| Difference retrieved minus advertised | ${s.differenceFromAdvertised === null ? 'n/a' : n(s.differenceFromAdvertised)} |`);
  line(`| Records with official names | ${n(c.withNames)} |`);
  line(`| Records with a HEX value | ${n(c.withHex)} (valid #rrggbb: ${n(c.withValidHex)}, invalid: ${n(c.invalidHex)}) |`);
  line(`| Records with RGB values | ${n(c.withRgbAvailable)} (shown by the register: ${n(c.withRgbFromRegister)}; converted from hex: ${n(c.withRgbAvailable - c.withRgbFromRegister)}; mismatches with the hex: ${n(c.rgbMismatch)}) |`);
  line(`| Records with a family classification | ${n(c.withFamily)} |`);
  line(`| Unique HEX values (case-insensitive) | ${n(c.uniqueHex)} |`);
  line(`| Duplicate names | ${n(c.duplicateNameRecords)} records in ${n(c.duplicateNameGroups)} groups |`);
  line(`| Duplicate HEX values | ${n(c.duplicateHexRecords)} records in ${n(c.duplicateHexGroups)} groups |`);
  line(`| Entries that could not be retrieved | ${n(c.unretrievable)} |`);
  line(`| Records verified against their own entry page (source_verified = true) | ${n(c.sourceVerified)} |`);
  line(`| Records not verified | ${n(c.unverified)} |`);
  line();
  line(`Advertised count source: ${s.advertised.source ?? 'none found on the pages read'}.`);
  line();

  line('## Method');
  line();
  line('Order of preference (spec Step 2): official export, official API, the complete alphabetical index, the color-family listings, then individual entry pages.');
  if (i.probe) {
    line();
    line(`Probe (${i.probe.probedAt}): verdict **${i.probe.verdict}**. ${i.probe.verdictDetail}`);
    const endpoints = [...new Set(i.probe.pages.flatMap((p) => p.analysis?.dataEndpoints ?? []))];
    line(endpoints.length > 0 ? `Machine-readable endpoints mentioned on the probed pages (a human should check them, an export beats crawling): ${endpoints.map((e) => `\`${e}\``).join(', ')}.` : 'No export, API or other machine-readable endpoint was found on the probed pages.');
  } else line('The probe has not been run (no data/register/probe.json).');
  if (i.crawl) {
    const k = i.crawl;
    line();
    line(`Crawl: ${k.listPages.length} listing pages read, ${n(k.entryUrlsDiscovered)} entries discovered, ${n(k.entryPagesFetched)} entry pages read (mode \`${k.entryPagesMode}\`), ${n(k.requests.network)} network requests, ${n(k.requests.cache)} answered from the cache, ${n(k.requests.retries)} retries, ${n(k.requests.robotsDenied)} URLs skipped because of robots.txt.`);
    if (k.stoppedBecause) line(`**The crawl stopped early:** ${k.stoppedBecause.kind}: ${k.stoppedBecause.message}`);
    line(`Sitemap: ${k.sitemap.files.length} file(s), ${n(k.sitemap.urls)} URLs, ${n(k.sitemap.entryLike)} that look like color entries.`);
  }
  line();

  line('## Access, robots.txt and terms');
  line();
  if (i.probe) {
    const p = i.probe;
    line(`- robots.txt status: ${p.robots.status ?? 'not read'}; Crawl-delay: ${p.robots.crawlDelaySeconds ?? 'none'}; spacing used: ${p.robots.effectiveDelayMs} ms.`);
    for (const pc of p.robots.pathChecks) line(`- \`${pc.path}\`: ${pc.allowed ? 'allowed' : 'DISALLOWED'}${pc.rule ? ` (${pc.rule})` : ''}`);
    if (p.termsPages.length === 0) line('- No terms or licence page was found automatically. Silence is not permission.');
    for (const t of p.termsPages) line(`- Terms-like page \`${t.url}\` (status ${t.status ?? 'n/a'}); licence words: ${t.mentionsLicense.join(', ') || 'none'}; restriction words: ${t.mentionsRestrictions.join(', ') || 'none'}.`);
  }
  line('- **Reuse of this data inside the app is NOT verified.** `termsVerifiedForReuse` is false in ORCN_All_Colors.json. A human must read the terms, then re-run `npm run build:deck:register -- --license "<verified licence>" --attribution-file <path>`.');
  line('- The word "official" must not be used in the product unless the register\'s publisher is identifiable and allows it (docs/DECISIONS.md section 4).');
  line();

  line('## Reconciliation of the collections');
  line();
  if (i.crawl) {
    const r = i.crawl.reconciliation;
    line(`- Alphabetical index: ${r.alphabetical ?? 'not read'}; family listings: ${r.family ?? 'not read'}; sitemap: ${r.sitemap ?? 'not read'}.`);
    if (r.alphabetical !== null && r.family !== null) line(`- Only in the alphabetical index: ${r.onlyInAlphabetical.length ? r.onlyInAlphabetical.map((u) => `\`${u}\``).join(', ') : 'none'}; only in the family listings: ${r.onlyInFamily.length ? r.onlyInFamily.map((u) => `\`${u}\``).join(', ') : 'none'} (first 20 shown).`);
    if (r.sitemap !== null) line(`- In the sitemap but in no listing: ${r.onlyInSitemap.length ? r.onlyInSitemap.map((u) => `\`${u}\``).join(', ') : 'none'}; in a listing but not the sitemap: ${r.notInSitemap.length ? r.notInSitemap.map((u) => `\`${u}\``).join(', ') : 'none'} (first 20 shown).`);
  } else line('No crawl summary available.');
  line();
  line('Families as the register labels them:');
  line();
  line(s.families.length ? s.families.map((f) => `${cell(f.name)} (${n(f.count)})`).join(', ') : 'none found');
  line();

  line('## Missing, duplicate and unverifiable entries');
  line();
  const missing = i.validation.records.map((r, idx) => ({ r, f: i.validation.flags[idx]! })).filter(({ f }) => !f.retrieved);
  line(`**Unretrievable (${n(missing.length)}):** ${missing.length ? missing.slice(0, 100).map(({ r, f }) => `\`${r.official_entry_url}\` (${f.issues.filter((x) => x.startsWith('fetch-') || x === 'missing-hex' || x === 'missing-name').join(', ') || 'not fetched'})`).join(', ') + (missing.length > 100 ? ', ...' : '') : 'none'}`);
  line();
  line(`**Duplicate names (${n(duplicates.names.length)} groups, all records kept):**`);
  for (const g of duplicates.names.slice(0, 50)) line(`- "${cell(g.key)}": ${g.records.map((r) => `${r.hex || '(no hex)'} \`${r.url}\``).join('; ')}`);
  line();
  line(`**Duplicate HEX values (${n(duplicates.hex.length)} groups, all records kept):**`);
  for (const g of duplicates.hex.slice(0, 50)) line(`- ${g.key}: ${g.records.map((r) => `"${cell(r.name)}"`).join(', ')}`);
  line();
  const reasons = new Map<string, number>();
  i.validation.flags.forEach((f, idx) => {
    if (!i.validation.records[idx]!.source_verified) for (const code of f.issues.filter((x) => !x.startsWith('duplicate'))) reasons.set(code, (reasons.get(code) ?? 0) + 1);
  });
  line(`**Why records are not verified (a record can have several reasons):** ${[...reasons].sort().map(([k, v]) => `${k}: ${n(v)}`).join(', ') || 'none'}`);
  line();

  line('## Checks performed');
  line();
  line('- Every HEX was checked against `#rrggbb` (letter case preserved as the register shows it).');
  line('- RGB was taken from the register when shown, otherwise converted mathematically from the HEX; shown values were compared with the HEX.');
  line('- Duplicate names (case-insensitive) and duplicate HEX values were identified WITHOUT removing any record.');
  line('- Names that occur suspiciously often (possible site title picked up by mistake) are flagged `suspected-site-title`.');
  line('- The CSV and the JSON are written from the same in-memory list, so they contain the same collection; the test suite asserts the row counts match.');
  line();

  line('## Limitations');
  line();
  line('- The page parser (scripts/register/parse.ts) was written WITHOUT access to the real site and tested only on synthetic fixtures. A trial run (`--crawl --limit 20`) and a look at a few cached pages in `data/register/cache/` are required before trusting a full run. The `confidence` and `source_verified` fields exist to expose parsing problems.');
  line('- The advertised count is taken from text on the site by pattern matching (or from `--advertised`), so it is only as good as that text.');
  line('- `source_verified` means: read from the record\'s own entry page, well-formed, and consistent with any listing that also showed it. It is not a statement about whether the register itself is authoritative.');
  line('- ORCN_All_Colors.xlsx is NOT generated: no spreadsheet library is installed and adding one was not justified. The CSV opens in Excel and the JSON is the complete structured dataset.');
  line('- The legal status of reusing the data is unknown (see above).');
  line();
  line('## Files');
  line();
  line('`data/register/ORCN_All_Colors.csv`, `data/register/ORCN_All_Colors.json`, `data/register/ORCN_Extraction_Report.md`, `data/register/probe.json`, `data/register/crawl-summary.json`, `data/register/records.raw.json`; raw pages are cached under `data/register/cache/` (not committed).');
  line();
  return out.join('\n');
}
