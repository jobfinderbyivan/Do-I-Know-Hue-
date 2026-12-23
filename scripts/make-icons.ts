/**
 * Generates the app icons from one SVG design, using the Chromium that Playwright already has installed.
 *
 *   npx tsx scripts/make-icons.ts
 *
 * Writes into web/public/: favicon.svg, icon-192.png, icon-512.png, icon-maskable-512.png, apple-touch-icon.png.
 * The PNGs are committed, so a normal build never needs a browser (docs/DECISIONS.md section 10, "PWA").
 *
 * DESIGN: three colored discs overlapping like light (red, green, blue added together, so the overlaps turn
 * yellow, cyan and magenta and the middle turns white) on deep ink. It says "color" without any lettering, and
 * it contains no third-party artwork. The artwork stays inside the central 80% circle, which is the "safe zone"
 * that a maskable icon must respect, so ONE drawing serves all three shapes:
 *   any        rounded square with transparent corners
 *   maskable   full-bleed square (the phone applies its own mask)
 *   apple      full-bleed square (iOS applies its own corner radius)
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const OUT = fileURLToPath(new URL('../web/public/', import.meta.url));

/** The artwork on a 512 by 512 canvas. `rounded` makes the container a rounded square with transparent corners. */
export function iconSvg(rounded: boolean): string {
  const r = 108;
  const off = 66;
  const cx = 256;
  const cy = 262;
  const discs: Array<[string, number, number]> = [
    ['#ff3d6b', cx - off, cy - off * 0.62],
    ['#2ee59a', cx + off, cy - off * 0.62],
    ['#3d8bff', cx, cy + off * 0.98],
  ];
  const circles = discs
    .map(([fill, x, y]) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" fill="${fill}" style="mix-blend-mode:screen"/>`)
    .join('\n    ');
  const rx = rounded ? 116 : 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#2e2358"/>
      <stop offset="1" stop-color="#0e0c17"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.1" r="0.8">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.18"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="512" height="512" rx="${rx}" fill="url(#bg)"/>
  <rect width="512" height="512" rx="${rx}" fill="url(#glow)"/>
  <g style="isolation:isolate">
    ${circles}
  </g>
</svg>`;
}

async function main(): Promise<void> {
  writeFileSync(`${OUT}favicon.svg`, iconSvg(true));
  const browser = await chromium.launch();
  try {
    const targets: Array<{ file: string; size: number; rounded: boolean }> = [
      { file: 'icon-192.png', size: 192, rounded: true },
      { file: 'icon-512.png', size: 512, rounded: true },
      { file: 'icon-maskable-512.png', size: 512, rounded: false },
      { file: 'apple-touch-icon.png', size: 180, rounded: false },
    ];
    for (const t of targets) {
      const page = await browser.newPage({ viewport: { width: t.size, height: t.size }, deviceScaleFactor: 1 });
      const svg = iconSvg(t.rounded).replace('width="512" height="512"', `width="${t.size}" height="${t.size}"`);
      await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">${svg}</body></html>`);
      await page.screenshot({ path: `${OUT}${t.file}`, omitBackground: true, clip: { x: 0, y: 0, width: t.size, height: t.size } });
      await page.close();
      console.log(`wrote web/public/${t.file}`);
    }
  } finally {
    await browser.close();
  }
}

// Run only when executed directly (the icon design is also importable for tests).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
