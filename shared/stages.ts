/**
 * Queues, leaderboard counts, latched levels, memory span and milestones
 * (docs/DECISIONS.md section 5, "Queues and levels").
 *
 * Two kinds of numbers live here, and they must never be mixed up:
 *  - CURRENT state (`streak`): the leaderboard counts out1/out2/out3 and the queue counts. A lapse lowers them.
 *  - LATCHED state (`best`, the best-ever streak): the levels. A lapse never lowers a level. WHY: the live
 *    reading ("every card at the threshold at the same moment") was reached in 0 of 200 simulated runs
 *    (CALCULATED), so levels latch on `best` and we only record the date each level was first reached.
 *
 * Unseen cards (no entry in Progress.cards) count as fresh cards: streak 0, best 0, longestGap 0. They block
 * Level 1 and they count as "in the queue" (vectors V23 and V27).
 *
 * Every deck-wide function has a list-based twin (`...OfStates`) so the scheduler test vectors, which are plain
 * card lists, can exercise exactly the same code as the app.
 */

import { deckIndex } from './deck';
import { newCardState, queueOf, type Queue } from './scheduler';
import type { CardState, Deck, ISODate, LevelsReached, Progress } from './types';

/** `best` needed for each level, and `streak` needed for each leaderboard count (section 5). */
export const LEVEL_THRESHOLDS = { level1: 1, level2: 3, level3: 5 } as const;

/** Memory span (days) at which the Month-Proven label is earned (section 5). */
export const MONTH_PROVEN_DAYS = 30;

/**
 * A color counts as "learned" for MILESTONES once it has `best >= 3` (three correct answers in a row, at least
 * 6 days apart in total). JUDGMENT: one correct answer is guessable (25% with 4 options), three in a row is
 * not (1.6%; data-and-ordering.md section 5). Milestones latch on `best`, so they never go backwards.
 */
export const LEARNED_BEST = 3;

const FRESH: Readonly<CardState> = Object.freeze(newCardState());

/** One CardState per deck card, in introduction order; unseen cards share a frozen fresh state. Do not mutate. */
export function cardStates(progress: Progress, deck: Deck): readonly Readonly<CardState>[] {
  const cards = progress.cards;
  return deck.cards.map((c) => cards[c.id] ?? FRESH);
}

// ---------------------------------------------------------------------------------------------------------
// Queues and leaderboard counts (CURRENT state)
// ---------------------------------------------------------------------------------------------------------

export type QueueCounts = Record<Queue, number>;

/** How many cards sit in each queue right now. Unseen cards are in the Daily queue. */
export function queueCountsOfStates(states: readonly Readonly<CardState>[]): QueueCounts {
  const out: QueueCounts = { daily: 0, weekly: 0, monthly: 0, resting: 0 };
  for (const c of states) out[queueOf(c)] += 1;
  return out;
}

export function queueCounts(progress: Progress, deck: Deck): QueueCounts {
  return queueCountsOfStates(cardStates(progress, deck));
}

/** Leaderboard counts: how many cards are "out of the queue" right now at each rung (section 5). */
export interface OutCounts {
  out1: number;
  out2: number;
  out3: number;
}

/** out1 = #(streak >= 1), out2 = #(streak >= 3), out3 = #(streak >= 5), from CURRENT state. */
export function countsOutOfStates(states: readonly Readonly<CardState>[]): OutCounts {
  let out1 = 0;
  let out2 = 0;
  let out3 = 0;
  for (const c of states) {
    if (c.streak >= LEVEL_THRESHOLDS.level1) out1++;
    if (c.streak >= LEVEL_THRESHOLDS.level2) out2++;
    if (c.streak >= LEVEL_THRESHOLDS.level3) out3++;
  }
  return { out1, out2, out3 };
}

export function countsOut(progress: Progress, deck: Deck): OutCounts {
  return countsOutOfStates(cardStates(progress, deck));
}

// ---------------------------------------------------------------------------------------------------------
// Levels (LATCHED on best), memory span, Month-Proven
// ---------------------------------------------------------------------------------------------------------

export interface LevelFlags {
  level1: boolean;
  level2: boolean;
  level3: boolean;
}

/**
 * Which levels hold for this card list, judged on `best` only. An empty list reaches no level (never a vacuous
 * "every card is done").
 */
export function levelsOfStates(states: readonly Readonly<CardState>[]): LevelFlags {
  if (states.length === 0) return { level1: false, level2: false, level3: false };
  let min = Infinity;
  for (const c of states) if (c.best < min) min = c.best;
  return {
    level1: min >= LEVEL_THRESHOLDS.level1,
    level2: min >= LEVEL_THRESHOLDS.level2,
    level3: min >= LEVEL_THRESHOLDS.level3,
  };
}

/**
 * Memory span in days = the minimum over ALL cards of the longest proven recall gap (section 5, "Honesty rule").
 * It is 0 as soon as one card was never answered or has never been recalled after a gap, and 0 for an empty list.
 */
export function memorySpanOfStates(states: readonly Readonly<CardState>[]): number {
  if (states.length === 0) return 0;
  let min = Infinity;
  for (const c of states) if (c.longestGap < min) min = c.longestGap;
  return min;
}

export function memorySpanDays(progress: Progress, deck: Deck): number {
  return memorySpanOfStates(cardStates(progress, deck));
}

