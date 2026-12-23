/**
 * ALL site-specific logic of the register extractor lives in this file.
 *
 * IMPORTANT LIMIT: when this was written the register website could not be reached (the host is blocked from the build
 * container), so nobody has seen its real HTML. Everything below is a set of documented, tolerant HEURISTICS that work on
 * the general shape of such sites, and it is tested only on SYNTHETIC fixtures that prove the parser LOGIC, NOT that it
 * matches the real site. After `--probe` and a small trial crawl (`--crawl --limit 20`), a human must read
 * data/register/probe.json and a few cached pages and, if a field is missing or wrong, adjust the patterns here (or pass
 * --entry-pattern / --list-pattern). The `confidence` of every record exists precisely so such problems are visible.
 *
 * Heuristics, in order of trust (each field records which one produced it in `evidence`):
 *   1. JSON-LD (<script type="application/ld+json">): an object with a name and a hex-like value.
 *   2. Open Graph / meta tags (og:title, twitter:title, theme-color, description).
 *   3. Headings and visible text: <h1>, <title>; hex from "HEX #rrggbb" labels, data-hex / data-color attributes, inline
 *      background styles, or any "#rrggbb" in the text; rgb from "rgb(r, g, b)", "RGB: r g b" or "R 255 G 0 B 0";
 *      family from a "Family" label or a link to a family listing; extra attributes from definition lists and 2-column tables.
 *
 * Nothing here ever invents a value: a field that no heuristic finds stays null.
 */

import { descendants, findAll, findFirst, nextElementSibling, normalizeSpace, parseHtml, rawTextOf, textOf, type El } from './html';
import type { Confidence, Rgb } from './types';

// ---- URL patterns (a guess from the spec's URLs; overridable from the command line) ---------------------------------------

/** An individual color page: exactly one path segment below /color/ (or /colour/, /colors/). */
export const DEFAULT_ENTRY_PATH = /^\/colou?rs?\/[^/?#]+\/?$/i;
/** A listing, search or index page worth following to find more entries. */
export const DEFAULT_LIST_PATH = /^\/(list|lists|colou?rs?|famil(?:y|ies)|browse|index|letter|alphabet)(\/|$)/i;

export interface UrlPatterns {
  entry: RegExp;
  list: RegExp;
}
export const DEFAULT_PATTERNS: UrlPatterns = { entry: DEFAULT_ENTRY_PATH, list: DEFAULT_LIST_PATH };

/** Start pages from docs/ORCN_EXTRACTION_SPEC.md "SOURCE PRIORITY" (paths, resolved against --base-url). */
export const SEED_PATHS = ['/list/colors-by-name', '/list/colors-by-colors', '/list/', '/color/'] as const;

export type ListKind = 'alphabetical' | 'family' | 'other';

/** Which kind of listing a URL looks like, from the spec's URLs ("colors-by-name" = alphabetical, "colors-by-colors" = families). */
export function classifyListPage(url: string): ListKind {
  const u = new URL(url);
  const p = `${decodeURIComponent(u.pathname)}${u.search}`.toLowerCase();
  if (/colou?rs?-by-colou?rs?|by-colou?r|famil/.test(p)) return 'family';
  if (/colou?rs?-by-name|by-name|alphabet|[?&]letter=|\/letter\//.test(p)) return 'alphabetical';
  return 'other';
}

/** The family a family-listing URL stands for (the segment after "colors-by-colors", or a ?family= value); null for the index of families. */
export function familyFromListUrl(url: string): string | null {
  const u = new URL(url);
  const q = u.searchParams.get('family') ?? u.searchParams.get('colour') ?? u.searchParams.get('color');
  if (q) return q.trim() || null;
  const segs = decodeURIComponent(u.pathname).split('/').filter(Boolean);
  const at = segs.findIndex((s) => /^colou?rs?-by-colou?rs?$/i.test(s) || /^famil(?:y|ies)$/i.test(s));
  const next = at >= 0 ? segs[at + 1] : undefined;
  return next && !/^page$/i.test(next) ? next : null;
}

function sameSite(a: URL, b: URL): boolean {
  const bare = (h: string): string => h.toLowerCase().replace(/^www\./, '');
  return bare(a.hostname) === bare(b.hostname);
}

function resolve(href: string | undefined | null, base: string): URL | null {
  if (!href) return null;
  const t = href.trim();
  if (t === '' || /^(javascript|mailto|tel|data):/i.test(t)) return null;
  try {
    const u = new URL(t, base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    return u;
  } catch {
    return null;
  }
}

const FILE_EXT = /\.(css|js|mjs|map|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|otf|pdf|zip|gz|xml|json|csv|xlsx?|txt)$/i;

// ---- small shared extractors ------------------------------------------------------------------------------------------------

const HEX6 = /^#?([0-9a-fA-F]{6})$/;
/** '#RRGGBB' with the original letter case; null when the text is not a 6-digit hex. */
function asHex(s: string | undefined | null): string | null {
  const m = HEX6.exec((s ?? '').trim());
  return m ? `#${m[1]}` : null;
}

/** Three integers 0 to 255 from "255, 0, 0", "255 0 0" or "rgb(255 0 0)"; null otherwise. */
export function parseRgbTriple(s: string): Rgb | null {
  const m = /(\d{1,3})\D+(\d{1,3})\D+(\d{1,3})/.exec(s);
  if (!m) return null;
  const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])] as [number, number, number];
  return r <= 255 && g <= 255 && b <= 255 ? { red: r, green: g, blue: b } : null;
}

