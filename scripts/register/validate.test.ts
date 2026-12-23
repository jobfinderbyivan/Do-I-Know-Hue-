import { describe, expect, it } from 'vitest';
import { parseCsv } from '../lib/csv';
import type { RawRecord } from './crawl';
import { toOrcnCsv, toOrcnFile, validate, type ValidateInput } from './validate';

/** SYNTHETIC records. */
const raw = (over: Partial<RawRecord> & { name: string | null; hex: string | null }): RawRecord => ({
  entryUrl: `https://example.test/color/${(over.name ?? 'none').toLowerCase().replace(/\W+/g, '-')}-${Math.random().toString(36).slice(2, 6)}`,
  sourceUrls: ['https://example.test/list/colors-by-name'],
  rgb: null,
  family: 'Red',
  extra: {},
  confidence: 'high',
  evidence: { name: 'h1', hex: 'label:hex', rgb: null, family: 'label:family' },
  warnings: [],
  origin: 'entry-page',
  fetch: 'ok',
  fetchDetail: null,
  listed: { name: null, hex: null, family: null },
  listKinds: ['alphabetical'],
  ...over,
});

const cleanCrawl = { complete: true, stoppedBecause: null, reconciliation: { alphabetical: 4, family: 4, sitemap: 4, onlyInAlphabetical: [], onlyInFamily: [], onlyInSitemap: [], notInSitemap: [] } } as never;
const input = (records: RawRecord[], advertised: number | null = records.length, crawl: unknown = cleanCrawl): ValidateInput => ({
  raw: records, baseUrl: 'https://example.test', advertised: { count: advertised, source: 'test' }, crawl: crawl as ValidateInput['crawl'], extractedAt: '2026-12-23T00:00:00.000Z',
});

describe('validate (synthetic records)', () => {
  const records = [
    raw({ name: 'Alpha', hex: '#FF0000', rgb: { red: 255, green: 0, blue: 0 } }),
    raw({ name: 'alpha', hex: '#00ff00' }), // duplicate name (case-insensitive), different hex
    raw({ name: 'Gamma', hex: '#ff0000' }), // duplicate hex (case-insensitive)
    raw({ name: 'Delta', hex: '#12345', confidence: 'low' }), // invalid hex
  ];
  const v = validate(input(records));

  it('keeps every record, including duplicates and invalid ones', () => {
    expect(v.records).toHaveLength(4);
    expect(v.summary.counts.discovered).toBe(4);
  });

  it('computes every count the spec asks for', () => {
    expect(v.summary.counts).toMatchObject({
      retrieved: 4, withNames: 4, withHex: 4, withValidHex: 3, invalidHex: 1, withRgbFromRegister: 1, withRgbAvailable: 3, withFamily: 4,
      uniqueHex: 2, duplicateNameRecords: 2, duplicateNameGroups: 1, duplicateHexRecords: 2, duplicateHexGroups: 1, unretrievable: 0, rgbMismatch: 0,
    });
  });

  it('converts hex to rgb mathematically when the register shows none, and preserves the hex exactly as shown', () => {
    const green = v.records.find((r) => r.official_name === 'alpha')!;
    expect(green).toMatchObject({ hex: '#00ff00', rgb: { red: 0, green: 255, blue: 0 }, rgb_source: 'derived-from-hex' });
    expect(v.records.find((r) => r.official_name === 'Alpha')!.hex).toBe('#FF0000');
    expect(v.records.find((r) => r.official_name === 'Delta')).toMatchObject({ rgb: null, rgb_source: 'none' });
  });

  it('lists the duplicate groups separately and flags the records', () => {
    expect(v.duplicates.names[0]!.records.map((r) => r.name).sort()).toEqual(['Alpha', 'alpha']);
    expect(v.duplicates.hex[0]!.key).toBe('#ff0000');
    expect(v.flags.filter((f) => f.duplicateName)).toHaveLength(2);
  });

  it('flags a shown rgb that disagrees with the hex and does not mark it verified', () => {
    const bad = validate(input([raw({ name: 'Liar', hex: '#ff0000', rgb: { red: 0, green: 0, blue: 255 } })]));
    expect(bad.summary.counts.rgbMismatch).toBe(1);
    expect(bad.records[0]!.source_verified).toBe(false);
    expect(bad.flags[0]!.issues).toContain('rgb-mismatch');
  });

  it('verifies only records read from their own entry page, well-formed and not low-confidence', () => {
    const w = validate(input([raw({ name: 'Good', hex: '#010203' }), raw({ name: 'IndexOnly', hex: '#010204', origin: 'index-only', fetch: 'not-fetched' }), raw({ name: 'Low', hex: '#010205', confidence: 'low' })]));
    expect(w.records.map((r) => r.source_verified)).toEqual([true, false, false]);
  });

  it('counts entries without name and hex as unretrievable and refuses to call the extraction complete', () => {
    const w = validate(input([raw({ name: 'Fine', hex: '#010203' }), raw({ name: null, hex: null, fetch: 'failed', origin: 'sitemap-only', confidence: 'low' })], 2));
    expect(w.summary.counts).toMatchObject({ discovered: 2, retrieved: 1, unretrievable: 1 });
    expect(w.summary.complete).toBe('no');
    expect(w.summary.completeReasons.join(' ')).toMatch(/could not be retrieved/);
  });

  it('flags a name that repeats suspiciously often (a site title picked up by mistake)', () => {
    const many = Array.from({ length: 12 }, (_, i) => raw({ name: 'Site Title', hex: `#0000${(i + 10).toString(16)}` }));
    const w = validate(input(many));
    expect(w.flags.every((f) => f.issues.includes('suspected-site-title'))).toBe(true);
    expect(w.records.every((r) => !r.source_verified)).toBe(true);
  });
});

