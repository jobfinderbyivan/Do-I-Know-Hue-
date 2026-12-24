/**
 * Badge studio (docs/DECISIONS.md sections 2, 6 and 10).
 *
 *  - Before Level 3: a locked preview with the player's real numbers, the label "Preview, not earned yet" (also drawn
 *    ON the badge), how far they are, and Export disabled.
 *  - At Level 3: a swipeable carousel of the six styles (the centred style is the choice), an optional display name
 *    (remembered on this device), and ONE Export button. Export asks the server for a certificate when the player has
 *    joined, then renders both PNG sizes and shares or offers downloads.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { BADGE_STYLES, buildBadgeData, formatCount, type BadgeStyleId } from '@shared/index';
import { formatDate } from './toolkit';
import { api as defaultApi, type SocialApi } from '../social/api';
import { Sheet } from '../social/Sheet';
import type { SocialSheetProps } from '../social/sheetProps';
import { syncController } from '../social/syncController';
import { useSocialRecord } from '../social/useLeaderboardSync';
import { BadgeCarousel } from './BadgeCarousel';
import { runBadgeExport, verifyUrlFor, type ExportFlowResult } from './exportFlow';
import { canShareFiles, toFiles, type ExportedImage, type RasterEnv, type ShareNav } from './exportPng';
import { loadDisplayName, MAX_DISPLAY_NAME, saveDisplayName } from './prefs';
import { deckSwatches, renderBadgeSvg, SQUARE } from './render';
import './badge.css';

/** Injection points for tests; the app uses the defaults. */
export interface StudioDeps {
  api?: Pick<SocialApi, 'issueBadge'>;
  raster?: RasterEnv;
  fontCss?: string;
  nav?: ShareNav;
  origin?: string;
}

interface Issued {
  serial: string;
  verifyUrl: string;
  key: string;
}

