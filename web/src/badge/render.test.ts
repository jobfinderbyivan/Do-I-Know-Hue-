// @vitest-environment jsdom
// Badge text rules and structure for all six styles, both sizes, verified and self-reported.
import { describe, expect, it } from 'vitest';
import { BADGE_STYLES, buildBadgeData, type BadgeData, type BadgeStyleId } from '@shared/index';
import { badgeAltText, buildView, fit, formatDate, QR_QUIET_MODULES, qrMatrix, SELF_REPORTED_LINE, shortVerifyAddress } from './toolkit';
import { deckSwatches, renderBadgeSvg, SQUARE, WIDE } from './render';
import { level3Progress, progressWith, tinyDeck } from '../social/testkit';

const deck = tinyDeck(1234);
const earned = level3Progress(deck);
const SERIAL = 'HUE-7K3Q-M9XD';
const VERIFY = 'https://hue.example.app/verify/HUE-7K3Q-M9XD';
const swatches = deckSwatches(deck);

function data(verified: boolean, extra: Partial<Parameters<typeof buildBadgeData>[2]> = {}): BadgeData {
  return buildBadgeData(earned, deck, { displayName: 'Ada Lovelace', verified, serial: verified ? SERIAL : null, ...extra });
}
function svgOf(style: BadgeStyleId, d: BadgeData, size: { width: number; height: number }, verifyUrl: string | null = null): string {
  return renderBadgeSvg(style, d, { ...size, swatches, verifyUrl });
}
function parse(svg: string): Document {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  expect(doc.getElementsByTagName('parsererror').length, 'SVG must be well-formed XML').toBe(0);
  return doc;
}
function texts(svg: string): string[] {
  return Array.from(parse(svg).getElementsByTagName('text')).map((t) => (t.textContent ?? '').replace(/\s+/g, ' ').trim());
}
const ids = BADGE_STYLES.map((s) => s.id);
const sizes = [SQUARE, WIDE];

describe('every field is on every style, in both sizes', () => {
  for (const style of ids) {
    for (const size of sizes) {
      it(`${style} ${size.width}x${size.height}: title, colors, memory span, deck, date, name`, () => {
        const lines = texts(svgOf(style, data(false), size)).join(' | ').toLowerCase();
        expect(lines, 'title').toContain('color');
        expect(lines, 'title').toContain('knower');
        expect(lines, 'colors memorized').toContain('1,234');
        expect(lines, 'memory span in days').toMatch(/16 days/);
        expect(lines, 'deck name').toContain('provisional deck, 1,234 colors');
        expect(lines, 'date earned').toContain('20 dec 2026');
        expect(lines, 'display name').toContain('ada lovelace');
      });
    }
  }
});

