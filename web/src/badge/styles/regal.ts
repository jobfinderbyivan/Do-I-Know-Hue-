/**
 * REGAL (section 10: deep jewel tones and gold foil; "for the connoisseur"). Sapphire night with a damask lattice,
 * a foil gradient that sweeps across the whole badge, a crown, a laurel wreath around the big number, and the deck's
 * own colors set as a row of gems.
 */
import { EM, FONT_DISPLAY, fit, n, text, verifyBlock, type BadgeView, type Frame, type VerifyTheme } from '../toolkit';
import type { StylePart } from './types';

const IVORY = '#F7EBCB';
const GOLD_MID = '#D9AE45';
const GOLD_DARK = '#8A6418';

function laurel(f: Frame, cx: number, cy: number, R: number): string {
  const leaf = (theta: number, mirror: boolean, i: number): string => {
    const a = (theta * Math.PI) / 180;
    const rr = R + (i % 2 === 0 ? R * 0.045 : -R * 0.045);
    const x = cx + (mirror ? -1 : 1) * rr * Math.cos(a);
    const y = cy + rr * Math.sin(a);
    const rot = (mirror ? -1 : 1) * (theta + (i % 2 === 0 ? -30 : 30)); // long axis along the arc, tipped alternately outward and inward
    return `<ellipse cx="${n(x)}" cy="${n(y)}" rx="${n(R * 0.05)}" ry="${n(R * 0.125)}" transform="rotate(${n(rot)} ${n(x)} ${n(y)})" fill="url(#${f.id('gold')})" stroke="${GOLD_DARK}" stroke-width="0.8"/>`;
  };
  let out = '';
  for (const mirror of [false, true]) {
    // Left branch runs from the bottom (about 100 degrees) up the side to near the top (about 242 degrees).
    out += `<path d="M${n(cx + (mirror ? 1 : -1) * R * Math.cos((100 * Math.PI) / 180) * -1)} ${n(cy + R * Math.sin((100 * Math.PI) / 180))}A${n(R)} ${n(R)} 0 0 ${mirror ? 0 : 1} ${n(cx + (mirror ? 1 : -1) * R * Math.cos((242 * Math.PI) / 180) * -1)} ${n(cy + R * Math.sin((242 * Math.PI) / 180))}" fill="none" stroke="url(#${f.id('gold')})" stroke-width="3"/>`;
    for (let i = 0; i < 14; i++) out += leaf(98 + i * 10.6, mirror, i);
  }
  return out;
}

function crown(f: Frame, x: number, y: number, s: number): string {
  return (
    `<g transform="translate(${n(x)} ${n(y)}) scale(${n(s)})">` +
    `<path d="M0 70L9 16L36 46L60 4L84 46L111 16L120 70Z" fill="url(#${f.id('gold')})" stroke="${GOLD_DARK}" stroke-width="2" stroke-linejoin="round"/>` +
    `<rect x="0" y="68" width="120" height="16" rx="4" fill="url(#${f.id('gold')})" stroke="${GOLD_DARK}" stroke-width="2"/>` +
    `<circle cx="9" cy="14" r="6" fill="#FFF4D2" stroke="${GOLD_DARK}"/><circle cx="60" cy="3" r="7" fill="#FFF4D2" stroke="${GOLD_DARK}"/><circle cx="111" cy="14" r="6" fill="#FFF4D2" stroke="${GOLD_DARK}"/>` +
    `<circle cx="30" cy="76" r="4.5" fill="#B5122E"/><circle cx="60" cy="76" r="5.5" fill="#1C8F6A"/><circle cx="90" cy="76" r="4.5" fill="#B5122E"/>` +
    `</g>`
  );
}

function corner(f: Frame, x: number, y: number, sx: number, sy: number): string {
  // Three concentric quarter arcs and a pearl: the corner fan of a jewelled frame.
  const arc = (r: number): string => `<path d="M${n(x + sx * r)} ${n(y)}A${r} ${r} 0 0 ${sx * sy > 0 ? 1 : 0} ${n(x)} ${n(y + sy * r)}" fill="none" stroke="url(#${f.id('gold')})" stroke-width="${r === 24 ? 3 : 1.6}"/>`;
  return arc(24) + arc(40) + arc(56) + `<circle cx="${n(x + sx * 9)}" cy="${n(y + sy * 9)}" r="4" fill="url(#${f.id('gold')})"/>`;
}

