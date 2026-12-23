/**
 * RETRO (section 10: 70s stripes, warm palette; "for the nostalgic"). Cream paper, a rounded brown frame, a rainbow
 * arch of concentric warm stripes, a ground band of straight stripes, heavy Fraunces lettering with an offset shadow,
 * and a ticket-stub corner for the verification. Square: the big number sits inside the arch. Wide: the arch holds
 * "5x in a row" (the claim) and the number is set large beside it.
 */
import { EM, FONT_DISPLAY, fit, n, text, verifyBlock, type BadgeView, type Frame, type VerifyTheme } from '../toolkit';
import type { StylePart } from './types';

const CREAM = '#F5E6C4';
const BROWN = '#45220F';
const RUST = '#B8401F';
const ORANGE = '#E8662B';
const MUSTARD = '#F3B33D';
const TEAL = '#1F8878';
const BANDS = [RUST, ORANGE, MUSTARD, TEAL] as const;

/** Heavy lettering with a hard offset shadow, the signature 70s display look. */
function shadowed(s: string, o: { x: number; y: number; size: number; fill: string; shadow: string; anchor?: 'start' | 'middle' | 'end'; ls?: number; d?: number }): string {
  const d = o.d ?? o.size * 0.055;
  const base = { size: o.size, family: FONT_DISPLAY, weight: 900, anchor: o.anchor ?? 'middle', ls: o.ls ?? 0 } as const;
  return text(s, { ...base, x: o.x + d, y: o.y + d, fill: o.shadow }) + text(s, { ...base, x: o.x, y: o.y, fill: o.fill });
}

