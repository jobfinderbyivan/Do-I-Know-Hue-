/**
 * A small, tolerant HTML scanner (no dependency). Generic: nothing in this file knows anything about the register site;
 * the site-specific heuristics live in parse.ts.
 *
 * It is NOT a spec-compliant HTML5 parser. It builds a plain element tree that is good enough to read headings, links,
 * meta tags, definition lists and JSON-LD from real-world pages, and it never throws on malformed markup: unknown or
 * unclosed tags are closed at the end, stray closing tags are ignored, void elements never get children.
 */

export interface El {
  kind: 'el';
  tag: string;
  attrs: Record<string, string>;
  children: HtmlNode[];
  parent: El | null;
}
export interface Txt {
  kind: 'text';
  text: string;
  parent: El;
}
export type HtmlNode = El | Txt;

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
/** Raw-text elements: their content is not markup. */
const RAW = new Set(['script', 'style', 'textarea']);
/** Opening the key tag implicitly closes an open element of one of the listed tags that is current. */
const IMPLIED_CLOSE: Record<string, string[]> = {
  li: ['li'],
  dt: ['dt', 'dd'],
  dd: ['dt', 'dd'],
  tr: ['td', 'th', 'tr'],
  td: ['td', 'th'],
  th: ['td', 'th'],
  p: ['p'],
  option: ['option'],
  thead: ['tbody', 'tfoot', 'tr', 'td', 'th'],
  tbody: ['thead', 'tbody', 'tfoot', 'tr', 'td', 'th'],
};
/** Elements that do not break a line of text: their text is glued to the text around them. */
const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'code', 'data', 'em', 'font', 'i', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var']);

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '\u00a9', reg: '\u00ae', trade: '\u2122', hellip: '\u2026',
  ndash: '\u2013', mdash: '\u2014', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d', laquo: '\u00ab', raquo: '\u00bb',
  middot: '\u00b7', bull: '\u2022', deg: '\u00b0', plusmn: '\u00b1', times: '\u00d7', szlig: '\u00df', ccedil: '\u00e7', ntilde: '\u00f1', oslash: '\u00f8', aring: '\u00e5', aelig: '\u00e6',
  eacute: '\u00e9', egrave: '\u00e8', ecirc: '\u00ea', euml: '\u00eb', aacute: '\u00e1', agrave: '\u00e0', acirc: '\u00e2', auml: '\u00e4', atilde: '\u00e3',
  iacute: '\u00ed', igrave: '\u00ec', icirc: '\u00ee', iuml: '\u00ef', oacute: '\u00f3', ograve: '\u00f2', ocirc: '\u00f4', ouml: '\u00f6', otilde: '\u00f5',
  uacute: '\u00fa', ugrave: '\u00f9', ucirc: '\u00fb', uuml: '\u00fc', yacute: '\u00fd', yuml: '\u00ff',
};

/** Decode numeric and the common named character references. Unknown named references are left exactly as written. */
export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
    }
    const exact = NAMED_ENTITIES[body];
    if (exact !== undefined) return exact;
    const lower = NAMED_ENTITIES[body.toLowerCase()];
    // Capitalised accented letters (Eacute) are the uppercase of the lowercase entity; the others have no capital form.
    return lower !== undefined && body[0] === body[0]!.toUpperCase() && /^[A-Z][a-z]+$/.test(body) && lower.toUpperCase() !== lower ? lower.toUpperCase() : whole;
  });
}

function makeEl(tag: string, attrs: Record<string, string>, parent: El | null): El {
  return { kind: 'el', tag, attrs, children: [], parent };
}

