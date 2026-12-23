/**
 * Today's session: which cards to play now, in what order (docs/DECISIONS.md section 5, "New-card pacing" and
 * "Catch-up"; section 2, "Finish a session").
 *
 * Plan for one local day:
 *  1. REVIEWS = cards due today (`due <= today`), at most 250 per day, ordered shortest scheduled interval first
 *     and then oldest due date (the order the simulations used when catching up after an absence).
 *  2. NEW CARDS = the next unseen cards in deck (introduction) order. How many: `newToday = clamp(B - dueToday,
 *     F, r)` with budget B = 150, maximum r = 30 and floor F = 5 (CALCULATED: about 6.8 minutes a day on average).
 *     The quota is computed ONCE per local day and stored in `progress.newToday` (see beginDay), because the
 *     number of due cards shrinks as the user answers, and a quota recomputed after a reload would change.
 *  3. INTERLEAVE one new card after every REVIEWS_PER_NEW (3) reviews, so new colors arrive spread through the
 *     session instead of in one block at the end. Leftover reviews or new cards follow in order.
 *
 * Everything is derived from the card states, so reloading the app mid-day rebuilds the same plan minus what
 * was already answered. A card answered today (right or wrong) always has `due > today`, so it never comes
 * back today: a wrong answer is due tomorrow (section 3).
 *
 * `rng` only supplies a per-day salt used to break exact ties between equally ordered reviews. The tie-break is a
 * hash of (salt, card id), so it does not change as cards are answered. Seed the rng from `${deckId}:${today}`
 * to get the same order after a reload.
 */

import { daysBetween } from './dates';
import { deckIndex } from './deck';
import { hash32, int, type Rng } from './rng';
import type { Deck, ISODate, Progress, SessionPlan } from './types';

/** Budget of cards per day that new-card pacing aims for (section 5). */
export const NEW_CARD_BUDGET = 150;
/** Maximum new cards per day (section 5, "r"). */
export const MAX_NEW_PER_DAY = 30;
/** Minimum new cards per day even when the review backlog is large (section 5, "F"). */
export const MIN_NEW_PER_DAY = 5;
/** Most reviews in one local day (1.5 times the normal load, section 5, "Catch-up"). */
export const MAX_REVIEWS_PER_DAY = 250;
/** Hard ceiling on new cards in one day, including "Learn 10 more" taps. Equals the server's plausibility limit. */
export const HARD_MAX_NEW_PER_DAY = 60;
/** Cards added by one "Learn 10 more" tap. */
export const LEARN_MORE_STEP = 10;
/** One new card is inserted after this many reviews. JUDGMENT: 3 keeps early cards varied without feeling slow. */
export const REVIEWS_PER_NEW = 3;

/** newToday = clamp(B - dueToday, F, r). */
export function newCardQuota(dueToday: number): number {
  return Math.min(MAX_NEW_PER_DAY, Math.max(MIN_NEW_PER_DAY, NEW_CARD_BUDGET - dueToday));
}

interface DayScan {
  /** Due, not yet answered today, in play order (uncapped). */
  due: Array<{ id: string; interval: number; dueDate: ISODate; tie: number }>;
  /** Reviews already answered today (cards seen before today and answered today). */
  reviewsDone: number;
  /** New cards already answered today (first answer is today). */
  newDone: number;
  /** Unseen deck cards, in introduction order. */
  unseen: string[];
}

function scanDay(progress: Progress, deck: Deck, today: ISODate, salt: number): DayScan {
  const idx = deckIndex(deck);
  const due: DayScan['due'] = [];
  let reviewsDone = 0;
  let newDone = 0;
  for (const [id, c] of Object.entries(progress.cards)) {
    if (!idx.has(id)) continue; // stale id from an older deck: ignored until rebaseProgress runs
    if (c.last === today) {
      if (c.first === today) newDone++;
      else reviewsDone++;
      continue;
    }
    if (c.due !== null && c.due <= today) {
      const interval = c.last !== null ? Math.max(1, daysBetween(c.last, c.due)) : 1;
      due.push({ id, interval, dueDate: c.due, tie: hash32(`${salt}:${id}`) });
    }
  }
  due.sort(
    (a, b) =>
      a.interval - b.interval ||
      (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0) ||
      a.tie - b.tie ||
      (idx.get(a.id) as number) - (idx.get(b.id) as number),
  );
  const unseen: string[] = [];
  for (const c of deck.cards) if (progress.cards[c.id] === undefined) unseen.push(c.id);
  return { due, reviewsDone, newDone, unseen };
}

