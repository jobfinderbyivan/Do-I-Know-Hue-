/**
 * The Export button's logic (docs/DECISIONS.md sections 2, 6 and 10), free of React so it can be tested:
 *
 *   1. if joined: POST /api/badge to get the serial (the server decides whether Level 3 is real);
 *   2. render the PNGs at 1080 by 1080 and 1200 by 630 (verified badge when a serial came back, otherwise the badge says
 *      "Self-reported" and the player is told why);
 *   3. hand the files to the Web Share API when the browser can share files, otherwise leave download links.
 *
 * The honest fallback matters: when the server cannot be reached or does not confirm Level 3, the export still works,
 * but the image says Self-reported and the note says what to do about it. A serial is never invented locally.
 */
import { buildBadgeData, type BadgeStyleId, type Deck, type Progress } from '@shared/index';
import { describeApiError, type SocialApi } from '../social/api';
import { ApiError } from '../social/types';
import { renderBadgePngs, shareOrDownload, toFiles, type DeliverOutcome, type ExportedImage, type RasterEnv, type ShareNav } from './exportPng';

export interface ExportFlowArgs {
  style: BadgeStyleId;
  progress: Progress;
  deck: Deck;
  displayName: string;
  /** The device secret when joined, else null (then no certificate is requested). */
  secret: string | null;
  /** Origin for the verification link, for example 'https://hue.example.app'. */
  origin: string;
  swatches: readonly string[];
  api: Pick<SocialApi, 'issueBadge'>;
  raster?: RasterEnv;
  fontCss?: string;
  nav?: ShareNav;
  /** Awaited just before the certificate is requested: the app pushes its latest progress so the server has seen Level 3. Errors are ignored (the request then decides). */
  beforeIssue?: () => Promise<unknown>;
  /** Called as soon as the PNGs exist, before the share sheet opens, so the UI can show download links at once. */
  onImages?: (images: ExportedImage[]) => void;
}

export interface ExportFlowResult {
  images: ExportedImage[];
  certified: boolean;
  serial: string | null;
  /** The full check-page address that the badge's QR code carries, or null for a self-reported badge. */
  verifyUrl: string | null;
  /** One sentence for the player about what the badge says and why. */
  note: string;
  noteTone: 'good' | 'warn';
  fontsEmbedded: boolean;
  outcome: DeliverOutcome;
}

/**
 * The public check page for a certificate (DECISIONS.md section 9: GET /verify/:serial). No double slash, serial encoded.
 * `verifyPath` is what the server answered (`/verify/HUE-XXXX-XXXX`); it is joined to the origin the player sees in the
 * address bar, because the server may sit behind a proxy and not know its own public name.
 */
export function verifyUrlFor(origin: string, serial: string, verifyPath?: string | null): string {
  const path = verifyPath && verifyPath.startsWith('/verify/') ? verifyPath : `/verify/${encodeURIComponent(serial)}`;
  return `${origin.replace(/\/+$/, '')}${path}`;
}

/** 400 answers about the NAME on the badge: the player can fix them, so they are shown, not hidden behind "Self-reported". */
const NAME_PROBLEM_CODES = new Set(['bad-display-name', 'display-name-taken']);

/** Plain-English explanation for each way the certificate request can fail. */
export function certificateFallbackNote(e: unknown): string {
  if (e instanceof ApiError) {
    switch (e.kind) {
      case 'forbidden':
        return 'The leaderboard has not confirmed Level 3 for you yet, so this badge says Self-reported. Play a little more, let it sync, and export again.';
      case 'unauthorized':
        return 'The leaderboard no longer recognises this device, so this badge says Self-reported. Join again to get a certificate.';
      case 'offline':
      case 'timeout':
      case 'server':
      case 'rate-limited':
        return 'The leaderboard could not be reached, so this badge says Self-reported. Export again when you are online to get a certificate.';
      default:
        return `The leaderboard did not issue a certificate (${describeApiError(e)}), so this badge says Self-reported.`;
    }
  }
  return 'A certificate could not be requested, so this badge says Self-reported.';
}

export async function runBadgeExport(a: ExportFlowArgs): Promise<ExportFlowResult> {
  let serial: string | null = null;
  let verifyPath: string | null = null;
  let note: string;
  let noteTone: 'good' | 'warn' = 'warn';
  if (a.secret === null) {
    note = 'You have not joined the leaderboard, so this badge says Self-reported. Join the leaderboard to get a certificate with a verification code.';
  } else {
    try {
      if (a.beforeIssue) await a.beforeIssue().catch(() => undefined);
      const cert = await a.api.issueBadge(a.secret, { style: a.style, displayName: a.displayName.trim() || undefined });
      serial = cert.serial;
      verifyPath = cert.verifyPath;
      note = `Certificate ${cert.serial} issued. Anyone can check it with the code on the badge.`;
      noteTone = 'good';
    } catch (e) {
      // A name the server refuses is the player's to fix (the certificate prints it publicly): stop and say so.
      if (e instanceof ApiError && e.kind === 'invalid' && e.code !== null && NAME_PROBLEM_CODES.has(e.code)) throw e;
      note = certificateFallbackNote(e);
    }
  }

  const data = buildBadgeData(a.progress, a.deck, { displayName: a.displayName, verified: serial !== null, serial });
  const verifyUrl = serial ? verifyUrlFor(a.origin, serial, verifyPath) : null;
  const rendered = await renderBadgePngs({ style: a.style, data, swatches: a.swatches, verifyUrl }, a.raster, a.fontCss);
  a.onImages?.(rendered.images);

  const outcome = await shareOrDownload(toFiles(rendered.images), { title: data.title, text: `${data.title}: ${data.headline}` }, a.nav);
  return { images: rendered.images, certified: serial !== null, serial, verifyUrl, note, noteTone, fontsEmbedded: rendered.fontsEmbedded, outcome };
}