function metaContent(root: El, key: string): string | null {
  const m = findFirst(root, (e) => e.tag === 'meta' && (e.attrs.property?.toLowerCase() === key || e.attrs.name?.toLowerCase() === key) && (e.attrs.content ?? '') !== '');
  return m ? normalizeSpace(m.attrs.content ?? '') : null;
}

/** Name part of a page title: "Crimson Boy | Color Register" gives "Crimson Boy". */
function titleName(title: string | null): string | null {
  if (!title) return null;
  const first = title.split(/\s+[|\u2013\u2014:]{1,2}\s+|\s+-\s+|\s+::\s+/)[0]!.trim();
  return first === '' ? null : first;
}

export interface CountCandidate {
  value: number;
  snippet: string;
}

const NUM = String.raw`(\d{1,3}(?:[,\u202f ]\d{3})+|\d{2,7})`;
const COUNT_PATTERNS: RegExp[] = [
  new RegExp(String.raw`${NUM}\s+(?:(?:registered|named|official|total|unique|different)\s+)?(?:colou?rs?|entries|names|records|shades|swatches|results)\b(?!\s+famil)`, 'gi'),
  new RegExp(String.raw`\b(?:total|entries|records|colou?rs|names|registered|showing|results)\s*(?:of|:|=|-|\u2013)\s*${NUM}\b`, 'gi'),
  new RegExp(String.raw`\d+\s*(?:-|\u2013|to)\s*\d+\s+of\s+${NUM}\b`, 'gi'),
];

