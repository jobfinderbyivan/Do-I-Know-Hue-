// @vitest-environment jsdom
// The badge studio through the real UI: locked preview, carousel by keyboard, remembered name, export, share.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { credentials, newPendingRecord } from '../social/credentials';
import { level3Progress, progressWith, tinyDeck, TODAY } from '../social/testkit';
import { ApiError } from '../social/types';
import { BadgeStudioImpl, type StudioDeps } from './BadgeStudio';
import { BADGE_PREFS_KEY } from './prefs';
import type { RasterEnv } from './exportPng';

const deck = tinyDeck(30);

const raster: RasterEnv = {
  async loadSvg() {
    return { image: {}, dispose: () => undefined };
  },
  createCanvas: () => ({ draw: () => undefined, clear: () => undefined, toBlob: async (t) => new Blob(['png'], { type: t }) }),
  wait: async () => undefined,
};

function deps(over: Partial<StudioDeps> = {}): StudioDeps {
  return {
    raster,
    fontCss: '',
    nav: {},
    origin: 'https://hue.example.app',
    api: { issueBadge: vi.fn(async () => ({ serial: 'HUE-AAAA-BBBB', issuedAt: null, displayName: null, verifyPath: '/verify/HUE-AAAA-BBBB' })) },
    ...over,
  };
}

function open(progress = level3Progress(deck), d: StudioDeps = deps()): void {
  render(<BadgeStudioImpl open onClose={() => undefined} progress={progress} deck={deck} today={TODAY} deps={d} />);
}

