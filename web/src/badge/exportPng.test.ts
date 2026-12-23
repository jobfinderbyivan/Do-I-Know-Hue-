// @vitest-environment jsdom
// PNG export with a stubbed canvas, embedded fonts, and the share-versus-download branching.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildBadgeData } from '@shared/index';
import { bytesToBase64, fontFaceRule, loadEmbeddedFontCss, resetFontCache } from './fonts';
import { canShareFiles, exportFileName, renderBadgePngs, shareOrDownload, svgToPngBlob, toFiles, type RasterEnv, type ShareNav } from './exportPng';
import { level3Progress, tinyDeck } from '../social/testkit';

const deck = tinyDeck(40);
const earned = level3Progress(deck);
const unverified = buildBadgeData(earned, deck, { displayName: 'Ada Lovelace', verified: false });
const verified = buildBadgeData(earned, deck, { displayName: 'Ada Lovelace', verified: true, serial: 'HUE-7K3Q-M9XD' });
const FONT_CSS = "@font-face{font-family:'Fraunces Variable';src:url(data:font/woff2;base64,AAAA) format('woff2');}";

function stubEnv(): { env: RasterEnv; svgs: Array<{ svg: string; width: number; height: number }>; calls: string[]; canvases: Array<{ w: number; h: number }> } {
  const svgs: Array<{ svg: string; width: number; height: number }> = [];
  const calls: string[] = [];
  const canvases: Array<{ w: number; h: number }> = [];
  const env: RasterEnv = {
    async loadSvg(svg, width, height) {
      svgs.push({ svg, width, height });
      calls.push('load');
      return { image: { svg }, dispose: () => calls.push('dispose') };
    },
    createCanvas(w, h) {
      canvases.push({ w, h });
      return {
        draw: (_i, dw, dh) => calls.push(`draw ${dw}x${dh}`),
        clear: () => calls.push('clear'),
        toBlob: async (type) => {
          calls.push(`toBlob ${type}`);
          return new Blob(['png-bytes'], { type });
        },
      };
    },
    wait: async (ms) => void calls.push(`wait ${ms}`),
  };
  return { env, svgs, calls, canvases };
}

describe('svgToPngBlob', () => {
  it('draws on a canvas of the requested size (twice, with a pause) and returns a PNG blob', async () => {
    const { env, calls, canvases } = stubEnv();
    const blob = await svgToPngBlob('<svg/>', 1080, 1080, env);
    expect(blob.type).toBe('image/png');
    expect(canvases).toEqual([{ w: 1080, h: 1080 }]);
    expect(calls).toEqual(['load', 'draw 1080x1080', 'wait 60', 'clear', 'draw 1080x1080', 'toBlob image/png', 'dispose']);
  });

  it('releases the image even when the canvas cannot produce a blob', async () => {
    const { env, calls } = stubEnv();
    const failing: RasterEnv = { ...env, createCanvas: () => ({ draw: () => undefined, clear: () => undefined, toBlob: () => Promise.reject(new Error('no blob')) }) };
    await expect(svgToPngBlob('<svg/>', 10, 10, failing)).rejects.toThrow('no blob');
    expect(calls).toContain('load');
    expect(calls).not.toContain('toBlob image/png');
  });
});

describe('renderBadgePngs', () => {
  it('makes both export sizes with the embedded fonts, non-blank text, and honest alt text', async () => {
    const { env, svgs, canvases } = stubEnv();
    const res = await renderBadgePngs({ style: 'retro', data: unverified, swatches: ['#ff0000', '#00ff00'] }, env, FONT_CSS);
    expect(canvases).toEqual([{ w: 1080, h: 1080 }, { w: 1200, h: 630 }]);
    expect(res.images.map((i) => [i.name, i.width, i.height])).toEqual([
      ['color-knower-retro-1080x1080.png', 1080, 1080],
      ['color-knower-retro-1200x630.png', 1200, 630],
    ]);
    expect(res.fontsEmbedded).toBe(true);
    for (const { svg, width, height } of svgs) {
      expect(svg).toContain(`<style>${FONT_CSS}</style>`); // the font travels INSIDE the SVG
      expect(svg).toContain(`width="${width}" height="${height}"`);
      const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
      const text = Array.from(doc.getElementsByTagName('text')).map((t) => (t.textContent ?? '').trim());
      expect(text.length).toBeGreaterThan(8);
      expect(text.every((t) => t.length > 0)).toBe(true);
      expect(text.join(' ')).toContain('Ada Lovelace');
      expect(text).toContain('Self-reported');
    }
    for (const img of res.images) {
      expect(img.alt).toMatch(/Ada Lovelace/);
      expect(img.alt).toMatch(/Self-reported/);
      expect(img.alt).not.toMatch(/certif/i);
      expect(img.blob.type).toBe('image/png');
    }
  });

  it('a verified export has the serial and a QR code from the verification URL', async () => {
    const { env, svgs } = stubEnv();
    const res = await renderBadgePngs({ style: 'classic', data: verified, verifyUrl: 'https://hue.example.app/verify/HUE-7K3Q-M9XD' }, env, FONT_CSS);
    for (const { svg } of svgs) {
      expect(svg).toContain('HUE-7K3Q-M9XD');
      expect(svg).toContain('data-qr');
      expect(svg).not.toContain('>Self-reported<');
    }
    expect(res.images[0]?.alt).toContain('Certificate number HUE-7K3Q-M9XD');
  });

  it('says so when the fonts could not be loaded (system fallback stack) and still exports', async () => {
    const { env, svgs } = stubEnv();
    const res = await renderBadgePngs({ style: 'neon', data: unverified }, env, '');
    expect(res.fontsEmbedded).toBe(false);
    expect(svgs[0]?.svg).not.toContain('<style>');
    expect(svgs[0]?.svg).toContain("'Inter Variable', Inter, system-ui"); // the documented fallback stack is still in place
    expect(res.images).toHaveLength(2);
  });

  it('file names follow the style and size', () => {
    expect(exportFileName('minimal', 1200, 630)).toBe('color-knower-minimal-1200x630.png');
  });
});

