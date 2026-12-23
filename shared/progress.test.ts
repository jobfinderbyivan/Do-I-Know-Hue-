import { describe, expect, it } from 'vitest';
import { loadReferenceDeck, makeTinyDeck } from './__fixtures__/reference-deck';
import { addDays } from './dates';
import { applyAnswer, checkDeck, createProgress, deriveStats, isProgress, rebaseProgress } from './progress';
import { newCardState } from './scheduler';
import type { Deck, Progress } from './types';

const deck = makeTinyDeck(5);
const id = (i: number) => deck.cards[i]!.id;

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object') {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

describe('createProgress', () => {
  it('starts empty with the deck id and sensible defaults', () => {
    const p = createProgress(deck, '2026-01-01');
    expect(p).toMatchObject({ schema: 1, deckId: 'tiny-deck-0001', startedOn: '2026-01-01', cards: {}, introduced: 0, levelsReached: {} });
    expect(p.stats).toEqual({ answers: 0, correct: 0, dayStreak: 0, longestDayStreak: 0, lastPlayedOn: null });
    expect(p.settings).toEqual({ sound: false, haptics: true, hint: false });
    expect(p.newToday.date).toBe(''); // quota not computed yet
    expect(isProgress(p)).toBe(true);
    expect(isProgress({})).toBe(false);
    expect(isProgress(null)).toBe(false);
  });
});

describe('applyAnswer', () => {
  it('returns a new object and leaves the old one untouched (also when frozen)', () => {
    const p0 = deepFreeze(createProgress(deck, '2026-01-01'));
    const p1 = applyAnswer(p0, id(0), true, '2026-01-01', deck);
    expect(p1).not.toBe(p0);
    expect(p0.cards).toEqual({});
    expect(p1.cards[id(0)]).toMatchObject({ streak: 1, best: 1, first: '2026-01-01', due: '2026-01-03' });
    expect(p1.introduced).toBe(1);
    expect(p1.stats).toMatchObject({ answers: 1, correct: 1, dayStreak: 1, longestDayStreak: 1, lastPlayedOn: '2026-01-01' });
  });

  it('counts a new card toward newToday.taken only when the quota belongs to today', () => {
    let p: Progress = { ...createProgress(deck, '2026-01-01'), newToday: { date: '2026-01-01', quota: 30, taken: 0 } };
    p = applyAnswer(p, id(0), true, '2026-01-01', deck);
    p = applyAnswer(p, id(1), false, '2026-01-01', deck);
    expect(p.newToday.taken).toBe(2);
    p = applyAnswer(p, id(0), true, '2026-01-03', deck); // a review, not a new card
    expect(p.newToday.taken).toBe(2);
    expect(p.introduced).toBe(2);
  });

  it('ignores a same-day repeat and a clock that moved backwards (same object, nothing counted)', () => {
    const p1 = applyAnswer(createProgress(deck, '2026-01-01'), id(0), true, '2026-01-05', deck);
    expect(applyAnswer(p1, id(0), false, '2026-01-05', deck)).toBe(p1);
    expect(applyAnswer(p1, id(0), true, '2026-01-04', deck)).toBe(p1);
    expect(p1.stats.answers).toBe(1);
  });

  it('works without a deck (no level latching) and throws for an unknown id when a deck is given', () => {
    const p = applyAnswer(createProgress(deck, '2026-01-01'), 'zzzzzz', true, '2026-01-01');
    expect(p.introduced).toBe(1);
    expect(() => applyAnswer(createProgress(deck, '2026-01-01'), 'zzzzzz', true, '2026-01-01', deck)).toThrow(RangeError);
  });

  it('counts accuracy: wrong answers lower it, correct answers raise it', () => {
    let p = createProgress(deck, '2026-01-01');
    p = applyAnswer(p, id(0), true, '2026-01-01', deck);
    p = applyAnswer(p, id(1), false, '2026-01-01', deck);
    p = applyAnswer(p, id(2), true, '2026-01-01', deck);
    p = applyAnswer(p, id(3), true, '2026-01-01', deck);
    expect(p.stats).toMatchObject({ answers: 4, correct: 3 });
    expect(deriveStats(p, deck, '2026-01-01').accuracy).toBe(0.75);
  });
});

describe('day streak', () => {
  const answerOn = (p: Progress, day: string, card: number) => applyAnswer(p, id(card), true, day, deck);

  it('counts a day if at least one card was answered, once per day', () => {
    let p = createProgress(deck, '2026-01-01');
    p = answerOn(p, '2026-01-01', 0);
    p = answerOn(p, '2026-01-01', 1);
    expect(p.stats.dayStreak).toBe(1);
    p = answerOn(p, '2026-01-02', 2);
    p = answerOn(p, '2026-01-03', 3);
    expect(p.stats).toMatchObject({ dayStreak: 3, longestDayStreak: 3, lastPlayedOn: '2026-01-03' });
  });

  it('breaks after a missed day and keeps the longest streak', () => {
    let p = createProgress(deck, '2026-01-01');
    for (const d of ['2026-01-01', '2026-01-02', '2026-01-03']) p = answerOn(p, d, 0 + (d === '2026-01-01' ? 0 : d === '2026-01-02' ? 1 : 2));
    p = answerOn(p, '2026-01-05', 3); // 4 Jan missed
    expect(p.stats).toMatchObject({ dayStreak: 1, longestDayStreak: 3, lastPlayedOn: '2026-01-05' });
  });

  it('deriveStats reports the live streak: still alive yesterday, 0 after a missed day', () => {
    let p = createProgress(deck, '2026-01-01');
    p = answerOn(p, '2026-01-01', 0);
    p = answerOn(p, '2026-01-02', 1);
    expect(deriveStats(p, deck, '2026-01-02').dayStreak).toBe(2);
    expect(deriveStats(p, deck, '2026-01-03').dayStreak).toBe(2); // may still extend today
    expect(deriveStats(p, deck, '2026-01-04')).toMatchObject({ dayStreak: 0, longestDayStreak: 2 });
  });

  it('a clock that moved back before lastPlayedOn does not touch the day streak', () => {
    let p = createProgress(deck, '2026-01-01');
    p = answerOn(p, '2026-01-10', 0);
    p = answerOn(p, '2026-01-09', 1); // different card, accepted by the card rule, earlier than lastPlayedOn
    expect(p.stats.lastPlayedOn).toBe('2026-01-10');
    expect(p.stats.dayStreak).toBe(1);
  });
});

