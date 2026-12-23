/**
 * PLAYFUL (section 10: confetti blobs and rounded type; "for the joyful"). A cream canvas with organic blobs and
 * confetti in the player's own deck colors, a tilted sticker card with chunky "rounded" lettering (a thick
 * round-joined stroke gives bubbly letters from the same variable font), colored chips and a smiling sun.
 */
import { FONT_DISPLAY, EM, fit, n, seeded, text, verifyBlock, type BadgeView, type Frame, type VerifyTheme } from '../toolkit';
import type { StylePart } from './types';

const INK = '#2A1B4A';
const PINK = '#FF4F93';
const BLUE = '#3D5BF5';
const YELLOW = '#FFD23F';
const MINT = '#52E0B0';
const PEACH = '#FFA27A';
const CREAM = '#FFF3DA';

function vivid(hexes: readonly string[]): string[] {
  const keep = hexes.filter((h) => {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(h);
    if (!m) return false;
    const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x ?? '0', 16));
    const mx = Math.max(r ?? 0, g ?? 0, b ?? 0);
    const mn = Math.min(r ?? 0, g ?? 0, b ?? 0);
    return mx - mn > 50;
  });
  return keep.length >= 4 ? keep.map((h) => (h.startsWith('#') ? h : `#${h}`)) : [PINK, BLUE, YELLOW, MINT, PEACH, '#9B6BFF'];
}

function blob(cx: number, cy: number, r: number, rnd: () => number): string {
  const count = 8;
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    const rr = r * (0.74 + rnd() * 0.36);
    pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]);
  }
  const at = (i: number): [number, number] => pts[(i + count) % count] ?? [cx, cy];
  let d = `M${n(at(0)[0])} ${n(at(0)[1])}`;
  for (let i = 0; i < count; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    d += `C${n(p1[0] + (p2[0] - p0[0]) / 6)} ${n(p1[1] + (p2[1] - p0[1]) / 6)} ${n(p2[0] - (p3[0] - p1[0]) / 6)} ${n(p2[1] - (p3[1] - p1[1]) / 6)} ${n(p2[0])} ${n(p2[1])}`;
  }
  return `${d}Z`;
}

/** Sticker lettering: an ink outline behind a colored fill, both with round joins. */
function sticker(s: string, o: { x: number; y: number; size: number; fill: string; anchor?: 'start' | 'middle' | 'end' }): string {
  const common = { x: o.x, y: o.y, size: o.size, family: FONT_DISPLAY, weight: 900, anchor: o.anchor ?? 'middle', ls: 1 } as const;
  return text(s, { ...common, fill: INK, stroke: INK, sw: o.size * 0.26 }) + text(s, { ...common, fill: o.fill, stroke: o.fill, sw: o.size * 0.05 });
}