describe('embedded fonts', () => {
  beforeEach(() => resetFontCache());

  it('builds a base64 @font-face rule for a variable weight range', () => {
    const rule = fontFaceRule('Fraunces Variable', bytesToBase64(new Uint8Array([1, 2, 3, 250])));
    expect(rule).toContain("font-family:'Fraunces Variable'");
    expect(rule).toContain('font-weight:100 900');
    expect(rule).toContain('data:font/woff2;base64,AQID+g==');
  });

  it('loads both fonts from this app only (relative asset URLs) and caches the result', async () => {
    const fetchImpl = vi.fn(async (_u: string) => new Response(new Uint8Array([9, 9, 9, 9]), { status: 200 }));
    const css = await loadEmbeddedFontCss(fetchImpl);
    expect(css).toContain("'Fraunces Variable'");
    expect(css).toContain("'Inter Variable'");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    for (const [url] of fetchImpl.mock.calls) expect(url).not.toMatch(/^https?:\/\//);
    await loadEmbeddedFontCss(fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(2); // cached
  });

  it('resolves to an empty string when a font cannot be fetched, and tries again next time', async () => {
    const failing = vi.fn(async () => new Response('nope', { status: 404 }));
    expect(await loadEmbeddedFontCss(failing)).toBe('');
    await Promise.resolve();
    const ok = vi.fn(async () => new Response(new Uint8Array([1]), { status: 200 }));
    expect(await loadEmbeddedFontCss(ok)).toContain('base64,');
  });
});

describe('share versus download', () => {
  const files = [new File(['a'], 'a.png', { type: 'image/png' })];
  const meta = { title: 'Certified Color Knower', text: 'text' };

  it('shares the files when the browser can share files', async () => {
    const nav: ShareNav = { canShare: vi.fn(() => true), share: vi.fn(async () => undefined) };
    expect(await shareOrDownload(files, meta, nav)).toBe('shared');
    expect(nav.share).toHaveBeenCalledWith({ files, title: meta.title, text: meta.text });
    expect(nav.canShare).toHaveBeenCalledWith({ files });
  });

  it('falls back to download links when the browser cannot share files (canShare false)', async () => {
    const nav: ShareNav = { canShare: vi.fn(() => false), share: vi.fn(async () => undefined) };
    expect(await shareOrDownload(files, meta, nav)).toBe('download');
    expect(nav.share).not.toHaveBeenCalled();
  });

  it('falls back when there is no canShare or no share at all (desktop browsers)', async () => {
    expect(await shareOrDownload(files, meta, {})).toBe('download');
    expect(await shareOrDownload(files, meta, { share: vi.fn(async () => undefined) })).toBe('download');
    expect(canShareFiles(files, {})).toBe(false);
  });

  it('the player cancelling the share sheet is not an error and does not force a download', async () => {
    const nav: ShareNav = { canShare: () => true, share: vi.fn(async () => Promise.reject(new DOMException('cancelled', 'AbortError'))) };
    expect(await shareOrDownload(files, meta, nav)).toBe('cancelled');
  });

  it('any other share failure (for example the gesture expired) leaves the download links', async () => {
    const nav: ShareNav = { canShare: () => true, share: vi.fn(async () => Promise.reject(new DOMException('no gesture', 'NotAllowedError'))) };
    expect(await shareOrDownload(files, meta, nav)).toBe('download');
  });

  it('turns exported images into PNG File objects', () => {
    const out = toFiles([{ name: 'x.png', width: 1, height: 1, blob: new Blob(['b']), alt: 'a' }]);
    expect(out[0]).toBeInstanceOf(File);
    expect(out[0]?.name).toBe('x.png');
    expect(out[0]?.type).toBe('image/png');
  });
});
