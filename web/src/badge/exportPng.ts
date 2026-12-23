/**
 * PNG export of a badge (docs/DECISIONS.md sections 6 and 10): render the SVG to a canvas at 1080 by 1080 and
 * 1200 by 630, then share the files with the Web Share API when the browser can share files, otherwise offer download
 * links. Everything that touches the browser sits behind `RasterEnv` / `ShareNav`, so the logic is unit-tested with
 * stubs and the real thing is checked in a real browser (see the report).
 */
import type { BadgeData, BadgeStyleId } from '@shared/index';
import { loadEmbeddedFontCss } from './fonts';
import { renderBadgeSvg, SQUARE, WIDE } from './render';
import { badgeAltText } from './toolkit';

/** What the rasteriser needs from the browser. */
export interface RasterCanvas {
  draw(image: unknown, width: number, height: number): void;
  clear(): void;
  toBlob(type: string): Promise<Blob>;
}
export interface RasterEnv {
  /** Loads an SVG string as an image the canvas can draw. */
  loadSvg(svg: string, width: number, height: number): Promise<{ image: unknown; dispose: () => void }>;
  createCanvas(width: number, height: number): RasterCanvas;
  /** Used for the second draw pass (see svgToPngBlob). */
  wait(ms: number): Promise<void>;
}

export function browserRasterEnv(): RasterEnv {
  return {
    async loadSvg(svg, width, height) {
      // A data URL, not a blob URL: it is self-contained, and old Safari versions mishandle blob URLs for SVG.
      const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      const img = new Image(width, height);
      img.decoding = 'sync';
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('The badge image could not be decoded.'));
        img.src = url;
      });
      return { image: img, dispose: () => undefined };
    },
    createCanvas(width, height) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('This browser cannot draw the badge (no 2D canvas).');
      return {
        draw: (image, w, h) => ctx.drawImage(image as CanvasImageSource, 0, 0, w, h),
        clear: () => ctx.clearRect(0, 0, width, height),
        toBlob: (type) =>
          new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The badge image could not be saved.'))), type)),
      };
    },
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

/**
 * Draws the SVG on a canvas and returns a PNG. It draws TWICE with a short pause: some engines apply an embedded
 * @font-face only after the first paint of an SVG image, and the second pass then replaces the fallback-font text.
 * (Chromium does not need this; the extra pass costs about 60 ms and is harmless.)
 */
export async function svgToPngBlob(svg: string, width: number, height: number, env: RasterEnv = browserRasterEnv()): Promise<Blob> {
  const { image, dispose } = await env.loadSvg(svg, width, height);
  try {
    const canvas = env.createCanvas(width, height);
    canvas.draw(image, width, height);
    await env.wait(60);
    canvas.clear();
    canvas.draw(image, width, height);
    return await canvas.toBlob('image/png');
  } finally {
    dispose();
  }
}

export interface ExportedImage {
  name: string;
  width: number;
  height: number;
  blob: Blob;
  alt: string;
}
export interface ExportResult {
  images: ExportedImage[];
  /** False when the font bytes could not be loaded and the system fallback stack was used. */
  fontsEmbedded: boolean;
}

export interface ExportInput {
  style: BadgeStyleId;
  data: BadgeData;
  swatches?: readonly string[];
  verifyUrl?: string | null;
}

export function exportFileName(style: BadgeStyleId, width: number, height: number): string {
  return `color-knower-${style}-${width}x${height}.png`;
}

/** Renders both export sizes. `fontCss` can be injected (tests); by default the embedded fonts are loaded. */
export async function renderBadgePngs(input: ExportInput, env?: RasterEnv, fontCss?: string): Promise<ExportResult> {
  const css = fontCss ?? (await loadEmbeddedFontCss());
  const alt = badgeAltText(input.data, input.verifyUrl);
  const images: ExportedImage[] = [];
  for (const size of [SQUARE, WIDE]) {
    const svg = renderBadgeSvg(input.style, input.data, { ...size, swatches: input.swatches, verifyUrl: input.verifyUrl, fontCss: css });
    const blob = await svgToPngBlob(svg, size.width, size.height, env);
    images.push({ name: exportFileName(input.style, size.width, size.height), width: size.width, height: size.height, blob, alt });
  }
  return { images, fontsEmbedded: css !== '' };
}

// ---------------------------------------------------------------------------------------------------------
// Delivery: Web Share with files, else downloads
// ---------------------------------------------------------------------------------------------------------

export interface ShareNav {
  canShare?: (data: { files?: File[] }) => boolean;
  share?: (data: { files?: File[]; title?: string; text?: string }) => Promise<void>;
}

export type DeliverOutcome = 'shared' | 'cancelled' | 'download';

/** True when this browser can share these files (the Web Share API level 2). */
export function canShareFiles(files: File[], nav: ShareNav = navigator as unknown as ShareNav): boolean {
  return typeof nav.share === 'function' && typeof nav.canShare === 'function' && nav.canShare({ files });
}

/**
 * Shares the files when the browser can; otherwise (or when sharing fails for a reason other than the player
 * cancelling) answers 'download' so the caller shows download links. Cancelling the share sheet is not an error.
 */
export async function shareOrDownload(files: File[], meta: { title: string; text: string }, nav: ShareNav = navigator as unknown as ShareNav): Promise<DeliverOutcome> {
  if (!canShareFiles(files, nav) || !nav.share) return 'download';
  try {
    await nav.share({ files, title: meta.title, text: meta.text });
    return 'shared';
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled';
    // NotAllowedError happens when the browser no longer counts the click as a gesture (the certificate request took
    // too long); the player can press "Share" again, which is a fresh gesture.
    return 'download';
  }
}

export function toFiles(images: ExportedImage[]): File[] {
  return images.map((i) => new File([i.blob], i.name, { type: 'image/png' }));
}
