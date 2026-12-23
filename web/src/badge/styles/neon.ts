/**
 * NEON (section 10: night gradient glow; "for the night owl"). A synthwave night: deep violet sky with stars, a glowing
 * horizon sun cut by stripes, a perspective grid floor, and tube-sign lettering (cyan and pink strokes with a blur glow).
 */
import { EM, fit, n, seeded, text, verifyBlock, type BadgeView, type Frame, type VerifyTheme } from '../toolkit';
import type { StylePart } from './types';

const CYAN = '#2BE8FF';
const PINK = '#FF3DCB';
const VIOLET = '#8B5CFF';
const WHITE = '#F6F1FF';

export function renderNeon(v: BadgeView, f: Frame): StylePart {
  const { W, H, wide } = f;
  const g = f.id('glow');
  const gs = f.id('glowSoft');
  const horizon = wide ? 420 : 740;
  const sunCx = wide ? 905 : W / 2;
  const sunR = wide ? 104 : 140;
  const defs =
    `<linearGradient id="${f.id('sky')}" x1="0" y1="0" x2="0.35" y2="1"><stop offset="0" stop-color="#1A0640"/><stop offset="0.55" stop-color="#0C0A33"/><stop offset="1" stop-color="#03101F"/></linearGradient>` +
    `<radialGradient id="${f.id('mag')}" cx="18%" cy="8%" r="60%"><stop offset="0" stop-color="${PINK}" stop-opacity="0.38"/><stop offset="1" stop-color="${PINK}" stop-opacity="0"/></radialGradient>` +
    `<radialGradient id="${f.id('cy')}" cx="92%" cy="95%" r="60%"><stop offset="0" stop-color="${CYAN}" stop-opacity="0.3"/><stop offset="1" stop-color="${CYAN}" stop-opacity="0"/></radialGradient>` +
    `<linearGradient id="${f.id('sun')}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFE45C"/><stop offset="0.5" stop-color="#FF7A59"/><stop offset="1" stop-color="${PINK}"/></linearGradient>` +
    `<linearGradient id="${f.id('floor')}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2A0A58" stop-opacity="0.9"/><stop offset="1" stop-color="#07061F" stop-opacity="0.2"/></linearGradient>` +
    `<filter id="${g}" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="${wide ? 5 : 7}" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>` +
    `<filter id="${gs}" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>` +
    `<clipPath id="${f.id('skyClip')}"><rect width="${W}" height="${horizon}"/></clipPath>` +
    `<clipPath id="${f.id('floorClip')}"><rect y="${horizon}" width="${W}" height="${H - horizon}"/></clipPath>`;

  const out: string[] = [
    `<rect width="${W}" height="${H}" fill="url(#${f.id('sky')})"/>`,
    `<rect width="${W}" height="${H}" fill="url(#${f.id('mag')})"/>`,
    `<rect width="${W}" height="${H}" fill="url(#${f.id('cy')})"/>`,
  ];

  // Stars: seeded so every render of the same badge is identical.
  const rnd = seeded(v.seed ^ 0x9e3779b9);
  let stars = '';
  for (let i = 0; i < (wide ? 46 : 70); i++) {
    const x = rnd() * W;
    const y = rnd() * horizon * 0.95;
    const r = 0.8 + rnd() * 1.8;
    stars += `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="${WHITE}" opacity="${n(0.25 + rnd() * 0.6)}"/>`;
  }
  out.push(`<g clip-path="url(#${f.id('skyClip')})">${stars}</g>`);

  // Sun with stripe cuts (the cuts are drawn in the sky color so the sun reads as sliced).
  const sunTop = horizon - sunR;
  let cuts = '';
  for (let i = 0; i < 6; i++) {
    const y = horizon - sunR * 0.55 + i * (sunR * 0.1 + i * 2.2);
    cuts += `<rect x="${n(sunCx - sunR - 4)}" y="${n(y)}" width="${n(sunR * 2 + 8)}" height="${n(2 + i * 1.7)}" fill="#0A0831"/>`;
  }
  out.push(`<g clip-path="url(#${f.id('skyClip')})"><circle cx="${n(sunCx)}" cy="${n(horizon)}" r="${sunR}" fill="url(#${f.id('sun')})" opacity="0.95" filter="url(#${gs})"/>${cuts}</g>`);

  // Perspective grid floor.
  out.push(`<rect y="${horizon}" width="${W}" height="${H - horizon}" fill="url(#${f.id('floor')})"/>`);
  let grid = '';
  const rows = 9;
  for (let i = 1; i <= rows; i++) {
    const t = (i / rows) ** 2.1;
    const y = horizon + (H - horizon) * t;
    grid += `<path d="M0 ${n(y)}H${W}"/>`;
  }
  const spread = W * 0.2;
  for (let k = -9; k <= 9; k++) grid += `<path d="M${n(sunCx + k * 14)} ${horizon}L${n(sunCx + k * spread)} ${H}"/>`;
  out.push(`<g clip-path="url(#${f.id('floorClip')})" stroke="${PINK}" stroke-width="1.8" stroke-opacity="0.5" fill="none">${grid}</g>`);
  out.push(`<path d="M0 ${horizon}H${W}" stroke="${CYAN}" stroke-width="2.5" filter="url(#${gs})"/>`);

  // Neon frame.
  const o = wide ? 26 : 36;
  out.push(`<rect x="${o}" y="${o}" width="${W - 2 * o}" height="${H - 2 * o}" rx="${wide ? 26 : 38}" fill="none" stroke="${CYAN}" stroke-width="4" filter="url(#${g})"/>`);
  out.push(`<rect x="${o + 16}" y="${o + 16}" width="${W - 2 * o - 32}" height="${H - 2 * o - 32}" rx="${wide ? 16 : 26}" fill="none" stroke="${PINK}" stroke-width="1.6" stroke-opacity="0.75"/>`);

  // Lettering.
  const [t1, t2] = v.titleLines;
  const left = wide ? 84 : W / 2;
  const anchor = wide ? 'start' : 'middle';
  out.push(text('DO I KNOW HUE', { x: left, y: wide ? 88 : 120, size: wide ? 15 : 20, fill: CYAN, weight: 700, anchor, ls: wide ? 8 : 11, opacity: 0.9 }));
  const l1 = fit(t1.toUpperCase(), wide ? 520 : 700, wide ? 34 : 52, EM.uiCaps, 20, wide ? 10 : 16);
  out.push(text(l1.text, { x: left, y: wide ? 134 : 196, size: l1.size, fill: WHITE, weight: 800, anchor, ls: wide ? 10 : 16, stroke: PINK, sw: 2, attrs: `filter="url(#${g})"` }));
  const l2 = fit(t2.toUpperCase(), wide ? 560 : 820, wide ? 50 : 84, EM.uiCaps, 26, wide ? 6 : 8);
  out.push(text(l2.text, { x: left, y: wide ? 194 : 284, size: l2.size, fill: WHITE, weight: 800, anchor, ls: wide ? 6 : 8, stroke: CYAN, sw: 2, attrs: `filter="url(#${g})"` }));

  // The big number as neon outline.
  const numSize = fit(v.count, wide ? 560 : 820, wide ? 176 : 214, 0.62, 80, 0);
  const numY = wide ? 338 : 508;
  out.push(text(v.count, { x: left, y: numY + 5, size: numSize.size, fill: 'none', weight: 900, anchor, stroke: PINK, sw: 5, opacity: 0.85, attrs: `filter="url(#${g})"` }));
  out.push(text(v.count, { x: left, y: numY, size: numSize.size, fill: '#12062E', weight: 900, anchor, stroke: CYAN, sw: 5, attrs: `filter="url(#${gs})"` }));
  const head = fit(v.headline.toUpperCase(), wide ? 560 : 860, wide ? 14 : 20, EM.uiCaps, 11, 3);
  out.push(text(head.text, { x: left, y: wide ? 398 : 578, size: head.size, fill: WHITE, weight: 600, anchor, ls: 3, opacity: 0.92 }));

  // Info pills (dark plates keep the text legible over the grid).
  const pill = (x: number, y: number, w: number, h: number, label: string, value: string, hue: string): string => {
    const val = fit(value, w - 36, h * 0.46, EM.uiBold, 14);
    return (
      `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${n(h / 2)}" fill="#0A0626" fill-opacity="0.88" stroke="${hue}" stroke-width="2.4" filter="url(#${gs})"/>` +
      text(label, { x: x + w / 2, y: y + h * 0.33, size: h * 0.2, fill: hue, weight: 700, anchor: 'middle', ls: 3 }) +
      text(val.text, { x: x + w / 2, y: y + h * 0.74, size: val.size, fill: WHITE, weight: 700, anchor: 'middle', ls: 1 })
    );
  };
  const theme: VerifyTheme = {
    qr: { dark: '#12062E', plate: '#F6F1FF', plateStroke: CYAN, plateStrokeWidth: 3, radius: 10 },
    serialFill: CYAN,
    serialWeight: 700,
    serialSize: wide ? 13 : 15,
    serialLs: 2,
    selfFill: '#0A0626',
    selfStroke: PINK,
    selfText: PINK,
    selfWeight: 800,
    selfSize: wide ? 17 : 19,
    selfLs: 3,
    dashed: true,
    selfWidth: wide ? 210 : 190,
    selfAttrs: `filter="url(#${gs})"`,
  };
  const nm = fit(v.name, wide ? 420 : 760, wide ? 40 : 56, EM.uiBold, 24);
  if (wide) {
    out.push(text(nm.text, { x: 706, y: 170, size: nm.size, fill: WHITE, weight: 700, ls: 0.5 }));
    out.push(`<rect x="706" y="184" width="${n(Math.min(420, nm.text.length * nm.size * 0.5))}" height="4" rx="2" fill="${PINK}" filter="url(#${gs})"/>`);
    out.push(pill(706, 206, 224, 70, 'MEMORY SPAN', `${v.span} ${v.spanUnit}`.toUpperCase(), CYAN));
    out.push(pill(946, 206, 200, 70, 'EARNED', (v.date ?? 'NOT YET').toUpperCase(), VIOLET));
    const dk = fit(v.deck, 330, 15, EM.ui, 11);
    out.push(text(dk.text, { x: 84, y: 580, size: dk.size, fill: WHITE, weight: 500, opacity: 0.85, ls: 0.5 }));
    const vb = verifyBlock(v, W - 76, v.certified && v.verifyUrl ? 408 : 500, 134, 'end', theme);
    out.push(vb.svg);
  } else {
    out.push(text(nm.text, { x: W / 2, y: 806, size: nm.size, fill: WHITE, weight: 700, anchor: 'middle', ls: 0.5 }));
    out.push(`<rect x="${n(W / 2 - Math.min(340, nm.text.length * nm.size * 0.27))}" y="824" width="${n(Math.min(680, nm.text.length * nm.size * 0.54))}" height="5" rx="2.5" fill="${PINK}" filter="url(#${gs})"/>`);
    out.push(pill(112, 862, 300, 80, 'MEMORY SPAN', `${v.span} ${v.spanUnit}`.toUpperCase(), CYAN));
    out.push(pill(432, 862, 300, 80, 'EARNED', (v.date ?? 'NOT YET').toUpperCase(), VIOLET));
    const dk = fit(v.deck, 560, 18, EM.ui, 12);
    out.push(text(dk.text, { x: 112, y: 986, size: dk.size, fill: WHITE, weight: 500, opacity: 0.85, ls: 0.5 }));
    const vb = verifyBlock(v, W - 100, v.certified && v.verifyUrl ? 818 : 878, 150, 'end', theme);
    out.push(vb.svg);
  }
  return { defs, body: out.join('') };
}
