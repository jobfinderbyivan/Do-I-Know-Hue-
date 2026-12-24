import { describe, expect, it } from 'vitest';
import { referenceSubDeck } from './__fixtures__/reference-deck';
import { addDays } from './dates';
import { applyAnswer, createProgress } from './progress';
import { rngFromString } from './rng';
import { HARD_MAX_NEW_PER_DAY, LEARN_MORE_STEP, beginDay, buildSession, canLearnMore, extendNewQuota, remainingToday } from './session';
import { EARLIEST_PLAUSIBLE_DATE, MAX_NEW_PER_DAY_PLAUSIBLE, validateForServer, validateSnapshot } from './validate';
import type { Deck, Progress } from './types';

// Regression tests for the holes found by the independent review of the first build (see docs/DECISIONS.md section 9).

const START = '2026-02-01';
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

function playOneDay(deck: Deck, progress: Progress, today: string, correct = true): Progress {
  let p = beginDay(progress, deck, today);
  for (const id of buildSession(p, deck, today, rngFromString(`${deck.manifest.deckId}:${today}`)).ids) p = applyAnswer(p, id, correct, today, deck);
  return p;
}

describe('validator credits nothing from a tainted snapshot', () => {
  const deck = referenceSubDeck(120);
  const ids = new Set(deck.cards.map((c) => c.id));

  it('zeroes the counts when a snapshot-level rule fails (100 extra cards started on one day)', () => {
    const honest = playOneDay(deck, createProgress(deck, START), START);
    const forged = clone(honest);
    // 100 cards all "first answered today": far above what the app ever hands out in a day.
    for (const c of deck.cards.slice(0, 100)) {
      forged.cards[c.id] = { streak: 1, best: 1, first: START, last: START, due: addDays(START, 2), longestGap: 0, wrong: 0 };
    }
    forged.introduced = Object.keys(forged.cards).length;
    const r = validateForServer(forged, { size: deck.cards.length, ids }, START);
    expect(r.ok).toBe(false);
    expect(r.issues.map((i) => i.code)).toContain('new-per-day');
    expect(r.sanitisedCounts.out1).toBe(0);
    expect(r.sanitisedCounts.introduced).toBe(0);
    expect(r.sanitisedCounts.level3).toBe(false);
  });

  it('rejects well-formed but invented card ids when called through validateForServer', () => {
    const honest = playOneDay(deck, createProgress(deck, START), START);
    const forged = clone(honest);
    forged.cards['abcdef'] = { streak: 1, best: 1, first: START, last: START, due: addDays(START, 2), longestGap: 0, wrong: 0 };
    forged.introduced += 1;
    const r = validateForServer(forged, { size: deck.cards.length, ids }, START);
    expect(r.issues.map((i) => i.code)).toContain('unknown-card');
    // The low-level function without a membership test would have accepted the id: that is why the server must not use it.
    const lowLevel = validateSnapshot(forged, deck.cards.length, START);
    expect(lowLevel.issues.map((i) => i.code)).not.toContain('unknown-card');
  });

  it('rejects a backdated history that starts before the app existed', () => {
    const p = clone(createProgress(deck, '2000-01-01'));
    const r = validateForServer(p, { size: deck.cards.length, ids }, START);
    expect(r.ok).toBe(false);
    expect(r.issues.map((i) => i.code)).toContain('date');
    expect(EARLIEST_PLAUSIBLE_DATE <= START).toBe(true);
  });

  it('an honest day is still accepted through validateForServer', () => {
    const honest = playOneDay(deck, createProgress(deck, START), START);
    const r = validateForServer(honest, { size: deck.cards.length, ids }, START);
    expect(r.issues).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.sanitisedCounts.introduced).toBeGreaterThan(0);
  });
});

