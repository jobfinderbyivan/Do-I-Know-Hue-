import { describe, expect, it } from 'vitest';
import { referenceSubDeck, makeTinyDeck } from './__fixtures__/reference-deck';
import { addDays } from './dates';
import { applyAnswer, createProgress, deriveStats } from './progress';
import { mulberry32, rngFromString } from './rng';
import { beginDay, buildSession } from './session';
import { intervalDays } from './scheduler';
import { MAX_ISSUES, minDaysForStreak, validateSnapshot, type ValidationResult } from './validate';
import type { CardState, Deck, Progress } from './types';

const START = '2026-01-01';
const codes = (r: ValidationResult) => [...new Set(r.issues.map((i) => i.code))].sort();
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

/** Plays an honest client for `days` days: opens the app each day, plays the whole session, answers correctly with probability p. */
function simulate(deck: Deck, days: number, p: number, seed: number, check?: (progress: Progress, today: string, prev: Progress | undefined) => void): Progress {
  const rnd = mulberry32(seed);
  let progress = createProgress(deck, START);
  let prev: Progress | undefined;
  for (let d = 0; d < days; d++) {
    const today = addDays(START, d);
    progress = beginDay(progress, deck, today);
    for (const id of buildSession(progress, deck, today, rngFromString(`${deck.manifest.deckId}:${today}`)).ids) {
      progress = applyAnswer(progress, id, rnd() < p, today, deck);
    }
    check?.(progress, today, prev);
    prev = progress;
  }
  return progress;
}

describe('minDaysForStreak', () => {
  it('equals 2^s - 2 up to s = 9 and follows the 365-day cap above that', () => {
    expect([1, 2, 3, 4, 5].map(minDaysForStreak)).toEqual([0, 2, 6, 14, 30]);
    for (let s = 1; s <= 9; s++) expect(minDaysForStreak(s)).toBe(2 ** s - 2);
    expect(minDaysForStreak(10)).toBe(510 + intervalDays(9)); // 875, not 1022: intervals are capped at 365
    expect(minDaysForStreak(10)).toBeLessThan(2 ** 10 - 2);
  });
});

describe('honest play always validates', () => {
  const deck = referenceSubDeck(40);

  it('a perfect player, checked every single day with the previous snapshot (levels, memory span, Month-Proven)', () => {
    let last: Progress | undefined;
    simulate(deck, 110, 1, 1, (progress, today, prev) => {
      const r = validateSnapshot(progress, deck.cards.length, today, prev);
      expect(r.issues, `day ${today}`).toEqual([]);
      expect(r.ok).toBe(true);
      last = progress;
    });
    const r = validateSnapshot(last, deck.cards.length, addDays(START, 109), undefined);
    const mine = deriveStats(last!, deck, addDays(START, 109));
    expect(r.sanitisedCounts).toMatchObject({
      deckSize: 40,
      introduced: 40,
      out1: mine.out1,
      out2: mine.out2,
      out3: mine.out3,
      memorySpanDays: mine.memorySpanDays,
      level1: true,
      level2: true,
      level3: true,
      monthProven: mine.levels.monthProven,
    });
    expect(r.sanitisedCounts.best5).toBe(40);
    expect(mine.memorySpanDays).toBeGreaterThanOrEqual(16);
  });

  it('imperfect players (70% to 95% correct) validate on every day too, including after lapses', () => {
    for (const [p, seed] of [[0.7, 11], [0.85, 12], [0.95, 13]] as const) {
      simulate(deck, 150, p, seed, (progress, today, prev) => {
        const r = validateSnapshot(progress, deck.cards.length, today, prev);
        expect(r.issues, `p=${p} day ${today}`).toEqual([]);
      });
    }
  });

  it('a client whose local date is one day ahead of the server is accepted', () => {
    const p = simulate(deck, 7, 1, 5); // the last played day is START+6 and has answers
    expect(validateSnapshot(p, 40, addDays(START, 5)).ok).toBe(true); // server still on day 5, client already on day 6
    expect(validateSnapshot(p, 40, addDays(START, 4)).ok).toBe(false); // two days ahead is not plausible
  });
});

