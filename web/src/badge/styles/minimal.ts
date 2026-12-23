/**
 * MINIMAL (section 10: one color field, thin type; "for the purist"). The whole badge is ONE color, one very large thin
 * number, hairlines and almost nothing else. Text color comes from shared bestTextColor, so the contrast is at least
 * 4.5:1 on whichever field color is chosen.
 */
import { bestTextColor } from '@shared/index';
import { EM, fit, n, text, verifyBlock, type BadgeView, type Frame, type VerifyTheme } from '../toolkit';
import type { StylePart } from './types';

/**
 * Field colors, hand-picked so that thin type stays beautiful on every one (the raw deck colors include a pure #ff0000
 * and a pure #ffff00, which are loud rather than minimal). The color is picked from the display name, so it is the
 * player's own and the same on every render.
 */
export const FIELD_COLORS = ['#2F3A8F', '#B4492D', '#1F5C4B', '#1D3557', '#D49A1F', '#B0456E', '#3C4858', '#3F7CAC', '#5B2A62', '#2E7D6B'] as const;

export function minimalField(v: BadgeView): string {
  return FIELD_COLORS[v.seed % FIELD_COLORS.length] ?? FIELD_COLORS[0];
}

export function renderMinimal(v: BadgeView, f: Frame): StylePart {
  const { W, H, wide } = f;
  const field = minimalField(v);
  const fg = bestTextColor(field);
  const m = wide ? 68 : 92;
  const out: string[] = [`<rect width="${W}" height="${H}" fill="${field}"/>`];

  // The only graphic: one hairline circle bleeding off the top-right corner, kept clear of the number.
  const cr = Math.min(W, H) * (wide ? 0.34 : 0.3);
  out.push(`<circle cx="${n(W - m * 0.2)}" cy="${n(wide ? 20 : 30)}" r="${n(cr)}" fill="none" stroke="${fg}" stroke-opacity="0.34" stroke-width="1.6"/>`);

  const label = (s: string, x: number, y: number, size: number, anchor: 'start' | 'middle' | 'end' = 'start'): string =>
    text(s.toUpperCase(), { x, y, size, fill: fg, weight: 500, anchor, ls: size * 0.28, opacity: 0.8 });

  out.push(text(v.bigTitle, { x: m, y: wide ? 96 : 150, size: wide ? 26 : 34, fill: fg, weight: 300, ls: 1 }));
  out.push(label('Do I Know Hue', m, wide ? 126 : 192, wide ? 12 : 14));

  // The number.
  const num = fit(v.count, wide ? 650 : 900, wide ? 250 : 380, 0.6, 100);
  const numY = wide ? 392 : 636;
  out.push(text(v.count, { x: m - (wide ? 6 : 14), y: numY, size: num.size, fill: fg, weight: 200, ls: -num.size * 0.02 }));
  // The comma descends below the baseline, so the caption sits well under it.
  out.push(label(`colors recalled five times in a row \u00b7 of ${v.total}`, m, numY + (wide ? 62 : 92), wide ? 12.5 : 15));

  const theme: VerifyTheme = {
    qr: { dark: fg, plate: field, plateStroke: fg, plateStrokeWidth: 1.6, radius: 0 },
    serialFill: fg,
    serialWeight: 400,
    serialSize: wide ? 13 : 16,
    serialLs: 3,
    selfFill: 'none',
    selfStroke: fg,
    selfText: fg,
    selfWeight: 400,
    selfSize: wide ? 15 : 19,
    selfLs: 3,
    selfRadius: 0,
    selfWidth: wide ? 190 : 240,
  };

  if (wide) {
    const x0 = 760;
    const line = (y: number): string => `<path d="M${x0} ${y}H${W - m}" stroke="${fg}" stroke-opacity="0.5" stroke-width="1.4"/>`;
    out.push(line(124));
    out.push(label('Memory span', x0, 160, 12));
    out.push(text(`${v.span} ${v.spanUnit}`, { x: x0, y: 206, size: 40, fill: fg, weight: 300 }));
    out.push(line(234));
    out.push(label('Earned', x0, 270, 12));
    out.push(text(v.date ?? 'Not yet', { x: x0, y: 310, size: 30, fill: fg, weight: 300 }));
    out.push(line(338));
    const dk = fit(v.deck, 372, 20, EM.ui, 12);
    out.push(label('Deck', x0, 374, 12));
    out.push(text(dk.text, { x: x0, y: 404, size: dk.size, fill: fg, weight: 300 }));
    const nm = fit(v.name, 560, 38, EM.ui, 20);
    out.push(text(nm.text, { x: m, y: H - 60, size: nm.size, fill: fg, weight: 300 }));
    const vb = verifyBlock(v, W - m, v.certified && v.verifyUrl ? 424 : 500, 136, 'end', theme);
    out.push(vb.svg);
  } else {
    const y0 = 740;
    out.push(`<path d="M${m} ${y0}H${W - m}" stroke="${fg}" stroke-opacity="0.5" stroke-width="1.5"/>`);
    out.push(label('Memory span', m, y0 + 50, 14));
    out.push(text(`${v.span} ${v.spanUnit}`, { x: m, y: y0 + 106, size: 46, fill: fg, weight: 300 }));
    out.push(label('Earned', 420, y0 + 50, 14));
    out.push(text(v.date ?? 'Not yet', { x: 420, y: y0 + 106, size: 46, fill: fg, weight: 300 }));
    const dk = fit(v.deck, 560, 22, EM.ui, 13);
    out.push(label('Deck', m, y0 + 158, 14));
    out.push(text(dk.text, { x: m + 88, y: y0 + 160, size: dk.size, fill: fg, weight: 300 }));
    const nm = fit(v.name, 560, 52, EM.ui, 24);
    out.push(text(nm.text, { x: m, y: H - 84, size: nm.size, fill: fg, weight: 300 }));
    const vb = verifyBlock(v, W - m, v.certified && v.verifyUrl ? H - 312 : H - 128, 150, 'end', theme);
    out.push(vb.svg);
  }
  return { defs: '', body: out.join('') };
}