describe('Self-reported versus Certified (section 6)', () => {
  for (const style of ids) {
    for (const size of sizes) {
      it(`${style} ${size.width}: unverified says exactly "Self-reported", never "Certified", no serial, no QR`, () => {
        const svg = svgOf(style, data(false), size, VERIFY); // even with a verify URL on hand
        expect(texts(svg)).toContain(SELF_REPORTED_LINE);
        expect(SELF_REPORTED_LINE).toBe('Self-reported');
        expect(svg).not.toMatch(/certified/i);
        expect(svg).not.toContain(SERIAL);
        expect(svg).not.toContain('data-qr');
        expect(svg).toContain('data-self-reported');
      });

      it(`${style} ${size.width}: verified shows the title with "Certified", the serial and a QR code, and no Self-reported line`, () => {
        const svg = svgOf(style, data(true), size, VERIFY);
        const all = texts(svg).join(' ').toLowerCase();
        expect(all).toContain('certified');
        expect(texts(svg)).toContain(SERIAL);
        expect(svg).toContain('data-qr');
        expect(texts(svg)).not.toContain(SELF_REPORTED_LINE);
      });
    }
  }

  it('a verified badge without a verify URL still shows the serial but draws no QR (never an empty or relative code)', () => {
    const svg = svgOf('classic', data(true), SQUARE, null);
    expect(texts(svg)).toContain(SERIAL);
    expect(svg).not.toContain('data-qr');
  });

  it('a "verified" flag without a serial degrades to Self-reported and never prints "Certified"', () => {
    const d: BadgeData = { ...data(true), serial: null };
    for (const style of ids) {
      const svg = svgOf(style, d, SQUARE, VERIFY);
      expect(svg, style).not.toMatch(/certified/i);
      expect(texts(svg), style).toContain(SELF_REPORTED_LINE);
    }
  });

  it('the QR encodes the verification URL (a square matrix with dark modules, same every time)', () => {
    const m = qrMatrix(VERIFY);
    expect(m.length).toBeGreaterThanOrEqual(21);
    expect(m.every((row) => row.length === m.length)).toBe(true);
    expect(m.flat().filter(Boolean).length).toBeGreaterThan(m.length * 4);
    expect(qrMatrix(VERIFY)).toEqual(m);
    // Finder pattern: the top-left 7x7 has a solid dark border.
    for (let i = 0; i < 7; i++) {
      expect(m[0]?.[i]).toBe(true);
      expect(m[i]?.[0]).toBe(true);
    }
  });
});

describe('the word "official"', () => {
  it('never appears unless the deck source allows it, even when the player types it or a deck name contains it', () => {
    const d = data(true, { displayName: 'Official Ada', deckName: 'Official register deck' });
    for (const style of ids) for (const size of sizes) expect(svgOf(style, d, size, VERIFY), `${style} ${size.width}`).not.toMatch(/official/i);
  });
  it('is allowed in the deck name when the deck is official (shared/badge.ts decides)', () => {
    const d = data(true, { deckName: 'Official register deck', deckIsOfficial: true });
    expect(texts(svgOf('classic', d, SQUARE, VERIFY)).join(' ')).toMatch(/official register deck/i);
  });
  it('the display name loses "Certified" on a self-reported badge', () => {
    const d = data(false, { displayName: 'Certified Official Knower' });
    for (const style of ids) {
      const svg = svgOf(style, d, SQUARE);
      expect(svg, style).not.toMatch(/certified|official/i);
      expect(texts(svg).join(' '), style).toMatch(/knower/i);
    }
  });
});

