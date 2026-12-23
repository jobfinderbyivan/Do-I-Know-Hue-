import { describe, expect, it } from 'vitest';
import { hexToOklab, hexToRgb8, isHex6, normalizeHex, oklabDistance, oklabToOklch } from './oklab';

describe('hex parsing', () => {
  it('parses #rrggbb and rrggbb in any case', () => {
    expect(hexToRgb8('#FF8000')).toEqual([255, 128, 0]);
    expect(hexToRgb8('00ff7f')).toEqual([0, 255, 127]);
    expect(normalizeHex('#AbCdEf')).toBe('abcdef');
  });
  it('rejects malformed values', () => {
    for (const bad of ['', '#fff', '#ggg000', '#ff00001', 'red', '##ff0000']) {
      expect(isHex6(bad)).toBe(false);
      expect(() => hexToRgb8(bad)).toThrow();
    }
  });
});

describe('Oklab conversion', () => {
  // Reference values: the Oklab coordinates of the sRGB primaries as listed in CSS Color Module Level 4 (Ottosson's
  // published matrices), quoted to 3 decimals. The strongest evidence for the conversion is the card-for-card parity with
  // the Python reference in build-deck.parity.test.ts; this test is an independent sanity check of the well-known values.
  it('matches published Oklab values for the sRGB primaries', () => {
    const red = hexToOklab('#ff0000');
    expect(red.L).toBeCloseTo(0.628, 3);
    expect(red.a).toBeCloseTo(0.225, 3);
    expect(red.b).toBeCloseTo(0.126, 3);
    const green = hexToOklab('#00ff00');
    expect(green.L).toBeCloseTo(0.866, 3);
    expect(green.a).toBeCloseTo(-0.234, 3);
    expect(green.b).toBeCloseTo(0.18, 2);
    const blue = hexToOklab('#0000ff');
    expect(blue.L).toBeCloseTo(0.452, 3);
    expect(blue.a).toBeCloseTo(-0.032, 3);
    expect(blue.b).toBeCloseTo(-0.312, 3);
  });

  it('maps black to the origin and white to lightness 1 with no chroma', () => {
    const black = hexToOklab('#000000');
    expect([black.L, black.a, black.b]).toEqual([0, 0, 0]);
    const white = hexToOklab('#ffffff');
    expect(white.L).toBeCloseTo(1, 6);
    expect(Math.hypot(white.a, white.b)).toBeLessThan(1e-6);
  });

  it('reproduces distances quoted in the research report', () => {
    // docs/research/data-and-ordering.md section 0.2 and 2.5
    expect(oklabDistance(hexToOklab('#ff0000'), hexToOklab('#ff0303'))).toBeCloseTo(0.0009, 3);
    expect(oklabDistance(hexToOklab('#00ff00'), hexToOklab('#01ff01'))).toBeCloseTo(0.0002, 3);
    expect(oklabDistance(hexToOklab('#ffc0cb'), hexToOklab('#ffffff'))).toBeCloseTo(0.151, 3); // closest basic pair, Pink and White
  });

  it('is symmetric and zero for the same color', () => {
    const p = hexToOklab('#123456');
    const q = hexToOklab('#abcdef');
    expect(oklabDistance(p, q)).toBe(oklabDistance(q, p));
    expect(oklabDistance(p, p)).toBe(0);
  });
});

describe('OKLCH', () => {
  it('gives red a hue near 29 degrees and wraps negative angles into [0, 360)', () => {
    expect(oklabToOklch(hexToOklab('#ff0000')).h).toBeCloseTo(29.23, 1);
    const blue = oklabToOklch(hexToOklab('#0000ff'));
    expect(blue.h).toBeGreaterThan(260);
    expect(blue.h).toBeLessThan(270);
    const wrapped = oklabToOklch({ L: 0.5, a: 0.1, b: -0.1 });
    expect(wrapped.h).toBeCloseTo(315, 6);
    expect(wrapped.C).toBeCloseTo(Math.SQRT2 * 0.1, 12);
  });
});
