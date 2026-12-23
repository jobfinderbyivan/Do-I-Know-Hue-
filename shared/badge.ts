/**
 * Badge data model (docs/DECISIONS.md section 6). The visual design of the six styles is built later in the
 * web app; this module only decides WHAT the badge may honestly say.
 *
 * HONESTY RULES (section 6 and the "Honesty rule" in section 5)
 *  - 'Certified Color Knower' appears only when the player is verified (joined the leaderboard and the server
 *    confirmed the snapshot) AND Level 3 is latched. A local-only badge says 'Color Knower (self-reported)'.
 *  - The claim is "every color recalled correctly five times in a row", never "no cards for a month": at Level 3
 *    between 18% and 48% of the deck is still due within 30 days (CALCULATED). The number shown is the MEMORY
 *    SPAN: the minimum over all cards of the longest proven recall gap, in days.
 *  - The word 'official' appears only when `deckIsOfficial` is true (section 4: only if the register's publisher
 *    is identifiable and allows it).
 *  - A serial number is shown only for verified players.
 */

import { deckSize as sizeOf } from './deck';
import { cardStates, MONTH_PROVEN_DAYS, LEVEL_THRESHOLDS, memorySpanOfStates } from './stages';
import type { Deck, ISODate, Progress } from './types';

export type BadgeStyleId = 'classic' | 'neon' | 'regal' | 'playful' | 'minimal' | 'retro';

export interface BadgeStyle {
  id: BadgeStyleId;
  name: string;
  tagline: string;
}

/** The six personality styles for the swipeable carousel (section 6). */
export const BADGE_STYLES: readonly BadgeStyle[] = [
  { id: 'classic', name: 'Classic', tagline: 'A calm, formal certificate.' },
  { id: 'neon', name: 'Neon', tagline: 'Glowing edges on a dark night.' },
  { id: 'regal', name: 'Regal', tagline: 'Gold foil and a steady hand.' },
  { id: 'playful', name: 'Playful', tagline: 'Bright blobs and big smiles.' },
  { id: 'minimal', name: 'Minimal', tagline: 'Just the facts, beautifully set.' },
  { id: 'retro', name: 'Retro', tagline: 'Arcade colors from another era.' },
];

export const TITLE_CERTIFIED = 'Certified Color Knower';
export const TITLE_SELF_REPORTED = 'Color Knower (self-reported)';
export const TITLE_IN_PROGRESS = 'Color Learner (not yet earned)';
export const TITLE_OFFICIAL = 'Knower of Official Colors';

/** One honest sentence explaining the memory span number, for the badge back or the stats screen. */
export const MEMORY_SPAN_EXPLAINER =
  'Memory span is the shortest proven recall gap across every color: the longest time each color was remembered between two answers, minimised over the whole deck.';

export interface BadgeOptions {
  displayName: string;
  /** True only after the leaderboard server confirmed this player's snapshot. */
  verified: boolean;
  /** Certificate serial; shown only when `verified`. */
  serial?: string | null;
  /** True only if the deck's source qualifies as "official" (section 4). Default false. */
  deckIsOfficial?: boolean;
  /** Overrides the derived deck name. The word 'official' is removed from it unless `deckIsOfficial`. */
  deckName?: string;
}

export interface BadgeData {
  displayName: string;
  verified: boolean;
  /** Not verified: the badge must be labelled self-reported. */
  selfReported: boolean;
  /** Level 3 is latched, so a badge may be exported. */
  eligible: boolean;
  /** Cards with best >= 5 (recalled five times in a row at some point). */
  coloursMemorized: number;
  deckSize: number;
  deckName: string;
  /** Minimum over cards of the longest proven recall gap, in days. */
  memorySpanDays: number;
  /** Memory span of at least 30 days AND eligible. */
  monthProven: boolean;
  /** Date Level 3 latched, or null. */
  earnedOn: ISODate | null;
  title: string;
  /** 'Knower of Official Colors', only for a verified player on an official deck; otherwise null. */
  altTitle: string | null;
  headline: string;
  subline: string;
  /** Certificate serial, only when verified. */
  serial: string | null;
  deckIsOfficial: boolean;
}

/** 1234567 to '1,234,567' (locale-independent, so server and browser agree). */
export function formatCount(n: number): string {
  return String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function cleanName(name: string): string {
  const cleaned = name.normalize('NFKC').replace(/\s+/g, ' ').trim().slice(0, 40);
  return cleaned.length > 0 ? cleaned : 'A Color Knower';
}

function defaultDeckName(deck: Deck): string {
  const n = formatCount(sizeOf(deck));
  return deck.manifest.kind === 'register' ? `Color register deck, ${n} colors` : `Provisional deck, ${n} colors`;
}

/** Builds the honest data for a badge. Pure: `progress` and `deck` are not changed. */
export function buildBadgeData(progress: Progress, deck: Deck, opts: BadgeOptions): BadgeData {
  const states = cardStates(progress, deck);
  const size = sizeOf(deck);
  const memorized = states.filter((c) => c.best >= LEVEL_THRESHOLDS.level3).length;
  const span = memorySpanOfStates(states);
  const level3On = progress.levelsReached.level3 ?? null;
  const eligible = level3On !== null;
  const official = opts.deckIsOfficial === true;
  const monthProven = eligible && (progress.levelsReached.monthProven !== undefined || span >= MONTH_PROVEN_DAYS);
  const verified = opts.verified === true;

  let deckName = opts.deckName?.trim() ? opts.deckName.trim() : defaultDeckName(deck);
  if (!official) deckName = deckName.replace(/\bofficial\b\s*/gi, '').trim() || defaultDeckName(deck);

  const days = `${span} ${span === 1 ? 'day' : 'days'}`;
  const headline = eligible
    ? `All ${formatCount(size)} colors recalled five times in a row`
    : `${formatCount(memorized)} of ${formatCount(size)} colors recalled five times in a row`;
  const serial = verified && opts.serial ? String(opts.serial) : null;
  const subline = [
    `Memory span: ${days}`,
    monthProven ? 'Month-Proven' : null,
    eligible ? `Earned ${level3On}` : 'Not yet earned',
    serial ? `No. ${serial}` : null,
  ]
    .filter((x): x is string => x !== null)
    .join(' \u00b7 ');

  return {
    displayName: cleanName(opts.displayName),
    verified,
    selfReported: !verified,
    eligible,
    coloursMemorized: memorized,
    deckSize: size,
    deckName,
    memorySpanDays: span,
    monthProven,
    earnedOn: level3On,
    title: !eligible ? TITLE_IN_PROGRESS : verified ? TITLE_CERTIFIED : TITLE_SELF_REPORTED,
    altTitle: eligible && verified && official ? TITLE_OFFICIAL : null,
    headline,
    subline,
    serial,
    deckIsOfficial: official,
  };
}
