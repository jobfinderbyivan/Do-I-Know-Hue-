// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../social/types';
import { level3Progress, progressWith, tinyDeck } from '../social/testkit';
import { certificateFallbackNote, runBadgeExport, verifyUrlFor, type ExportFlowArgs } from './exportFlow';
import type { RasterEnv, ShareNav } from './exportPng';

const deck = tinyDeck(30);
const progress = level3Progress(deck);

function env(svgs: string[]): RasterEnv {
  return {
    async loadSvg(svg) {
      svgs.push(svg);
      return { image: {}, dispose: () => undefined };
    },
    createCanvas: () => ({ draw: () => undefined, clear: () => undefined, toBlob: async (t) => new Blob(['x'], { type: t }) }),
    wait: async () => undefined,
  };
}

function args(over: Partial<ExportFlowArgs> & { svgs: string[] }): ExportFlowArgs {
  const { svgs, ...rest } = over;
  return {
    style: 'regal',
    progress,
    deck,
    displayName: 'Ada',
    secret: 'S3CRET',
    origin: 'https://hue.example.app/',
    swatches: [],
    api: { issueBadge: vi.fn(async () => ({ serial: 'HUE-AAAA-BBBB', issuedAt: null, displayName: null, verifyPath: '/verify/HUE-AAAA-BBBB' })) },
    raster: env(svgs),
    fontCss: '',
    nav: {},
    ...rest,
  };
}