export function renderRegal(v: BadgeView, f: Frame): StylePart {
  const { W, H, wide } = f;
  const defs =
    `<radialGradient id="${f.id('bg')}" cx="50%" cy="38%" r="85%"><stop offset="0" stop-color="#1F4287"/><stop offset="0.55" stop-color="#0F2557"/><stop offset="1" stop-color="#060D26"/></radialGradient>` +
    `<linearGradient id="${f.id('gold')}" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${W}" y2="${H}"><stop offset="0" stop-color="#7E5B14"/><stop offset="0.18" stop-color="#F5E3A0"/><stop offset="0.38" stop-color="${GOLD_MID}"/><stop offset="0.55" stop-color="#FFF3C4"/><stop offset="0.75" stop-color="#B98A28"/><stop offset="1" stop-color="#EAD07A"/></linearGradient>` +
    `<pattern id="${f.id('lat')}" width="64" height="64" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M32 6L58 32L32 58L6 32Z" fill="none" stroke="#9FB6E8" stroke-opacity="0.12" stroke-width="1.4"/><circle cx="32" cy="32" r="2.4" fill="#9FB6E8" fill-opacity="0.12"/></pattern>` +
    `<radialGradient id="${f.id('vig')}" cx="50%" cy="50%" r="72%"><stop offset="0.6" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.5"/></radialGradient>`;

  const out: string[] = [
    `<rect width="${W}" height="${H}" fill="url(#${f.id('bg')})"/>`,
    `<rect width="${W}" height="${H}" fill="url(#${f.id('lat')})"/>`,
    `<rect width="${W}" height="${H}" fill="url(#${f.id('vig')})"/>`,
  ];
  const o = wide ? 24 : 34;
  out.push(`<rect x="${o}" y="${o}" width="${W - 2 * o}" height="${H - 2 * o}" fill="none" stroke="url(#${f.id('gold')})" stroke-width="6"/>`);
  out.push(`<rect x="${o + 15}" y="${o + 15}" width="${W - 2 * o - 30}" height="${H - 2 * o - 30}" fill="none" stroke="url(#${f.id('gold')})" stroke-width="1.6"/>`);
  const ci = o + 15;
  out.push(corner(f, ci, ci, 1, 1) + corner(f, W - ci, ci, -1, 1) + corner(f, ci, H - ci, 1, -1) + corner(f, W - ci, H - ci, -1, -1));

  const plate = (x: number, y: number, w: number, h: number, label: string, value: string): string => {
    const val = fit(value, w - 30, h * 0.4, EM.displayBold, 16);
    return (
      `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${n(h * 0.2)}" fill="#04102F" fill-opacity="0.62" stroke="url(#${f.id('gold')})" stroke-width="2"/>` +
      text(label, { x: x + w / 2, y: y + h * 0.3, size: h * 0.16, fill: IVORY, weight: 600, anchor: 'middle', ls: 4, opacity: 0.85 }) +
      text(val.text, { x: x + w / 2, y: y + h * 0.74, size: val.size, fill: 'url(#' + f.id('gold') + ')', family: FONT_DISPLAY, weight: 650, anchor: 'middle' })
    );
  };
  const theme: VerifyTheme = {
    qr: { dark: '#0A1736', plate: '#FBF4DD', plateStroke: GOLD_MID, plateStrokeWidth: 3, radius: 6 },
    serialFill: IVORY,
    serialFamily: FONT_DISPLAY,
    serialWeight: 600,
    serialSize: wide ? 14 : 15,
    serialLs: 2,
    selfFill: '#04102F',
    selfStroke: GOLD_MID,
    selfText: IVORY,
    selfFamily: FONT_DISPLAY,
    selfWeight: 600,
    selfSize: wide ? 19 : 23,
    selfLs: 3,
    selfRadius: 6,
    selfWidth: wide ? 210 : 250,
  };

  const gems = (cx: number, y: number, r: number, gap: number): string => {
    const items = v.swatches.slice(0, 11);
    return items
      .map((hex, i) => {
        const x = cx - ((items.length - 1) * gap) / 2 + i * gap;
        return `<circle cx="${n(x)}" cy="${y}" r="${r + 3}" fill="url(#${f.id('gold')})"/><circle cx="${n(x)}" cy="${y}" r="${r}" fill="${hex}"/><circle cx="${n(x - r * 0.3)}" cy="${n(y - r * 0.3)}" r="${n(r * 0.28)}" fill="#fff" fill-opacity="0.55"/>`;
      })
      .join('');
  };

  const [t1, t2] = v.titleLines;
  if (wide) {
    const wx = 262;
    const wy = 318;
    out.push(crown(f, wx - 42, 44, 0.7));
    out.push(laurel(f, wx, wy, 166));
    const num = fit(v.count, 232, 92, 0.62, 40);
    out.push(text(v.count, { x: wx, y: wy + 14, size: num.size, fill: `url(#${f.id('gold')})`, family: FONT_DISPLAY, weight: 700, anchor: 'middle' }));
    out.push(text('COLORS', { x: wx, y: wy + 52, size: 17, fill: IVORY, weight: 600, anchor: 'middle', ls: 9 }));
    const cx = 790;
    out.push(text(t1.toUpperCase(), { x: cx, y: 112, size: 26, fill: IVORY, family: FONT_DISPLAY, weight: 500, anchor: 'middle', ls: 14 }));
    const big = fit(t2.toUpperCase(), 600, 62, EM.displayCaps, 30, 6);
    out.push(text(big.text, { x: cx, y: 184, size: big.size, fill: `url(#${f.id('gold')})`, family: FONT_DISPLAY, weight: 650, anchor: 'middle', ls: 6 }));
    out.push(`<path d="M${cx - 260} 214H${cx + 260}" stroke="url(#${f.id('gold')})" stroke-width="1.5"/>`);
    out.push(text('AWARDED TO', { x: cx, y: 256, size: 13, fill: IVORY, weight: 600, anchor: 'middle', ls: 7, opacity: 0.8 }));
    const nm = fit(v.name, 560, 48, EM.display, 26);
    out.push(text(nm.text, { x: cx, y: 308, size: nm.size, fill: IVORY, family: FONT_DISPLAY, weight: 500, anchor: 'middle' }));
    out.push(plate(cx - 250, 332, 240, 78, 'MEMORY SPAN', `${v.span} ${v.spanUnit}`));
    out.push(plate(cx + 10, 332, 240, 78, 'EARNED', v.date ?? 'Not yet'));
    const dk = fit(v.deck, 540, 17, EM.ui, 12);
    out.push(text(dk.text, { x: cx - 250, y: 462, size: dk.size, fill: IVORY, weight: 500, ls: 0.5, opacity: 0.85 }));
    out.push(gems(cx - 130, 522, 11, 34));
    const vb = verifyBlock(v, W - 92, v.certified && v.verifyUrl ? 418 : 470, 124, 'end', theme);
    out.push(vb.svg);
  } else {
    const wx = W / 2;
    const wy = 462;
    out.push(crown(f, wx - 44, 66, 0.74));
    out.push(text(t1.toUpperCase(), { x: wx, y: 204, size: 30, fill: IVORY, family: FONT_DISPLAY, weight: 500, anchor: 'middle', ls: 18 }));
    const big = fit(t2.toUpperCase(), 780, 70, EM.displayCaps, 34, 8);
    out.push(text(big.text, { x: wx, y: 274, size: big.size, fill: `url(#${f.id('gold')})`, family: FONT_DISPLAY, weight: 650, anchor: 'middle', ls: 8 }));
    out.push(laurel(f, wx, wy, 168));
    const num = fit(v.count, 250, 108, 0.62, 48);
    out.push(text(v.count, { x: wx, y: wy + 20, size: num.size, fill: `url(#${f.id('gold')})`, family: FONT_DISPLAY, weight: 700, anchor: 'middle' }));
    out.push(text('COLORS', { x: wx, y: wy + 60, size: 21, fill: IVORY, weight: 600, anchor: 'middle', ls: 12 }));
    out.push(text('AWARDED TO', { x: wx, y: 690, size: 16, fill: IVORY, weight: 600, anchor: 'middle', ls: 9, opacity: 0.8 }));
    const nm = fit(v.name, 780, 58, EM.display, 30);
    out.push(text(nm.text, { x: wx, y: 752, size: nm.size, fill: IVORY, family: FONT_DISPLAY, weight: 500, anchor: 'middle' }));
    out.push(`<path d="M${wx - 250} 774H${wx + 250}" stroke="url(#${f.id('gold')})" stroke-width="1.6"/>`);
    out.push(plate(wx - 276, 806, 260, 80, 'MEMORY SPAN', `${v.span} ${v.spanUnit}`));
    out.push(plate(wx + 16, 806, 260, 80, 'EARNED', v.date ?? 'Not yet'));
    const dk = fit(v.deck, 460, 19, EM.ui, 12);
    out.push(text(dk.text, { x: 112, y: 936, size: dk.size, fill: IVORY, weight: 500, ls: 0.5, opacity: 0.85 }));
    out.push(gems(wx - 150, 974, 10, 30));
    const vb = verifyBlock(v, W - 96, v.certified && v.verifyUrl ? 782 : 930, 154, 'end', theme);
    out.push(vb.svg);
  }
  return { defs, body: out.join('') };
}
