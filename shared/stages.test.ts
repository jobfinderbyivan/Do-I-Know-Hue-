import { describe, expect, it } from 'vitest';
import { loadReferenceDeck, makeTinyDeck } from './__fixtures__/reference-deck';
import { addDays } from './dates';
import { applyAnswer, createProgress } from './progress';
import { newCardState } from './scheduler';
import {
  cardStates,
  countsOut,
  latchLevels,
  levelsOfStates,
  memorySpanDays,
  milestones,
  monthProven,
  nextMilestone,
  queueCounts,
} from './stages';
import type { CardState, Deck, Progress } from './types';

/** Plays every card in `ids` correctly on the given offsets (days after `start`), through applyAnswer. */
function play(progress: Progress, deck: Deck, ids: string[], start: string, offsets: number[]): Progress {
  let p = progress;
  for (const off of offsets) for (const id of ids) p = applyAnswer(p, id, true, addDays(start, off), deck);
  return p;
}

function withCards(base: Progress, deck: Deck, states: Record<string, Partial<CardState>>): Progress {
  const cards = { ...base.cards };
  for (const [id, s] of Object.entries(states)) cards[id] = { ...newCardState(), ...s };
  return { ...base, cards, introduced: Object.keys(cards).length };
}

describe('queues and counts use CURRENT state; unseen cards are in the Daily queue', () => {
  it('counts a mixed progress', () => {
    const deck = makeTinyDeck(6);
    const ids = deck.cards.map((c) => c.id);
    const p = withCards(createProgress(deck, '2026-01-01'), deck, {
      [ids[0]!]: { streak: 1, best: 1, last: '2026-01-01', due: '2026-01-03', first: '2026-01-01' },
      [ids[1]!]: { streak: 3, best: 3, last: '2026-01-01', due: '2026-01-09', first: '2026-01-01' },
      [ids[2]!]: { streak: 5, best: 6, last: '2026-01-01', due: '2026-02-02', first: '2026-01-01' },
      [ids[3]!]: { streak: 0, best: 4, last: '2026-01-01', due: '2026-01-02', first: '2026-01-01' },
    });
    expect(queueCounts(p, deck)).toEqual({ daily: 3, weekly: 1, monthly: 1, resting: 1 }); // ids[3] (missed) and 2 unseen are daily
    expect(countsOut(p, deck)).toEqual({ out1: 3, out2: 2, out3: 1 });
    expect(cardStates(p, deck)).toHaveLength(6);
  });
});

