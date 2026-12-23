/**
 * renderBadgeSvg: the one pure function behind every badge (docs/DECISIONS.md sections 6 and 10).
 *
 *   renderBadgeSvg(styleId, data, { width, height, swatches?, verifyUrl?, fontCss? }) -> SVG string
 *
 * `data` comes from shared buildBadgeData, which decides what the badge may honestly say (self-reported unless the
 * server verified it, "official" only for an official deck). The same string is used inline for the live preview and,
 * with `fontCss` added, rasterised to PNG for export.
 *
 * LAYOUTS: a width/height ratio above 1.3 selects the wide layout (1200 by 630); anything else uses the square layout
 * (1080 by 1080). Both are designed, not scaled: each style places its elements for the aspect ratio.
 */
import { BADGE_STYLES, type BadgeData, type BadgeStyleId } from '@shared/index';
import { renderClassic } from './styles/classic';
import { renderMinimal } from './styles/minimal';
import { renderNeon } from './styles/neon';
import { renderPlayful } from './styles/playful';
import { renderRegal } from './styles/regal';
import { renderRetro } from './styles/retro';
import type { StylePart } from './styles/types';
import { badgeAltText, buildView, esc, previewRibbon, type BadgeRenderOptions, type BadgeView, type Frame } from './toolkit';

export type { BadgeRenderOptions } from './toolkit';

export const SQUARE = { width: 1080, height: 1080 } as const;
export const WIDE = { width: 1200, height: 630 } as const;

const RENDERERS: Record<BadgeStyleId, (v: BadgeView, f: Frame) => StylePart> = {
  classic: renderClassic,
  neon: renderNeon,
  regal: renderRegal,
  playful: renderPlayful,
  minimal: renderMinimal,
  retro: renderRetro,
};

/** The one-line personality of each style from section 10 (shown under the carousel). */
export const BADGE_PERSONALITY: Record<BadgeStyleId, string> = {
  classic: 'for the traditionalist',
  neon: 'for the night owl',
  regal: 'for the connoisseur',
  playful: 'for the joyful',
  minimal: 'for the purist',
  retro: 'for the nostalgic',
};

export function isBadgeStyleId(id: string): id is BadgeStyleId {
  return BADGE_STYLES.some((s) => s.id === id);
}

export function renderBadgeSvg(styleId: BadgeStyleId, data: BadgeData, opts: BadgeRenderOptions): string {
  const render = RENDERERS[styleId];
  if (!render) throw new RangeError(`Unknown badge style: ${String(styleId)}`);
  const { width: W, height: H } = opts;
  if (!(W > 0) || !(H > 0)) throw new RangeError('Badge width and height must be positive.');
  const wide = W / H > 1.3;
  // Ids are unique per style AND size so the square and the wide badge can sit in one page without clashing.
  const prefix = `hue-${styleId}-${W}x${H}-`;
  const frame: Frame = { W, H, wide, id: (name) => prefix + name };
  const view = buildView(data, opts);
  const part = render(view, frame);
  const alt = badgeAltText(data, opts.verifyUrl);
  const titleId = `${prefix}title`;
  const descId = `${prefix}desc`;
  const style = opts.fontCss ? `<style>${opts.fontCss}</style>` : '';
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="${titleId} ${descId}" data-style="${styleId}">` +
    `<title id="${titleId}">${esc(`${view.bigTitle}: ${view.name}`)}</title><desc id="${descId}">${esc(alt)}</desc>` +
    style +
    `<defs>${part.defs}</defs>` +
    part.body +
    (view.preview ? previewRibbon(frame) : '') +
    `</svg>`
  );
}

/** Representative colors of the deck: the first card of each family, in family order (for badge decoration). */
export function deckSwatches(deck: { manifest: { families: string[] }; cards: Array<{ hex: string; fam: number }> }): string[] {
  const seen = new Set<number>();
  const out: string[] = [];
  for (const c of deck.cards) {
    if (seen.has(c.fam)) continue;
    seen.add(c.fam);
    out[c.fam] = `#${c.hex}`;
    if (seen.size >= deck.manifest.families.length) break;
  }
  return out.filter((x): x is string => typeof x === 'string');
}