export function BadgeStudioImpl({ open, onClose, progress, deck, deps }: SocialSheetProps & { deps?: StudioDeps }): ReactElement | null {
  const record = useSocialRecord();
  const joined = record !== null && !record.pending;
  const [name, setName] = useState(() => loadDisplayName());
  const [index, setIndex] = useState(0);
  const [phase, setPhase] = useState<'idle' | 'issuing' | 'rendering'>('idle');
  const [result, setResult] = useState<ExportFlowResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [urls, setUrls] = useState<Array<{ image: ExportedImage; url: string }>>([]);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [canShare, setCanShare] = useState(false);
  const files = useRef<File[]>([]);
  const origin = deps?.origin ?? (typeof location !== 'undefined' ? location.origin : '');

  const shownName = name.trim() || (joined && record ? record.username : '');
  const swatches = useMemo(() => deckSwatches(deck), [deck]);

  // The unverified data always drives eligibility and the numbers; a certificate from this session only upgrades the
  // preview while the numbers it was issued for are unchanged.
  const base = useMemo(() => buildBadgeData(progress, deck, { displayName: shownName, verified: false }), [progress, deck, shownName]);
  const issuedKey = `${base.coloursMemorized}|${base.memorySpanDays}|${deck.manifest.deckId}`;
  const live = issued && issued.key === issuedKey ? issued : null;
  const data = useMemo(
    () => (live ? buildBadgeData(progress, deck, { displayName: shownName, verified: true, serial: live.serial }) : base),
    [live, progress, deck, shownName, base],
  );
  const verifyUrl = live ? live.verifyUrl : null;
  const slides = useMemo(
    () => BADGE_STYLES.map((s) => ({ id: s.id, svg: renderBadgeSvg(s.id, data, { ...SQUARE, swatches, verifyUrl }) })),
    [data, swatches, verifyUrl],
  );

  // Release object URLs when new ones replace them and when the studio closes.
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u.url)), [urls]);
  useEffect(() => {
    if (!open) {
      setResult(null);
      setUrls([]);
      setError(null);
    }
  }, [open]);

  const onImages = useCallback((images: ExportedImage[]) => {
    files.current = toFiles(images);
    setUrls(images.map((image) => ({ image, url: URL.createObjectURL(image.blob) })));
    setCanShare(canShareFiles(files.current, deps?.nav));
    setPhase('idle');
  }, [deps?.nav]);

  const styleId: BadgeStyleId = BADGE_STYLES[index]?.id ?? 'classic';
  const busy = phase !== 'idle';

  async function doExport(): Promise<void> {
    if (!data.eligible || busy) return;
    setError(null);
    setResult(null);
    setPhase(joined ? 'issuing' : 'rendering');
    try {
      const res = await runBadgeExport({
        style: styleId,
        progress,
        deck,
        displayName: shownName,
        secret: joined && record ? record.secret : null,
        origin,
        swatches,
        api: deps?.api ?? defaultApi,
        raster: deps?.raster,
        fontCss: deps?.fontCss,
        nav: deps?.nav,
        beforeIssue: () => syncController.syncNow(),
        onImages: (images) => {
          setPhase('rendering');
          onImages(images);
        },
      });
      setResult(res);
      if (res.serial) setIssued({ serial: res.serial, verifyUrl: res.verifyUrl ?? verifyUrlFor(origin, res.serial), key: issuedKey });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The badge could not be exported.');
    } finally {
      setPhase('idle');
    }
  }

  async function shareAgain(): Promise<void> {
    const nav = (deps?.nav ?? navigator) as ShareNav;
    try {
      await nav.share?.({ files: files.current, title: data.title, text: data.headline });
    } catch {
      /* cancelled or refused: the download links remain */
    }
  }

  const remaining = Math.max(0, data.deckSize - data.coloursMemorized);
  const pct = data.deckSize > 0 ? Math.round((data.coloursMemorized / data.deckSize) * 100) : 0;
  const buttonLabel = !data.eligible ? 'Export (unlocks at Level 3)' : phase === 'issuing' ? 'Requesting your certificate\u2026' : phase === 'rendering' ? 'Making your images\u2026' : 'Export badge';

  return (
    <Sheet open={open} onClose={onClose} title="Your badge">
      <div className="hue-sheet-body hue-studio">
        {data.eligible ? (
          <span className="hue-state-chip" data-earned="true">
            Level 3 earned {formatDate(data.earnedOn) ?? data.earnedOn}
          </span>
        ) : (
          <>
            <span className="hue-state-chip">Preview, not earned yet</span>
            <div className="hue-lock-card">
              <p>
                <b>{formatCount(data.coloursMemorized)}</b> of <b>{formatCount(data.deckSize)}</b> colors recalled five times in a row ({pct}%).{' '}
                {formatCount(remaining)} to go: the badge unlocks at Level 3, when every color has reached five in a row.
              </p>
              <div className="hue-progress" role="progressbar" aria-label="Progress to Level 3" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
                <i style={{ width: `${pct}%` }} />
              </div>
              <small>The numbers on the badges below are yours, today. They are a preview and cannot be exported yet.</small>
            </div>
          </>
        )}

        <BadgeCarousel slides={slides} index={index} onIndexChange={setIndex} />

        <div className="hue-name-row">
          <label className="hue-field-label" htmlFor="hue-badge-name">
            Name on the badge (optional)
          </label>
          <input
            id="hue-badge-name"
            className="hue-input hue-input-small"
            type="text"
            maxLength={MAX_DISPLAY_NAME}
            autoComplete="off"
            placeholder={joined && record ? record.username : 'A Color Knower'}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              saveDisplayName(e.target.value);
            }}
          />
          <p className="hue-field-help">
            {joined
              ? 'Shown on the badge and remembered on this device. A certified badge prints it publicly, so it follows the username rules: 3 to 20 letters, digits, underscore or hyphen.'
              : 'Shown on the badge and remembered on this device only.'}
          </p>
        </div>

        <div className="hue-export">
          <button type="button" className="hue-btn" data-wide="" disabled={!data.eligible || busy} aria-describedby="hue-export-help" onClick={() => void doExport()}>
            {buttonLabel}
          </button>
          <p className="hue-hint" id="hue-export-help">
            {data.eligible
              ? joined
                ? 'Gets a certificate from the leaderboard, then makes a square (1080 by 1080) and a wide (1200 by 630) image.'
                : 'Makes a square (1080 by 1080) and a wide (1200 by 630) image. Not joined, so the badge says Self-reported.'
              : 'Export stays off until every color has reached five in a row.'}
          </p>
        </div>

        {error ? (
          <div className="hue-banner" data-tone="bad" role="alert" style={{ marginTop: 14 }}>
            {error}
          </div>
        ) : null}

        {result ? (
          <div className="hue-banner hue-export-note" data-tone={result.noteTone === 'good' ? 'good' : 'warn'} role="status">
            {result.note}
            {!result.fontsEmbedded ? ' (The images used your device fonts because the app fonts could not be loaded.)' : ''}
            {result.outcome === 'shared' ? ' Shared.' : ''}
          </div>
        ) : null}

        {urls.length > 0 ? (
          <div className="hue-results">
            {urls.map(({ image, url }) => (
              <div className="hue-result" key={image.name}>
                <img src={url} alt={image.alt} width={image.width} height={image.height} />
                <div>
                  <small>
                    {image.width} by {image.height} pixels
                  </small>
                  <a href={url} download={image.name}>
                    Download PNG
                  </a>
                </div>
              </div>
            ))}
            {canShare ? (
              <button type="button" className="hue-btn" data-variant="ghost" data-wide="" onClick={() => void shareAgain()}>
                Share
              </button>
            ) : null}
          </div>
        ) : null}
        <p className="hue-fineprint">
          Anyone can edit a picture, so the code on a certified badge is what proves it: it opens the leaderboard&apos;s check page. Memory span is the shortest proven recall gap across every color.
        </p>
      </div>
    </Sheet>
  );
}