describe('badge studio', () => {
  beforeEach(() => {
    credentials.clear();
    localStorage.clear();
    URL.createObjectURL = vi.fn(() => 'blob:fake');
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => {
    cleanup();
    credentials.clear();
  });

  it('BEFORE Level 3: a locked preview with the real numbers, the label, how far you are, and Export disabled', () => {
    const partial = progressWith(deck, { 0: { streak: 5, best: 5 }, 1: { streak: 5, best: 5 }, 2: { streak: 3, best: 3 } });
    open(partial);
    expect(screen.getAllByText('Preview, not earned yet').length).toBeGreaterThan(0);
    expect(document.querySelector('.hue-lock-card')?.textContent).toMatch(/2.*of.*30.*colors recalled five times in a row/);
    expect(screen.getByRole('progressbar', { name: /progress to level 3/i }).getAttribute('aria-valuenow')).toBe('7');
    const button = screen.getByRole('button', { name: /export \(unlocks at level 3\)/i }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(screen.queryByText(/download png/i)).toBeNull();
    // The previews on the slides say so on the image too.
    expect(document.querySelectorAll('[data-preview]').length).toBe(6);
  });

  it('AT Level 3: the six styles are in a carousel, Export is enabled, and arrow keys move the centred choice', () => {
    open();
    expect((screen.getByRole('button', { name: /^export badge$/i }) as HTMLButtonElement).disabled).toBe(false);
    const carousel = screen.getByRole('group', { name: /badge styles\. swipe/i });
    expect(carousel.getAttribute('aria-roledescription')).toBe('carousel');
    expect(within(carousel).getAllByRole('group').filter((g) => g.getAttribute('aria-roledescription') === 'slide')).toHaveLength(6);
    const caption = (): string => document.querySelector('.hue-style-caption')?.textContent ?? '';
    expect(caption()).toContain('Classic');
    expect(caption()).toContain('for the traditionalist');
    fireEvent.keyDown(carousel, { key: 'ArrowRight' });
    expect(caption()).toContain('Neon');
    fireEvent.keyDown(carousel, { key: 'ArrowRight' });
    expect(caption()).toContain('Regal');
    fireEvent.keyDown(carousel, { key: 'ArrowLeft' });
    expect(caption()).toContain('Neon');
    fireEvent.keyDown(carousel, { key: 'End' });
    expect(caption()).toContain('Retro');
    fireEvent.keyDown(carousel, { key: 'Home' });
    expect(caption()).toContain('Classic');
  });

  it('remembers the display name on this device and uses it on the badge', () => {
    open();
    fireEvent.change(screen.getByLabelText(/name on the badge/i), { target: { value: 'Grace Hopper' } });
    expect(JSON.parse(localStorage.getItem(BADGE_PREFS_KEY) ?? '{}').displayName).toBe('Grace Hopper');
    expect(document.querySelector('.hue-slide')?.innerHTML).toContain('Grace Hopper');
    cleanup();
    open();
    expect((screen.getByLabelText(/name on the badge/i) as HTMLInputElement).value).toBe('Grace Hopper');
  });

  it('Export when NOT joined: no certificate request, download links with alt text, and a Self-reported note', async () => {
    const d = deps();
    open(level3Progress(deck), d);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^export badge$/i }));
    });
    await waitFor(() => expect(screen.getAllByRole('link', { name: /download png/i })).toHaveLength(2));
    expect(d.api?.issueBadge).not.toHaveBeenCalled();
    const links = screen.getAllByRole('link', { name: /download png/i });
    expect(links.map((l) => l.getAttribute('download'))).toEqual(['color-knower-classic-1080x1080.png', 'color-knower-classic-1200x630.png']);
    const imgs = screen.getAllByRole('img').filter((i) => i.tagName === 'IMG');
    expect(imgs).toHaveLength(2);
    for (const img of imgs) expect(img.getAttribute('alt')).toMatch(/Self-reported/);
    expect(screen.getByRole('status').textContent).toMatch(/Self-reported/);
    expect(screen.queryByRole('button', { name: /^share$/i })).toBeNull(); // no Web Share on this browser
  });

  it('Export when joined: requests the certificate for the CHOSEN style, then shows the issued serial on the preview', async () => {
    credentials.save({ ...newPendingRecord({ username: 'hue_hunter', deckId: deck.manifest.deckId }), pending: false });
    const d = deps();
    open(level3Progress(deck), d);
    fireEvent.keyDown(screen.getByRole('group', { name: /badge styles\. swipe/i }), { key: 'ArrowRight' }); // Neon
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^export badge$/i }));
    });
    await waitFor(() => expect(screen.getAllByRole('link', { name: /download png/i })).toHaveLength(2));
    expect(d.api?.issueBadge).toHaveBeenCalledWith(credentials.joined()?.secret, { style: 'neon', displayName: 'hue_hunter' });
    expect(screen.getByRole('status').textContent).toContain('HUE-AAAA-BBBB');
    await waitFor(() => expect(document.querySelector('.hue-slide')?.innerHTML).toContain('HUE-AAAA-BBBB'));
  });

  it('joined but the server says not eligible: the export still works, labelled Self-reported, with the reason', async () => {
    credentials.save({ ...newPendingRecord({ username: 'hue_hunter', deckId: deck.manifest.deckId }), pending: false });
    const d = deps({ api: { issueBadge: vi.fn(async () => Promise.reject(new ApiError('forbidden', 'x', { status: 403 }))) } });
    open(level3Progress(deck), d);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^export badge$/i }));
    });
    await waitFor(() => expect(screen.getAllByRole('link', { name: /download png/i })).toHaveLength(2));
    expect(screen.getByRole('status').textContent).toMatch(/has not confirmed Level 3/i);
  });

  it('when the browser can share files it shares, and a Share button stays for a fresh gesture', async () => {
    const share = vi.fn(async () => undefined);
    const nav = { canShare: () => true, share };
    open(level3Progress(deck), deps({ nav }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^export badge$/i }));
    });
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    const first = share.mock.calls[0] as unknown as [{ files: File[] }];
    expect(first[0].files.map((f) => f.name)).toEqual(['color-knower-classic-1080x1080.png', 'color-knower-classic-1200x630.png']);
    const again = await screen.findByRole('button', { name: /^share$/i });
    await act(async () => {
      fireEvent.click(again);
    });
    expect(share).toHaveBeenCalledTimes(2);
  });

  it('is a labelled modal dialog and Escape closes it', () => {
    const onClose = vi.fn();
    render(<BadgeStudioImpl open onClose={onClose} progress={level3Progress(deck)} deck={deck} today={TODAY} deps={deps()} />);
    const dialog = screen.getByRole('dialog', { name: 'Your badge' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
