/**
 * Shared helpers for the six badge renderers (docs/DECISIONS.md sections 6 and 10).
 *
 * Everything here is pure: strings in, strings out. That is what makes the badge unit-testable and lets the same
 * SVG feed both the live preview (inline in the page) and the PNG export (drawn to a canvas).
 *
 * HONESTY RULES enforced here, in one place (the rules themselves live in shared/badge.ts and section 6):
 *  - a line saying exactly "Self-reported" appears whenever the badge is not verified by the server;
 *  - the word "Certified" can only come from a verified badge's title; "official" only when the deck allows it.
 *    The same two words are also removed from the player's free-text display name, so the APP never prints a claim
 *    it did not earn. (A player can of course edit their own PNG afterwards; this is wording honesty, not a defence
 *    against forgery. The leaderboard's verification link is what proves a certificate.)
 */
import qrcode from 'qrcode-generator';
import { formatCount, TITLE_CERTIFIED, type BadgeData } from '@shared/index';

/** Fonts that already ship in the app (docs/DECISIONS.md section 8), with system fallbacks for the export path. */
export const FONT_DISPLAY = "'Fraunces Variable', Fraunces, 'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, serif";
export const FONT_UI = "'Inter Variable', Inter, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

export const SELF_REPORTED_LINE = 'Self-reported';

/** One representative color per deck family when the caller has no deck colors to offer. */
export const DEFAULT_SWATCHES: readonly string[] = [
  '#d62d2d', '#f08a1c', '#f6c515', '#2f9e4f', '#1b9aa6', '#2b63c9', '#7b45b8', '#d0409a', '#8a5a36', '#8b929a',
];

export interface BadgeRenderOptions {
  width: number;
  height: number;
  /** Colors from the player's own deck ('#rrggbb'); used as decoration. Optional. */
  swatches?: readonly string[];
  /** Absolute verification URL (for the QR). Needed together with a verified badge to draw the QR. */
  verifyUrl?: string | null;
  /** Embedded @font-face CSS for the export path (see fonts.ts). Omitted for the live preview. */
  fontCss?: string;
}

export interface Frame {
  W: number;
  H: number;
  wide: boolean;
  /** Document-unique id for gradients and filters (six inline SVGs share one HTML document). */
  id: (name: string) => string;
}

