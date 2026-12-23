/**
 * Per-card colors for the stage (docs/DECISIONS.md section 10): text from `bestTextColor` (at least 4.5:1), and the
 * frosted-glass tint chosen from the card's luminance (`overlayTint` at 14%), so the pills are visible on every
 * color from black to white while the stimulus itself is never filtered.
 */
import type { CSSProperties } from 'react';
import { bestTextColor, hexToOklab, overlayTint } from '@shared/index';

export type CssVars = CSSProperties & Record<`--${string}`, string | number>;

export interface StageColors {
  /** '#rrggbb' */
  bg: string;
  /** Text and icon color for things drawn directly on the stage (near-black or white). */
  fg: string;
  glass: string;
  glassBorder: string;
  /** Label color inside a pill (computed against the pill's veiled color). */
  pillFg: string;
  /** True when the stage is dark (white text). */
  dark: boolean;
}

const cache = new Map<string, StageColors>();

export function stageColors(hex: string): StageColors {
  let c = cache.get(hex);
  if (!c) {
    const bg = `#${hex}`;
    const fg = bestTextColor(bg);
    const tint = overlayTint(bg, 0.14);
    c = { bg, fg, glass: tint.fill, glassBorder: tint.border, pillFg: tint.text, dark: fg === '#ffffff' };
    cache.set(hex, c);
  }
  return c;
}

export function stageVars(hex: string): CssVars {
  const c = stageColors(hex);
  return { '--bg': c.bg, '--fg': c.fg, '--glass': c.glass, '--glass-border': c.glassBorder, '--pill-fg': c.pillFg };
}

/** A plain word for how light or dark a color is (the optional lightness hint, for color-vision differences). */
export function lightnessWord(hex: string): string {
  const L = hexToOklab(hex).L;
  if (L < 0.25) return 'Very dark';
  if (L < 0.45) return 'Dark';
  if (L < 0.68) return 'Medium';
  if (L < 0.86) return 'Light';
  return 'Very light';
}

/**
 * A tint (mix with white) or shade (mix with black) of the card's own color. `toward` defaults to the side that is
 * visible against the card: white on dark cards, black on light ones.
 */
export function tintOf(hex: string, amount: number, toward?: 'white' | 'black'): string {
  const c = stageColors(hex);
  const target = (toward ?? (c.dark ? 'white' : 'black')) === 'white' ? '#ffffff' : '#000000';
  return `color-mix(in oklab, ${c.bg} ${Math.round((1 - amount) * 100)}%, ${target})`;
}
