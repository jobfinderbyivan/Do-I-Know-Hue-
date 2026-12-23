/**
 * CLASSIC (docs/DECISIONS.md section 10: ivory, ink and a seal; Fraunces; "for the traditionalist").
 * A formal certificate: engraved double frame with concave corners, a row of the deck's own colors as a spectrum
 * strip, a wax-style scalloped seal with ribbon tails and text running around its rim.
 */
import { EM, FONT_DISPLAY, FONT_UI, fit, n, starPath, text, verifyBlock, type BadgeView, type Frame, type VerifyTheme } from '../toolkit';
import type { StylePart } from './types';

const INK = '#1B2433';
const SOFT = '#4F596B';
const GOLD = '#A88A4A';
const BURG = '#8E1F31';

/** A rectangle outline whose corners are cut by quarter circles (the classic engraved-certificate corner). */
function concaveFrame(x0: number, y0: number, x1: number, y1: number, r: number): string {
  return (
    `M${n(x0 + r)} ${n(y0)}H${n(x1 - r)}A${n(r)} ${n(r)} 0 0 0 ${n(x1)} ${n(y0 + r)}V${n(y1 - r)}A${n(r)} ${n(r)} 0 0 0 ${n(x1 - r)} ${n(y1)}` +
    `H${n(x0 + r)}A${n(r)} ${n(r)} 0 0 0 ${n(x0)} ${n(y1 - r)}V${n(y0 + r)}A${n(r)} ${n(r)} 0 0 0 ${n(x0 + r)} ${n(y0)}Z`
  );
}

function scallop(cx: number, cy: number, r: number, count: number): string {
  const chord = 2 * r * Math.sin(Math.PI / count);
  const s = chord * 0.58;
  const pt = (i: number): string => `${n(cx + r * Math.cos((i * 2 * Math.PI) / count))} ${n(cy + r * Math.sin((i * 2 * Math.PI) / count))}`;
  let d = `M${pt(0)}`;
  for (let i = 1; i <= count; i++) d += `A${n(s)} ${n(s)} 0 0 1 ${pt(i % count)}`;
  return `${d}Z`;
}

function seal(f: Frame, v: BadgeView, cx: number, cy: number, r: number): { defs: string; body: string } {
  const top = f.id('sealTop');
  const bottom = f.id('sealBottom');
  const rt = r * 0.6;
  const rb = r * 0.74;
  const tail = (dir: 1 | -1): string => {
    const x = (k: number): number => cx + dir * k * r;
    const y = (k: number): number => cy + k * r;
    return (
      `<path transform="rotate(${dir * -11} ${n(cx)} ${n(cy)})" d="M${n(x(0.1))} ${n(y(0.3))}L${n(x(0.62))} ${n(y(0.3))}L${n(x(0.62))} ${n(y(1.42))}L${n(x(0.36))} ${n(y(1.2))}L${n(x(0.1))} ${n(y(1.42))}Z" ` +
      `fill="url(#${f.id('sealFill')})" stroke="#4E0B17" stroke-width="1.5"/>`
    );
  };
  const defs =
    `<path id="${top}" d="M${n(cx - rt)} ${n(cy)}a${n(rt)} ${n(rt)} 0 1 1 ${n(2 * rt)} 0a${n(rt)} ${n(rt)} 0 1 1 ${n(-2 * rt)} 0"/>` +
    `<path id="${bottom}" d="M${n(cx - rb)} ${n(cy)}a${n(rb)} ${n(rb)} 0 0 0 ${n(2 * rb)} 0"/>`;
  const arcText = (path: string, label: string, start: string, size: number): string =>
    `<text font-family="${FONT_UI}" font-size="${n(size)}" font-weight="700" letter-spacing="${n(size * 0.22)}" fill="#F6E3AE"><textPath href="#${path}" startOffset="${start}" text-anchor="middle">${label}</textPath></text>`;
  const body =
    `<g data-seal="1">${tail(1)}${tail(-1)}` +
    `<path d="${scallop(cx, cy, r, 30)}" fill="url(#${f.id('sealFill')})" stroke="#4E0B17" stroke-width="2"/>` +
    `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r * 0.84)}" fill="none" stroke="#F6E3AE" stroke-opacity="0.85" stroke-width="2"/>` +
    `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r * 0.5)}" fill="none" stroke="#F6E3AE" stroke-opacity="0.85" stroke-width="1.5"/>` +
    arcText(top, 'COLOR KNOWER', '25%', r * 0.15) +
    arcText(bottom, 'FIVE IN A ROW', '50%', r * 0.13) +
    `<path d="${starPath(cx, cy, r * 0.34, r * 0.14)}" fill="#F6E3AE" stroke="#4E0B17" stroke-opacity="0.5" stroke-width="1"/>` +
    `</g>`;
  return { defs, body };
}

