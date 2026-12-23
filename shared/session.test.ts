import { describe, expect, it } from 'vitest';
import { loadReferenceDeck, makeTinyDeck } from './__fixtures__/reference-deck';
import { addDays } from './dates';
import { applyAnswer, createProgress } from './progress';
import { rngFromString } from './rng';
import { newCardState } from './scheduler';
import {
  beginDay,
  buildSession,
  isDoneToday,
  MAX_NEW_PER_DAY,
  MAX_REVIEWS_PER_DAY,
  MIN_NEW_PER_DAY,
  NEW_CARD_BUDGET,
  newCardQuota,
  REVIEWS_PER_NEW,
  remainingToday,
} from './session';
import type { CardState, Deck, Progress } from './types';

const TODAY = '2026-03-10';
const seed = (day = TODAY) => rngFromString(`deck:${day}`);

/** Gives cards a due state directly: due `daysAgoDue` days before TODAY, with the given scheduled interval. */
function dueCard(interval: number, daysOverdue = 0): CardState {
  const due = addDays(TODAY, -daysOverdue);
  const last = addDays(due, -interval);
  const streak = Math.max(1, Math.round(Math.log2(interval)));
  return { ...newCardState(), streak, best: streak, first: addDays(last, -3), last, due, longestGap: 0, wrong: 0 };
}

function withDue(deck: Deck, specs: Array<{ idx: number; interval: number; overdue?: number }>): Progress {
  const p = createProgress(deck, '2025-01-01');
  const cards = { ...p.cards };
  for (const s of specs) cards[deck.cards[s.idx]!.id] = dueCard(s.interval, s.overdue ?? 0);
  return { ...p, cards, introduced: specs.length };
}

describe('new-card quota: clamp(B - dueToday, F, r)', () => {
  it('uses B=150, r=30, F=5', () => {
    expect([NEW_CARD_BUDGET, MAX_NEW_PER_DAY, MIN_NEW_PER_DAY, MAX_REVIEWS_PER_DAY]).toEqual([150, 30, 5, 250]);
    expect([0, 100, 120, 121, 140, 145, 149, 150, 400].map(newCardQuota)).toEqual([30, 30, 30, 29, 10, 5, 5, 5, 5]);
  });
});

describe('a first-time user', () => {
  const deck = loadReferenceDeck();
  const p = createProgress(deck, TODAY);

  it('gets the 11 basics first, in order, then only the next-easiest cards, and a session that starts at once', () => {
    const plan = buildSession(p, deck, TODAY, seed());
    expect(plan).toMatchObject({ date: TODAY, reviews: 0, newCards: 30, quota: 30, dueTotal: 0, capped: false });
    expect(plan.ids).toHaveLength(30);
    expect(plan.ids.slice(0, 11).map((id) => deck.cards.find((c) => c.id === id)!.name)).toEqual([
      'Red', 'Blue', 'Yellow', 'Green', 'Orange', 'Purple', 'Pink', 'Black', 'White', 'Brown', 'Grey',
    ]);
    expect(plan.ids).toEqual(deck.cards.slice(0, 30).map((c) => c.id)); // introduction order
    for (const id of plan.ids) expect(deck.cards.find((c) => c.id === id)!.tier).toBeLessThanOrEqual(1); // only the easiest tiers
    expect(remainingToday(p, deck, TODAY)).toEqual({ reviews: 0, newCards: 30, total: 30 });
    expect(isDoneToday(p, deck, TODAY)).toBe(false);
  });

  it('does not change progress (pure) and is deterministic', () => {
    const before = JSON.stringify(p);
    const a = buildSession(p, deck, TODAY, seed());
    const b = buildSession(p, deck, TODAY, seed());
    expect(a).toEqual(b);
    expect(JSON.stringify(p)).toBe(before);
  });
});

