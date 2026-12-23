import { describe, expect, it } from 'vitest';
import { applyAnswer } from '@shared/index';
import { buildSyncBody, cardTuple, changedCardIds, sameCard } from './delta';
import { cardState, progressWith, tinyDeck, TODAY } from './testkit';

describe('delta computation', () => {
  const deck = tinyDeck(6);

  it('cardTuple follows the wire order [streak, best, first, last, due, longestGap, wrong]', () => {
    expect(cardTuple(cardState({ streak: 2, best: 3, first: '2026-12-01', last: '2026-12-20', due: '2026-12-24', longestGap: 4, wrong: 1 }))).toEqual([
      2, 3, '2026-12-01', '2026-12-20', '2026-12-24', 4, 1,
    ]);
  });

  it('sameCard compares every field', () => {
    const a = cardState();
    expect(sameCard(a, { ...a })).toBe(true);
    for (const patch of [{ streak: 9 }, { best: 9 }, { first: '2026-01-01' }, { last: '2026-01-01' }, { due: '2027-01-01' }, { longestGap: 9 }, { wrong: 9 }]) {
      expect(sameCard(a, { ...a, ...patch })).toBe(false);
    }
  });

  it('with a baseline, only CHANGED and NEW cards are included', () => {
    const before = progressWith(deck, { 0: {}, 1: {}, 2: {} });
    const answered = applyAnswer(before, deck.cards[1]!.id, true, TODAY, deck); // card 1 changes
    const withNew = applyAnswer(answered, deck.cards[4]!.id, true, TODAY, deck); // card 4 is new
    const ids = changedCardIds(withNew.cards, before.cards, null);
    expect(ids.sort()).toEqual([deck.cards[1]!.id, deck.cards[4]!.id].sort());
    // Cards 0 and 2 did not change and are NOT in the delta.
    expect(ids).not.toContain(deck.cards[0]!.id);
    expect(ids).not.toContain(deck.cards[2]!.id);
  });

  it('after a reload (no baseline) the date rule includes cards answered on or after the last acknowledged day', () => {
    const p = progressWith(deck, {
      0: { last: '2026-12-10' }, // before the ack: already on the server
      1: { last: '2026-12-21' }, // exactly the ack day: re-sent once (safe superset)
      2: { last: '2026-12-22' }, // after the ack
    });
    const ids = changedCardIds(p.cards, null, '2026-12-21');
    expect(ids.sort()).toEqual([deck.cards[1]!.id, deck.cards[2]!.id].sort());
  });

  it('with neither baseline nor date, every card is included', () => {
    const p = progressWith(deck, { 0: {}, 3: {} });
    expect(changedCardIds(p.cards, null, null)).toHaveLength(2);
  });

  it('buildSyncBody: full carries everything; a delta carries only the changed card tuples; stats come along', () => {
    const before = progressWith(deck, { 0: {}, 1: {}, 2: {} });
    const after = applyAnswer(before, deck.cards[2]!.id, true, TODAY, deck);
    const full = buildSyncBody({ progress: after, deck, today: TODAY, rev: 1, full: true, baseline: null, sinceDate: null });
    expect(full.body.full).toBe(true);
    expect(Object.keys(full.body.cards)).toHaveLength(3);
    const delta = buildSyncBody({ progress: after, deck, today: TODAY, rev: 2, full: false, baseline: before.cards, sinceDate: null });
    expect(delta.body.full).toBe(false);
    expect(Object.keys(delta.body.cards)).toEqual([deck.cards[2]!.id]);
    expect(delta.body.cards[deck.cards[2]!.id]).toEqual(cardTuple(after.cards[deck.cards[2]!.id]!));
    expect(delta.body).toMatchObject({ deckId: deck.manifest.deckId, rev: 2, today: TODAY, startedOn: after.startedOn });
    expect(delta.body.stats).toEqual({ answers: after.stats.answers, correct: after.stats.correct, dayStreak: expect.any(Number), longestDayStreak: expect.any(Number) });
  });

  it('an unchanged progress produces an empty delta', () => {
    const p = progressWith(deck, { 0: {}, 1: {} });
    expect(buildSyncBody({ progress: p, deck, today: TODAY, rev: 3, full: false, baseline: p.cards, sinceDate: null }).ids).toEqual([]);
  });
});
