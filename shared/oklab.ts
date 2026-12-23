/**
 * Color maths: hex to linear sRGB to Oklab, perceptual distance, WCAG contrast and readable text colors.
 *
 * WHY Oklab: the distractor bands and the 0.04 floor in docs/DECISIONS.md section 3 are distances in Oklab
 * (Bjorn Ottosson, 2020, public domain). The matrices below are the same ones as the research code
 * (research/data/common.py, rgb8_to_oklab), so a distance computed here equals a distance computed there.
 * A tiny difference of about 0.02 is roughly one just-noticeable difference.
 *
 * Hex strings are 'rrggbb' (the deck format) but '#rrggbb' and the 3-digit short form '#rgb' are accepted too.
 */

export interface Oklab {
  /** Lightness, 0 (black) to 1 (white). */
  L: number;
  /** Green-red axis. */
  a: number;
  /** Blue-yellow axis. */
  b: number;
}

/** Parses 'rrggbb', '#rrggbb', 'rgb' or '#rgb' into 0..255 channels. Throws RangeError on anything else. */
export function hexToRgb8(hex: string): [number, number, number] {
  let h = hex.startsWith('#') ? hex.slice(1) : hex;
  if (h.length === 3) h = h[0]! + h[0]! + h[1]! + h[1]! + h[2]! + h[2]!;
  if (!/^[0-9a-fA-F]{6}$/.test(h)) throw new RangeError(`Not a hex color: ${hex}`);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** sRGB channel (0..255) to linear light (0..1), the standard sRGB transfer function. */
export function srgbToLinear(channel8: number): number {
  const v = Math.min(1, Math.max(0, channel8 / 255));
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** Hex to linear-light RGB, each channel 0..1. */
export function hexToLinearRgb(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb8(hex);
  return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
}

/** Linear sRGB to Oklab (Ottosson's matrices, identical to research/data/common.py). */
export function linearRgbToOklab(r: number, g: number, b: number): Oklab {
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
  const [r, g, b] = hexToLinearRgb(hex);
  return linearRgbToOklab(r, g, b);
}

/** Euclidean distance in Oklab. */
export function oklabDistance(p: Oklab, q: Oklab): number {
  const dL = p.L - q.L;
  const da = p.a - q.a;
  const db = p.b - q.b;
  return Math.sqrt(dL * dL + da * da + db * db);
}

/** Oklab distance between two hex colors. */
export function hexDistance(hexA: string, hexB: string): number {
  return oklabDistance(hexToOklab(hexA), hexToOklab(hexB));
}

// ---------------------------------------------------------------------------------------------------------
// WCAG 2.x contrast
// ---------------------------------------------------------------------------------------------------------

/**
 * WCAG 2.x relative luminance, 0 (black) to 1 (white): 0.2126 R + 0.7152 G + 0.0722 B on linear channels.
 * Uses the 0.04045 sRGB threshold (the WCAG 2.0 text says 0.03928; the difference changes no 8-bit result).
 */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToLinearRgb(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio between two colors, 1 (none) to 21 (black on white). */
export function contrastRatio(hexA: string, hexB: string): number {
  const la = relativeLuminance(hexA);
  const lb = relativeLuminance(hexB);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/** Minimum contrast for normal-size text under WCAG 2.x level AA. */
export const MIN_TEXT_CONTRAST = 4.5;

/** Soft black and white used for text on a colored screen. */
export const NEAR_BLACK = '#101014';
export const WHITE = '#ffffff';
const PURE_BLACK = '#000000';

export interface TextColorChoice {
  color: string;
  ratio: number;
  /** True when the ratio is at least 4.5 (WCAG AA for normal text). */
  meetsAA: boolean;
}

/**
 * The text color to print on `background`: near-black or white, whichever contrasts more. A narrow band of
 * mid-tone backgrounds reaches only about 4.4:1 with near-black (and less with white), so when neither soft
 * choice gives 4.5:1 the function falls back to pure black, which always can (4.58:1 is the worst case for
 * black or white). The result carries the achieved ratio so callers can see when it is borderline.
 */
export function bestTextColorInfo(background: string): TextColorChoice {
  const candidates = [NEAR_BLACK, WHITE];
  let best: TextColorChoice | undefined;
  for (const color of candidates) {
    const ratio = contrastRatio(background, color);
    if (!best || ratio > best.ratio) best = { color, ratio, meetsAA: ratio >= MIN_TEXT_CONTRAST };
  }
  if (best && !best.meetsAA) {
    const ratio = contrastRatio(background, PURE_BLACK);
    if (ratio > best.ratio) best = { color: PURE_BLACK, ratio, meetsAA: ratio >= MIN_TEXT_CONTRAST };
  }
  return best as TextColorChoice;
}

/** Near-black or white text color (as '#rrggbb') for `background`. See bestTextColorInfo. */
export function bestTextColor(background: string): string {
  return bestTextColorInfo(background).color;
}

/** Colors for an answer chip drawn on top of the full-screen color. */
export interface ChipTint {
  /** Translucent fill that lifts the chip off the background (white veil on dark colors, black veil on light). */
  fill: string;
  /** Hairline border, slightly stronger than the fill. */
  border: string;
  /** Readable text color for the chip, computed against the background with the veil applied. */
  text: string;
}

/**
 * Overlay tint for a chip on a colored background. Dark backgrounds get a white veil, light ones a black veil,
 * so the chip is visible on every color from black to white. `text` is chosen against the veiled color, so the
 * label keeps at least 4.5:1 where possible.
 */
export function overlayTint(background: string, strength = 0.16): ChipTint {
  const text0 = bestTextColor(background);
  const lightText = text0 === WHITE;
  const veil = lightText ? 255 : 0;
  const [r, g, b] = hexToRgb8(background);
  const mix = (c: number) => Math.round(c * (1 - strength) + veil * strength);
  const veiled = '#' + [mix(r), mix(g), mix(b)].map((v) => v.toString(16).padStart(2, '0')).join('');
  return {
    fill: `rgba(${veil}, ${veil}, ${veil}, ${strength})`,
    border: `rgba(${veil}, ${veil}, ${veil}, ${Math.min(1, strength * 1.8).toFixed(2)})`,
    text: bestTextColor(veiled),
  };
}
