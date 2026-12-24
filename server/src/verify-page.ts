/**
 * The public certificate check page (docs/DECISIONS.md sections 6 and 9). One self-contained HTML document: no scripts,
 * no external fonts or images. Its only style is an inline <style> block, allowed by a per-response Content-Security-
 * Policy that names the block's sha256 hash instead of 'unsafe-inline'.
 *
 * The date is the day the SERVER issued the certificate ("Certificate issued"), not "Date earned": the server only knows when it
 * first saw the Level 3 snapshot, while the earned date printed on the badge image comes from the player's own device history.
 *
 * WORDING follows shared/badge.ts: the title is TITLE_CERTIFIED, the claim is "every color recalled correctly five
 * times in a row", the memory span is explained with MEMORY_SPAN_EXPLAINER, and the word "official" never appears
 * (section 4: the provisional deck is a community-curated list, and the registry here is a plain list).
 */

import { createHash } from 'node:crypto';
import { MEMORY_SPAN_EXPLAINER, TITLE_CERTIFIED, formatCount } from '@shared';

export interface VerifiedCertificate {
  serial: string;
  /** Null when the player has hidden their name. */
  displayName: string | null;
  colorsMemorized: number;
  deckSize: number;
  deckName: string;
  memorySpanDays: number;
  issuedAt: Date;
}

const CSS = `
:root{color-scheme:light dark}
body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#faf7f0;color:#1d1b16}
main{max-width:34rem;margin:0 auto;padding:2rem 1.25rem 3rem}
h1{font:600 1.7rem/1.2 Georgia,"Times New Roman",serif;margin:.2rem 0 .4rem}
.badge{display:inline-block;padding:.15rem .6rem;border-radius:999px;font-size:.85rem;font-weight:600;border:2px solid currentColor}
.ok{color:#14532d}.bad{color:#7f1d1d}
dl{margin:1.4rem 0;display:grid;grid-template-columns:max-content 1fr;gap:.5rem 1.2rem}
dt{color:#5c5648}dd{margin:0;font-weight:600}
.note{border-top:1px solid #d8d2c2;margin-top:1.6rem;padding-top:1rem;color:#4a4639;font-size:.92rem}
@media (prefers-color-scheme:dark){body{background:#17150f;color:#f1ede1}dt{color:#bdb6a1}.ok{color:#86efac}.bad{color:#fca5a5}.note{border-color:#3a3626;color:#cfc8b3}}
`.trim();

const cssHash = createHash('sha256').update(CSS).digest('base64');

/** Strict policy for this page: nothing may load, only the one inline style block (by hash) may apply. */
export const VERIFY_PAGE_CSP = `default-src 'none'; style-src 'sha256-${cssHash}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] as string);
}

const REGISTRY_NOTE =
  'This registry is a plain list kept by the Do I Know Hue server. A certificate appears here when the server recorded a ' +
  'player\u2019s synced progress showing every color recalled correctly five times in a row. The serial number, the number of ' +
  'colors, the memory span, the deck id and the issue date are covered by a signature the server made at that moment; the ' +
  'display name, style, deck name and deck size are recorded beside them and are not. The progress itself comes from the ' +
  'player\u2019s own device and is only checked for plausibility, so this page shows what was recorded, not that nobody ' +
  'could have faked their play.';

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)} - Do I Know Hue</title>
<style>${CSS}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}

export function renderValidPage(c: VerifiedCertificate): string {
  const days = `${c.memorySpanDays} ${c.memorySpanDays === 1 ? 'day' : 'days'}`;
  const who = c.displayName ?? 'A player who has hidden their name';
  return page(
    'Certificate check',
    `<p><span class="badge ok">Signature checked: valid</span></p>
<h1>${escapeHtml(TITLE_CERTIFIED)}</h1>
<p>${escapeHtml(who)}</p>
<dl>
<dt>Serial</dt><dd>${escapeHtml(c.serial)}</dd>
<dt>Colors memorized</dt><dd>${escapeHtml(formatCount(c.colorsMemorized))} of ${escapeHtml(formatCount(c.deckSize))}, each recalled correctly five times in a row</dd>
<dt>Memory span</dt><dd>${escapeHtml(days)}</dd>
<dt>Deck</dt><dd>${escapeHtml(c.deckName)}</dd>
<dt>Certificate issued</dt><dd>${escapeHtml(c.issuedAt.toISOString().slice(0, 10))}</dd>
</dl>
<p class="note">${escapeHtml(MEMORY_SPAN_EXPLAINER)}</p>
<p class="note">${escapeHtml(REGISTRY_NOTE)}</p>`,
  );
}

export function renderInvalidPage(kind: 'unknown' | 'tampered'): string {
  const message =
    kind === 'unknown'
      ? 'No certificate with this serial is in the registry. Check the serial for typing mistakes. A certificate disappears when its owner deletes their data.'
      : 'A certificate with this serial exists, but its numbers do not match the signature the server made when it was issued, so it cannot be vouched for.';
  return page(
    'Certificate not verified',
    `<p><span class="badge bad">Not verified</span></p>
<h1>Certificate not verified</h1>
<p>${escapeHtml(message)}</p>
<p class="note">${escapeHtml(REGISTRY_NOTE)}</p>`,
  );
}