describe('export flow', () => {
  it('joined: asks the server for the certificate FIRST, then renders a verified badge with the serial and a QR', async () => {
    const svgs: string[] = [];
    const a = args({ svgs });
    const res = await runBadgeExport(a);
    expect(a.api.issueBadge).toHaveBeenCalledWith('S3CRET', { style: 'regal', displayName: 'Ada' });
    expect(res.certified).toBe(true);
    expect(res.serial).toBe('HUE-AAAA-BBBB');
    expect(res.noteTone).toBe('good');
    expect(svgs).toHaveLength(2);
    for (const svg of svgs) {
      expect(svg).toContain('HUE-AAAA-BBBB');
      expect(svg).toContain('data-qr');
      expect(svg).toMatch(/Certified/i);
    }
  });

  it('pushes the latest progress first (so the server has seen Level 3), and a failed push does not stop the request', async () => {
    const order: string[] = [];
    const a = args({ svgs: [] });
    a.beforeIssue = vi.fn(async () => {
      order.push('sync');
      throw new Error('offline');
    });
    (a.api.issueBadge as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      order.push('issue');
      return { serial: 'HUE-AAAA-BBBB', verifyPath: '/verify/HUE-AAAA-BBBB' };
    });
    const res = await runBadgeExport(a);
    expect(order).toEqual(['sync', 'issue']);
    expect(res.certified).toBe(true);
  });

  it('not joined: no certificate request at all, and the badge says Self-reported', async () => {
    const svgs: string[] = [];
    const a = args({ svgs, secret: null });
    const res = await runBadgeExport(a);
    expect(a.api.issueBadge).not.toHaveBeenCalled();
    expect(res.certified).toBe(false);
    expect(res.note).toMatch(/not joined the leaderboard/i);
    for (const svg of svgs) {
      expect(svg).toContain('>Self-reported<');
      expect(svg).not.toMatch(/certified/i);
    }
  });

  it('the server says Level 3 is not confirmed (403): falls back to Self-reported with a clear note', async () => {
    const svgs: string[] = [];
    const res = await runBadgeExport(args({ svgs, api: { issueBadge: vi.fn(async () => Promise.reject(new ApiError('forbidden', 'no', { status: 403 }))) } }));
    expect(res.certified).toBe(false);
    expect(res.noteTone).toBe('warn');
    expect(res.note).toMatch(/has not confirmed Level 3/i);
    expect(svgs.every((s) => s.includes('>Self-reported<') && !/certified/i.test(s))).toBe(true);
    expect(res.images).toHaveLength(2);
  });

  it('the server is unreachable: falls back to Self-reported and says to export again when online', async () => {
    const svgs: string[] = [];
    const res = await runBadgeExport(args({ svgs, api: { issueBadge: vi.fn(async () => Promise.reject(new ApiError('offline', 'x'))) } }));
    expect(res.certified).toBe(false);
    expect(res.note).toMatch(/could not be reached/i);
    expect(svgs.every((s) => s.includes('>Self-reported<'))).toBe(true);
  });

  it('a name the server refuses for the certificate (400 bad-display-name or display-name-taken) STOPS the export with the server\'s sentence instead of degrading to Self-reported', async () => {
    for (const code of ['bad-display-name', 'display-name-taken']) {
      const svgs: string[] = [];
      const err = new ApiError('invalid', 'Use only letters, digits, underscore and hyphen.', { status: 400, code });
      await expect(runBadgeExport(args({ svgs, api: { issueBadge: vi.fn(async () => Promise.reject(err)) } })), code).rejects.toBe(err);
      expect(svgs, 'nothing was rendered').toEqual([]);
    }
    // any other 400 still degrades (the player cannot fix it)
    const svgs: string[] = [];
    const res = await runBadgeExport(args({ svgs, api: { issueBadge: vi.fn(async () => Promise.reject(new ApiError('invalid', 'x', { status: 400, code: 'bad-request' }))) } }));
    expect(res.certified).toBe(false);
  });

  it('uses the verify path the server answered (joined to the address bar origin) for the QR and reports it', async () => {
    const svgs: string[] = [];
    const a = args({ svgs, api: { issueBadge: vi.fn(async () => ({ serial: 'HUE-AAAA-BBBB', issuedAt: null, displayName: 'Ada', verifyPath: '/verify/HUE-AAAA-BBBB' })) } });
    const res = await runBadgeExport(a);
    expect(res.verifyUrl).toBe('https://hue.example.app/verify/HUE-AAAA-BBBB');
    expect(svgs.every((s) => s.includes('hue.example.app/verify'))).toBe(true);
    expect(verifyUrlFor('https://x.test', 'S', '/not-the-verify-route')).toBe('https://x.test/verify/S');
  });

  it('a rejected secret (401) is explained too', () => {
    expect(certificateFallbackNote(new ApiError('unauthorized', 'x'))).toMatch(/no longer recognises this device/i);
    expect(certificateFallbackNote(new ApiError('bad-response', 'Odd answer'))).toMatch(/did not issue a certificate/i);
    expect(certificateFallbackNote(new Error('boom'))).toMatch(/could not be requested/i);
  });

  it('builds the verification link from the origin without a double slash, and encodes the serial', () => {
    expect(verifyUrlFor('https://hue.example.app/', 'HUE-AAAA-BBBB')).toBe('https://hue.example.app/verify/HUE-AAAA-BBBB');
    expect(verifyUrlFor('https://hue.example.app', 'A B/C')).toBe('https://hue.example.app/verify/A%20B%2FC');
  });

  it('the QR on the exported badge really encodes the verification URL (a different origin gives different modules)', async () => {
    const qrPath = (svg: string): string => /data-qr="1">.*?<path d="([^"]+)"/.exec(svg)?.[1] ?? '';
    const a: string[] = [];
    const b: string[] = [];
    const c: string[] = [];
    await runBadgeExport(args({ svgs: a, origin: 'https://one.example.app' }));
    await runBadgeExport(args({ svgs: b, origin: 'https://two.example.app' }));
    await runBadgeExport(args({ svgs: c, origin: 'https://one.example.app' }));
    expect(qrPath(a[0] ?? '').length).toBeGreaterThan(200);
    expect(qrPath(a[0] ?? '')).toBe(qrPath(c[0] ?? ''));
    expect(qrPath(a[0] ?? '')).not.toBe(qrPath(b[0] ?? ''));
  });

  it('shares when it can, and reports images before the share sheet opens', async () => {
    const order: string[] = [];
    const nav: ShareNav = {
      canShare: () => true,
      share: vi.fn(async () => {
        order.push('share');
      }),
    };
    const svgs: string[] = [];
    const res = await runBadgeExport(args({ svgs, nav, onImages: () => order.push('images') }));
    expect(order).toEqual(['images', 'share']);
    expect(res.outcome).toBe('shared');
  });

  it('leaves download links when the browser cannot share', async () => {
    const svgs: string[] = [];
    const res = await runBadgeExport(args({ svgs, nav: {} }));
    expect(res.outcome).toBe('download');
  });

  it('a progress below Level 3 still renders as a preview if called directly (the UI blocks this, the renderer is honest anyway)', async () => {
    const svgs: string[] = [];
    const res = await runBadgeExport(args({ svgs, progress: progressWith(deck, { 0: { streak: 5, best: 5 } }), secret: null }));
    expect(svgs[0]).toContain('data-preview');
    expect(res.certified).toBe(false);
  });
});
