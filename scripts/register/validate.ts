/**
 * `--validate`: check the crawled records, compute every count docs/ORCN_EXTRACTION_SPEC.md Step 4 asks for, and produce the
 * final records (ORCN_All_Colors.json and .csv).
 *
 * Rules (the spec's "Do not silently discard"): a record is NEVER removed because it is a duplicate, has a bad hex or is
 * low-confidence. Problems are flagged on the record and counted. Hex is checked as #rrggbb; RGB is converted from hex
 * mathematically when the register supplies none, and compared when it does.
 */

import { toCsv } from '../lib/csv';
import { hexToRgb8 } from '../lib/oklab';
import { compareCodePoints, nameKey } from '../lib/text';
import type { CrawlSummary, RawRecord } from './crawl';
import type { OrcnFile, OrcnRecord, Rgb } from './types';

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export interface DuplicateGroup {
  /** Normalised name (case-insensitive) or lowercase hex. */
  key: string;
  records: { name: string; hex: string; url: string }[];
}

export interface RecordFlags {
  /** The entry's data was actually read: its own page loaded, or the listing gave both name and hex. */
  retrieved: boolean;
  duplicateName: boolean;
  duplicateHex: boolean;
  /** Short codes, for example 'rgb-mismatch', 'index-only', 'low-confidence'. */
  issues: string[];
}

export interface ValidationSummary {
  advertised: { count: number | null; source: string | null };
  counts: {
    discovered: number;
    /** Entries whose data was read (own page loaded, or the listing gave name and hex). */
    retrieved: number;
    withNames: number;
    withHex: number;
    withValidHex: number;
    withRgbFromRegister: number;
    withRgbAvailable: number;
    withFamily: number;
    uniqueHex: number;
    duplicateNameRecords: number;
    duplicateNameGroups: number;
    duplicateHexRecords: number;
    duplicateHexGroups: number;
    invalidHex: number;
    rgbMismatch: number;
    sourceVerified: number;
    unverified: number;
    unretrievable: number;
  };
  differenceFromAdvertised: number | null;
  /** 'yes' only when every check passes; 'unverifiable' when the advertised count is unknown. Never claimed otherwise. */
  complete: 'yes' | 'no' | 'unverifiable';
  completeReasons: string[];
  families: { name: string; count: number }[];
}

export interface Validation {
  records: OrcnRecord[];
  flags: RecordFlags[];
  summary: ValidationSummary;
  duplicates: { names: DuplicateGroup[]; hex: DuplicateGroup[] };
}

export interface ValidateInput {
  raw: RawRecord[];
  baseUrl: string;
  advertised: { count: number | null; source: string | null };
  crawl: CrawlSummary | null;
  extractedAt: string;
}

function rgbEqual(a: Rgb, b: Rgb): boolean {
  return a.red === b.red && a.green === b.green && a.blue === b.blue;
}