describe('structure', () => {
  it('all text elements are non-empty, and no "undefined", "NaN" or "[object" leaks into any badge', () => {
    for (const style of ids) {
      for (const size of sizes) {
        for (const verified of [false, true]) {
          const svg = svgOf(style, data(verified), size, verified ? VERIFY : null);
          const t = texts(svg);
          expect(t.length, `${style} text count`).toBeGreaterThan(8);
          expect(t.every((x) => x.length > 0), `${style} blank text`).toBe(true);
          expect(svg).not.toMatch(/undefined|NaN|\[object/);
        }
      }
    }
  });

  it('size attributes match the request and the viewBox', () => {
    for (const size of sizes) {
      const doc = parse(svgOf('neon', data(false), size));
      const root = doc.documentElement;
      expect(root.getAttribute('width')).toBe(String(size.width));
      expect(root.getAttribute('height')).toBe(String(size.height));
      expect(root.getAttribute('viewBox')).toBe(`0 0 ${size.width} ${size.height}`);
      expect(root.getAttribute('role')).toBe('img');
    }
  });

  it('carries an accessible title and description (alt text) that never over-claims', () => {
    const self = parse(svgOf('classic', data(false), SQUARE)).getElementsByTagName('desc')[0]?.textContent ?? '';
    expect(self).toContain('Self-reported');
    expect(self).not.toMatch(/certif/i);
    const ver = parse(svgOf('classic', data(true), SQUARE, VERIFY)).getElementsByTagName('desc')[0]?.textContent ?? '';
    expect(ver).toContain(`Certificate number ${SERIAL}`);
  });

  it('element ids are unique across the six styles and both sizes in one document (inline carousel safety)', () => {
    const all = ids.flatMap((s) => sizes.map((z) => svgOf(s, data(true), z, VERIFY))).join('');
    const found = [...all.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(found).size).toBe(found.length);
  });

  it('is pure: the same input gives the same string, and different players get different decoration', () => {
    expect(svgOf('playful', data(false), SQUARE)).toBe(svgOf('playful', data(false), SQUARE));
    expect(svgOf('playful', data(false), SQUARE)).not.toBe(svgOf('playful', data(false, { displayName: 'Grace Hopper' }), SQUARE));
  });

  it('is safe against markup in the display name (escaped, still well-formed)', () => {
    const d = data(false, { displayName: '<script>alert(1)</script> & "q" \'s\'' });
    for (const style of ids) {
      const svg = svgOf(style, d, SQUARE);
      expect(svg).not.toContain('<script');
      parse(svg);
      expect(texts(svg).join(' ')).toContain('<script>alert(1)</script>'); // the literal characters, as text
    }
  });

  it('a very long name and deck name stay inside their boxes by shrinking or clipping (no crash, text still present)', () => {
    const d = data(false, { displayName: 'A'.repeat(40), deckName: 'A very long provisional deck name that keeps on going and going, 1,234 colors' });
    for (const style of ids) for (const size of sizes) expect(texts(svgOf(style, d, size)).join(' ')).toMatch(/AAAA/);
  });

  it('the six styles are structurally different designs, not recolors', () => {
    const signature: Record<BadgeStyleId, string> = { classic: 'data-seal', neon: 'feGaussianBlur', regal: '<ellipse', playful: 'data-face', minimal: '<circle', retro: '<clipPath' };
    // (A signature element may also appear elsewhere, for example Playful's face uses ellipses; what matters is that each style has its own.)
    const svgs = Object.fromEntries(ids.map((s) => [s, svgOf(s, data(false), SQUARE)])) as Record<BadgeStyleId, string>;
    for (const s of ids) {
      expect(svgs[s].includes(signature[s]), `${s} has its own signature element ${signature[s]}`).toBe(true);
    }
    // Strip every color and number: the remaining skeletons must all differ from one another.
    const skeleton = (svg: string): string => svg.replace(/#[0-9a-fA-F]{3,8}\b/g, '#').replace(/-?\d+(\.\d+)?/g, '0').replace(/>[^<]*</g, '><');
    const skeletons = new Set(ids.map((s) => skeleton(svgs[s])));
    expect(skeletons.size).toBe(6);
    // They use genuinely different type: Minimal is a thin single-field design (few elements), Neon and Playful are rich.
    const count = (s: string): number => (svgs[s as BadgeStyleId].match(/<[a-zA-Z]/g) ?? []).length;
    expect(count('minimal')).toBeLessThan(count('classic'));
    expect(count('minimal')).toBeLessThan(count('playful') / 2);
  });

  it('a badge that is not earned is drawn as a preview, says so on the image, and is titled as a learner', () => {
    const partial = progressWith(deck, { 0: { streak: 5, best: 5, longestGap: 16 }, 1: { streak: 3, best: 3 } });
    const d = buildBadgeData(partial, deck, { displayName: 'Ada', verified: false });
    expect(d.eligible).toBe(false);
    for (const style of ids) {
      const svg = svgOf(style, d, SQUARE);
      expect(svg, style).toContain('data-preview');
      expect(texts(svg).join(' '), style).toContain('PREVIEW');
      expect(texts(svg).join(' ').toLowerCase(), style).toContain('learner');
      expect(svg, style).not.toMatch(/certified/i);
    }
  });

  it('rejects an unknown style and a zero size', () => {
    expect(() => renderBadgeSvg('nope' as BadgeStyleId, data(false), SQUARE)).toThrow(RangeError);
    expect(() => renderBadgeSvg('classic', data(false), { width: 0, height: 10 })).toThrow(RangeError);
  });
});

describe('helpers', () => {
  it('formatDate is locale independent', () => {
    expect(formatDate('2026-12-20')).toBe('20 Dec 2026');
    expect(formatDate('2026-01-05')).toBe('5 Jan 2026');
    expect(formatDate(null)).toBeNull();
  });
  it('fit shrinks long text to the box and clips only below the minimum size', () => {
    expect(fit('Short', 500, 50, 0.55)).toEqual({ text: 'Short', size: 50 });
    const shrunk = fit('A'.repeat(30), 500, 60, 0.6, 20);
    expect(shrunk.size).toBeLessThan(60);
    expect(shrunk.size).toBeGreaterThanOrEqual(20);
    expect(shrunk.text).toBe('A'.repeat(30));
    const clipped = fit('A'.repeat(200), 300, 60, 0.6, 20);
    expect(clipped.size).toBe(20);
    expect(clipped.text.endsWith('\u2026')).toBe(true);
  });
  it('buildView and the alt text agree on the honest wording', () => {
    expect(buildView(data(false), { width: 1, height: 1 }).certified).toBe(false);
    const alt = badgeAltText(data(false));
    expect(alt).toContain('Self-reported');
    expect(alt).toContain('16 days');
    expect(alt).toContain('20 Dec 2026');
    expect(badgeAltText(data(true))).toContain(`Certificate number ${SERIAL}`);
  });
  it('deckSwatches takes the first card of each family, in family order', () => {
    const d = tinyDeck(9);
    const sw = deckSwatches(d);
    expect(sw).toHaveLength(3);
    expect(sw[0]).toBe(`#${d.cards[0]!.hex}`);
    expect(sw[1]).toBe(`#${d.cards[1]!.hex}`);
  });
});

describe('the verification corner (found by decoding the real exports with an independent QR reader)', () => {
  it('prints the check address in words next to the serial on every verified style and size, and never on a self-reported one', () => {
    expect(shortVerifyAddress(VERIFY)).toBe('hue.example.app/verify');
    expect(shortVerifyAddress('not a url')).toBeNull();
    for (const style of ids) {
      for (const size of sizes) {
        const verified = texts(svgOf(style, data(true), size, VERIFY));
        expect(verified, `${style} ${size.width}`).toContain(SERIAL);
        expect(verified, `${style} ${size.width}`).toContain('hue.example.app/verify');
        const own = texts(svgOf(style, data(false), size, VERIFY));
        expect(own.join(' '), `${style} ${size.width}`).not.toContain('hue.example.app');
      }
    }
  });

  it('the alt text carries the full check address, and only for a certified badge', () => {
    expect(badgeAltText(data(true), VERIFY)).toContain(`Check it at ${VERIFY}.`);
    expect(badgeAltText(data(false), VERIFY)).not.toContain('Check it at');
    expect(badgeAltText(data(true), null)).not.toContain('Check it at');
  });

  it(`the QR plate keeps ${QR_QUIET_MODULES} modules of quiet zone and is big enough to scan (at least 2.8 px per module at export size)`, () => {
    const modules = qrMatrix(VERIFY).length + 2 * QR_QUIET_MODULES;
    expect(QR_QUIET_MODULES).toBeGreaterThanOrEqual(4);
    for (const style of ids) {
      for (const size of sizes) {
        const doc = parse(svgOf(style, data(true), size, VERIFY));
        const plate = doc.querySelector('[data-qr] rect');
        const w = Number(plate?.getAttribute('width'));
        expect(w / modules, `${style} ${size.width}x${size.height}: ${w}px plate for ${modules} modules`).toBeGreaterThanOrEqual(2.8);
      }
    }
  });
});
