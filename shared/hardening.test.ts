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
