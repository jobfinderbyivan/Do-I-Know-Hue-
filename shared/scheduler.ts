/**
 * The spaced-repetition scheduler for ONE card (docs/DECISIONS.md section 5, "The scheduler").
 *
 * This is a typed port of docs/research/scheduler_ref.mjs, checked against the 27 test vectors in
 * shared/__fixtures__/scheduler-vectors.json.
 *
 * The reading used for the user's ambiguous wording is DOUBLING:
 *  - `streak` = consecutive correct answers.
 *  - After a correct answer the card returns after min(365, 2^streak) days: 2, 4, 8, 16, 32, 64, 128, 256, 365.
 *  - After a wrong answer the streak resets to 0 and the card is due the next day, however late the answer was.
 *
 * WHY calendar dates and not 24-hour multiples: a 24-hour rule is one day late across daylight-saving changes
 * (CALCULATED in the research), so every date here is a 'YYYY-MM-DD' string handled by dates.ts.
 *
 * All functions are pure: the caller passes `today` in, nothing here reads the clock.
 */

import { addDays, daysBetween } from './dates';
import type { CardState, ISODate } from './types';

/** Longest interval between two reviews of one card, in days (section 5). */
export const MAX_INTERVAL_DAYS = 365;

/**
 * How many streak steps a WRONG answer takes away. Section 5 leaves this at "reset" (Infinity = streak goes
 * straight to 0, the literal reading of the user's text). The simulation found that "streak minus 2" would cut
 * total taps by about 40% (CALCULATED, with an assumed recall model), so the user can flip this one constant to
 * 2 and decide. With a finite value the new streak is max(0, streak - LAPSE_DROP); the card is still due the
 * next day either way.
 */
export const LAPSE_DROP = Infinity;

/** The four queues of section 5, by cadence. */
export type Queue = 'daily' | 'weekly' | 'monthly' | 'resting';

/** A card that has never been answered (what a missing entry in Progress.cards means). */
export function newCardState(): CardState {
  return { streak: 0, best: 0, first: null, last: null, due: null, longestGap: 0, wrong: 0 };
}

/**
 * Days until the next review after the card reached `streak` consecutive correct answers:
 * min(365, 2^streak). For streak 0 (a miss) the answer is 1, because a missed card is due tomorrow.
 */
export function intervalDays(streak: number): number {
  if (!(streak >= 1)) return 1;
  return Math.min(MAX_INTERVAL_DAYS, 2 ** streak);
}

/**
 * True when an answer given on `today` counts. A same-day repeat (reload, double tap) or a device clock that
 * moved backwards is ignored (section 5, "Same-day repeat or clock moved backwards"), so scoring is idempotent.
 */
export function canAnswer(card: Pick<CardState, 'last'>, today: ISODate): boolean {
  return card.last === null || today > card.last;
}

/**
 * Applies one answer. Returns the SAME object (unchanged) when the answer is ignored, otherwise a new card.
 *
 *  - Correct: streak + 1, best = max(best, streak), longestGap = max(longestGap, days since the previous answer),
 *    due = today + intervalDays(streak). A late correct answer advances the ladder fully and the interval is
 *    counted from the answer date, not from the old due date.
 *  - Wrong: streak resets (or drops by `lapseDrop`), wrong + 1, due tomorrow. `best` and `longestGap` are kept.
 *  - `first` is set on the very first answer and never changes afterwards.
 *
 * @param lapseDrop injectable so the alternative lapse rule is testable; production code uses LAPSE_DROP.
 */
export function answer(card: CardState, correct: boolean, today: ISODate, lapseDrop: number = LAPSE_DROP): CardState {
  if (!canAnswer(card, today)) return card;
  const gap = card.last !== null ? daysBetween(card.last, today) : 0;
  const first = card.first ?? card.last ?? today;
  if (correct) {
    const streak = card.streak + 1;
    return {
      streak,
      best: Math.max(card.best, streak),
      first,
      last: today,
      due: addDays(today, intervalDays(streak)),
      longestGap: Math.max(card.longestGap, gap),
      wrong: card.wrong,
    };
  }
  return {
    streak: Number.isFinite(lapseDrop) ? Math.max(0, card.streak - lapseDrop) : 0,
    best: card.best,
    first,
    last: today,
    due: addDays(today, 1),
    longestGap: card.longestGap,
    wrong: card.wrong + 1,
  };
}

/** Due when `due <= today` (a card that was never answered has no due date and is never "due"). */
export function isDue(card: Pick<CardState, 'due'>, today: ISODate): boolean {
  return card.due !== null && card.due <= today;
}

/**
 * Queue by streak (section 5, "Queues and levels"): Daily = streak 0 (never answered, or just missed),
 * Weekly = streak 1 to 2, Monthly = streak 3 to 4, Resting = streak 5 or more.
 */
export function queueOf(card: Pick<CardState, 'streak' | 'last'>): Queue {
  if (card.last === null || card.streak === 0) return 'daily';
  if (card.streak <= 2) return 'weekly';
  if (card.streak <= 4) return 'monthly';
  return 'resting';
}