export function renderPlayful(v: BadgeView, f: Frame): StylePart {
  const { W, H, wide } = f;
  const palette = vivid(v.swatches);
  const rnd = seeded(v.seed ^ 0x51ed270b);
  const pick = (): string => palette[Math.floor(rnd() * palette.length)] ?? PINK;
  const out: string[] = [`<rect width="${W}" height="${H}" fill="${CREAM}"/>`];

  // Blobs and confetti.
  const blobs = wide ? 6 : 7;
  for (let i = 0; i < blobs; i++) {
    const cx = [0.04, 0.96, 0.5, 0.9, 0.1, 0.55, 0.3][i % 7]! * W;
    const cy = [0.1, 0.18, 0.98, 0.92, 0.88, 0.02, 0.5][i % 7]! * H;
    out.push(`<path d="${blob(cx, cy, (wide ? 150 : 230) * (0.7 + rnd() * 0.6), rnd)}" fill="${pick()}" fill-opacity="0.9"/>`);
  }
  for (let i = 0; i < (wide ? 34 : 46); i++) {
    const x = rnd() * W;
    const y = rnd() * H;
    const c = pick();
    const s = (wide ? 12 : 16) + rnd() * 16;
    const rot = Math.floor(rnd() * 360);
    const kind = i % 4;
    if (kind === 0) out.push(`<circle cx="${n(x)}" cy="${n(y)}" r="${n(s * 0.45)}" fill="${c}"/>`);
    else if (kind === 1) out.push(`<rect x="${n(x)}" y="${n(y)}" width="${n(s * 1.5)}" height="${n(s * 0.55)}" rx="${n(s * 0.27)}" fill="${c}" transform="rotate(${rot} ${n(x)} ${n(y)})"/>`);
    else if (kind === 2) out.push(`<path d="M${n(x)} ${n(y)}q${n(s * 0.4)} ${n(-s * 0.7)} ${n(s * 0.8)} 0t${n(s * 0.8)} 0" fill="none" stroke="${c}" stroke-width="${n(s * 0.22)}" stroke-linecap="round" transform="rotate(${rot} ${n(x)} ${n(y)})"/>`);
    else out.push(`<path d="M${n(x)} ${n(y - s * 0.6)}L${n(x + s * 0.6)} ${n(y + s * 0.5)}L${n(x - s * 0.6)} ${n(y + s * 0.5)}Z" fill="${c}" stroke-linejoin="round" transform="rotate(${rot} ${n(x)} ${n(y)})"/>`);
  }

  const chip = (x: number, y: number, h: number, label: string, fill: string, size: number): { svg: string; w: number } => {
    const w = Math.round(label.length * size * 0.6 + h * 0.8);
    return {
      w,
      svg:
        `<rect x="${n(x + 4)}" y="${n(y + 5)}" width="${w}" height="${h}" rx="${h / 2}" fill="${INK}"/>` +
        `<rect x="${n(x)}" y="${n(y)}" width="${w}" height="${h}" rx="${h / 2}" fill="${fill}" stroke="${INK}" stroke-width="4"/>` +
        text(label, { x: x + w / 2, y: y + h / 2 + size * 0.35, size, fill: INK, weight: 800, anchor: 'middle' }),
    };
  };
  const chipRow = (cx: number, y: number, h: number, items: Array<[string, string]>, size: number, gap: number): string => {
    const widths = items.map(([l]) => Math.round(l.length * size * 0.6 + h * 0.8));
    const total = widths.reduce((a, b) => a + b, 0) + gap * (items.length - 1);
    let x = cx - total / 2;
    return items
      .map(([label, fill]) => {
        const c = chip(x, y, h, label, fill, size);
        x += c.w + gap;
        return c.svg;
      })
      .join('');
  };

  const face = (cx: number, cy: number, r: number): string => {
    let rays = '';
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      rays += `<path d="M${n(cx + Math.cos(a) * (r + 12))} ${n(cy + Math.sin(a) * (r + 12))}L${n(cx + Math.cos(a) * (r + 34))} ${n(cy + Math.sin(a) * (r + 34))}"/>`;
    }
    return (
      `<g data-face="1"><g stroke="${INK}" stroke-width="9" stroke-linecap="round">${rays}</g>` +
      `<circle cx="${n(cx)}" cy="${n(cy)}" r="${r}" fill="${YELLOW}" stroke="${INK}" stroke-width="8"/>` +
      `<ellipse cx="${n(cx - r * 0.34)}" cy="${n(cy - r * 0.12)}" rx="${n(r * 0.09)}" ry="${n(r * 0.14)}" fill="${INK}"/>` +
      `<ellipse cx="${n(cx + r * 0.34)}" cy="${n(cy - r * 0.12)}" rx="${n(r * 0.09)}" ry="${n(r * 0.14)}" fill="${INK}"/>` +
      `<circle cx="${n(cx - r * 0.55)}" cy="${n(cy + r * 0.2)}" r="${n(r * 0.14)}" fill="${PINK}" fill-opacity="0.7"/><circle cx="${n(cx + r * 0.55)}" cy="${n(cy + r * 0.2)}" r="${n(r * 0.14)}" fill="${PINK}" fill-opacity="0.7"/>` +
      `<path d="M${n(cx - r * 0.42)} ${n(cy + r * 0.2)}Q${n(cx)} ${n(cy + r * 0.72)} ${n(cx + r * 0.42)} ${n(cy + r * 0.2)}" fill="none" stroke="${INK}" stroke-width="8" stroke-linecap="round"/></g>`
    );
  };

  const theme: VerifyTheme = {
    qr: { dark: INK, plate: '#FFFFFF', plateStroke: INK, plateStrokeWidth: 5, radius: 18 },
    serialFill: INK,
    serialWeight: 800,
    serialSize: wide ? 15 : 17,
    serialLs: 1,
    selfFill: '#FFFFFF',
    selfStroke: INK,
    selfText: INK,
    selfWeight: 800,
    selfSize: wide ? 21 : 27,
    selfLs: 1,
    dashed: true,
    selfWidth: wide ? 220 : 280,
  };

  const [t1, t2] = v.titleLines;
  const squiggle = (cx: number, y: number, w: number): string => {
    // One quadratic curve, then smooth `t` continuations: they mirror the control point, so the wave alternates up and down.
    const seg = 16;
    const count = Math.max(2, Math.floor(w / seg));
    let d = `M${n(cx - (count * seg) / 2)} ${y}q${seg / 2} -13 ${seg} 0`;
    for (let i = 1; i < count; i++) d += `t${seg} 0`;
    return `<path d="${d}" fill="none" stroke="${PINK}" stroke-width="7" stroke-linecap="round"/>`;
  };

  if (wide) {
    out.push(`<g transform="rotate(-1.5 450 330)"><rect x="76" y="100" width="800" height="470" rx="52" fill="${INK}" transform="translate(12 14)"/><rect x="76" y="100" width="800" height="470" rx="52" fill="#FFFFFF" stroke="${INK}" stroke-width="8"/>`);
    const a = fit(t1, 700, 74, EM.displayBold, 40);
    const b = fit(t2, 700, 72, EM.displayBold, 40);
    out.push(sticker(a.text, { x: 476, y: 208, size: a.size, fill: PINK }));
    out.push(sticker(b.text, { x: 476, y: 288, size: b.size, fill: BLUE }));
    out.push(chipRow(476, 322, 52, [[`${v.count} colors`, YELLOW], [`${v.span} ${v.spanUnit} memory span`, MINT]], 26, 16));
    out.push(chipRow(476, 388, 46, [[v.date ?? 'Not yet earned', PEACH], [v.deck.length > 34 ? v.deck.slice(0, 33) + '\u2026' : v.deck, '#E3D8FF']], 21, 14));
    const nm = fit(v.name, 640, 46, EM.displayBold, 24);
    out.push(text(nm.text, { x: 476, y: 506, size: nm.size, fill: INK, family: FONT_DISPLAY, weight: 800, anchor: 'middle' }));
    out.push(squiggle(476, 526, Math.min(480, nm.text.length * nm.size * 0.5)));
    out.push(`</g>`);
    out.push(face(1006, 150, 80));
    if (v.certified && v.verifyUrl) out.push(`<rect x="892" y="244" width="228" height="262" rx="26" fill="${INK}" transform="translate(6 7)"/><rect x="892" y="244" width="228" height="262" rx="26" fill="#FFFFFF" stroke="${INK}" stroke-width="5"/>`);
    const vb = verifyBlock(v, 1006, v.certified && v.verifyUrl ? 258 : 340, 148, 'middle', theme);
    out.push(vb.svg);
  } else {
    out.push(`<g transform="rotate(-2 540 540) translate(0 ${v.certified && v.verifyUrl ? -34 : 0})"><rect x="96" y="204" width="888" height="680" rx="72" fill="${INK}" transform="translate(16 18)"/><rect x="96" y="204" width="888" height="680" rx="72" fill="#FFFFFF" stroke="${INK}" stroke-width="9"/>`);
    const a = fit(t1, 780, 112, EM.displayBold, 50);
    const b = fit(t2, 780, 100, EM.displayBold, 50);
    out.push(sticker(a.text, { x: 540, y: 360, size: a.size, fill: PINK }));
    out.push(sticker(b.text, { x: 540, y: 476, size: b.size, fill: BLUE }));
    out.push(chipRow(540, 526, 68, [[`${v.count} colors`, YELLOW], [`${v.span} ${v.spanUnit} memory span`, MINT]], 33, 18));
    out.push(chipRow(540, 614, 58, [[v.date ?? 'Not yet earned', PEACH], [v.deck.length > 30 ? v.deck.slice(0, 29) + '\u2026' : v.deck, '#E3D8FF']], 25, 16));
    const nm = fit(v.name, 760, 64, EM.displayBold, 30);
    out.push(text(nm.text, { x: 540, y: 750, size: nm.size, fill: INK, family: FONT_DISPLAY, weight: 800, anchor: 'middle' }));
    out.push(squiggle(540, 780, Math.min(560, nm.text.length * nm.size * 0.5)));
    const head = fit(v.headline, 800, 27, 0.56, 16);
    out.push(text(head.text, { x: 540, y: 838, size: head.size, fill: INK, weight: 700, anchor: 'middle', opacity: 0.8 }));
    out.push(`</g>`);
    out.push(face(910, 166, 84));
    if (v.certified && v.verifyUrl) out.push(`<rect x="${W / 2 - 124}" y="862" width="248" height="206" rx="26" fill="#FFFFFF" stroke="${INK}" stroke-width="5"/>`);
    const vb = verifyBlock(v, W / 2, v.certified && v.verifyUrl ? 874 : 946, 136, 'middle', theme);
    out.push(vb.svg);
  }
  return { defs: '', body: out.join('') };
}
