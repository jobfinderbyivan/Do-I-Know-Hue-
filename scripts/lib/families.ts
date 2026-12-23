/**
 * Deterministic 13-family classifier from OKLCH (docs/research/data-and-ordering.md section 3.1).
 *
 * Families: red, orange, yellow, green, teal, blue, purple, magenta, pink, brown, white, grey, black.
 * Thresholds are JUDGMENT, tuned by eye against a hand-labelled calibration set (95.0% agreement, in-sample).
 * Family labels near hue boundaries are soft (a 5 degree hue shift changes about 7% of labels); they only need to be
 * good enough to spread similar colors apart during introduction, which is what the interleave rule uses them for.
 * Rules are evaluated top to bottom, first match wins.
 */

import type { Oklch } from './oklab';

/** Order matters: it is the `families` array of the deck manifest and the `fam` index of every card. */
export const FAMILIES = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'magenta', 'pink', 'brown', 'white', 'grey', 'black'] as const;
export type Family = (typeof FAMILIES)[number];

export function classifyFamily({ L, C, h }: Oklch): Family {
  // 1. Near-neutral colors: lightness decides white, grey or black.
  if (C < 0.04) {
    if (L >= 0.9) return 'white';
    if (L <= 0.3) return 'black';
    return 'grey';
  }
  // Very light, barely tinted: white (Snow, Ivory). Very dark with weak chroma: black.
  if (L >= 0.95 && C < 0.06) return 'white';
  if (L < 0.2 && C < 0.06) return 'black';
  // 2. Warm hues 35 to 100 degrees: muted ones are browns or tans, vivid ones orange or yellow.
  if (h >= 35 && h < 100) {
    if (C < 0.13) {
      if (L >= 0.8 && C >= 0.08 && h < 80) return 'orange'; // peach, apricot
      if (L >= 0.9 && h >= 90 && C >= 0.06) return 'yellow'; // pale yellow, cream
      return 'brown';
    }
    if (h < 85) return 'orange';
    return L >= 0.78 ? 'yellow' : 'brown'; // dark yellow-orange is bronze or brown
  }
  // 3. Yellow to yellow-green (100 to 122).
  if (h >= 100 && h < 122) {
    if (L >= 0.8) return 'yellow';
    if (C < 0.13 && L < 0.8) return h >= 108 ? 'green' : 'brown'; // olive, khaki-green
    return 'yellow';
  }
  // 4. Greens (122 to 175), teal (175 to 215), blue (215 to 285).
  if (h >= 122 && h < 175) return 'green';
  if (h >= 175 && h < 215) return 'teal';
  if (h >= 215 && h < 285) return 'blue';
  // 5. Purple and magenta (285 to 345).
  if (h >= 285 && h < 345) {
    if (h >= 322 && C >= 0.2 && L >= 0.5) return 'magenta';
    return 'purple';
  }
  // 6. Red and pink wrap around 0 degrees (345 to 360 and 0 to 35).
  if (h >= 345 || h < 35) {
    const light = L >= 0.78;
    const vividPink = (h >= 345 || h < 12) && C >= 0.2 && L >= 0.6; // hot pink, rose
    return light || vividPink ? 'pink' : 'red';
  }
  return 'grey';
}

/** Index of a family in FAMILIES. */
export function familyIndex(f: Family): number {
  return FAMILIES.indexOf(f);
}
