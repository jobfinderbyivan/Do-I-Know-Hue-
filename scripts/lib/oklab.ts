/**
 * Color math: hex to linear sRGB to Oklab to OKLCH.
 *
 * Oklab is the perceptually uniform color space by Bjorn Ottosson (2020); OKLCH is the same space written as
 * Lightness, Chroma and Hue angle. The matrices are the published ones and match the Python reference
 * (docs/research/data-and-ordering.md section 2). All math is IEEE double precision, like numpy.
 */

export interface Oklab {
  L: number;
  a: number;
  b: number;
}
export interface Oklch {
  L: number;
  C: number;
  /** Hue angle in degrees, in [0, 360). */
  h: number;
}

const HEX6 = /^#?([0-9a-fA-F]{6})$/;

/** True for '#rrggbb' or 'rrggbb' in any letter case. */
export function isHex6(s: string): boolean {
  return HEX6.test(s);
}

/** Parse '#rrggbb' or 'rrggbb' into 8-bit channels. Throws on anything else. */
export function hexToRgb8(hex: string): [number, number, number] {
  const m = HEX6.exec(hex);
  if (!m) throw new Error(`not a #rrggbb color: ${JSON.stringify(hex)}`);
  const h = m[1]!;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** Lowercase 'rrggbb' without the '#'. */
export function normalizeHex(hex: string): string {
  const m = HEX6.exec(hex);
  if (!m) throw new Error(`not a #rrggbb color: ${JSON.stringify(hex)}`);
  return m[1]!.toLowerCase();
}

/** sRGB 8-bit channel to linear light. */
export function srgbToLinear(c8: number): number {
  const v = Math.min(Math.max(c8 / 255, 0), 1);
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

export function rgb8ToOklab(r8: number, g8: number, b8: number): Oklab {
  const r = srgbToLinear(r8);
  const g = srgbToLinear(g8);
  const b = srgbToLinear(b8);
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);
  return {
    L: 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    a: 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    b: 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  };
}

export function hexToOklab(hex: string): Oklab {
  const [r, g, b] = hexToRgb8(hex);
  return rgb8ToOklab(r, g, b);
}

const RAD_TO_DEG = 180 / Math.PI;

export function oklabToOklch({ L, a, b }: Oklab): Oklch {
  const C = Math.hypot(a, b);
  // Python's float modulo: result takes the sign of the divisor, so negative angles wrap into [0, 360).
  let h = (Math.atan2(b, a) * RAD_TO_DEG) % 360;
  if (h < 0) h += 360;
  return { L, C, h };
}

/** Straight-line distance in Oklab (1.0 is roughly black to white). */
export function oklabDistance(p: Oklab, q: Oklab): number {
  const dL = p.L - q.L;
  const da = p.a - q.a;
  const db = p.b - q.b;
  return Math.sqrt(dL * dL + da * da + db * db);
}
