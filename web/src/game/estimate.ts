/**
 * "Estimated days to finish" for the stats sheet (docs/DECISIONS.md section 5, "Honest time-to-finish", and
 * section 10, "Stats sheet": an honest estimate to Level 3, labelled as an estimate).
 *
 * METHOD (CALCULATED forward from the player's own state, not a promise):
 *  - Every card already answered continues on its own ladder (shared scheduler: min(365, 2^streak) days).
 *  - Unseen cards are introduced at the player's recent pace (new cards per calendar day over the last 14 days),
 *    never faster than the app's own daily limit of 30 and never more than the budget rule allows
 *    (`newCardQuota`: 150 minus the cards due that day, between 5 and 30).
 *  - It assumes every answer is correct and the player plays every day. Mistakes and missed days only add time,
 *    so this is a best case, and the sheet says so.
 *  - Level 3 is "every card has best >= 5" (section 5), so a card finishes with its fifth correct answer in a row.
 *
 * FALLBACK: with fewer than 3 days of history or fewer than 3 new cards in the window the recent pace is not
 * meaningful, so the pace is the app's daily maximum (30) and the result says `basis: 'fallback'`.
 */

import { addDays, daysBetween, deckIndex, MAX_NEW_PER_DAY, newCardQuota, type Deck, type ISODate, type Progress } from '@shared/index';

export const PACE_WINDOW_DAYS = 14;
/** Safety stop for the forward simulation (about 8 years). The result is then reported as "more than". */
export const MAX_SIM_DAYS = 3000;
const STREAK_CAP = 9; // 2^9 = 512 > 365, so streaks beyond 9 behave like 9
const FINISH_STREAK = 5;

export interface Estimate {
  /** 'done': Level 3 already reached. 'estimate': `days` is a best-case number. 'unknown': simulation limit hit. */
  kind: 'done' | 'estimate' | 'unknown';
  /** Days from today until the last card reaches its fifth correct answer in a row (best case). */
  days: number;
  /** New cards per day the estimate used. */
  newPerDay: number;
  /** 'recent': measured from the player's last 14 days. 'fallback': too little history, the app's maximum. */
  basis: 'recent' | 'fallback';
  /** Cards not yet answered. */
  unseen: number;
}

/** New cards per calendar day over the recent window, or null when there is too little history. */
export function recentPace(progress: Progress, today: ISODate): number | null {
  const span = Math.min(PACE_WINDOW_DAYS, Math.max(1, daysBetween(progress.startedOn, today) + 1));
  const from = addDays(today, -(PACE_WINDOW_DAYS - 1));
  let recent = 0;
  for (const c of Object.values(progress.cards)) if (c.first !== null && c.first >= from && c.first <= today) recent++;
  if (span < 3 || recent < 3) return null;
  return Math.min(MAX_NEW_PER_DAY, recent / span);
}

function interval(streak: number): number {
  return Math.min(365, 2 ** Math.min(streak, STREAK_CAP));
}

export function estimateToLevel3(progress: Progress, deck: Deck, today: ISODate): Estimate {
  const size = deck.cards.length;
  const idx = deckIndex(deck);
  const pace = recentPace(progress, today);
  const newPerDay = pace ?? MAX_NEW_PER_DAY;
  const basis: Estimate['basis'] = pace === null ? 'fallback' : 'recent';

  // State of one bucket cell: [latched ? 1 : 0] * 10 + streak. `schedule[d]` holds the cards due d days from now.
  const schedule: Float64Array[] = [];
  const cell = (day: number): Float64Array => (schedule[day] ??= new Float64Array(20));
  let unseen = size;
  let reached = 0;
  for (const [id, c] of Object.entries(progress.cards)) {
    if (!idx.has(id)) continue;
    unseen--;
    const latched = c.best >= FINISH_STREAK;
    if (latched) reached++;
    const offset = c.due === null ? 0 : Math.max(0, daysBetween(today, c.due));
    cell(offset)[(latched ? 10 : 0) + Math.min(c.streak, STREAK_CAP)]! += 1;
  }
  const base = { newPerDay, basis, unseen };
  if (progress.levelsReached.level3 !== undefined || reached >= size) return { kind: 'done', days: 0, ...base };

  let carry = 0; // new-card allowance is whole cards per day; the fraction carries over
  let unseenLeft = unseen;
  for (let day = 0; day <= MAX_SIM_DAYS; day++) {
    const row = schedule[day];
    let due = 0;
    if (row) for (let s = 0; s < 20; s++) due += row[s]!;
    if (row) {
      for (let s = 0; s < 20; s++) {
        const count = row[s]!;
        if (count === 0) continue;
        const latched = s >= 10;
        const streak = s % 10;
        const next = Math.min(streak + 1, STREAK_CAP);
        let nowLatched = latched;
        if (!latched && streak + 1 >= FINISH_STREAK) {
          nowLatched = true;
          reached += count;
        }
        cell(day + interval(streak + 1))[(nowLatched ? 10 : 0) + next]! += count;
      }
    }
    if (unseenLeft > 0) {
      carry += Math.min(newPerDay, newCardQuota(due));
      const take = Math.min(unseenLeft, Math.floor(carry));
      carry -= take;
      unseenLeft -= take;
      if (take > 0) cell(day + 2)[1]! += take; // a new card answered correctly: streak 1, back in 2 days
    }
    schedule[day] = new Float64Array(0); // free the row; the simulation only moves forward
    if (reached >= size) return { kind: 'estimate', days: day, ...base };
  }
  return { kind: 'unknown', days: MAX_SIM_DAYS, ...base };
}

/** Human wording for a number of days: "42 days", "about 7 months", "about 2.4 years". */
export function formatDuration(days: number): string {
  if (days < 60) return `${days} ${days === 1 ? 'day' : 'days'}`;
  if (days < 540) return `about ${Math.round(days / 30.4)} months`;
  return `about ${(days / 365).toFixed(1)} years`;
}