export function validate(input: ValidateInput): Validation {
  const raw = [...input.raw].sort((a, b) => compareCodePoints(nameKeyOf(a), nameKeyOf(b)) || compareCodePoints(a.hex ?? '', b.hex ?? '') || compareCodePoints(a.entryUrl, b.entryUrl));
  function nameKeyOf(r: RawRecord): string {
    return nameKey(r.name ?? '');
  }

  // Names that occur very often are probably a site title picked up by mistake, not a color name.
  const nameCounts = new Map<string, number>();
  for (const r of raw) if (r.name) nameCounts.set(nameKey(r.name), (nameCounts.get(nameKey(r.name)) ?? 0) + 1);
  const suspiciousThreshold = Math.max(5, Math.ceil(raw.length * 0.02));

  const hexCounts = new Map<string, number>();
  for (const r of raw) if (r.hex && HEX_RE.test(r.hex)) hexCounts.set(r.hex.toLowerCase(), (hexCounts.get(r.hex.toLowerCase()) ?? 0) + 1);

  const records: OrcnRecord[] = [];
  const flags: RecordFlags[] = [];
  let mismatches = 0;
  for (const r of raw) {
    const issues: string[] = [];
    const name = r.name ?? '';
    const hex = r.hex ?? '';
    const hexValid = HEX_RE.test(hex);
    if (name === '') issues.push('missing-name');
    if (hex === '') issues.push('missing-hex');
    else if (!hexValid) issues.push('invalid-hex');
    if (r.fetch === 'failed' || r.fetch === 'robots-disallowed') issues.push(`fetch-${r.fetch}`);
    if (r.origin === 'index-only') issues.push('index-only');
    if (r.origin === 'sitemap-only') issues.push('sitemap-only');
    if (r.confidence === 'low') issues.push('low-confidence');
    if (r.warnings.some((w) => w.includes('disagree'))) issues.push('sources-disagree');
    if (name !== '' && (nameCounts.get(nameKey(name)) ?? 0) >= suspiciousThreshold) issues.push('suspected-site-title');

    let rgb: Rgb | null = null;
    let rgbSource: OrcnRecord['rgb_source'] = 'none';
    const derived: Rgb | null = hexValid ? (([red, green, blue]) => ({ red, green, blue }))(hexToRgb8(hex)) : null;
    if (r.rgb) {
      rgb = r.rgb;
      rgbSource = 'register';
      if (derived && !rgbEqual(r.rgb, derived)) {
        issues.push('rgb-mismatch');
        mismatches += 1;
      }
    } else if (derived) {
      rgb = derived;
      rgbSource = 'derived-from-hex';
    }

    const dupName = name !== '' && (nameCounts.get(nameKey(name)) ?? 0) > 1;
    const dupHex = hexValid && (hexCounts.get(hex.toLowerCase()) ?? 0) > 1;
    if (dupName) issues.push('duplicate-name');
    if (dupHex) issues.push('duplicate-hex');

    const verified = r.origin === 'entry-page' && r.fetch === 'ok' && name !== '' && hexValid && r.confidence !== 'low' && !issues.includes('rgb-mismatch') && !issues.includes('sources-disagree') && !issues.includes('suspected-site-title');
    const rec: OrcnRecord = {
      official_name: name,
      hex,
      rgb,
      color_family: r.family ?? '',
      official_entry_url: r.entryUrl,
      source_url: r.sourceUrls[r.sourceUrls.length - 1] ?? r.entryUrl,
      source_verified: verified,
      rgb_source: rgbSource,
      confidence: r.confidence,
      ...(Object.keys(r.extra).length > 0 ? { extra: r.extra } : {}),
    };
    records.push(rec);
    flags.push({ retrieved: r.fetch === 'ok' || (name !== '' && hex !== ''), duplicateName: dupName, duplicateHex: dupHex, issues });
  }

  // duplicate groups (kept, listed separately)
  const group = (keyOf: (i: number) => string | null): DuplicateGroup[] => {
    const m = new Map<string, DuplicateGroup>();
    records.forEach((r, i) => {
      const k = keyOf(i);
      if (k === null) return;
      const g = m.get(k) ?? { key: k, records: [] };
      g.records.push({ name: r.official_name, hex: r.hex, url: r.official_entry_url });
      m.set(k, g);
    });
    return [...m.values()].filter((g) => g.records.length > 1).sort((a, b) => a.key.localeCompare(b.key));
  };
  const dupNames = group((i) => (records[i]!.official_name === '' ? null : nameKey(records[i]!.official_name)));
  const dupHex = group((i) => (HEX_RE.test(records[i]!.hex) ? records[i]!.hex.toLowerCase() : null));

  const withNames = records.filter((r) => r.official_name !== '').length;
  const withHex = records.filter((r) => r.hex !== '').length;
  const retrieved = flags.filter((f) => f.retrieved).length;
  const counts: ValidationSummary['counts'] = {
    discovered: records.length,
    retrieved,
    withNames,
    withHex,
    withValidHex: records.filter((r) => HEX_RE.test(r.hex)).length,
    withRgbFromRegister: records.filter((r) => r.rgb_source === 'register').length,
    withRgbAvailable: records.filter((r) => r.rgb !== null).length,
    withFamily: records.filter((r) => r.color_family !== '').length,
    uniqueHex: hexCounts.size,
    duplicateNameRecords: dupNames.reduce((n, g) => n + g.records.length, 0),
    duplicateNameGroups: dupNames.length,
    duplicateHexRecords: dupHex.reduce((n, g) => n + g.records.length, 0),
    duplicateHexGroups: dupHex.length,
    invalidHex: flags.filter((f) => f.issues.includes('invalid-hex')).length,
    rgbMismatch: mismatches,
    sourceVerified: records.filter((r) => r.source_verified).length,
    unverified: records.filter((r) => !r.source_verified).length,
    unretrievable: records.length - retrieved,
  };

  const reasons: string[] = [];
  let complete: ValidationSummary['complete'] = 'yes';
  const fail = (why: string): void => {
    complete = 'no';
    reasons.push(why);
  };
  if (input.advertised.count === null) {
    complete = 'unverifiable';
    reasons.push('no advertised count is known, so completeness cannot be checked (pass --advertised N after reading the number on the site)');
  } else if (counts.retrieved !== input.advertised.count) {
    fail(`retrieved ${counts.retrieved} differs from the advertised ${input.advertised.count} (difference ${counts.retrieved - input.advertised.count})`);
  }
  if (counts.unretrievable > 0) fail(`${counts.unretrievable} discovered entries could not be retrieved`);
  const retrievedWithoutValidHex = records.filter((r, i) => flags[i]!.retrieved && !HEX_RE.test(r.hex)).length;
  if (retrievedWithoutValidHex > 0) fail(`${retrievedWithoutValidHex} retrieved records have no valid #rrggbb hex`);
  if (!input.crawl) {
    if (complete === 'yes') complete = 'unverifiable';
    reasons.push('no crawl summary is available');
  } else {
    if (!input.crawl.complete) fail(`the crawl did not run to the end (${input.crawl.stoppedBecause ? `${input.crawl.stoppedBecause.kind}: ${input.crawl.stoppedBecause.message}` : 'see crawl-summary.json'})`);
    const rec = input.crawl.reconciliation;
    if (rec.alphabetical === null || rec.family === null) {
      if (complete === 'yes') complete = 'unverifiable';
      reasons.push('the alphabetical index and the family listings were not both read, so they could not be reconciled');
    } else if (rec.onlyInAlphabetical.length > 0 || rec.onlyInFamily.length > 0) {
      fail(`the alphabetical index (${rec.alphabetical}) and the family listings (${rec.family}) do not list the same entries`);
    }
  }
  if (complete === 'yes') reasons.push('retrieved count equals the advertised count, nothing is unretrievable, every hex is valid, and the crawl and the index/family reconciliation are clean');

  const famCounts = new Map<string, number>();
  for (const r of records) if (r.color_family !== '') famCounts.set(r.color_family, (famCounts.get(r.color_family) ?? 0) + 1);
  const families = [...famCounts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));

  return {
    records,
    flags,
    summary: {
      advertised: input.advertised,
      counts,
      differenceFromAdvertised: input.advertised.count === null ? null : counts.retrieved - input.advertised.count,
      complete,
      completeReasons: reasons,
      families,
    },
    duplicates: { names: dupNames, hex: dupHex },
  };
}

