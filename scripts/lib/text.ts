/**
 * Small text helpers shared by the deck pipeline.
 *
 * WHY they exist: the Python reference pipeline (docs/research/data-and-ordering.md, section 2) relies on three
 * Python behaviours that JavaScript does not share by default, and the TypeScript port must reproduce them exactly
 * so that the deck order matches the verified reference:
 *   1. `len(name)` counts Unicode code points; JavaScript `name.length` counts UTF-16 code units.
 *   2. Python compares strings by code point; JavaScript's default `<` compares UTF-16 code units.
 *   3. `unicodedata.category(c) == "Mn"` (combining marks) is `\p{Mn}` in JavaScript.
 */

/** Remove combining marks after canonical decomposition: "Café" becomes "Cafe". */
export function stripDiacritics(s: string): string {
  return s.normalize('NFD').replace(/\p{Mn}/gu, '');
}

/** Lowercase ASCII word tokens of a name, accents stripped: "Crème Brûlée 2" gives ["creme", "brulee", "2"]. */
export function tokens(name: string): string[] {
  return stripDiacritics(name).toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

/** Number of Unicode code points (Python's `len`). */
export function codePointLength(s: string): number {
  let n = 0;
  for (const _ of s) n += 1;
  return n;
}

/** Number of whitespace-separated words (Python's `len(s.split())`). */
export function wordCount(s: string): number {
  const t = s.trim();
  return t === '' ? 0 : t.split(/\s+/).length;
}

/** True when every character is ASCII (Python's `str.isascii()`). */
export function isAscii(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) if (s.charCodeAt(i) > 127) return false;
  return true;
}

/** Compare two strings by Unicode code point, like Python. Returns a negative, zero or positive number. */
export function compareCodePoints(a: string, b: string): number {
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const ra = ia.next();
    const rb = ib.next();
    if (ra.done && rb.done) return 0;
    if (ra.done) return -1;
    if (rb.done) return 1;
    const ca = ra.value.codePointAt(0)!;
    const cb = rb.value.codePointAt(0)!;
    if (ca !== cb) return ca - cb;
  }
}

/** Case-insensitive comparison key for "is this the same name?" questions (NFC, trimmed, single spaces, lowercase). */
export function nameKey(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Greedy word wrap at `width` columns, used to build the attribution text. Words longer than the width stay whole. */
export function wrapText(text: string, width: number): string {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line === '') line = word;
    else if (line.length + 1 + word.length <= width) line += ` ${word}`;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line !== '') lines.push(line);
  return lines.join('\n');
}