describe('levels latch on best, never on current state', () => {
  it('records the date each level was first reached and keeps it after a lapse', () => {
    const deck = makeTinyDeck(3);
    const ids = deck.cards.map((c) => c.id);
    let p = createProgress(deck, '2026-01-01');
    // Card 0 and 1 reach best 5 on days 0, 2, 6, 14, 30. Card 2 starts a day later so the levels land on different days.
    p = play(p, deck, [ids[0]!, ids[1]!], '2026-01-01', [0, 2, 6, 14, 30]);
    expect(p.levelsReached).toEqual({}); // card 2 is still unseen: Level 1 is blocked (vector V27)
    p = play(p, deck, [ids[2]!], '2026-01-02', [0]);
    expect(p.levelsReached.level1).toBe('2026-01-02');
    p = play(p, deck, [ids[2]!], '2026-01-02', [2, 6]);
    expect(p.levelsReached.level2).toBe('2026-01-08'); // third correct answer of the last card
    expect(p.levelsReached.level3).toBeUndefined();
    p = play(p, deck, [ids[2]!], '2026-01-02', [14, 30]);
    expect(p.levelsReached).toEqual({ level1: '2026-01-02', level2: '2026-01-08', level3: '2026-02-01' });
    expect(memorySpanDays(p, deck)).toBe(16);
    expect(monthProven(p, deck)).toBe(false);

    // A lapse lowers the live counts but not the levels (vector V26).
    const lapsed = applyAnswer(p, ids[0]!, false, '2026-02-05', deck);
    expect(countsOut(lapsed, deck).out3).toBe(2);
    expect(lapsed.levelsReached).toEqual(p.levelsReached);
    expect(levelsOfStates(cardStates(lapsed, deck))).toEqual({ level1: true, level2: true, level3: true }); // best is latched
  });

  it('Month-Proven latches once the shortest proven gap reaches 30 days', () => {
    const deck = makeTinyDeck(2);
    const ids = deck.cards.map((c) => c.id);
    let p = play(createProgress(deck, '2026-01-01'), deck, ids, '2026-01-01', [0, 2, 6, 14, 30]);
    expect(p.levelsReached.level3).toBe('2026-01-31');
    expect(p.levelsReached.monthProven).toBeUndefined();
    p = play(p, deck, ids, '2026-01-01', [62]); // 32 days after day 30
    expect(p.levelsReached.monthProven).toBe('2026-03-04');
    expect(memorySpanDays(p, deck)).toBe(32);
    expect(monthProven(p, deck)).toBe(true);
  });

  it('latchLevels returns the same object when nothing new was reached, and never un-latches', () => {
    const deck = makeTinyDeck(2);
    const p = play(createProgress(deck, '2026-01-01'), deck, deck.cards.map((c) => c.id), '2026-01-01', [0]);
    expect(p.levelsReached).toEqual({ level1: '2026-01-01' });
    expect(latchLevels(p, deck, '2026-01-09')).toBe(p.levelsReached);
    const odd: Progress = { ...p, levelsReached: { level1: '2026-01-01', level3: '2025-12-01' } };
    expect(latchLevels(odd, deck, '2026-02-01').level3).toBe('2025-12-01');
  });

  it('an empty deck reaches no level', () => {
    expect(levelsOfStates([])).toEqual({ level1: false, level2: false, level3: false });
  });
});

describe('milestones', () => {
  const deck = loadReferenceDeck();

  it('lists basics, 100, 500, 1000, then every 1000 below the deck size, then the three levels', () => {
    const ids = milestones(createProgress(deck, '2026-01-01'), deck).map((m) => m.id);
    expect(ids).toEqual(['basics', 'learned-100', 'learned-500', 'learned-1000', 'learned-2000', 'learned-3000', 'learned-4000', 'level-1', 'level-2', 'level-3']);
  });

  it('the first milestone is the 11 basics, and reads the count from the deck', () => {
    const m = nextMilestone(createProgress(deck, '2026-01-01'), deck)!;
    expect(m.id).toBe('basics');
    expect(m.target).toBe(11);
    expect(m.remaining).toBe(11);
    expect(m.label).toContain('11');
  });

  it('advances as colors reach best 3, and is achieved latched on best', () => {
    const base = createProgress(deck, '2026-01-01');
    const basics = deck.cards.filter((c) => c.tier === 0).map((c) => c.id);
    const p = withCards(base, deck, Object.fromEntries(basics.map((id) => [id, { best: 3, streak: 0 }])));
    const ms = milestones(p, deck);
    expect(ms.find((m) => m.id === 'basics')).toMatchObject({ achieved: true, current: 11, remaining: 0 });
    expect(nextMilestone(p, deck)).toMatchObject({ id: 'learned-100', current: 11, remaining: 89 });
  });

  it('picks the unachieved milestone with the fewest cards remaining, and returns null when all are done', () => {
    const all = Object.fromEntries(deck.cards.map((c) => [c.id, { best: 5, streak: 5 }]));
    const done: Progress = { ...withCards(createProgress(deck, '2026-01-01'), deck, all), levelsReached: { level1: '2026-02-01', level2: '2026-03-01', level3: '2026-04-01' } };
    expect(nextMilestone(done, deck)).toBeNull();
    const nearlyLevel1 = withCards(createProgress(deck, '2026-01-01'), deck, Object.fromEntries(deck.cards.slice(0, deck.cards.length - 3).map((c) => [c.id, { best: 1, streak: 1 }])));
    expect(nextMilestone(nearlyLevel1, deck)).toMatchObject({ id: 'level-1', remaining: 3 });
  });
});