/** Today's quota: the stored one when it belongs to `today`, otherwise computed from the due count. */
function quotaFor(progress: Progress, scan: DayScan, today: ISODate): number {
  if (progress.newToday.date === today) return progress.newToday.quota;
  return newCardQuota(scan.due.length + scan.reviewsDone);
}

/**
 * Computes and stores today's new-card quota the first time it is needed on a local day. Idempotent: calling it
 * again on the same day returns the same object. The web app calls this when it opens (and after the 04:00
 * rollover) and saves the result, so the quota survives reloads.
 */
export function beginDay(progress: Progress, deck: Deck, today: ISODate): Progress {
  if (progress.newToday.date === today) return progress;
  const scan = scanDay(progress, deck, today, 0);
  return { ...progress, newToday: { date: today, quota: quotaFor(progress, scan, today), taken: scan.newDone } };
}

/** What is left to play today. */
export interface RemainingToday {
  reviews: number;
  newCards: number;
  total: number;
}

function remainingFrom(progress: Progress, scan: DayScan, today: ISODate): RemainingToday {
  const reviews = Math.min(scan.due.length, Math.max(0, MAX_REVIEWS_PER_DAY - scan.reviewsDone));
  const newCards = Math.min(scan.unseen.length, Math.max(0, quotaFor(progress, scan, today) - scan.newDone));
  return { reviews, newCards, total: reviews + newCards };
}

/** How many reviews and new cards are still left for today (derived from card states, stable across reloads). */
export function remainingToday(progress: Progress, deck: Deck, today: ISODate): RemainingToday {
  return remainingFrom(progress, scanDay(progress, deck, today, 0), today);
}

/** True when nothing is left to play today: show the "done for today" screen. */
export function isDoneToday(progress: Progress, deck: Deck, today: ISODate): boolean {
  return remainingToday(progress, deck, today).total === 0;
}

/**
 * Builds the ordered list of card ids to play now. Pure and deterministic for the same inputs and rng seed.
 * It never changes `progress`; call beginDay() first and save its result if you want the quota persisted
 * (when the stored quota is missing for today, the same quota is computed on the fly).
 */
export function buildSession(progress: Progress, deck: Deck, today: ISODate, rng: Rng): SessionPlan {
  const salt = int(rng, 0x7fffffff);
  const scan = scanDay(progress, deck, today, salt);
  const quota = quotaFor(progress, scan, today);
  const left = remainingFrom(progress, scan, today);
  const reviews = scan.due.slice(0, left.reviews).map((d) => d.id);
  const fresh = scan.unseen.slice(0, left.newCards);

  const ids: string[] = [];
  let r = 0;
  let n = 0;
  while (r < reviews.length || n < fresh.length) {
    for (let k = 0; k < REVIEWS_PER_NEW && r < reviews.length; k++) ids.push(reviews[r++] as string);
    if (n < fresh.length) ids.push(fresh[n++] as string);
  }
  return {
    date: today,
    ids,
    reviews: reviews.length,
    newCards: fresh.length,
    dueTotal: scan.due.length + scan.reviewsDone,
    quota,
    capped: scan.due.length > left.reviews,
  };
}

/** True when the "Learn 10 more" button may be shown: below the hard daily ceiling and unseen cards remain. */
export function canLearnMore(progress: Progress, deck: Deck, today: ISODate): boolean {
  const base = beginDay(progress, deck, today);
  if (base.newToday.quota >= HARD_MAX_NEW_PER_DAY) return false;
  return deck.cards.some((c) => base.cards[c.id] === undefined);
}

/**
 * One optional tap: raises today's new-card quota by LEARN_MORE_STEP, never above HARD_MAX_NEW_PER_DAY (which the
 * server's plausibility check also uses, so an honest player is never flagged). Returns the same object when nothing changes.
 */
export function extendNewQuota(progress: Progress, deck: Deck, today: ISODate, step: number = LEARN_MORE_STEP): Progress {
  const base = beginDay(progress, deck, today);
  const quota = Math.min(HARD_MAX_NEW_PER_DAY, base.newToday.quota + step);
  return quota === base.newToday.quota ? base : { ...base, newToday: { ...base.newToday, quota } };
}
