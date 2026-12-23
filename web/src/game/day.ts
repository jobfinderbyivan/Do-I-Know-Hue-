/**
 * The local game day (docs/DECISIONS.md section 5, "Dates"): rolls over at 04:00 local time. This file wires the
 * shared `todayLocal` to the browser: a clock source (with the development override), and the checks that run on
 * `visibilitychange` and once a minute so a tab left open overnight moves to the new day.
 */

import { todayLocal, type ISODate } from '@shared/index';

/** How often the rollover is checked while the page is visible (task item 2: once a minute). */
export const ROLLOVER_CHECK_MS = 60_000;

/** A function that returns the current game day. `override` (debug builds only) freezes the day. */
export function makeClock(override: ISODate | null, now: () => Date = () => new Date()): () => ISODate {
  if (override) return () => override;
  return () => todayLocal(now());
}

/**
 * Pure rollover decision: the new day when it differs from the one the app is running on, else null.
 * (A clock that moved BACKWARDS also returns the new day; the scheduler ignores same-day repeats itself.)
 */
export function rolloverTarget(current: ISODate, clock: () => ISODate): ISODate | null {
  const next = clock();
  return next === current ? null : next;
}

/**
 * Starts the two triggers (page becomes visible again, and a one-minute interval). `check` should call the
 * session's rollover method. Returns a stop function.
 */
export function watchDayRollover(check: () => void, doc: Document = document, win: Window = window): () => void {
  const onVisible = (): void => {
    if (doc.visibilityState === 'visible') check();
  };
  doc.addEventListener('visibilitychange', onVisible);
  const id = win.setInterval(check, ROLLOVER_CHECK_MS);
  return () => {
    doc.removeEventListener('visibilitychange', onVisible);
    win.clearInterval(id);
  };
}