describe('beginDay stores the quota once per day', () => {
  const deck = makeTinyDeck(400);

  it('is idempotent and survives a reload even though the due count shrinks while answering', () => {
    // 140 cards due today: quota = clamp(150 - 140, 5, 30) = 10.
    const specs = Array.from({ length: 140 }, (_, i) => ({ idx: i, interval: 4 }));
    let p = beginDay(withDue(deck, specs), deck, TODAY);
    expect(p.newToday).toEqual({ date: TODAY, quota: 10, taken: 0 });
    expect(beginDay(p, deck, TODAY)).toBe(p);

    // Answer 100 reviews: only 40 are still due, so a recomputed quota would jump to 30. The stored one must not.
    for (let i = 0; i < 100; i++) p = applyAnswer(p, deck.cards[i]!.id, true, TODAY, deck);
    const plan = buildSession(p, deck, TODAY, seed());
    expect(plan.quota).toBe(10);
    expect(plan.newCards).toBe(10);
    expect(plan.reviews).toBe(40);
    expect(plan.dueTotal).toBe(140); // stable through the day
    expect(remainingToday(p, deck, TODAY)).toEqual({ reviews: 40, newCards: 10, total: 50 });
    // "Reload": the same stored progress gives the same plan.
    expect(buildSession(JSON.parse(JSON.stringify(p)), deck, TODAY, seed())).toEqual(plan);
  });

  it('recomputes on the next local day', () => {
    const p1 = beginDay(createProgress(deck, TODAY), deck, TODAY);
    const p2 = beginDay(p1, deck, addDays(TODAY, 1));
    expect(p2.newToday.date).toBe(addDays(TODAY, 1));
  });

  it('computes the same quota on the fly when beginDay was not called', () => {
    const specs = Array.from({ length: 140 }, (_, i) => ({ idx: i, interval: 4 }));
    const p = withDue(deck, specs);
    expect(buildSession(p, deck, TODAY, seed()).quota).toBe(10);
  });
});

describe('review order and the daily cap', () => {
  const deck = makeTinyDeck(400);

  it('orders shortest scheduled interval first, then oldest due', () => {
    const p = withDue(deck, [
      { idx: 0, interval: 16, overdue: 0 },
      { idx: 1, interval: 2, overdue: 1 },
      { idx: 2, interval: 2, overdue: 5 }, // same interval as idx 1 but older
      { idx: 3, interval: 4, overdue: 9 },
      { idx: 4, interval: 1, overdue: 0 },
    ]);
    const ids = deck.cards.map((c) => c.id);
    const plan = buildSession(p, deck, TODAY, seed());
    const reviews = plan.ids.filter((id) => p.cards[id] !== undefined);
    expect(reviews).toEqual([ids[4], ids[2], ids[1], ids[3], ids[0]]);
  });

  it('caps reviews at 250 per local day (shortest interval first) and flags it', () => {
    const specs = Array.from({ length: 300 }, (_, i) => ({ idx: i, interval: i < 100 ? 2 : 8, overdue: i % 7 }));
    const p = beginDay(withDue(deck, specs), deck, TODAY);
    const plan = buildSession(p, deck, TODAY, seed());
    expect(plan.reviews).toBe(250);
    expect(plan.capped).toBe(true);
    expect(plan.quota).toBe(5); // backlog is large: the floor
    expect(plan.newCards).toBe(5);
    const first100 = plan.ids.filter((id) => p.cards[id] !== undefined).slice(0, 100);
    expect(new Set(first100.map((id) => p.cards[id]!.streak))).toEqual(new Set([1])); // all interval-2 cards come first

    // After 100 are answered, the cap leaves 150 of the 250 for today even though 200 are still due.
    let q = p;
    for (const id of plan.ids.filter((x) => q.cards[x] !== undefined).slice(0, 100)) q = applyAnswer(q, id, true, TODAY, deck);
    expect(remainingToday(q, deck, TODAY).reviews).toBe(150);
  });

  it('breaks exact ties by a hash that does not change as cards are answered (stable after a reload)', () => {
    const specs = Array.from({ length: 12 }, (_, i) => ({ idx: i, interval: 4, overdue: 2 }));
    const p = withDue(deck, specs);
    const reviews = (q: Progress) => buildSession(q, deck, TODAY, seed()).ids.filter((id) => q.cards[id] !== undefined && q.cards[id]!.last !== TODAY);
    const all = reviews(p);
    const after = applyAnswer(p, all[0]!, true, TODAY, deck);
    expect(reviews(after)).toEqual(all.slice(1));
  });
});