export interface BadgeView {
  data: BadgeData;
  /** True only for a badge the server confirmed: it carries "Certified" and a serial. */
  certified: boolean;
  /** Title without the "(self-reported)" suffix; the "Self-reported" line carries that meaning instead. */
  bigTitle: string;
  titleLines: [string, string];
  count: string;
  total: string;
  span: string;
  spanUnit: string;
  deck: string;
  date: string | null;
  name: string;
  headline: string;
  serial: string | null;
  verifyUrl: string | null;
  /** The badge has not been earned (Level 3 missing): it is drawn as a preview and says so. */
  preview: boolean;
  monthProven: boolean;
  swatches: string[];
  /** Stable small number from the display name, for per-person variation (for example Minimal's color field). */
  seed: number;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** '2026-12-23' to '23 Dec 2026' (locale-independent, so the server, the browser and tests agree). */
export function formatDate(iso: string | null): string | null {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${Number(m[3])} ${month} ${m[1]}` : iso;
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Small seeded generator (mulberry32) for decoration that must be the same on every render. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Rounds to 2 decimals and drops trailing zeros: keeps the SVG small and deterministic. */
export function n(x: number): string {
  return String(Math.round(x * 100) / 100);
}

/** Removes the words the app itself must not print unless earned (see the header comment). */
export function cleanDisplayName(name: string, allowCertified: boolean, allowOfficial: boolean): string {
  let out = name;
  if (!allowCertified) out = out.replace(/\bcertified\b/gi, '');
  if (!allowOfficial) out = out.replace(/\bofficial(ly)?\b/gi, '');
  out = out.replace(/\s+/g, ' ').trim();
  return out.length > 0 ? out : 'A Color Knower';
}

export function buildView(data: BadgeData, opts: BadgeRenderOptions): BadgeView {
  const certified = data.verified && data.serial !== null;
  // Drop a trailing parenthetical such as "(self-reported)" or "(not yet earned)": the "Self-reported" line and the preview
  // ribbon carry that meaning instead.
  let bigTitle = data.title.replace(/\s*\([^)]*\)\s*$/, '').trim();
  if (!certified && bigTitle === TITLE_CERTIFIED) bigTitle = 'Color Knower'; // never print "Certified" without a serial
  const words = bigTitle.split(' ');
  const titleLines: [string, string] =
    words.length >= 3 ? [words[0] ?? '', words.slice(1).join(' ')] : words.length === 2 ? [words[0] ?? '', words[1] ?? ''] : [bigTitle, ''];
  const span = String(data.memorySpanDays);
  return {
    data,
    certified,
    bigTitle,
    titleLines,
    count: formatCount(data.coloursMemorized),
    total: formatCount(data.deckSize),
    span,
    spanUnit: data.memorySpanDays === 1 ? 'day' : 'days',
    deck: data.deckName,
    date: formatDate(data.earnedOn),
    name: cleanDisplayName(data.displayName, certified, data.deckIsOfficial),
    headline: data.headline,
    serial: certified ? data.serial : null,
    verifyUrl: certified ? (opts.verifyUrl ?? null) : null,
    preview: !data.eligible,
    monthProven: data.monthProven,
    swatches: (opts.swatches && opts.swatches.length > 0 ? [...opts.swatches] : [...DEFAULT_SWATCHES]).slice(0, 16),
    seed: hashString(data.displayName),
  };
}

/** Alt text for the exported images and the live preview. Built from the same view, so it never over-claims. */
export function badgeAltText(data: BadgeData, verifyUrl?: string | null): string {
  const v = buildView(data, { width: 1, height: 1, verifyUrl });
  const parts = [
    `${v.bigTitle} badge for ${v.name}.`,
    v.preview ? 'Preview, not earned yet.' : null,
    `${v.count} of ${v.total} colors recalled five times in a row.`,
    `Memory span ${v.span} ${v.spanUnit}.`,
    v.date ? `Earned ${v.date}.` : null,
    `Deck: ${v.deck}.`,
    v.certified && v.serial ? `Certificate number ${v.serial}.` : SELF_REPORTED_LINE + '.',
    v.certified && v.verifyUrl ? `Check it at ${v.verifyUrl}.` : null,
  ];
  return parts.filter((p): p is string => p !== null).join(' ');
}

/**
 * Average glyph width in em for a font and style, measured roughly on the shipped fonts. Used to shrink long names so
 * they stay inside their box; the real width is checked by eye in the screenshots, not claimed here.
 */
export const EM = { display: 0.56, displayBold: 0.62, displayCaps: 0.74, ui: 0.55, uiCaps: 0.7, uiBold: 0.6 } as const;

/** Largest size (at most `size`, at least `min`) at which `text` fits `maxW`, and the text, clipped if even `min` is too big. */
export function fit(text: string, maxW: number, size: number, em: number, min = 12, tracking = 0): { text: string; size: number } {
  const per = (s: number): number => s * em + tracking;
  if (text.length * per(size) <= maxW) return { text, size };
  // The largest whole size at which every glyph (plus tracking) still fits.
  const s = Math.floor((maxW / text.length - tracking) / em);
  if (s >= min) return { text, size: s };
  const maxChars = Math.max(1, Math.floor(maxW / per(min)) - 1);
  return { text: `${text.slice(0, maxChars).trimEnd()}\u2026`, size: min };
}

export interface TextOpts {
  x: number;
  y: number;
  size: number;
  fill?: string;
  family?: string;
  weight?: number;
  anchor?: 'start' | 'middle' | 'end';
  ls?: number;
  stroke?: string;
  sw?: number;
  opacity?: number;
  /** Extra raw attributes, for example filter="url(#g)". */
  attrs?: string;
}

export function text(s: string, o: TextOpts): string {
  if (s.trim() === '') return ''; // never emit an empty or invisible <text>
  const a: string[] = [
    `x="${n(o.x)}"`,
    `y="${n(o.y)}"`,
    `font-family="${o.family ?? FONT_UI}"`,
    `font-size="${n(o.size)}"`,
    `font-weight="${o.weight ?? 400}"`,
    `fill="${o.fill ?? '#000'}"`,
  ];
  if (o.anchor && o.anchor !== 'start') a.push(`text-anchor="${o.anchor}"`);
  if (o.ls) a.push(`letter-spacing="${n(o.ls)}"`);
  if (o.stroke) a.push(`stroke="${o.stroke}" stroke-width="${n(o.sw ?? 1)}" stroke-linejoin="round" paint-order="stroke"`);
  if (o.opacity !== undefined) a.push(`opacity="${n(o.opacity)}"`);
  if (o.attrs) a.push(o.attrs);
  return `<text ${a.join(' ')}>${esc(s)}</text>`;
}

/** Dark-module matrix of a QR code for `url` (error correction M). */
export function qrMatrix(url: string): boolean[][] {
  const qr = qrcode(0, 'M');
  qr.addData(url, 'Byte');
  qr.make();
  const count = qr.getModuleCount();
  const rows: boolean[][] = [];
  for (let r = 0; r < count; r++) {
    const row: boolean[] = [];
    for (let c = 0; c < count; c++) row.push(qr.isDark(r, c));
    rows.push(row);
  }
  return rows;
}

export interface QrTheme {
  dark: string;
  plate: string;
  plateStroke?: string;
  plateStrokeWidth?: number;
  radius?: number;
  filter?: string;
}

/**
 * Quiet zone around a QR code, in modules. The QR specification asks for 4; with 2 an independent decoder (jsQR) failed on
 * the Playful wide badge, whose plate sits next to a thick dark outline. Four modules fixed it (see the e2e report).
 */
export const QR_QUIET_MODULES = 4;

/** A QR code on a light plate, `size` px square, as SVG. `QR_QUIET_MODULES` modules of quiet zone are kept inside the plate. */
export function qrSvg(url: string, x: number, y: number, size: number, theme: QrTheme): string {
  const m = qrMatrix(url);
  const quiet = QR_QUIET_MODULES;
  const modules = m.length + quiet * 2;
  const u = size / modules;
  let d = '';
  m.forEach((row, r) => {
    let c = 0;
    while (c < row.length) {
      if (!row[c]) {
        c++;
        continue;
      }
      let run = 1;
      while (c + run < row.length && row[c + run]) run++;
      d += `M${n(x + (c + quiet) * u)} ${n(y + (r + quiet) * u)}h${n(run * u)}v${n(u)}h${n(-run * u)}z`;
      c += run;
    }
  });
  const stroke = theme.plateStroke ? ` stroke="${theme.plateStroke}" stroke-width="${theme.plateStrokeWidth ?? 3}"` : '';
  const filter = theme.filter ? ` filter="${theme.filter}"` : '';
  return (
    `<g data-qr="1"><rect x="${n(x)}" y="${n(y)}" width="${n(size)}" height="${n(size)}" rx="${n(theme.radius ?? 8)}" fill="${theme.plate}"${stroke}${filter}/>` +
    `<path d="${d}" fill="${theme.dark}" shape-rendering="crispEdges"/></g>`
  );
}

/** 'https://hue.up.railway.app/verify/HUE-ABCD-EFGH' becomes 'hue.up.railway.app/verify' (null when the address cannot be read). */
export function shortVerifyAddress(verifyUrl: string): string | null {
  try {
    const u = new URL(verifyUrl);
    return `${u.host}/verify`;
  } catch {
    return null;
  }
}

export interface VerifyTheme {
  qr: QrTheme;
  serialFill: string;
  serialFamily?: string;
  serialWeight?: number;
  serialSize?: number;
  serialLs?: number;
  /** Colors of the "Self-reported" box. */
  selfFill: string;
  selfStroke: string;
  selfText: string;
  selfFamily?: string;
  selfWeight?: number;
  selfSize?: number;
  selfLs?: number;
  selfRadius?: number;
  /** Width of the Self-reported box when it should differ from the QR width. */
  selfWidth?: number;
  dashed?: boolean;
  /** Raw extra attribute for the box, e.g. a filter. */
  selfAttrs?: string;
}

/**
 * The verification corner shared by all six styles. Verified: a QR code on a plate with the serial under it (the QR
 * only when a verifyUrl is known). Otherwise: the exact line "Self-reported" in a box, and never a serial.
 * `x` is the left edge, `y` the top, `w` the width available (the QR is square at `w`; the box is `w` wide too).
 * Returns the SVG and the height used, so callers can stack other things below it.
 */
export function verifyBlock(v: BadgeView, x: number, y: number, w: number, anchor: 'start' | 'middle' | 'end', t: VerifyTheme): { svg: string; h: number } {
  const left = anchor === 'start' ? x : anchor === 'middle' ? x - w / 2 : x - w;
  const cx = left + w / 2;
  if (v.certified && v.serial) {
    const parts: string[] = [];
    let h = 0;
    if (v.verifyUrl) {
      parts.push(qrSvg(v.verifyUrl, left, y, w, t.qr));
      h = w + 6;
    }
    const size = t.serialSize ?? Math.max(14, Math.min(22, w * 0.13));
    parts.push(
      text(v.serial, {
        x: cx,
        y: y + h + size,
        size,
        fill: t.serialFill,
        family: t.serialFamily ?? FONT_UI,
        weight: t.serialWeight ?? 700,
        anchor: 'middle',
        ls: t.serialLs ?? 1.5,
      }),
    );
    let used = h + size * 1.3;
    // The check address in words, so the badge still says where to verify when the QR cannot be scanned (a screenshot of a
    // screenshot, a print). The serial above it completes the address: <host>/verify/<serial>.
    const where = v.verifyUrl ? shortVerifyAddress(v.verifyUrl) : null;
    if (where) {
      const asize = Math.max(11, Math.min(16, size * 0.72));
      parts.push(text(where, { x: cx, y: y + used + asize * 0.9, size: asize, fill: t.serialFill, family: t.serialFamily ?? FONT_UI, weight: 500, anchor: 'middle', ls: 0.4, opacity: 0.82 }));
      used += asize * 1.35;
    }
    return { svg: parts.join(''), h: used };
  }
  const size = t.selfSize ?? Math.max(15, w * 0.15);
  const boxH = size * 2.2;
  const bw = t.selfWidth ?? w;
  const bleft = anchor === 'start' ? x : anchor === 'middle' ? x - bw / 2 : x - bw;
  const bcx = bleft + bw / 2;
  const dash = t.dashed ? ' stroke-dasharray="7 5"' : '';
  const svg =
    `<g data-self-reported="1"><rect x="${n(bleft)}" y="${n(y)}" width="${n(bw)}" height="${n(boxH)}" rx="${n(t.selfRadius ?? boxH / 2)}" fill="${t.selfFill}" stroke="${t.selfStroke}" stroke-width="2.5"${dash}${t.selfAttrs ? ` ${t.selfAttrs}` : ''}/>` +
    text(SELF_REPORTED_LINE, {
      x: bcx,
      y: y + boxH / 2 + size * 0.35,
      size,
      fill: t.selfText,
      family: t.selfFamily ?? FONT_UI,
      weight: t.selfWeight ?? 700,
      anchor: 'middle',
      ls: t.selfLs ?? 1,
    }) +
    `</g>`;
  return { svg, h: boxH };
}

/** The diagonal "Preview, not earned yet" ribbon drawn over a preview badge so a screenshot cannot pass as earned. */
export function previewRibbon(f: Frame, fill = '#111827', ink = '#ffffff'): string {
  const { W, H } = f;
  const len = Math.min(W, H) * 0.92;
  const h = Math.max(40, Math.min(W, H) * 0.062);
  return (
    `<g data-preview="1" transform="translate(${n(W / 2)} ${n(H / 2)}) rotate(-24)" opacity="0.9">` +
    `<rect x="${n(-len / 2)}" y="${n(-h / 2)}" width="${n(len)}" height="${n(h)}" fill="${fill}" fill-opacity="0.74"/>` +
    text('PREVIEW \u00b7 NOT EARNED YET', { x: 0, y: h * 0.18, size: h * 0.46, fill: ink, weight: 800, anchor: 'middle', ls: h * 0.12 }) +
    `</g>`
  );
}

/** A five-pointed star path centered at (cx, cy). */
export function starPath(cx: number, cy: number, outer: number, inner: number, points = 5, rotation = -Math.PI / 2): string {
  const pts: string[] = [];
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = rotation + (i * Math.PI) / points;
    pts.push(`${n(cx + r * Math.cos(a))} ${n(cy + r * Math.sin(a))}`);
  }
  return `M${pts.join('L')}Z`;
}
