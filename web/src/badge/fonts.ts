/**
 * Fonts for the PNG export path (docs/DECISIONS.md section 8: Fraunces and Inter, self-hosted).
 *
 * THE PROBLEM. A badge SVG that is turned into an <img> and drawn on a canvas is rendered in an isolated document:
 * it cannot see the page's @font-face rules, so its text would silently fall back to a system font.
 *
 * THE FIX (honest version). The export path embeds the same two fonts INSIDE the SVG as base64 @font-face rules,
 * using the latin subsets that fontsource already ships (Fraunces 37 KB, Inter 48 KB as woff2, so about 115 KB of
 * base64 per exported SVG). The bytes are fetched from this app's own origin (hashed asset URLs, so the service
 * worker's cache-first rule covers them), never from another host. The live inline preview needs none of this: it
 * uses the page's fonts.
 *
 * LIMITS. (1) Latin only: a display name in another script falls back to the system stack named in toolkit.ts
 * (FONT_DISPLAY and FONT_UI end in generic families, so something readable is always drawn). (2) If the font bytes
 * cannot be fetched (offline and not cached), loadEmbeddedFontCss resolves to '' and the export still works with the
 * system fallback stack; the studio tells the player which happened (`fontsEmbedded`).
 */
import frauncesUrl from '@fontsource-variable/fraunces/files/fraunces-latin-wght-normal.woff2?url';
import interUrl from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url';

export const FONT_FILES = [
  { family: 'Fraunces Variable', url: frauncesUrl },
  { family: 'Inter Variable', url: interUrl },
] as const;

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000; // keeps String.fromCharCode within the argument limit
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}

export function fontFaceRule(family: string, base64: string): string {
  return `@font-face{font-family:'${family}';font-style:normal;font-weight:100 900;src:url(data:font/woff2;base64,${base64}) format('woff2');}`;
}

let cached: Promise<string> | null = null;

/** Fetches both fonts once and returns the CSS to put inside the SVG's <style>; '' when they could not be loaded. */
export function loadEmbeddedFontCss(fetchImpl: (url: string) => Promise<Response> = (u) => fetch(u)): Promise<string> {
  if (cached) return cached;
  const p = (async (): Promise<string> => {
    try {
      const rules = await Promise.all(
        FONT_FILES.map(async ({ family, url }) => {
          const res = await fetchImpl(url);
          if (!res.ok) throw new Error(`font ${family}: HTTP ${res.status}`);
          return fontFaceRule(family, bytesToBase64(new Uint8Array(await res.arrayBuffer())));
        }),
      );
      return rules.join('');
    } catch {
      return ''; // export continues with the system fallback stack
    }
  })();
  cached = p;
  // A failed load must not be cached forever: allow another try next time (for example once back online).
  void p.then((css) => {
    if (css === '' && cached === p) cached = null;
  });
  return p;
}

/** Test helper: forget the cached CSS. */
export function resetFontCache(): void {
  cached = null;
}