/** Numbers the page itself presents as "how many colors there are": heuristic, to be confirmed by a human. */
export function findAdvertisedCounts(text: string): CountCandidate[] {
  const out: CountCandidate[] = [];
  const seen = new Set<string>();
  for (const re of COUNT_PATTERNS) {
    for (const m of text.matchAll(re)) {
      const raw = m[1]!;
      const value = Number(raw.replace(/[,\u202f ]/g, ''));
      if (!Number.isFinite(value) || value < 10) continue;
      const start = Math.max(0, (m.index ?? 0) - 40);
      const snippet = normalizeSpace(text.slice(start, (m.index ?? 0) + m[0].length + 40));
      const key = `${value}|${snippet}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ value, snippet });
      }
    }
  }
  return out;
}

// ---- JSON-LD ----------------------------------------------------------------------------------------------------------------

type LdObject = Record<string, unknown>;

function flattenLd(v: unknown, out: LdObject[], depth = 0): void {
  if (depth > 5 || v === null || typeof v !== 'object') return;
  if (Array.isArray(v)) {
    for (const x of v) flattenLd(x, out, depth + 1);
    return;
  }
  const o = v as LdObject;
  out.push(o);
  for (const x of Object.values(o)) if (x !== null && typeof x === 'object') flattenLd(x, out, depth + 1);
}

/** Every object found in the page's JSON-LD blocks (invalid blocks are skipped). */
export function jsonLdObjects(root: El): LdObject[] {
  const out: LdObject[] = [];
  for (const s of findAll(root, (e) => e.tag === 'script' && /ld\+json/i.test(e.attrs.type ?? ''))) {
    const text = rawTextOf(s).trim().replace(/^<!--|-->$/g, '').replace(/^\/\/<!\[CDATA\[|\/\/\]\]>$/g, '');
    try {
      flattenLd(JSON.parse(text), out);
    } catch {
      /* not valid JSON: ignore this block */
    }
  }
  return out;
}

const asString = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? normalizeSpace(v) : null);
const ldTypes = (o: LdObject): string[] => [o['@type']].flat().filter((t): t is string => typeof t === 'string');

interface LdColor {
  name: string | null;
  hex: string | null;
  rgb: Rgb | null;
  family: string | null;
}

/** The first JSON-LD object that carries a hex-like value, read as a color record. */
function colorFromLd(objs: LdObject[]): LdColor | null {
  for (const o of objs) {
    let hex: string | null = null;
    for (const [k, v] of Object.entries(o)) if (/hex|colou?r/i.test(k)) hex ??= asHex(asString(v));
    if (!hex) continue;
    let rgb: Rgb | null = null;
    const rgbValue = o.rgb ?? o.rgbValue;
    if (typeof rgbValue === 'string') rgb = parseRgbTriple(rgbValue);
    else if (rgbValue && typeof rgbValue === 'object') {
      const r = rgbValue as Record<string, unknown>;
      const [red, green, blue] = [r.red ?? r.r, r.green ?? r.g, r.blue ?? r.b];
      if ([red, green, blue].every((x) => typeof x === 'number' && x >= 0 && x <= 255)) rgb = { red: red as number, green: green as number, blue: blue as number };
    }
    return { name: asString(o.name), hex, rgb, family: asString(o.colorFamily ?? o.colourFamily ?? o.family ?? o.category) };
  }
  return null;
}

// ---- color page ---------------------------------------------------------------------------------------------------------------

export interface ParsedColorPage {
  url: string;
  name: string | null;
  nameEvidence: string | null;
  /** '#RRGGBB' with the case found on the page. */
  hex: string | null;
  hexEvidence: string | null;
  /** Only RGB the page itself shows (never converted from hex here). */
  rgb: Rgb | null;
  rgbEvidence: string | null;
  family: string | null;
  familyEvidence: string | null;
  /** Other label/value attributes the page publishes (definition lists and two-column tables). */
  extra: Record<string, string>;
  confidence: Confidence;
  warnings: string[];
}

const HEX_IN_TEXT = /(?<![0-9A-Za-z&])#([0-9A-Fa-f]{6})(?![0-9A-Za-z])/g;
const HEX_LABEL = /\b(?:hex(?:adecimal)?(?:\s*(?:code|value|colou?r))?|html\s*(?:code|colou?r)?)\b\s*[:=\-]?\s*#?([0-9A-Fa-f]{6})(?![0-9A-Za-z])/gi;
const RGB_FUNC = /\brgb\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*\)/gi;
const RGB_LABEL = /\bRGB\b\s*(?:code|value|colou?r)?\s*[:=\-]?\s*\(?\s*(\d{1,3})\s*[, /]\s*(\d{1,3})\s*[, /]\s*(\d{1,3})\b/gi;
const RGB_LETTERS = /\bR\s*[:=]?\s*(\d{1,3})\s*,?\s*G\s*[:=]?\s*(\d{1,3})\s*,?\s*B\s*[:=]?\s*(\d{1,3})\b/g;
const STYLE_BG = /background(?:-color)?\s*:\s*#([0-9A-Fa-f]{6})\b/i;
const FAMILY_LABEL = /^(?:colou?r\s+)?(?:famil(?:y|ies)|group|hue)$/i;
const FAMILY_LINK = /colou?rs?-by-colou?rs?\/([^/?#]+)|[?&]famil(?:y|ies)?=([^&#]+)/i;
/** Labels that are already represented by dedicated fields; they are not repeated in `extra`. */
const RESERVED_LABELS = /^(?:name|colou?r\s*name|official\s*name|hex(?:adecimal)?(?:\s*(?:code|value))?|html(?:\s*code)?|rgb(?:\s*(?:code|value))?|famil(?:y|ies)|colou?r\s*famil(?:y|ies))$/i;

function distinct<T>(xs: T[], key: (x: T) => string): T[] {
  const seen = new Set<string>();
  return xs.filter((x) => (seen.has(key(x)) ? false : (seen.add(key(x)), true)));
}

function rgbFromMatches(re: RegExp, text: string): Rgb[] {
  const out: Rgb[] = [];
  for (const m of text.matchAll(re)) {
    const rgb = parseRgbTriple(`${m[1]} ${m[2]} ${m[3]}`);
    if (rgb) out.push(rgb);
  }
  return out;
}

/** Label/value pairs from definition lists and two-column table rows. */
function labelValuePairs(root: El): [string, string][] {
  const pairs: [string, string][] = [];
  for (const dt of findAll(root, (e) => e.tag === 'dt')) {
    const dd = nextElementSibling(dt);
    if (dd && dd.tag === 'dd') pairs.push([textOf(dt), textOf(dd)]);
  }
  for (const tr of findAll(root, (e) => e.tag === 'tr')) {
    const cells = tr.children.filter((c): c is El => c.kind === 'el' && (c.tag === 'td' || c.tag === 'th'));
    if (cells.length === 2) pairs.push([textOf(cells[0]!), textOf(cells[1]!)]);
  }
  return pairs
    .map(([k, v]): [string, string] => [k.replace(/\s*:\s*$/, ''), v])
    .filter(([k, v]) => k !== '' && v !== '' && k.length <= 60 && v.length <= 200);
}

export function parseColorPage(html: string, url: string): ParsedColorPage {
  const root = parseHtml(html);
  const body = findFirst(root, (e) => e.tag === 'body') ?? root;
  const text = textOf(body);
  const warnings: string[] = [];
  const ld = colorFromLd(jsonLdObjects(root));

  // --- name ---
  const h1 = findFirst(root, (e) => e.tag === 'h1' && textOf(e) !== '');
  const h1Text = h1 ? textOf(h1) : null;
  const titleTag = findFirst(root, (e) => e.tag === 'title');
  const titleText = titleTag ? textOf(titleTag) : null;
  const ogTitle = metaContent(root, 'og:title') ?? metaContent(root, 'twitter:title');
  let name: string | null = null;
  let nameEvidence: string | null = null;
  if (ld?.name) [name, nameEvidence] = [ld.name, 'json-ld'];
  else if (h1Text) [name, nameEvidence] = [h1Text, 'h1'];
  else if (ogTitle) [name, nameEvidence] = [titleName(ogTitle), 'meta:og:title'];
  else if (titleText) [name, nameEvidence] = [titleName(titleText), 'title'];
  if (nameEvidence === 'h1' && h1Text) {
    const others = [titleText, ogTitle].filter((t): t is string => !!t);
    if (others.length > 0 && !others.some((t) => t.toLowerCase().includes(h1Text.toLowerCase()))) warnings.push(`h1 "${h1Text}" does not appear in the page title; it may be the site title and not the color name`);
  }
  if (name && /#[0-9a-f]{6}\b/i.test(name)) warnings.push('the name contains a hex code');

  // --- hex: candidates by trust class ---
  const labelled = distinct([...text.matchAll(HEX_LABEL)].map((m) => `#${m[1]}`), (h) => h.toLowerCase());
  const attrHex: string[] = [];
  for (const e of descendants(root)) {
    for (const k of ['data-hex', 'data-color', 'data-colour', 'data-hex-code']) {
      const h = asHex(e.attrs[k]);
      if (h) attrHex.push(h);
    }
    const bg = STYLE_BG.exec(e.attrs.style ?? '');
    if (bg) attrHex.push(`#${bg[1]}`);
  }
  const attrDistinct = distinct(attrHex, (h) => h.toLowerCase());
  const textHex = [...text.matchAll(HEX_IN_TEXT)].map((m) => `#${m[1]}`);
  const textDistinct = distinct(textHex, (h) => h.toLowerCase());
  const theme = asHex(metaContent(root, 'theme-color'));

  let hex: string | null = null;
  let hexEvidence: string | null = null;
  let hexAmbiguous = false;
  if (ld?.hex) [hex, hexEvidence] = [ld.hex, 'json-ld'];
  else if (labelled.length > 0) {
    [hex, hexEvidence] = [labelled[0]!, 'label:hex'];
    hexAmbiguous = labelled.length > 1;
  } else if (attrDistinct.length > 0) {
    [hex, hexEvidence] = [attrDistinct[0]!, 'attribute:data-hex-or-style'];
    hexAmbiguous = attrDistinct.length > 1;
  } else if (textDistinct.length > 0) {
    const counts = new Map<string, number>();
    for (const h of textHex) counts.set(h.toLowerCase(), (counts.get(h.toLowerCase()) ?? 0) + 1);
    hex = textDistinct.slice().sort((a, b) => counts.get(b.toLowerCase())! - counts.get(a.toLowerCase())!)[0]!;
    hexEvidence = 'text:#rrggbb';
    hexAmbiguous = textDistinct.length > 1;
  } else if (theme) [hex, hexEvidence] = [theme, 'meta:theme-color'];
  if (hexAmbiguous) warnings.push(`several different hex codes found (${(hexEvidence === 'label:hex' ? labelled : hexEvidence === 'text:#rrggbb' ? textDistinct : attrDistinct).join(', ')}); the first or most frequent was used`);
  if (ld?.hex && labelled.length > 0 && !labelled.some((h) => h.toLowerCase() === ld.hex!.toLowerCase())) warnings.push('JSON-LD hex and labelled hex disagree');

  // --- rgb (only what the page shows) ---
  let rgb: Rgb | null = ld?.rgb ?? null;
  let rgbEvidence: string | null = rgb ? 'json-ld' : null;
  if (!rgb) {
    const labelledRgb = rgbFromMatches(RGB_LABEL, text)[0];
    const funcRgb = rgbFromMatches(RGB_FUNC, text)[0];
    const lettersRgb = rgbFromMatches(RGB_LETTERS, text)[0];
    if (labelledRgb) [rgb, rgbEvidence] = [labelledRgb, 'label:rgb'];
    else if (funcRgb) [rgb, rgbEvidence] = [funcRgb, 'text:rgb()'];
    else if (lettersRgb) [rgb, rgbEvidence] = [lettersRgb, 'label:R-G-B'];
  }

  // --- family ---
  const pairs = labelValuePairs(root);
  let family: string | null = ld?.family ?? null;
  let familyEvidence: string | null = family ? 'json-ld' : null;
  if (!family) {
    const p = pairs.find(([k]) => FAMILY_LABEL.test(k));
    if (p) [family, familyEvidence] = [p[1], 'label:family'];
  }
  if (!family) {
    for (const e of findAll(body, (x) => x.tag === 'span' || x.tag === 'strong' || x.tag === 'b' || x.tag === 'label' || x.tag === 'th')) {
      if (!FAMILY_LABEL.test(textOf(e).replace(/\s*:\s*$/, ''))) continue;
      const v = nextElementSibling(e);
      if (v && textOf(v) !== '' && textOf(v).length <= 60) {
        [family, familyEvidence] = [textOf(v), 'label:family'];
        break;
      }
    }
  }
  if (!family) {
    for (const a of findAll(body, (x) => x.tag === 'a' && FAMILY_LINK.test(x.attrs.href ?? ''))) {
      const m = FAMILY_LINK.exec(a.attrs.href ?? '')!;
      const slug = decodeURIComponent((m[1] ?? m[2] ?? '').replace(/\+/g, ' '));
      const linkText = textOf(a);
      if (slug !== '') {
        [family, familyEvidence] = [linkText !== '' && linkText.length <= 40 ? linkText : slug, 'link:family-listing'];
        break;
      }
    }
  }

  // --- other published attributes ---
  const extra: Record<string, string> = {};
  for (const [k, v] of pairs) if (!RESERVED_LABELS.test(k) && !(k in extra)) extra[k] = v;

  // --- confidence ---
  let confidence: Confidence;
  const structuredHex = hexEvidence === 'json-ld' || hexEvidence === 'label:hex';
  const trustedName = nameEvidence === 'json-ld' || nameEvidence === 'h1';
  if (!name || !hex || hexAmbiguous || warnings.some((w) => w.includes('disagree'))) confidence = 'low';
  else if (structuredHex && trustedName && warnings.length === 0) confidence = 'high';
  else confidence = 'medium';

  return { url, name, nameEvidence, hex, hexEvidence, rgb, rgbEvidence, family, familyEvidence, extra, confidence, warnings };
}

// ---- listing / index page -----------------------------------------------------------------------------------------------------

export interface ListedEntry {
  url: string;
  name: string | null;
  hex: string | null;
  family: string | null;
  evidence: string;
}

export interface ParsedIndexPage {
  url: string;
  title: string | null;
  kind: ListKind;
  /** Family named by the page's own URL (family listings only). */
  familyHint: string | null;
  entries: ListedEntry[];
  /** Other listing, letter, family or pagination pages to visit next. */
  listLinks: string[];
  /** The subset of listLinks that is explicitly "next". */
  nextLinks: string[];
  advertisedCounts: CountCandidate[];
  warnings: string[];
}

const PAGINATION_QUERY = /[?&](page|p|pg|letter|char|start|offset|family|colou?r|sort)=/i;
const PAGINATION_PATH = /\/(page|letter)\/[^/]+\/?$/i;

function anchorLabel(a: El): string | null {
  const t = textOf(a);
  if (t !== '' && !/^#?[0-9a-f]{6}$/i.test(t)) return t;
  const img = findFirst(a, (e) => e.tag === 'img' && (e.attrs.alt ?? '') !== '');
  return asString(a.attrs.title) ?? (img ? asString(img.attrs.alt) : null);
}

function hexFromElement(e: El): string | null {
  for (const k of ['data-hex', 'data-color', 'data-colour', 'data-hex-code']) {
    const h = asHex(e.attrs[k]);
    if (h) return h;
  }
  const bg = STYLE_BG.exec(e.attrs.style ?? '');
  return bg ? `#${bg[1]}` : null;
}

export function parseIndexPage(html: string, url: string, patterns: UrlPatterns = DEFAULT_PATTERNS): ParsedIndexPage {
  const root = parseHtml(html);
  const here = new URL(url);
  const warnings: string[] = [];
  const titleTag = findFirst(root, (e) => e.tag === 'title');
  const kind = classifyListPage(url);
  const byUrl = new Map<string, ListedEntry>();
  const add = (e: ListedEntry): void => {
    const old = byUrl.get(e.url);
    if (!old) byUrl.set(e.url, e);
    else byUrl.set(e.url, { ...old, name: old.name ?? e.name, hex: old.hex ?? e.hex, family: old.family ?? e.family });
  };

  // 1. JSON-LD ItemList
  for (const o of jsonLdObjects(root)) {
    if (!ldTypes(o).includes('ItemList') || !Array.isArray(o.itemListElement)) continue;
    for (const item of o.itemListElement as LdObject[]) {
      const inner = (item.item && typeof item.item === 'object' ? (item.item as LdObject) : item) as LdObject;
      const u = resolve(asString(inner.url ?? inner['@id'] ?? item.url), url);
      if (u && sameSite(u, here)) add({ url: u.toString(), name: asString(inner.name ?? item.name), hex: null, family: null, evidence: 'json-ld:ItemList' });
    }
  }

  // 2. anchors
  const anchors = findAll(root, (e) => e.tag === 'a' && !!e.attrs.href);
  const entryAnchors = new Set<El>();
  for (const a of anchors) {
    const u = resolve(a.attrs.href, url);
    if (u && sameSite(u, here) && patterns.entry.test(u.pathname) && !FILE_EXT.test(u.pathname)) entryAnchors.add(a);
  }
  const containerCount = new Map<El, number>();
  const containerOf = (a: El): El | undefined => {
    for (let e = a.parent; e; e = e.parent) {
      if (['li', 'tr', 'article', 'figure', 'dd', 'td', 'div'].includes(e.tag)) {
        if (!containerCount.has(e)) containerCount.set(e, findAll(e, (x) => entryAnchors.has(x)).length);
        return containerCount.get(e) === 1 ? e : undefined;
      }
    }
    return undefined;
  };
  for (const a of entryAnchors) {
    const u = resolve(a.attrs.href, url)!;
    let hex = hexFromElement(a);
    let evidence = 'anchor';
    if (!hex) {
      const c = containerOf(a);
      if (c) {
        const found = distinct(
          [hexFromElement(c), ...findAll(c, () => true).map(hexFromElement), ...[...textOf(c).matchAll(HEX_IN_TEXT)].map((m) => `#${m[1]}`)].filter((h): h is string => !!h),
          (h) => h.toLowerCase(),
        );
        if (found.length === 1) [hex, evidence] = [found[0]!, 'anchor+container'];
      }
    }
    add({ url: u.toString(), name: anchorLabel(a), hex, family: null, evidence });
  }

  // 3. links to further listing pages
  const entries = [...byUrl.values()];
  const listLinks = new Set<string>();
  const nextLinks = new Set<string>();
  for (const a of anchors) {
    const u = resolve(a.attrs.href, url);
    if (!u || !sameSite(u, here) || FILE_EXT.test(u.pathname) || byUrl.has(u.toString())) continue;
    if (entryAnchors.has(a)) continue;
    const isNext = /\bnext\b/i.test(a.attrs.rel ?? '') || /^(next|older|›|»|→|next page)$/i.test(textOf(a));
    if (patterns.list.test(u.pathname) || PAGINATION_QUERY.test(u.search) || PAGINATION_PATH.test(u.pathname) || isNext) {
      if (u.toString() === here.toString()) continue;
      listLinks.add(u.toString());
      if (isNext) nextLinks.add(u.toString());
    }
  }
  for (const l of findAll(root, (e) => e.tag === 'link' && /\bnext\b/i.test(e.attrs.rel ?? '') && !!e.attrs.href)) {
    const u = resolve(l.attrs.href, url);
    if (u && sameSite(u, here)) {
      listLinks.add(u.toString());
      nextLinks.add(u.toString());
    }
  }

  const familyHint = kind === 'family' ? familyFromListUrl(url) : null;
  if (familyHint) for (const e of entries) e.family = familyHint;
  if (entries.length === 0 && listLinks.size === 0) warnings.push('no color entries and no further listing links were recognised on this page (check the URL patterns)');
  const body = findFirst(root, (e) => e.tag === 'body') ?? root;
  return {
    url,
    title: titleTag ? textOf(titleTag) : null,
    kind,
    familyHint,
    entries,
    listLinks: [...listLinks].sort(),
    nextLinks: [...nextLinks].sort(),
    advertisedCounts: findAdvertisedCounts(textOf(body)),
    warnings,
  };
}

// ---- sitemap ----------------------------------------------------------------------------------------------------------------

export interface ParsedSitemap {
  urls: string[];
  /** Child sitemaps of a sitemap index. */
  sitemaps: string[];
}

/** URLs of a sitemap or sitemap index (plain regex over <loc> elements; no XML parser needed). */
export function parseSitemap(xml: string): ParsedSitemap {
  const urls: string[] = [];
  const sitemaps: string[] = [];
  for (const m of xml.matchAll(/<(url|sitemap)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const loc = /<loc>\s*([^<]+?)\s*<\/loc>/i.exec(m[2]!)?.[1];
    if (loc) (m[1]!.toLowerCase() === 'sitemap' ? sitemaps : urls).push(loc.replace(/&amp;/g, '&'));
  }
  return { urls, sitemaps };
}

// ---- probe analysis -------------------------------------------------------------------------------------------------------------

export interface PageAnalysis {
  title: string | null;
  metaDescription: string | null;
  canonical: string | null;
  jsonLd: { count: number; types: string[] };
  /** Links whose address or text suggests terms, a licence, an API, an export or an "about" page. */
  interestingLinks: { category: 'terms' | 'license' | 'api' | 'export' | 'about' | 'privacy'; href: string; text: string }[];
  advertisedCounts: CountCandidate[];
  paginationHints: string[];
  /** Possible machine-readable endpoints mentioned in links, <link> tags and inline scripts (reported, never fetched automatically). */
  dataEndpoints: string[];
  visibleTextLength: number;
}

/** A quoted path in an inline script that looks like a data endpoint: /api/..., /data/..., graphql, or a .json file. */
const ENDPOINT_HINT = /(^|\/)(api|graphql|data)(\/|$|\?)|\.json(\?|$)/i;

const LINK_CATEGORIES: [PageAnalysis['interestingLinks'][number]['category'], RegExp][] = [
  ['terms', /terms|conditions|legal|tos\b|acceptable.use|copyright/i],
  ['license', /licen[cs]e|licen[cs]ing|attribution|creative.?commons|open.?data/i],
  ['api', /\bapi\b|developer|swagger|openapi|graphql/i],
  ['export', /download|export|\.csv|\.json|\.xml|\.xlsx|dataset|bulk/i],
  ['privacy', /privacy/i],
  ['about', /about|credits|contact|faq|help/i],
];

/** What the probe reports about one fetched HTML page. */
export function analyzePage(html: string, url: string): PageAnalysis {
  const root = parseHtml(html);
  const here = new URL(url);
  const titleTag = findFirst(root, (e) => e.tag === 'title');
  const body = findFirst(root, (e) => e.tag === 'body') ?? root;
  const text = textOf(body);
  const ld = jsonLdObjects(root);
  const interesting: PageAnalysis['interestingLinks'] = [];
  const endpoints = new Set<string>();
  const pagination = new Set<string>();
  for (const a of findAll(root, (e) => e.tag === 'a' && !!e.attrs.href)) {
    const u = resolve(a.attrs.href, url);
    if (!u) continue;
    const label = textOf(a);
    const hay = `${u.pathname} ${label}`;
    const cat = LINK_CATEGORIES.find(([, re]) => re.test(hay));
    if (cat && interesting.length < 60) interesting.push({ category: cat[0], href: u.toString(), text: label.slice(0, 80) });
    if (/\.(json|csv|xml|xlsx?|zip|ndjson)(\?|$)/i.test(u.pathname + u.search) || /\/api(\/|$)/i.test(u.pathname)) endpoints.add(u.toString());
    if (/\bnext\b/i.test(a.attrs.rel ?? '') || PAGINATION_QUERY.test(u.search) || PAGINATION_PATH.test(u.pathname)) pagination.add(u.toString());
    if (/^(next|previous|prev|older|newer|›|»|«)$/i.test(label)) pagination.add(`${u.toString()} (text "${label}")`);
  }
  for (const l of findAll(root, (e) => e.tag === 'link' && !!e.attrs.href)) {
    const rel = (l.attrs.rel ?? '').toLowerCase();
    const type = (l.attrs.type ?? '').toLowerCase();
    const u = resolve(l.attrs.href, url);
    if (!u) continue;
    if (rel.includes('next') || rel.includes('prev')) pagination.add(`${u.toString()} (rel=${rel})`);
    if (rel.includes('alternate') && /json|xml|csv/.test(type)) endpoints.add(u.toString());
    if (rel.includes('sitemap')) endpoints.add(u.toString());
  }
  for (const s of findAll(root, (e) => e.tag === 'script' && !e.attrs.src && !/ld\+json/i.test(e.attrs.type ?? ''))) {
    for (const m of rawTextOf(s).matchAll(/["'`]((?:https?:)?\/[^"'`\s<>]{1,200})["'`]/g)) {
      if (!ENDPOINT_HINT.test(m[1]!)) continue;
      const u = resolve(m[1], url);
      if (u && sameSite(u, here)) endpoints.add(u.toString());
    }
  }
  return {
    title: titleTag ? textOf(titleTag) : null,
    metaDescription: metaContent(root, 'description') ?? metaContent(root, 'og:description'),
    canonical: findFirst(root, (e) => e.tag === 'link' && /\bcanonical\b/i.test(e.attrs.rel ?? ''))?.attrs.href ?? null,
    jsonLd: { count: ld.length, types: [...new Set(ld.flatMap(ldTypes))].sort() },
    interestingLinks: interesting,
    advertisedCounts: findAdvertisedCounts(text),
    paginationHints: [...pagination].sort().slice(0, 30),
    dataEndpoints: [...endpoints].sort().slice(0, 30),
    visibleTextLength: text.length,
  };
}