describe('deriveStats', () => {
  it('returns the leaderboard payload from current state and latched levels', () => {
    const d = makeTinyDeck(2);
    let p = createProgress(d, '2026-01-01');
    for (const off of [0, 2, 6, 14, 30]) for (const c of d.cards) p = applyAnswer(p, c.id, true, addDays('2026-01-01', off), d);
    p = applyAnswer(p, d.cards[0]!.id, false, '2026-02-15', d);
    const s = deriveStats(p, d, '2026-02-15');
    expect(s).toMatchObject({
      deckId: 'tiny-deck-0001',
      deckSize: 2,
      out1: 1,
      out2: 1,
      out3: 1,
      level: 3,
      levels: { level1: true, level2: true, level3: true, monthProven: false },
      memorySpanDays: 16,
      answers: 11,
      accuracy: 10 / 11,
    });
    expect(deriveStats(createProgress(d, '2026-01-01'), d, '2026-01-01')).toMatchObject({ out1: 0, level: 0, accuracy: 0, memorySpanDays: 0, dayStreak: 0 });
  });
});

describe('deck migration guard', () => {
  const oldDeck = makeTinyDeck(5, 'old-deck-00001');
  const newDeck: Deck = { manifest: { ...oldDeck.manifest, deckId: 'new-deck-00001', size: 4 }, cards: [...oldDeck.cards.slice(1, 4), { id: 'abcdef', name: 'Extra', hex: 'abcdef', tier: 1, fam: 0 }] };

  function playedOld(): Progress {
    let p = createProgress(oldDeck, '2026-01-01');
    for (const c of oldDeck.cards) p = applyAnswer(p, c.id, true, '2026-01-01', oldDeck);
    return { ...p, newToday: { date: '2026-01-01', quota: 30, taken: 5 } };
  }

  it('says "same" for the same deck and returns the progress untouched', () => {
    const p = playedOld();
    expect(checkDeck(p, oldDeck)).toEqual({ status: 'same' });
    expect(rebaseProgress(p, oldDeck)).toBe(p);
  });

  it('tells the caller to rebase when the deck id differs, naming the kept and dropped cards', () => {
    const p = playedOld();
    const r = checkDeck(p, newDeck);
    expect(r.status).toBe('rebase');
    if (r.status === 'rebase') {
      expect(r.keep.sort()).toEqual(oldDeck.cards.slice(1, 4).map((c) => c.id).sort());
      expect(r.drop.sort()).toEqual([oldDeck.cards[0]!.id, oldDeck.cards[4]!.id].sort());
    }
  });

  it('rebase keeps answers for ids that still exist, drops the rest, recounts, clears the quota, keeps stats', () => {
    const p = playedOld();
    const q = rebaseProgress(p, newDeck);
    expect(q.deckId).toBe('new-deck-00001');
    expect(Object.keys(q.cards).sort()).toEqual(oldDeck.cards.slice(1, 4).map((c) => c.id).sort());
    expect(q.cards[oldDeck.cards[1]!.id]).toEqual(p.cards[oldDeck.cards[1]!.id]);
    expect(q.introduced).toBe(3);
    expect(q.newToday).toEqual({ date: '', quota: 0, taken: 0 });
    expect(q.stats).toEqual(p.stats);
    expect(q.settings).toEqual(p.settings);
    expect(q.startedOn).toBe(p.startedOn);
    expect(p.deckId).toBe('old-deck-00001'); // the original is not mutated
  });

  it('keeps a level date only if the level still holds on the new deck', () => {
    const p = playedOld(); // everything has best 1: level1 holds on the old deck
    const withLevel: Progress = { ...p, levelsReached: { level1: '2026-01-01' } };
    expect(rebaseProgress(withLevel, newDeck).levelsReached).toEqual({}); // the new deck has an unseen card: Level 1 no longer holds
    const smaller: Deck = { manifest: { ...oldDeck.manifest, deckId: 'small-deck-0001', size: 2 }, cards: oldDeck.cards.slice(0, 2) };
    expect(rebaseProgress(withLevel, smaller).levelsReached).toEqual({ level1: '2026-01-01' });
  });

  it('works on the real reference deck shape too', () => {
    const real = loadReferenceDeck();
    expect(checkDeck(createProgress(real, '2026-01-01'), real).status).toBe('same');
    expect(newCardState().streak).toBe(0);
  });
});