describe('interleaving: one new card after every REVIEWS_PER_NEW reviews', () => {
  const deck = makeTinyDeck(50);

  it('uses a ratio of 3 reviews to 1 new card, with leftovers following in order', () => {
    expect(REVIEWS_PER_NEW).toBe(3);
    const p = beginDay(withDue(deck, Array.from({ length: 7 }, (_, i) => ({ idx: i, interval: 2 + i, overdue: 0 }))), deck, TODAY);
    const stored: Progress = { ...p, newToday: { date: TODAY, quota: 3, taken: 0 } };
    const plan = buildSession(stored, deck, TODAY, seed());
    const kinds = plan.ids.map((id) => (stored.cards[id] ? 'R' : 'N')).join('');
    expect(kinds).toBe('RRRNRRRNRN');
    expect(plan.ids.filter((id) => !stored.cards[id])).toEqual(deck.cards.slice(7, 10).map((c) => c.id)); // new cards in introduction order
  });
});

describe('a card answered today does not come back today', () => {
  const deck = makeTinyDeck(60);

  it('wrong answers are due tomorrow; correct ones even later', () => {
    let p = beginDay(withDue(deck, [{ idx: 0, interval: 2 }, { idx: 1, interval: 2 }]), deck, TODAY);
    const [a, b] = [deck.cards[0]!.id, deck.cards[1]!.id];
    p = applyAnswer(p, a, false, TODAY, deck);
    p = applyAnswer(p, b, true, TODAY, deck);
    const plan = buildSession(p, deck, TODAY, seed());
    expect(plan.ids).not.toContain(a);
    expect(plan.ids).not.toContain(b);
    expect(p.cards[a]!.due).toBe(addDays(TODAY, 1));
    expect(buildSession(p, deck, addDays(TODAY, 1), seed()).ids).toContain(a); // and it is back tomorrow
  });

  it('a new card answered wrong is not offered again today, but is due tomorrow', () => {
    let p = beginDay(createProgress(deck, TODAY), deck, TODAY);
    const first = buildSession(p, deck, TODAY, seed()).ids[0]!;
    p = applyAnswer(p, first, false, TODAY, deck);
    expect(buildSession(p, deck, TODAY, seed()).ids).not.toContain(first);
    expect(buildSession(p, deck, addDays(TODAY, 1), seed()).ids[0]).toBe(first);
  });
});

describe('done for today', () => {
  it('is done after the whole plan is answered, and not before', () => {
    const deck = makeTinyDeck(12);
    let p = beginDay(createProgress(deck, TODAY), deck, TODAY);
    expect(isDoneToday(p, deck, TODAY)).toBe(false);
    for (const id of buildSession(p, deck, TODAY, seed()).ids) {
      expect(isDoneToday(p, deck, TODAY)).toBe(false);
      p = applyAnswer(p, id, true, TODAY, deck);
    }
    expect(isDoneToday(p, deck, TODAY)).toBe(true);
    expect(remainingToday(p, deck, TODAY)).toEqual({ reviews: 0, newCards: 0, total: 0 });
    expect(buildSession(p, deck, TODAY, seed()).ids).toEqual([]);
  });

  it('never offers more new cards than the deck has left', () => {
    const deck = makeTinyDeck(4);
    const p = createProgress(deck, TODAY);
    expect(buildSession(p, deck, TODAY, seed())).toMatchObject({ newCards: 4, quota: 30 });
  });

  it('ignores progress entries for cards that are not in the deck (until rebased)', () => {
    const deck = makeTinyDeck(10);
    const p = withDue(deck, [{ idx: 0, interval: 2 }]);
    const stale: Progress = { ...p, cards: { ...p.cards, ffffff: dueCard(2) } };
    expect(buildSession(stale, deck, TODAY, seed()).ids).not.toContain('ffffff');
  });
});