describe('"Learn 10 more" can never push an honest player over the validator limit', () => {
  const deck = referenceSubDeck(120);
  const ids = new Set(deck.cards.map((c) => c.id));

  it('the hard ceiling equals the validator ceiling', () => {
    expect(HARD_MAX_NEW_PER_DAY).toBe(MAX_NEW_PER_DAY_PLAUSIBLE);
  });

  it('extends in steps of 10, stops at the ceiling, and the resulting day validates', () => {
    let p = beginDay(createProgress(deck, START), deck, START);
    const base = p.newToday.quota;
    expect(canLearnMore(p, deck, START)).toBe(true);
    let taps = 0;
    while (canLearnMore(p, deck, START) && taps < 20) {
      p = extendNewQuota(p, deck, START);
      taps++;
    }
    expect(p.newToday.quota).toBe(HARD_MAX_NEW_PER_DAY);
    expect(p.newToday.quota - base).toBeLessThanOrEqual(taps * LEARN_MORE_STEP);
    expect(canLearnMore(p, deck, START)).toBe(false);
    expect(extendNewQuota(p, deck, START)).toBe(p); // same object: nothing to change

    // Play the whole extended day and check the server would accept it.
    for (const id of buildSession(p, deck, START, rngFromString('x')).ids) p = applyAnswer(p, id, true, START, deck);
    expect(remainingToday(p, deck, START).newCards).toBe(0);
    const r = validateForServer(p, { size: deck.cards.length, ids }, START);
    expect(r.issues).toEqual([]);
  });

  it('does not offer more when every card has been introduced', () => {
    const tiny = referenceSubDeck(5);
    let p = beginDay(createProgress(tiny, START), tiny, START);
    for (const id of buildSession(p, tiny, START, rngFromString('y')).ids) p = applyAnswer(p, id, true, START, tiny);
    expect(canLearnMore(p, tiny, START)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------
// Second review (adversarial, 2026-12-23): CPU denial of service, an impossible-gap lower bound, clock repair.
// ---------------------------------------------------------------------------------------------------------

import { intervalDays } from './scheduler';
import { MAX_STREAK, minDaysForStreak } from './validate';

describe('validator arithmetic cannot be used to stall the server', () => {
  const deck = referenceSubDeck(120);
  const ids = new Set(deck.cards.map((c) => c.id));

  it('minDaysForStreak has a closed form that equals the interval sum for every streak up to 3,000', () => {
    let days = 0;
    for (let s = 1; s <= 3000; s++) {
      expect(minDaysForStreak(s), `streak ${s}`).toBe(days);
      days += intervalDays(s);
    }
    expect(minDaysForStreak(0)).toBe(0);
    expect(minDaysForStreak(-5)).toBe(0);
  });

  it('a card claiming best = 999,999,999 is rejected in well under 50 ms', () => {
    const honest = playOneDay(deck, createProgress(deck, START), START);
    const forged = clone(honest);
    const id = Object.keys(forged.cards)[0]!;
    forged.cards[id] = { streak: 1, best: 999_999_999, first: START, last: START, due: addDays(START, 2), longestGap: 0, wrong: 0 };
    const before = validateForServer(honest, { size: deck.cards.length, ids }, START).sanitisedCounts.out1;
    const t0 = performance.now();
    const r = validateForServer(forged, { size: deck.cards.length, ids }, START);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(50);
    expect(r.issues.map((i) => i.code)).toContain('number');
    expect(r.sanitisedCounts.out1).toBe(before - 1); // a bad number is a card-level failure: only that card earns nothing
  });

  it('accepts a best streak at the cap and refuses one above it', () => {
    const span = minDaysForStreak(MAX_STREAK);
    const first = '2026-01-02';
    const last = addDays(first, span);
    const mk = (best: number): Progress => {
      const p = clone(createProgress(deck, '2026-01-02'));
      const id = deck.cards[0]!.id;
      p.cards[id] = { streak: best, best, first, last, due: addDays(last, intervalDays(best)), longestGap: intervalDays(best - 1), wrong: 0 };
      p.introduced = 1;
      return p;
    };
    const today = addDays(first, span + 1);
    expect(validateForServer(mk(MAX_STREAK), { size: deck.cards.length, ids }, today).issues.map((i) => i.code)).not.toContain('number');
    expect(validateForServer(mk(MAX_STREAK + 1), { size: deck.cards.length, ids }, today).issues.map((i) => i.code)).toContain('number');
  });
});

describe('longestGap cannot be shorter than the schedule allows', () => {
  const deck = referenceSubDeck(120);
  const ids = new Set(deck.cards.map((c) => c.id));

  it('best = 5 with longestGap = 0 is refused, the honest value (16) is accepted', () => {
    const first = '2026-02-01';
    const last = addDays(first, minDaysForStreak(5)); // 30 days
    const mk = (gap: number): Progress => {
      const p = clone(createProgress(deck, first));
      p.cards[deck.cards[0]!.id] = { streak: 5, best: 5, first, last, due: addDays(last, intervalDays(5)), longestGap: gap, wrong: 0 };
      p.introduced = 1;
      return p;
    };
    const today = addDays(last, 1);
    expect(validateForServer(mk(0), { size: deck.cards.length, ids }, today).issues.map((i) => i.code)).toContain('gap-too-short');
    expect(validateForServer(mk(16), { size: deck.cards.length, ids }, today).issues.map((i) => i.code)).not.toContain('gap-too-short');
  });

  it('a long honest run (real scheduler, 30 % misses) is never refused by the new bound', () => {
    let p = createProgress(deck, START);
    let day = START;
    for (let i = 0; i < 400; i++) {
      day = addDays(day, 1);
      p = beginDay(p, deck, day);
      const plan = buildSession(p, deck, day, rngFromString(`${deck.manifest.deckId}:${day}`)).ids;
      plan.forEach((id, n) => {
        p = applyAnswer(p, id, (n * 7 + i) % 10 >= 3, day, deck);
      });
    }
    const r = validateForServer(p, { size: deck.cards.length, ids }, day);
    expect(r.issues.map((i) => i.code)).not.toContain('gap-too-short');
    expect(r.ok).toBe(true);
  });
});

describe('a clock that was wrong at install does not poison the history', () => {
  it('moves startedOn back to the first real answer date when the clock moves backwards', () => {
    const deck = referenceSubDeck(60);
    const p0 = createProgress(deck, '2026-06-10'); // install happened with the clock 5 days ahead
    const id = deck.cards[0]!.id;
    const p1 = applyAnswer(p0, id, true, '2026-06-05', deck);
    expect(p1.startedOn).toBe('2026-06-05');
    const ids = new Set(deck.cards.map((c) => c.id));
    expect(validateForServer(p1, { size: deck.cards.length, ids }, '2026-06-05').issues.map((i) => i.code)).not.toContain('order');
  });
});
