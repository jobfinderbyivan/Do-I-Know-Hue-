import { describe, expect, it } from 'vitest';
import vectors from './__fixtures__/scheduler-vectors.json';
import { addDays, daysBetween } from './dates';
import { mulberry32 } from './rng';
import { answer, canAnswer, intervalDays, isDue, LAPSE_DROP, MAX_INTERVAL_DAYS, newCardState, queueOf } from './scheduler';
import { countsOutOfStates, levelsOfStates, memorySpanOfStates, queueCountsOfStates } from './stages';
import type { CardState } from './types';

// The vectors store the six original fields only; our CardState also has `first`, so every comparison uses toMatchObject.
type Vec = {
  id: string;
  kind: 'answer' | 'isDue' | 'queueOf' | 'deck';
  name: string;
  [key: string]: any;
};
const all = vectors as unknown as Vec[];
const card = (c: unknown) => c as CardState;

describe('scheduler-vectors.json', () => {
  it('has the 27 vectors', () => expect(all).toHaveLength(27));

  for (const v of all) {
    it(`${v.id} ${v.kind}: ${v.name}`, () => {
      if (v.kind === 'answer') {
        const before = card(v.before);
        const got = answer(before, v.event.correct, v.event.today);
        expect(got).toMatchObject(v.after);
        expect(queueOf(before)).toBe(v.queueBefore);
        expect(queueOf(got)).toBe(v.queueAfter);
        if (v.name.startsWith('duplicate answer') || v.name.startsWith('device clock')) expect(got).toBe(before); // ignored: same object
      } else if (v.kind === 'isDue') {
        expect(isDue(card(v.card), v.today)).toBe(v.expect);
      } else if (v.kind === 'queueOf') {
        for (const [c, expected] of v.cases) expect(queueOf(card(c))).toBe(expected);
      } else {
        const before: CardState[] = v.before.map(card);
        expect(levelsOfStates(before)).toEqual(v.levelsBefore);
        const after = before.slice();
        after[v.event.index] = answer(before[v.event.index]!, v.event.correct, v.event.today);
        expect(after[v.event.index]).toMatchObject(v.afterCard);
        const levels = levelsOfStates(after);
        expect(levels).toEqual(v.levelsAfter);
        const newly = (['level1', 'level2', 'level3'] as const).filter((k) => levels[k] && !v.levelsBefore[k]);
        expect(newly).toEqual(v.newlyReached);
        expect(countsOutOfStates(after)).toEqual(v.countsAfter);
        expect(queueCountsOfStates(after)).toEqual(v.queuesAfter);
        expect(memorySpanOfStates(after)).toBe(v.provenGapAfter);
      }
    });
  }
});

describe('intervalDays', () => {
  it('doubles up to the 365-day cap', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 40].map(intervalDays)).toEqual([2, 4, 8, 16, 32, 64, 128, 256, 365, 365, 365]);
    expect(MAX_INTERVAL_DAYS).toBe(365);
  });
  it('is 1 for a missed card', () => {
    expect(intervalDays(0)).toBe(1);
  });
});

describe('answer', () => {
  it('sets `first` on the first answer and never changes it', () => {
    let c = answer(newCardState(), true, '2026-01-01');
    expect(c.first).toBe('2026-01-01');
    c = answer(c, false, '2026-01-03');
    c = answer(c, true, '2026-01-04');
    expect(c.first).toBe('2026-01-01');
  });
  it('a first answer that is wrong still sets first and makes the card due tomorrow', () => {
    const c = answer(newCardState(), false, '2026-01-01');
    expect(c).toMatchObject({ streak: 0, best: 0, first: '2026-01-01', last: '2026-01-01', due: '2026-01-02', wrong: 1 });
  });
  it('does not mutate its input', () => {
    const c = newCardState();
    const frozen = Object.freeze({ ...c });
    expect(() => answer(frozen, true, '2026-01-01')).not.toThrow();
    expect(c).toEqual(newCardState());
  });
  it('canAnswer is false on the same day and for an earlier day', () => {
    const c = answer(newCardState(), true, '2026-01-05');
    expect(canAnswer(c, '2026-01-05')).toBe(false);
    expect(canAnswer(c, '2026-01-04')).toBe(false);
    expect(canAnswer(c, '2026-01-06')).toBe(true);
    expect(canAnswer(newCardState(), '1999-01-01')).toBe(true);
  });
});

describe('LAPSE_DROP (the one constant the user can flip)', () => {
  it('defaults to "reset" (Infinity)', () => {
    expect(LAPSE_DROP).toBe(Infinity);
    const c: CardState = { streak: 4, best: 4, first: '2026-01-01', last: '2026-01-15', due: '2026-01-31', longestGap: 8, wrong: 0 };
    expect(answer(c, false, '2026-01-31').streak).toBe(0);
  });
  it('the alternative branch drops the streak by N but never below 0, still due tomorrow', () => {
    const c: CardState = { streak: 4, best: 4, first: '2026-01-01', last: '2026-01-15', due: '2026-01-31', longestGap: 8, wrong: 0 };
    const w = answer(c, false, '2026-01-31', 2);
    expect(w).toMatchObject({ streak: 2, best: 4, due: '2026-02-01', wrong: 1, longestGap: 8 });
    expect(answer({ ...c, streak: 1 }, false, '2026-01-31', 2).streak).toBe(0);
  });
});

describe('invariants on random answer streams (seeded)', () => {
  it('holds for 300 cards over 500 days with late, early, duplicate and backwards answers', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rnd = mulberry32(seed);
      const pCorrect = 0.3 + 0.7 * rnd();
      let c = newCardState();
      let prev = c;
      let day = '2026-01-01';
      for (let step = 0; step < 500; step++) {
        day = addDays(day, rnd() < 0.5 ? 0 : 1 + Math.floor(rnd() * 3)); // sometimes the same day, sometimes late
        const when = rnd() < 0.03 ? addDays(day, -2) : day; // occasionally a clock that moved backwards
        const correct = rnd() < pCorrect;
        const accepted = canAnswer(c, when);
        c = answer(c, correct, when);
        if (!accepted) {
          expect(c).toBe(prev);
          continue;
        }
        // invariants
        expect(c.streak).toBeLessThanOrEqual(c.best);
        expect(c.best).toBeGreaterThanOrEqual(prev.best);
        expect(c.wrong).toBeGreaterThanOrEqual(prev.wrong);
        expect(c.last).toBe(when);
        expect(c.due! > c.last!).toBe(true); // due is strictly after last
        expect(c.due! >= c.last!).toBe(true);
        expect(c.first! <= c.last!).toBe(true);
        if (prev.first !== null) expect(c.first).toBe(prev.first);
        expect(c.longestGap).toBeLessThanOrEqual(daysBetween(c.first!, c.last!));
        expect(c.longestGap).toBeGreaterThanOrEqual(prev.longestGap);
        if (correct) {
          expect(c.streak).toBe(prev.streak + 1);
          expect(daysBetween(c.last!, c.due!)).toBe(intervalDays(c.streak)); // interval matches the ladder
          expect([2, 4, 8, 16, 32, 64, 128, 256, 365]).toContain(daysBetween(c.last!, c.due!));
        } else {
          expect(c.streak).toBe(0);
          expect(c.due).toBe(addDays(c.last!, 1));
          expect(c.wrong).toBe(prev.wrong + 1);
        }
        prev = c;
      }
    }
  });
});
