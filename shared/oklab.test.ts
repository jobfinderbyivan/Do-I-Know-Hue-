import { describe, expect, it } from 'vitest';
import {
  bestTextColor,
  bestTextColorInfo,
  contrastRatio,
  hexDistance,
  hexToOklab,
  hexToRgb8,
  MIN_TEXT_CONTRAST,
  oklabDistance,
  overlayTint,
  relativeLuminance,
} from './oklab';

// Reference values were produced by the research code (research/data/common.py, hexes_to_oklab) for the same hexes.
const REF: Array<[string, number, number, number]> = [
  ['ff0000', 0.6279553606145516, 0.22486306106597398, 0.1258462985307351],
  ['0000ff', 0.4520137183853429, -0.03245698416876397, -0.3115281476783751],
  ['00ff00', 0.8664396115356694, -0.23388757418790818, 0.17949847989672985],
  ['808080', 0.5998708017071177, 4.856132163055804e-11, 2.2359528895066205e-08],
  ['ffffff', 0.9999999934735462, 8.095285553011422e-11, 3.727390762708893e-08],
  ['000000', 0, 0, 0],
  ['b56edc', 0.6590302042646438, 0.11540019475647229, -0.12652450883270772],
  ['06c2ac', 0.7300962609212059, -0.13111937859351058, -0.0017760866727477564],
  ['d9ad7f', 0.7766673903233807, 0.03059403763394858, 0.07369992674442316],
  ['ffc0cb', 0.8677384452944413, 0.07298036983167822, 0.009071448762443812],
];

describe('hex to Oklab matches the research code', () => {
  for (const [hex, L, a, b] of REF) {
    it(`#${hex}`, () => {
      const o = hexToOklab(hex);
      expect(o.L).toBeCloseTo(L, 9);
      expect(o.a).toBeCloseTo(a, 9);
      expect(o.b).toBeCloseTo(b, 9);
    });
  }
  it('distances match', () => {
    expect(hexDistance('ff0000', '0000ff')).toBeCloseTo(0.53708981869576, 9);
    expect(hexDistance('ff0000', 'ffc0cb')).toBeCloseTo(0.30692123604205457, 9);
    expect(hexDistance('b56edc', '06c2ac')).toBeCloseTo(0.2852796054483581, 9);
    expect(hexDistance('d9ad7f', 'ffc0cb')).toBeCloseTo(0.11944613169536057, 9);
    expect(oklabDistance(hexToOklab('123456'), hexToOklab('123456'))).toBe(0);
  });
  it('accepts #rrggbb, upper case and the 3-digit form; rejects junk', () => {
    expect(hexToRgb8('#FF8000')).toEqual([255, 128, 0]);
    expect(hexToRgb8('f80')).toEqual([255, 136, 0]);
    expect(() => hexToRgb8('12345')).toThrow(RangeError);
    expect(() => hexToRgb8('gggggg')).toThrow(RangeError);
  });
});

describe('WCAG contrast', () => {
  it('known values', () => {
    expect(contrastRatio('000000', 'ffffff')).toBeCloseTo(21, 6);
    expect(contrastRatio('ffffff', 'ffffff')).toBeCloseTo(1, 9);
    expect(contrastRatio('777777', 'ffffff')).toBeCloseTo(4.478, 2); // the classic "just fails AA" grey
    expect(contrastRatio('767676', 'ffffff')).toBeGreaterThan(4.5); // the darkest grey that passes AA on white
    expect(relativeLuminance('ffffff')).toBeCloseTo(1, 9);
    expect(relativeLuminance('000000')).toBe(0);
    expect(relativeLuminance('ff0000')).toBeCloseTo(0.2126, 4);
  });
  it('is symmetric', () => {
    expect(contrastRatio('336699', 'ffcc00')).toBeCloseTo(contrastRatio('ffcc00', '336699'), 12);
  });
});

describe('bestTextColor', () => {
  it('picks near-black on light colors and white on dark ones', () => {
    expect(bestTextColor('ffffff')).not.toBe('#ffffff');
    expect(bestTextColor('ffff00')).not.toBe('#ffffff');
    expect(bestTextColor('000000')).toBe('#ffffff');
    expect(bestTextColor('000066')).toBe('#ffffff');
  });
  it('reaches 4.5:1 on every color of a 17x17x17 grid (including the awkward mid-tones)', () => {
    let worst = Infinity;
    for (let r = 0; r <= 255; r += 15) {
      for (let g = 0; g <= 255; g += 15) {
        for (let b = 0; b <= 255; b += 15) {
          const hex = [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
          const info = bestTextColorInfo(hex);
          worst = Math.min(worst, info.ratio);
          expect(info.meetsAA, `#${hex} ratio ${info.ratio}`).toBe(true);
          expect(contrastRatio(hex, info.color)).toBeCloseTo(info.ratio, 9);
        }
      }
    }
    expect(worst).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
  });
});

describe('overlayTint', () => {
  it('uses a white veil on dark colors and a black veil on light colors', () => {
    expect(overlayTint('000033').fill).toMatch(/^rgba\(255, 255, 255,/);
    expect(overlayTint('ffeecc').fill).toMatch(/^rgba\(0, 0, 0,/);
  });
  it('keeps the chip text readable (4.5:1) on the veiled color', () => {
    for (const hex of ['000000', '808080', 'ffffff', 'ff0000', '00ff00', '0000ff', 'ffc0cb', '653700', '777777', '999999']) {
      const t = overlayTint(hex);
      const m = /^rgba\((\d+), \d+, \d+, ([\d.]+)\)$/.exec(t.fill)!;
      const veil = Number(m[1]);
      const alpha = Number(m[2]);
      const [r, g, b] = hexToRgb8(hex);
      const veiled = [r, g, b].map((c) => Math.round(c * (1 - alpha) + veil * alpha).toString(16).padStart(2, '0')).join('');
      expect(contrastRatio(veiled, t.text), `#${hex}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    }
  });
});