/** Parse markup into a tree under a synthetic '#document' root. Never throws. */
export function parseHtml(html: string): El {
  const root = makeEl('#document', {}, null);
  const stack: El[] = [root];
  const top = (): El => stack[stack.length - 1]!;
  const addText = (text: string): void => {
    if (text === '') return;
    const parent = top();
    parent.children.push({ kind: 'text', text, parent });
  };
  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      addText(decodeEntities(html.slice(i)));
      break;
    }
    if (lt > i) addText(decodeEntities(html.slice(i, lt)));
    i = lt;
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    const c1 = html[i + 1] ?? '';
    if (c1 === '!' || c1 === '?') {
      const end = html.indexOf('>', i + 2);
      i = end === -1 ? n : end + 1;
      continue;
    }
    if (c1 === '/' && /[A-Za-z]/.test(html[i + 2] ?? '')) {
      const end = html.indexOf('>', i + 2);
      const name = html.slice(i + 2, end === -1 ? n : end).trim().split(/\s/)[0]!.toLowerCase();
      i = end === -1 ? n : end + 1;
      for (let k = stack.length - 1; k > 0; k -= 1) {
        if (stack[k]!.tag === name) {
          stack.length = k;
          break;
        }
      }
      continue;
    }
    if (!/[A-Za-z]/.test(c1)) {
      addText('<');
      i += 1;
      continue;
    }
    // Opening tag: name, attributes, optional self-closing slash.
    let j = i + 1;
    while (j < n && !/[\s/>]/.test(html[j]!)) j += 1;
    const tag = html.slice(i + 1, j).toLowerCase();
    const attrs: Record<string, string> = {};
    let selfClosing = false;
    for (;;) {
      while (j < n && /[\s/]/.test(html[j]!)) {
        if (html[j] === '/') selfClosing = true;
        j += 1;
      }
      if (j >= n || html[j] === '>') break;
      selfClosing = false;
      const ns = j;
      while (j < n && !/[\s=/>]/.test(html[j]!)) j += 1;
      const attrName = html.slice(ns, j).toLowerCase();
      while (j < n && /\s/.test(html[j]!)) j += 1;
      let value = '';
      if (html[j] === '=') {
        j += 1;
        while (j < n && /\s/.test(html[j]!)) j += 1;
        const q = html[j];
        if (q === '"' || q === "'") {
          const end = html.indexOf(q, j + 1);
          value = html.slice(j + 1, end === -1 ? n : end);
          j = end === -1 ? n : end + 1;
        } else {
          const vs = j;
          while (j < n && !/[\s>]/.test(html[j]!)) j += 1;
          value = html.slice(vs, j);
        }
      }
      if (attrName !== '' && !(attrName in attrs)) attrs[attrName] = decodeEntities(value);
    }
    i = j < n ? j + 1 : n;

    for (let closes = IMPLIED_CLOSE[tag]; closes && stack.length > 1 && closes.includes(top().tag); ) stack.pop();
    const el = makeEl(tag, attrs, top());
    top().children.push(el);
    if (VOID.has(tag) || selfClosing) continue;
    if (RAW.has(tag)) {
      const m = new RegExp(`</${tag}\\s*>`, 'i').exec(html.slice(i));
      const end = m ? i + m.index : n;
      const body = html.slice(i, end);
      if (body !== '') el.children.push({ kind: 'text', text: tag === 'textarea' ? decodeEntities(body) : body, parent: el });
      i = m ? end + m[0].length : n;
      continue;
    }
    stack.push(el);
  }
  return root;
}

/** All descendant elements in document order. */
export function* descendants(el: El): Generator<El> {
  for (const c of el.children) {
    if (c.kind === 'el') {
      yield c;
      yield* descendants(c);
    }
  }
}

export function findAll(root: El, pred: (e: El) => boolean): El[] {
  const out: El[] = [];
  for (const e of descendants(root)) if (pred(e)) out.push(e);
  return out;
}

export function findFirst(root: El, pred: (e: El) => boolean): El | undefined {
  for (const e of descendants(root)) if (pred(e)) return e;
  return undefined;
}

export function normalizeSpace(s: string): string {
  return s.replace(/[\s\u00a0]+/g, ' ').trim();
}

function collectText(node: HtmlNode, out: string[]): void {
  if (node.kind === 'text') {
    out.push(node.text);
    return;
  }
  if (node.tag === 'script' || node.tag === 'style' || node.tag === 'template' || node.tag === 'noscript') return;
  if (node.tag === 'br') {
    out.push(' ');
    return;
  }
  const inline = INLINE.has(node.tag);
  if (!inline) out.push(' ');
  for (const c of node.children) collectText(c, out);
  if (!inline) out.push(' ');
}

/** Visible text of a node with whitespace collapsed; block elements and line breaks become spaces. */
export function textOf(node: HtmlNode): string {
  const out: string[] = [];
  collectText(node, out);
  return normalizeSpace(out.join(''));
}

/** The raw text inside a script or style element. */
export function rawTextOf(el: El): string {
  return el.children.map((c) => (c.kind === 'text' ? c.text : '')).join('');
}

export function nextElementSibling(el: El): El | undefined {
  const sibs = el.parent?.children ?? [];
  for (let k = sibs.indexOf(el) + 1; k < sibs.length; k += 1) {
    const s = sibs[k]!;
    if (s.kind === 'el') return s;
  }
  return undefined;
}

export function closest(el: El, tags: readonly string[]): El | undefined {
  for (let e: El | null = el.parent; e; e = e.parent) if (tags.includes(e.tag)) return e;
  return undefined;
}