export function renderRetro(v: BadgeView, f: Frame): StylePart {
  const { W, H, wide } = f;
  const clip = f.id('frameClip');
  const inset = wide ? 26 : 34;
  const radius = wide ? 40 : 56;
  const defs = `<clipPath id="${clip}"><rect x="${inset}" y="${inset}" width="${W - 2 * inset}" height="${H - 2 * inset}" rx="${radius}"/></clipPath>`;
  const out: string[] = [`<rect width="${W}" height="${H}" fill="${BROWN}"/>`, `<g clip-path="url(#${clip})"><rect width="${W}" height="${H}" fill="${CREAM}"/>`];

  // Arch geometry.
  const acx = wide ? 268 : W / 2;
  const acy = wide ? 548 : 744;
  const R = wide ? 238 : 372;
  const bandW = wide ? 30 : 32;
  const inner = R - BANDS.length * bandW;
  const groundH = bandW * 0.36;
  const gx1 = wide ? 540 : W - inset;
  BANDS.forEach((c, i) => out.push(`<rect x="${inset}" y="${n(acy + i * groundH)}" width="${n(gx1 - inset)}" height="${n(groundH + 0.5)}" fill="${c}"/>`));
  BANDS.forEach((c, i) => {
    const r = R - i * bandW;
    out.push(`<path d="M${n(acx - r)} ${acy}A${n(r)} ${n(r)} 0 0 1 ${n(acx + r)} ${acy}Z" fill="${c}"/>`);
  });
  out.push(`<path d="M${n(acx - inner)} ${acy}A${n(inner)} ${n(inner)} 0 0 1 ${n(acx + inner)} ${acy}Z" fill="${CREAM}"/>`);

  const [t1, t2] = v.titleLines;
  const theme: VerifyTheme = {
    qr: { dark: BROWN, plate: '#FFF8E6', plateStroke: BROWN, plateStrokeWidth: 3, radius: 8 },
    serialFill: BROWN,
    serialWeight: 800,
    serialSize: wide ? 14 : 16,
    serialLs: 2,
    selfFill: '#FFF8E6',
    selfStroke: BROWN,
    selfText: BROWN,
    selfWeight: 800,
    selfSize: wide ? 17 : 22,
    selfLs: 2,
    dashed: true,
    selfRadius: 10,
    selfWidth: wide ? 200 : 250,
  };

  if (wide) {
    // The claim inside the arch: 5x in a row.
    out.push(shadowed('5\u00d7', { x: acx, y: acy - 50, size: 104, fill: BROWN, shadow: MUSTARD }));
    out.push(text('IN A ROW', { x: acx, y: acy - 16, size: 16, fill: RUST, weight: 800, anchor: 'middle', ls: 7 }));

    out.push(text('DO I KNOW HUE', { x: W / 2, y: 86, size: 15, fill: RUST, weight: 800, anchor: 'middle', ls: 10 }));
    const title = fit(`${t1} ${t2}`.trim(), 900, 68, EM.displayBold, 36);
    out.push(shadowed(title.text, { x: W / 2, y: 154, size: title.size, fill: BROWN, shadow: MUSTARD }));

    const x = 580;
    const num = fit(v.count, 360, 112, 0.64, 56);
    out.push(shadowed(v.count, { x, y: 290, size: num.size, fill: ORANGE, shadow: BROWN, anchor: 'start' }));
    out.push(text('COLORS RECALLED', { x: x + 4, y: 338, size: 17, fill: RUST, weight: 800, ls: 6 }));
    const nm = fit(v.name, 420, 42, EM.displayBold, 22);
    out.push(text(nm.text, { x, y: 392, size: nm.size, fill: BROWN, family: FONT_DISPLAY, weight: 800 }));
    out.push(`<path d="M${x} 410H${x + 400}" stroke="${TEAL}" stroke-width="5" stroke-linecap="round"/>`);
    out.push(text(`${v.span} ${v.spanUnit.toUpperCase()} MEMORY SPAN`, { x, y: 448, size: 19, fill: BROWN, weight: 800, ls: 3 }));
    out.push(text(`EARNED ${(v.date ?? 'NOT YET').toUpperCase()}`, { x, y: 478, size: 16, fill: BROWN, weight: 700, ls: 3 }));
    const dk = fit(v.deck.toUpperCase(), 400, 13, EM.uiCaps, 10, 2);
    out.push(text(dk.text, { x, y: 508, size: dk.size, fill: BROWN, weight: 600, ls: 2, opacity: 0.75 }));
    if (v.monthProven) out.push(text('MONTH-PROVEN', { x, y: 536, size: 14, fill: RUST, weight: 800, ls: 5 }));
    out.push(verifyBlock(v, W - 70, v.certified && v.verifyUrl ? 404 : 470, 100, 'end', theme).svg);
  } else {
    // The number inside the arch, placed so its corners stay inside the inner circle.
    const num = fit(v.count, inner * 1.62, 124, 0.64, 40);
    out.push(shadowed(v.count, { x: acx, y: acy - 62, size: num.size, fill: BROWN, shadow: MUSTARD }));
    out.push(text('COLORS', { x: acx, y: acy - 12, size: 20, fill: RUST, weight: 800, anchor: 'middle', ls: 11 }));

    out.push(text('DO I KNOW HUE', { x: W / 2, y: 112, size: 19, fill: RUST, weight: 800, anchor: 'middle', ls: 10 }));
    const a = fit(t1, 820, 74, EM.displayBold, 40);
    const b = fit(t2, 840, 124, EM.displayBold, 60);
    out.push(shadowed(a.text, { x: W / 2, y: 200, size: a.size, fill: ORANGE, shadow: BROWN }));
    out.push(shadowed(b.text, { x: W / 2, y: 312, size: b.size, fill: BROWN, shadow: MUSTARD }));
    const yy = acy + BANDS.length * groundH + 8;
    const nm = fit(v.name, 560, 56, EM.displayBold, 28);
    out.push(text(nm.text, { x: 96, y: yy + 66, size: nm.size, fill: BROWN, family: FONT_DISPLAY, weight: 800 }));
    out.push(text(`${v.span} ${v.spanUnit.toUpperCase()} MEMORY SPAN`, { x: 96, y: yy + 110, size: 23, fill: BROWN, weight: 800, ls: 3 }));
    out.push(text(`EARNED ${(v.date ?? 'NOT YET').toUpperCase()}`, { x: 96, y: yy + 142, size: 20, fill: BROWN, weight: 700, ls: 3 }));
    const dk = fit(v.deck.toUpperCase(), 560, 15, EM.uiCaps, 11, 2);
    out.push(text(dk.text, { x: 96, y: yy + 172, size: dk.size, fill: BROWN, weight: 600, ls: 2, opacity: 0.75 }));
    if (v.monthProven) out.push(text('MONTH-PROVEN', { x: 96, y: yy + 196, size: 15, fill: RUST, weight: 800, ls: 4 }));
    out.push(verifyBlock(v, W - 96, v.certified && v.verifyUrl ? yy + 22 : yy + 70, 112, 'end', theme).svg);
  }
  out.push(`</g>`);
  out.push(`<rect x="${inset}" y="${inset}" width="${W - 2 * inset}" height="${H - 2 * inset}" rx="${radius}" fill="none" stroke="${BROWN}" stroke-width="${wide ? 8 : 10}"/>`);
  return { defs, body: out.join('') };
}