export function renderClassic(v: BadgeView, f: Frame): StylePart {
  const { W, H, wide } = f;
  const cx = wide ? 745 : W / 2;
  const inset = wide ? 30 : 40;
  const inner = inset + (wide ? 16 : 22);
  const defs: string[] = [
    `<radialGradient id="${f.id('paper')}" cx="50%" cy="42%" r="78%"><stop offset="0" stop-color="#FCF8EE"/><stop offset="0.65" stop-color="#F5EDDA"/><stop offset="1" stop-color="#E6D9BC"/></radialGradient>`,
    `<linearGradient id="${f.id('sealFill')}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#B8303F"/><stop offset="1" stop-color="#651020"/></linearGradient>`,
    `<filter id="${f.id('grain')}" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="11"/><feColorMatrix values="0 0 0 0 0.36  0 0 0 0 0.28  0 0 0 0 0.14  0 0 0 0.1 0"/></filter>`,
  ];
  const out: string[] = [
    `<rect width="${W}" height="${H}" fill="url(#${f.id('paper')})"/>`,
    `<rect width="${W}" height="${H}" filter="url(#${f.id('grain')})"/>`,
    `<rect x="${inset}" y="${inset}" width="${W - 2 * inset}" height="${H - 2 * inset}" fill="none" stroke="${INK}" stroke-width="3.5"/>`,
    `<path d="${concaveFrame(inner, inner, W - inner, H - inner, wide ? 34 : 46)}" fill="none" stroke="${GOLD}" stroke-width="1.8"/>`,
  ];

  // Spectrum strip: the player's own deck colors as small ringed dots.
  const sw = v.swatches.slice(0, 13);
  const step = wide ? 25 : 31;
  const dotY = wide ? 130 : 180;
  const dots = sw
    .map((hex, i) => {
      const x = cx - ((sw.length - 1) * step) / 2 + i * step;
      return `<circle cx="${n(x)}" cy="${dotY}" r="${wide ? 7.5 : 9.5}" fill="${hex}"/><circle cx="${n(x)}" cy="${dotY}" r="${wide ? 10.5 : 13}" fill="none" stroke="${INK}" stroke-opacity="0.55" stroke-width="1"/>`;
    })
    .join('');
  out.push(dots);
  out.push(text('DO I KNOW HUE', { x: cx, y: wide ? 98 : 132, size: wide ? 17 : 22, fill: SOFT, weight: 600, anchor: 'middle', ls: wide ? 6 : 8 }));

  // Title.
  const [t1, t2] = v.titleLines;
  if (wide) {
    const one = fit(`${t1} ${t2}`.trim(), 760, 66, EM.displayBold, 36);
    out.push(text(one.text, { x: cx, y: 222, size: one.size, fill: INK, family: FONT_DISPLAY, weight: 600, anchor: 'middle', ls: 1 }));
  } else {
    out.push(text(t1, { x: cx, y: 282, size: 72, fill: INK, family: FONT_DISPLAY, weight: 500, anchor: 'middle', ls: 3 }));
    const big = fit(t2, 820, 118, EM.displayBold, 60);
    out.push(text(big.text, { x: cx, y: 388, size: big.size, fill: INK, family: FONT_DISPLAY, weight: 650, anchor: 'middle' }));
  }

  // Divider ornament.
  const divY = wide ? 252 : 432;
  const dw = wide ? 200 : 260;
  out.push(
    `<path d="M${n(cx - dw)} ${divY}H${n(cx - 24)}M${n(cx + 24)} ${divY}H${n(cx + dw)}" stroke="${GOLD}" stroke-width="1.6"/>` +
      `<path d="M${n(cx)} ${divY - 9}L${n(cx + 9)} ${divY}L${n(cx)} ${divY + 9}L${n(cx - 9)} ${divY}Z" fill="${BURG}"/>`,
  );

  // Name.
  out.push(text('AWARDED TO', { x: cx, y: wide ? 296 : 486, size: wide ? 14 : 19, fill: SOFT, weight: 600, anchor: 'middle', ls: wide ? 6 : 8 }));
  const name = fit(v.name, wide ? 740 : 830, wide ? 54 : 76, EM.display, 28);
  const nameY = wide ? 356 : 568;
  out.push(text(name.text, { x: cx, y: nameY, size: name.size, fill: INK, family: FONT_DISPLAY, weight: 500, anchor: 'middle' }));
  out.push(`<path d="M${n(cx - (wide ? 300 : 340))} ${nameY + (wide ? 16 : 22)}H${n(cx + (wide ? 300 : 340))}" stroke="${GOLD}" stroke-width="1.4"/>`);

  // Headline (the honest claim: five times in a row, never "no cards for a month").
  const head = fit(v.headline, wide ? 760 : 840, wide ? 23 : 30, EM.display, 16);
  out.push(text(head.text, { x: cx, y: wide ? 408 : 636, size: head.size, fill: SOFT, family: FONT_DISPLAY, weight: 400, anchor: 'middle' }));

  // Three facts.
  const colW = wide ? 215 : 300;
  const centers = wide ? [cx - colW - 10, cx - 10, cx + colW - 10] : [cx - colW, cx, cx + colW];
  const rowY = wide ? 470 : 716;
  const facts: Array<[string, string]> = [
    ['COLORS', v.count],
    ['MEMORY SPAN', `${v.span} ${v.spanUnit}`],
    ['EARNED', v.date ?? 'Not yet'],
  ];
  facts.forEach(([label, value], i) => {
    const x = centers[i] ?? cx;
    const val = fit(value, colW - 24, wide ? 40 : 58, EM.displayBold, 22);
    out.push(text(label, { x, y: rowY, size: wide ? 12.5 : 15, fill: SOFT, weight: 600, anchor: 'middle', ls: wide ? 4 : 5 }));
    out.push(text(val.text, { x, y: rowY + (wide ? 46 : 64), size: val.size, fill: INK, family: FONT_DISPLAY, weight: 600, anchor: 'middle' }));
    if (i > 0) {
      const sx = x - colW / 2;
      out.push(`<path d="M${n(sx)} ${rowY - 18}V${n(rowY + (wide ? 56 : 78))}" stroke="${GOLD}" stroke-width="1.2"/>`);
    }
  });

  // Seal and verification corner.
  const theme: VerifyTheme = {
    qr: { dark: INK, plate: '#FFFDF6', plateStroke: INK, plateStrokeWidth: 2, radius: 4 },
    serialFill: INK,
    serialFamily: FONT_DISPLAY,
    serialWeight: 600,
    serialSize: wide ? 14 : 15,
    serialLs: 2,
    selfFill: 'none',
    selfStroke: BURG,
    selfText: BURG,
    selfFamily: FONT_DISPLAY,
    selfWeight: 600,
    selfSize: wide ? 19 : 24,
    selfLs: 3,
    selfRadius: 4,
    selfWidth: wide ? 210 : 250,
  };
  const deckFit = fit(v.deck, wide ? 520 : 330, wide ? 17 : 20, EM.ui, 12);
  if (wide) {
    const s = seal(f, v, 190, 226, 84);
    defs.push(s.defs);
    out.push(s.body);
    if (v.monthProven) out.push(text('MONTH-PROVEN', { x: 190, y: 366, size: 13, fill: BURG, weight: 700, anchor: 'middle', ls: 4 }));
    const vb = verifyBlock(v, 190, v.certified && v.verifyUrl ? 380 : 436, 132, 'middle', theme);
    out.push(vb.svg);
    out.push(text(deckFit.text, { x: cx - 360 + 20, y: 572, size: deckFit.size, fill: SOFT, weight: 500, anchor: 'start', ls: 0.5 }));
  } else {
    const s = seal(f, v, cx, 916, 72);
    defs.push(s.defs);
    out.push(s.body);
    out.push(text(deckFit.text, { x: 118, y: 912, size: deckFit.size, fill: SOFT, weight: 500, ls: 0.5 }));
    if (v.monthProven) out.push(text('MONTH-PROVEN', { x: 118, y: 946, size: 15, fill: BURG, weight: 700, ls: 4 }));
    const vb = verifyBlock(v, W - 112, v.certified && v.verifyUrl ? 800 : 880, 148, 'end', theme);
    out.push(vb.svg);
  }

  return { defs: defs.join(''), body: out.join('') };
}
