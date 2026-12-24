/**
 * Player progress: creating it, applying one answer, deriving the leaderboard payload, and moving it to a new
 * deck (docs/DECISIONS.md sections 5 and 7).
 *
 * Everything returns NEW objects (immutable updates) so the web app can keep the previous state for undo or
 * comparison and React can compare by reference. `Progress.cards` is sparse: an entry exists only once a card
 * has been answered.
 */

import { daysBetween } from './dates';
import { cardById, deckIndex } from './deck';
import { answer as answerCard, canAnswer, newCardState } from './scheduler';
import { cardStates, countsOutOfStates, latchLevels, levelsOfStates, memorySpanOfStates, MONTH_PROVEN_DAYS } from './stages';
import type { CardState, Deck, ISODate, LevelsReached, Progress, Settings } from './types';

/**
 * Defaults. JUDGMENT: sound is OFF (a one-tap game is often played in public, and the first card must appear with
 * no permission prompt or surprise noise), haptics ON (silent feedback), hint OFF (the plain quiz first).
 */
export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({ sound: false, haptics: true, hint: false });

/** A fresh progress for `deck`, started on `today`. The new-card quota is computed later by session.beginDay(). */
export function createProgress(deck: Deck, today: ISODate): Progress {
  return {
    schema: 1,
    deckId: deck.manifest.deckId,
    startedOn: today,
    cards: {},
    introduced: 0,
    newToday: { date: '', quota: 0, taken: 0 },
    levelsReached: {},
    stats: { answers: 0, correct: 0, dayStreak: 0, longestDayStreak: 0, lastPlayedOn: null },
    settings: { ...DEFAULT_SETTINGS },
  };
}

/** Cheap structural check for data read back from IndexedDB or a file; not a full schema validation. */
export function isProgress(value: unknown): value is Progress {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Partial<Progress>;
  return (
    p.schema === 1 &&
    typeof p.deckId === 'string' &&
    typeof p.startedOn === 'string' &&
    typeof p.cards === 'object' &&
    p.cards !== null &&
    typeof p.introduced === 'number' &&
    typeof p.newToday === 'object' &&
    p.newToday !== null &&
    typeof p.levelsReached === 'object' &&
    p.levelsReached !== null &&
    typeof p.stats === 'object' &&
    p.stats !== null &&
    typeof p.settings === 'object' &&
    p.settings !== null
  );
}

/**
 * Applies one answer and returns the NEW progress.
 *
 *  - Same-day repeat or a clock moved backwards (scheduler.canAnswer) returns the SAME object and counts nothing.
 *  - Day streak: a day counts if at least one card was answered that day; the streak breaks after a missed day.
 *    A clock that moved backwards before `lastPlayedOn` leaves the day streak alone.
 *  - Levels latch via stages.latchLevels, but only when `deck` is given (levels need the deck size). The web app
 *    always passes the deck; tests of the plain counters may omit it.
 *
 * @throws RangeError when `deck` is given and does not contain `cardId` (a silent no-op would hide a bug).
 */
export function applyAnswer(progress: Progress, cardId: string, correct: boolean, today: ISODate, deck?: Deck): Progress {
  if (deck && cardById(deck, cardId) === undefined) throw new RangeError(`Unknown card id: ${cardId}`);
  const before = progress.cards[cardId];
  const card: CardState = before ?? newCardState();
  if (!canAnswer(card, today)) return progress;
  const after = answerCard(card, correct, today);
  const isNew = before === undefined;

  const stats = { ...progress.stats };
  stats.answers += 1;
  if (correct) stats.correct += 1;
  const last = stats.lastPlayedOn;
  if (last === null || last < today) {
    stats.dayStreak = last !== null && daysBetween(last, today) === 1 ? stats.dayStreak + 1 : 1;
    stats.lastPlayedOn = today;
    stats.longestDayStreak = Math.max(stats.longestDayStreak, stats.dayStreak);
  }

  const next: Progress = {
    ...progress,
    // A clock that was wrong at install must not make the whole history look impossible to the server.
    startedOn: today < progress.startedOn ? today : progress.startedOn,
    cards: { ...progress.cards, [cardId]: after },
    introduced: progress.introduced + (isNew ? 1 : 0),
    newToday:
      isNew && progress.newToday.date === today
        ? { ...progress.newToday, taken: progress.newToday.taken + 1 }
        : progress.newToday,
    stats,
  };
  if (deck && correct) {
    const levelsReached = latchLevels(next, deck, today);
    if (levelsReached !== next.levelsReached) next.levelsReached = levelsReached;
  }
  return next;
}