describe('tampering is caught', () => {
  const deck = referenceSubDeck(40);
  const base = simulate(deck, 40, 1, 3);
  const today = addDays(START, 39);
  const ids = Object.keys(base.cards);
  const check = (edit: (p: Progress) => void, previous?: Progress) => {
    const p = clone(base);
    edit(p);
    return validateSnapshot(p, 40, today, previous);
  };
  const someCard = (p: Progress, i = 0): CardState => p.cards[ids[i]!]!;

  it('the unedited snapshot is fine (control)', () => {
    expect(validateSnapshot(base, 40, today).ok).toBe(true);
  });

  it('streak above best', () => {
    expect(codes(check((p) => (someCard(p).streak = someCard(p).best + 1)))).toContain('streak-best');
  });

  it('a streak learned faster than the schedule allows (answer 5 cannot happen within 30 days)', () => {
    const r = check((p) => {
      const c = someCard(p);
      c.first = addDays(START, 20);
      c.last = addDays(START, 30);
      c.streak = c.best = 5;
      c.due = addDays(c.last, 32);
    });
    expect(codes(r)).toContain('too-fast');
    expect(r.ok).toBe(false);
  });

  it('a due date that does not follow the ladder', () => {
    expect(codes(check((p) => (someCard(p).due = addDays(someCard(p).due!, 1))))).toContain('due-mismatch');
  });

  it('dates after tomorrow, impossible dates and bad types', () => {
    expect(codes(check((p) => (someCard(p).last = addDays(today, 3))))).toContain('date');
    expect(codes(check((p) => (someCard(p).first = '2026-02-30')))).toContain('date');
    expect(codes(check((p) => ((someCard(p) as unknown as Record<string, unknown>).streak = '5')))).toContain('number');
    expect(codes(check((p) => (someCard(p).wrong = -1)))).toContain('number');
    expect(codes(check((p) => (p.startedOn = addDays(today, 5))))).toContain('date');
  });

  it('first, last and due must be all set or all empty, and an unanswered card has zero counters', () => {
    expect(codes(check((p) => (someCard(p).first = null)))).toContain('null-mix');
    expect(codes(check((p) => Object.assign(someCard(p), { first: null, last: null, due: null })))).toContain('unanswered-state');
  });

  it('unknown or malformed card ids (also with an exact membership test)', () => {
    const r = check((p) => (p.cards['zzzzzz'] = clone(someCard(p))));
    expect(codes(r)).toContain('unknown-card');
    const upper = check((p) => (p.cards['ABCDEF'] = clone(someCard(p))));
    expect(codes(upper)).toContain('unknown-card');
    const exact = validateSnapshot(base, 40, today, undefined, { isKnownCardId: (id) => id === ids[0] });
    expect(codes(exact)).toEqual(['unknown-card']);
    expect(validateSnapshot(JSON.parse('{"cards":{"__proto__":{}},"deckId":"x"}'), 40, today).issues.map((i) => i.code)).toContain('unknown-card');
  });

  it('more card entries than the deck has', () => {
    const r = validateSnapshot(base, 10, today);
    expect(codes(r)).toContain('too-many-cards');
    expect(r.sanitisedCounts.introduced).toBeLessThanOrEqual(10);
  });

  it('too many new cards on one day (61 > 60), while exactly 60 is fine', () => {
    const mk = (n: number): Progress => {
      const p = createProgress(makeTinyDeck(100), START);
      for (let i = 0; i < n; i++) {
        p.cards[(0x100000 + i).toString(16)] = { streak: 1, best: 1, first: START, last: START, due: addDays(START, 2), longestGap: 0, wrong: 0 };
      }
      p.introduced = n;
      p.stats = { answers: n, correct: n, dayStreak: 1, longestDayStreak: 1, lastPlayedOn: START };
      return p;
    };
    expect(validateSnapshot(mk(60), 100, START).ok).toBe(true);
    expect(codes(validateSnapshot(mk(61), 100, START))).toEqual(['new-per-day']);
  });

  it('inconsistent statistics', () => {
    expect(codes(check((p) => (p.stats.correct = p.stats.answers + 1)))).toContain('stats');
    expect(codes(check((p) => (p.stats.answers = 5_000_000)))).toContain('stats');
    expect(codes(check((p) => (p.stats.correct = 1)))).toContain('stats'); // below the sum of the cards' best streaks
    expect(codes(check((p) => (p.stats.longestDayStreak = 9999)))).toContain('stats');
    expect(codes(check((p) => (p.stats.lastPlayedOn = null)))).toContain('stats');
  });

  it('never trusts the counts the client claims: extra fields are ignored and counts are recomputed', () => {
    const r = check((p) => {
      Object.assign(p, { out1: 9999, out2: 9999, out3: 9999, level3: true });
      Object.assign(p.stats, { out3: 9999 });
    });
    expect(r.ok).toBe(true);
    const honest = validateSnapshot(base, 40, today).sanitisedCounts;
    expect(r.sanitisedCounts).toEqual(honest);
    expect(honest.out3).toBeLessThanOrEqual(40);
  });

  it('counts only the cards that passed: a bad card is left out of the recomputed counts', () => {
    const r = check((p) => (someCard(p).due = addDays(someCard(p).due!, 1)));
    expect(r.ok).toBe(false);
    expect(r.sanitisedCounts.introduced).toBe(39);
  });

  it('progress that moves backwards compared with the previous snapshot', () => {
    const later = clone(base);
    const earlier = clone(base);
    earlier.cards[ids[0]!]!.best += 1; // previously the card had a higher best
    expect(codes(validateSnapshot(later, 40, today, earlier))).toContain('regression');
    const dropped = clone(base);
    delete dropped.cards[ids[1]!];
    expect(codes(validateSnapshot(dropped, 40, today, base))).toContain('regression');
    const changedFirst = clone(base);
    changedFirst.cards[ids[2]!]!.first = addDays(changedFirst.cards[ids[2]!]!.first!, 1);
    expect(codes(validateSnapshot(changedFirst, 40, today, base))).toContain('regression');
    const fewer = clone(base);
    fewer.stats.answers -= 1;
    expect(codes(validateSnapshot(fewer, 40, today, base))).toContain('regression');
  });

  it('an implausible jump in answers since the previous snapshot', () => {
    const prev = clone(base);
    const now = clone(base);
    prev.stats.answers = 100;
    prev.stats.correct = 100;
    prev.stats.lastPlayedOn = today;
    now.stats.answers = 100 + 700;
    now.stats.correct = now.stats.answers;
    // from the previous snapshot's day to tomorrow is two calendar days: at most 2 x 310 = 620 answers are plausible
    expect(codes(validateSnapshot(now, 40, today, prev))).toContain('growth');
  });
});

describe('garbage input never throws', () => {
  it('rejects non-objects, arrays and missing tables', () => {
    for (const bad of [null, undefined, 'x', 42, [], { cards: [] }, { cards: null }, {}]) {
      const r = validateSnapshot(bad, 40, START);
      expect(r.ok).toBe(false);
      expect(r.sanitisedCounts.introduced).toBe(0);
    }
  });
  it('throws only for an invalid serverToday (a programming error)', () => {
    expect(() => validateSnapshot({}, 40, 'yesterday')).toThrow(RangeError);
  });
  it('caps the number of listed issues', () => {
    const p = createProgress(makeTinyDeck(5), START);
    for (let i = 0; i < 500; i++) p.cards[`zz${i}`] = {} as CardState;
    const r = validateSnapshot(p, 500, START);
    expect(r.ok).toBe(false);
    expect(r.issues.length).toBeLessThanOrEqual(MAX_ISSUES + 1);
    expect(r.issues[r.issues.length - 1]!.code).toBe('truncated');
  });
});