/** The deliverable JSON: metadata plus the records. `termsVerifiedForReuse` is always false here; only a human can change it. */
export function toOrcnFile(v: Validation, input: ValidateInput): OrcnFile {
  return {
    meta: {
      schema: 1,
      extractedAt: input.extractedAt,
      baseUrl: input.baseUrl,
      advertisedCount: input.advertised.count,
      advertisedCountSource: input.advertised.source,
      recordCount: v.records.length,
      termsVerifiedForReuse: false,
      note: 'Records are exactly what the register pages showed; nothing was added or removed. See ORCN_Extraction_Report.md for counts, duplicates and limits. Reuse terms are NOT verified.',
    },
    records: v.records,
  };
}

export const CSV_HEADER = [
  'official_name', 'hex', 'rgb_red', 'rgb_green', 'rgb_blue', 'color_family', 'official_entry_url', 'source_url', 'source_verified',
  'rgb_source', 'confidence', 'duplicate_name', 'duplicate_hex', 'issues', 'extra',
] as const;

/** One CSV row per record, same records and order as the JSON. */
export function toOrcnCsv(v: Validation): string {
  const rows: string[][] = [[...CSV_HEADER]];
  v.records.forEach((r, i) => {
    const f = v.flags[i]!;
    rows.push([
      r.official_name, r.hex, r.rgb ? String(r.rgb.red) : '', r.rgb ? String(r.rgb.green) : '', r.rgb ? String(r.rgb.blue) : '', r.color_family,
      r.official_entry_url, r.source_url, String(r.source_verified), r.rgb_source, r.confidence, String(f.duplicateName), String(f.duplicateHex),
      f.issues.join(';'), r.extra ? JSON.stringify(r.extra) : '',
    ]);
  });
  return toCsv(rows);
}
