import { describe, expect, it } from 'vitest';
import { applyAnswer, createProgress, type Progress } from '@shared/index';
import { estimateToLevel3, formatDuration, recentPace } from './estimate';
import { realDeck } from '../test-support';

describe('estimateToLevel3', () => {
  it('a brand-new player gets the fallback pace and a finite best-case number', () => {
    const { deck } = realDeck();
    const e = estimateToLevel3(createProgress(deck, '2026-03-10'), deck, '2026-03-10');
    expect(e.kind).toBe('estimate');
    expect(e.basis).toBe('fallback');
    expect(e.newPerDay).toBe(30);
    expect(e.unseen).toBe(deck.cards.length);
    // Never faster than introducing every card at 30 a day plus the 30-day ladder of the last one.
    expect(e.days).toBeGreaterThanOrEqual(Math.ceil(deck.cards.length / 30) + 30);
    expect(e.days).toBeLessThan(3000);
  });

  it('is done once Level 3 is latched', () => {
    const { deck } = realDeck();
    const p: Progress = { ...createProgress(deck, '2026-03-10'), levelsReached: { level3: '2026-03-10' } };
    expect(estimateToLevel3(p, deck, '2026-03-11').kind).toBe('done');
  });

  it('uses the recent pace once there is history, and a slower pace gives a later finish', () => {
    const { deck } = realDeck();
    const play = (perDay: number): Progress => {
      let p = createProgress(deck, '2026-03-01');
      let n = 0;
      for (let d = 1; d <= 7; d++) {
        const day = `2026-03-0${d}`;
        for (let k = 0; k < perDay; k++) p = applyAnswer(p, deck.cards[n++]!.id, true, day, deck);
      }
      return p;
    };
    const slow = estimateToLevel3(play(5), deck, '2026-03-07');
    const fast = estimateToLevel3(play(20), deck, '2026-03-07');
    expect(slow.basis).toBe('recent');
    expect(fast.basis).toBe('recent');
    expect(slow.newPerDay).toBeCloseTo(5, 5);
    expect(fast.newPerDay).toBeCloseTo(20, 5);
    expect(slow.days).toBeGreaterThan(fast.days);
  });

  it('recentPace is null with too little history', () => {
    const { deck } = realDeck();
    const p = applyAnswer(createProgress(deck, '2026-03-10'), deck.cards[0]!.id, true, '2026-03-10', deck);
    expect(recentPace(p, '2026-03-10')).toBeNull();
  });
});

describe('formatDuration', () => {
  it('speaks in days, months, then years', () => {
    expect(formatDuration(1)).toBe('1 day');
    expect(formatDuration(42)).toBe('42 days');
    expect(formatDuration(200)).toBe('about 7 months');
    expect(formatDuration(900)).toBe('about 2.5 years');
  });
});