describe('completeness verdict', () => {
  const four = [1, 2, 3, 4].map((i) => raw({ name: `C${i}`, hex: `#00000${i}` }));
  it('says yes only when counts match and the crawl and reconciliation are clean', () => {
    expect(validate(input(four)).summary.complete).toBe('yes');
  });
  it('says no when the retrieved count differs from the advertised count', () => {
    const s = validate(input(four, 6838)).summary;
    expect(s.complete).toBe('no');
    expect(s.differenceFromAdvertised).toBe(-6834);
  });
  it('cannot confirm completeness without an advertised count or without both reconciling listings', () => {
    expect(validate(input(four, null)).summary.complete).toBe('unverifiable');
    const noFam = { ...(cleanCrawl as object), reconciliation: { alphabetical: 4, family: null, sitemap: null, onlyInAlphabetical: [], onlyInFamily: [], onlyInSitemap: [], notInSitemap: [] } };
    expect(validate(input(four, 4, noFam)).summary.complete).toBe('unverifiable');
  });
  it('says no when the crawl stopped early or the index and family listings differ', () => {
    expect(validate(input(four, 4, { ...(cleanCrawl as object), complete: false, stoppedBecause: { kind: 'captcha', message: 'x', url: '' } })).summary.complete).toBe('no');
    const diff = { ...(cleanCrawl as object), reconciliation: { alphabetical: 4, family: 3, sitemap: null, onlyInAlphabetical: ['u'], onlyInFamily: [], onlyInSitemap: [], notInSitemap: [] } };
    expect(validate(input(four, 4, diff)).summary.complete).toBe('no');
  });
});

describe('deliverable files', () => {
  it('writes the same collection to CSV and JSON, with the spec schema and a never-true termsVerifiedForReuse', () => {
    const inp = input([raw({ name: 'A, "quoted"', hex: '#010203', extra: { Year: '2020' } }), raw({ name: 'B', hex: '#040506' })]);
    const v = validate(inp);
    const file = toOrcnFile(v, inp);
    const rows = parseCsv(toOrcnCsv(v));
    expect(rows.length - 1).toBe(file.records.length);
    expect(rows[0]!.slice(0, 9)).toEqual(['official_name', 'hex', 'rgb_red', 'rgb_green', 'rgb_blue', 'color_family', 'official_entry_url', 'source_url', 'source_verified']);
    expect(rows.slice(1).map((r) => r[0])).toEqual(file.records.map((r) => r.official_name));
    expect(file.records[0]).toMatchObject({ official_name: 'A, "quoted"', hex: '#010203', rgb: { red: 1, green: 2, blue: 3 }, color_family: 'Red', source_verified: true, extra: { Year: '2020' } });
    expect(file.meta).toMatchObject({ recordCount: 2, termsVerifiedForReuse: false, advertisedCount: 2 });
    expect(Object.keys(file.records[1]!)).not.toContain('extra');
    expect(JSON.parse(JSON.stringify(file))).toEqual(file);
  });
});