/** The leaderboard payload derived from progress (section 5, "Leaderboard counts use current state"). */
export interface LeaderboardStats {
  deckId: string;
  deckSize: number;
  /** #(streak >= 1), #(streak >= 3), #(streak >= 5), from CURRENT state (a lapse lowers them). */
  out1: number;
  out2: number;
  out3: number;
  /** Which levels are latched (a lapse never lowers these). */
  levels: { level1: boolean; level2: boolean; level3: boolean; monthProven: boolean };
  /** Highest latched level, 0 to 3. */
  level: 0 | 1 | 2 | 3;
  /** Minimum over cards of the longest proven recall gap, in days (0 until every card has one). */
  memorySpanDays: number;
  answers: number;
  /** correct / answers as a fraction in [0, 1]; 0 before the first answer. */
  accuracy: number;
  /** Day streak as of `today`: 0 when the last played day is before yesterday. */
  dayStreak: number;
  longestDayStreak: number;
}

/**
 * Computes the leaderboard fields. Levels come from the LATCHED `levelsReached` dates and also from `best` right
 * now, so a snapshot taken before the latch ran still reports them correctly.
 */
export function deriveStats(progress: Progress, deck: Deck, today: ISODate): LeaderboardStats {
  const states = cardStates(progress, deck);
  const { out1, out2, out3 } = countsOutOfStates(states);
  const span = memorySpanOfStates(states);
  const flags = levelsOfStates(states);
  const lv = progress.levelsReached;
  const levels = {
    level1: lv.level1 !== undefined || flags.level1,
    level2: lv.level2 !== undefined || flags.level2,
    level3: lv.level3 !== undefined || flags.level3,
    monthProven: lv.monthProven !== undefined || span >= MONTH_PROVEN_DAYS,
  };
  const { answers, correct, lastPlayedOn } = progress.stats;
  const alive = lastPlayedOn !== null && daysBetween(lastPlayedOn, today) <= 1;
  return {
    deckId: progress.deckId,
    deckSize: deck.cards.length,
    out1,
    out2,
    out3,
    levels,
    level: levels.level3 ? 3 : levels.level2 ? 2 : levels.level1 ? 1 : 0,
    memorySpanDays: span,
    answers,
    accuracy: answers > 0 ? correct / answers : 0,
    dayStreak: alive ? progress.stats.dayStreak : 0,
    longestDayStreak: Math.max(progress.stats.longestDayStreak, progress.stats.dayStreak),
  };
}

// ---------------------------------------------------------------------------------------------------------
// Deck migration guard
// ---------------------------------------------------------------------------------------------------------

/** Result of comparing saved progress with the deck that is loaded now. */
export type DeckCheck =
  | { status: 'same' }
  | {
      /** The deck changed (new deckId): the caller should run rebaseProgress() and save the result. */
      status: 'rebase';
      /** Saved card ids that still exist in the new deck (their answers are kept). */
      keep: string[];
      /** Saved card ids that no longer exist (their answers are dropped). */
      drop: string[];
    };

/**
 * Migration guard. Progress remembers the deckId it was played on. When the shipped deck changes (for example
 * the provisional deck is replaced by the 6,000+ register), the ids can differ, and applying old answers to a
 * different deck by position would be wrong. This tells the caller what to do; it changes nothing.
 */
export function checkDeck(progress: Progress, deck: Deck): DeckCheck {
  if (progress.deckId === deck.manifest.deckId) return { status: 'same' };
  const idx = deckIndex(deck);
  const keep: string[] = [];
  const drop: string[] = [];
  for (const id of Object.keys(progress.cards)) (idx.has(id) ? keep : drop).push(id);
  return { status: 'rebase', keep, drop };
}

/**
 * Moves progress onto a new deck: keeps the answers of cards whose ids still exist, drops the others, and
 * recomputes what depended on the deck.
 *  - `introduced` is recounted.
 *  - Level dates are kept only if the level STILL holds on the new deck (a bigger deck can un-earn a level;
 *    the badge must not claim a deck the player has not finished). They are not re-dated: the old date stays.
 *  - The new-card quota is cleared (`date: ''`) so session.beginDay() recomputes it.
 *  - Player statistics and settings are kept.
 * Returns the same object untouched when the deckId already matches.
 */
export function rebaseProgress(progress: Progress, deck: Deck): Progress {
  if (progress.deckId === deck.manifest.deckId) return progress;
  const idx = deckIndex(deck);
  const cards: Record<string, CardState> = {};
  for (const [id, state] of Object.entries(progress.cards)) if (idx.has(id)) cards[id] = state;
  const rebased: Progress = {
    ...progress,
    deckId: deck.manifest.deckId,
    cards,
    introduced: Object.keys(cards).length,
    newToday: { date: '', quota: 0, taken: 0 },
    levelsReached: {},
  };
  const states = cardStates(rebased, deck);
  const flags = levelsOfStates(states);
  const old = progress.levelsReached;
  const kept: LevelsReached = {};
  if (flags.level1 && old.level1) kept.level1 = old.level1;
  if (flags.level2 && old.level2) kept.level2 = old.level2;
  if (flags.level3 && old.level3) kept.level3 = old.level3;
  if (old.monthProven && memorySpanOfStates(states) >= MONTH_PROVEN_DAYS) kept.monthProven = old.monthProven;
  rebased.levelsReached = kept;
  return rebased;
}
