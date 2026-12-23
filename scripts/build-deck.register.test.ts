/** The register deck build, on SYNTHETIC register records (a hand-written file in the ORCN_All_Colors.json format). */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildRegisterDeck } from './build-deck';
import { ROOT } from './lib/test-support';
import { BASIC } from './lib/vocab';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orcn-deck-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const rec = (official_name: string, hex: string, extra: object = {}) => ({
  official_name, hex, rgb: null, color_family: '', official_entry_url: `https://example.test/color/${official_name.toLowerCase().replace(/\W+/g, '-')}`,
  source_url: 'https://example.test/', source_verified: true, rgb_source: 'derived-from-hex', confidence: 'high', ...extra,
});

function write(records: unknown[], meta: object | null = { schema: 1, extractedAt: '2026-12-30T10:00:00.000Z', baseUrl: 'https://example.test', termsVerifiedForReuse: false }): string {
  const path = join(dir, 'ORCN_All_Colors.json');
  writeFileSync(path, JSON.stringify(meta === null ? records : { meta, records }));
  return path;
}

/** 11 basics plus 40 made-up colors, a drop-list name, an exact duplicate, a bad hex, a missing name and two colors only 0.002 apart. */
function sample(): unknown[] {
  const basicHex = ['#ff0000', '#0000ff', '#ffff00', '#00ff00', '#ffa500', '#800080', '#ffc0cb', '#653700', '#000000', '#ffffff', '#808080'];
  const basics = BASIC.map((b, i) => rec(b, basicHex[i]!));
  const others = Array.from({ length: 40 }, (_, i) => rec(`Made Up Color ${i + 1}`, `#${((i * 6291457 + 1234567) % 0xffffff).toString(16).padStart(6, '0')}`));
  return [
    ...basics, ...others, rec('Nipple', '#bb7777'), rec('Made Up Color 3', others[2] ? (others[2] as { hex: string }).hex : '#000000'),
    rec('Broken Hex', '#12345'), rec('', '#abcdef'), rec('Near Red', '#ff0101'),
  ];
}

describe('register deck build (synthetic records)', () => {
  it('keeps every usable entry (thinning is OFF by default), applies the editable drop list, collapses exact duplicates', () => {
    const r = buildRegisterDeck(ROOT, { input: write(sample()) });
    // 11 basics + 40 made up + Near Red = 52 usable unique; Nipple dropped; duplicate collapsed; bad hex and missing name skipped
    expect(r.deck.manifest.size).toBe(52);
    expect(r.deck.cards.map((c) => c.name)).not.toContain('Nipple');
    expect(r.deck.cards.map((c) => c.name)).not.toContain('Broken Hex');
    expect(r.deck.cards.map((c) => c.name)).toContain('Near Red'); // 0.0009 from Red: kept because thinning is off
    expect(r.built.thinning).toMatchObject({ applied: false, before: 52, after: 52 });
    expect(r.log.join('\n')).toMatch(/thinning is OFF; thinning at 0\.005 Oklab would have dropped [1-9]\d* of 52/);
    expect(r.log.join('\n')).toMatch(/1 without a name and 1 without a valid hex were skipped/);
  });

  it('uses the same tiering and ordering as the provisional deck: basics first in the fixed order', () => {
    const r = buildRegisterDeck(ROOT, { input: write(sample()) });
    expect(r.deck.cards.slice(0, 11).map((c) => c.name)).toEqual(['Red', 'Blue', 'Yellow', 'Green', 'Orange', 'Purple', 'Pink', 'Black', 'White', 'Brown', 'Grey']);
    expect(r.deck.cards.slice(0, 11).every((c) => c.tier === 0)).toBe(true);
    expect(r.deck.cards.slice(11).every((c) => c.tier >= 1)).toBe(true);
  });

  it('sets kind "register", an UNVERIFIED license in the manifest, and prints a loud warning first', () => {
    const r = buildRegisterDeck(ROOT, { input: write(sample()) });
    expect(r.deck.manifest.kind).toBe('register');
    expect(r.deck.manifest.source).toEqual({ name: 'Color register at example.test', url: 'https://example.test', license: 'UNVERIFIED: see report', commit: '', retrievedAt: '2026-12-30T10:00:00.000Z' });
    expect(r.warnings[0]).toMatch(/NOT VERIFIED AS PERMITTING REUSE/);
    expect(r.deck.manifest.attribution).toMatch(/Terms of reuse: NOT VERIFIED/);
    expect(r.deck.manifest.source.name).not.toMatch(/official/i);
  });

  it('drops the warning only when a human supplies a license, and uses the supplied attribution text', () => {
    const r = buildRegisterDeck(ROOT, { input: write(sample()), license: 'CC BY 4.0 (verified by a human 2026-12-30)', attribution: 'Names: Example Register, CC BY 4.0.' });
    expect(r.deck.manifest.source.license).toBe('CC BY 4.0 (verified by a human 2026-12-30)');
    expect(r.deck.manifest.attribution).toBe('Names: Example Register, CC BY 4.0.');
    expect(r.warnings.join(' ')).not.toMatch(/NOT VERIFIED/);
  });

  it('can still thin when asked: --thin 0.005 removes the lookalike', () => {
    const r = buildRegisterDeck(ROOT, { input: write(sample()), thinDelta: 0.005 });
    expect(r.deck.cards.map((c) => c.name)).not.toContain('Near Red');
    expect(r.built.thinning.applied).toBe(true);
  });

  it('accepts a bare array of records, gives colors that share a hex unique ids, and is deterministic', () => {
    const twins = [rec('Twin B', '#123456'), rec('Twin A', '#123456'), rec('Red', '#ff0000')];
    const path = write(twins, null);
    const a = buildRegisterDeck(ROOT, { input: path });
    const b = buildRegisterDeck(ROOT, { input: path });
    expect(a.sha256).toBe(b.sha256);
    expect(a.deck.cards.map((c) => c.id).sort()).toEqual(['123456', '123456-2', 'ff0000']);
    expect(a.deck.cards.find((c) => c.name === 'Twin A')!.id).toBe('123456');
    expect(a.warnings.join(' ')).toMatch(/basics not found/);
  });

  it('warns about slur or vulgar word-list hits that are NOT on the drop list instead of silently dropping or keeping them', () => {
    const r = buildRegisterDeck(ROOT, { input: write([...sample(), rec('Naked Truth', '#aabbcc')]) });
    expect(r.deck.cards.map((c) => c.name)).toContain('Naked Truth');
    expect(r.warnings.join(' ')).toMatch(/match the slur\/vulgar word list and were KEPT \(review[^)]*\): Naked Truth/);
  });

  it('fails clearly when there is nothing usable', () => {
    expect(() => buildRegisterDeck(ROOT, { input: write([rec('', '#ffffff'), rec('Bad', 'nope')]) })).toThrow(/no usable records/);
  });
});