/** True once the memory span is at least 30 days (the Month-Proven bonus label). */
export function monthProven(progress: Progress, deck: Deck): boolean {
  return memorySpanDays(progress, deck) >= MONTH_PROVEN_DAYS;
}

/**
 * Records the date each level (and Month-Proven) was FIRST reached. Levels latch: an existing date is never
 * removed or changed, whatever the current streaks are. Returns the SAME object when nothing new was reached,
 * so callers can compare by reference.
 *
 * Cheap early exit: no level or Month-Proven is possible before every card has been answered once, so the deck
 * is only scanned once `progress.introduced` equals the deck size.
 */
export function latchLevels(progress: Progress, deck: Deck, today: ISODate): LevelsReached {
  const current = progress.levelsReached;
  const size = deck.cards.length;
  if (size === 0 || progress.introduced < size) return current;
  if (current.level1 && current.level2 && current.level3 && current.monthProven) return current;
  const states = cardStates(progress, deck);
  const flags = levelsOfStates(states);
  const next: LevelsReached = { ...current };
  let changed = false;
  const latch = (key: keyof LevelsReached, reached: boolean): void => {
    if (reached && next[key] === undefined) {
      next[key] = today;
      changed = true;
    }
  };
  latch('level1', flags.level1);
  latch('level2', flags.level2);
  latch('level3', flags.level3);
  latch('monthProven', memorySpanOfStates(states) >= MONTH_PROVEN_DAYS);
  return changed ? next : current;
}

// ---------------------------------------------------------------------------------------------------------
// Milestones (small, early, honest goals; the full game is a long journey, section 5 "Honest time-to-finish")
// ---------------------------------------------------------------------------------------------------------

export interface Milestone {
  /** Stable id, for example 'basics', 'learned-100', 'level-2'. */
  id: string;
  kind: 'basics' | 'count' | 'level';
  /** Short label for the UI, for example 'First 100 colors learned'. */
  label: string;
  /** Cards needed (the count target, or the deck size for a level). */
  target: number;
  /** Cards that satisfy the milestone right now (latched on `best`). */
  current: number;
  /** target - current, never negative. */
  remaining: number;
  achieved: boolean;
}

/** Cards whose best-ever streak reached `threshold` (latched; never goes down). */
function countBestAtLeast(states: readonly Readonly<CardState>[], threshold: number): number {
  let n = 0;
  for (const c of states) if (c.best >= threshold) n++;
  return n;
}

function milestone(
  id: string,
  kind: Milestone['kind'],
  label: string,
  target: number,
  current: number,
  achieved = current >= target,
): Milestone {
  return { id, kind, label, target, current: Math.min(current, target), remaining: Math.max(0, target - current), achieved };
}

/**
 * Every milestone for this deck, in a fixed order: the basics (tier 0), then 100, 500, 1000 and every 1000 colors
 * learned (only counts below the deck size; reaching the whole deck is Level 2), then the three levels.
 * The card count is read from the deck, never hard-coded (section 4).
 */
export function milestones(progress: Progress, deck: Deck): Milestone[] {
  const states = cardStates(progress, deck);
  const size = deck.cards.length;
  const out: Milestone[] = [];

  const basicIdx = deck.cards.map((c, i) => (c.tier === 0 ? i : -1)).filter((i) => i >= 0);
  if (basicIdx.length > 0) {
    const learned = basicIdx.filter((i) => (states[i]?.best ?? 0) >= LEARNED_BEST).length;
    out.push(milestone('basics', 'basics', `The ${basicIdx.length} basic colors learned`, basicIdx.length, learned));
  }

  const learnedAll = countBestAtLeast(states, LEARNED_BEST);
  const targets = [100, 500];
  for (let t = 1000; t < size; t += 1000) targets.push(t);
  for (const t of targets) {
    if (t >= size) continue;
    out.push(milestone(`learned-${t}`, 'count', `${t === 100 ? 'First ' : ''}${t} colors learned`, t, learnedAll));
  }

  const lv = progress.levelsReached;
  const names: Array<[keyof typeof LEVEL_THRESHOLDS, string, string]> = [
    ['level1', 'Level 1: Daily Clear', 'level-1'],
    ['level2', 'Level 2: Weekly Clear', 'level-2'],
    ['level3', 'Level 3: Certified Color Knower', 'level-3'],
  ];
  for (const [key, label, id] of names) {
    const have = countBestAtLeast(states, LEVEL_THRESHOLDS[key]);
    out.push(milestone(id, 'level', label, size, have, lv[key] !== undefined || (size > 0 && have >= size)));
  }
  return out;
}

/**
 * The milestone to show next: among the unachieved ones, the one with the fewest cards remaining (ties keep the
 * fixed order of `milestones`). Null when every milestone is achieved.
 */
export function nextMilestone(progress: Progress, deck: Deck): Milestone | null {
  let best: Milestone | null = null;
  for (const m of milestones(progress, deck)) {
    if (m.achieved) continue;
    if (best === null || m.remaining < best.remaining) best = m;
  }
  return best;
}

/** How many deck cards have been answered at least once (counted from the deck, so stale ids are ignored). */
export function introducedInDeck(progress: Progress, deck: Deck): number {
  const idx = deckIndex(deck);
  let n = 0;
  for (const id of Object.keys(progress.cards)) if (idx.has(id)) n++;
  return n;
}
