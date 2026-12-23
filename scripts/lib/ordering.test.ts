import { describe, expect, it } from 'vitest';
import { constrainedOrder, familyRepeatShare, introductionOrder } from './ordering';
import { provisional } from './test-support';

describe('constrainedOrder', () => {
  it('takes the easiest card whose family is not among the previous 3', () => {
    // families by card index: 0 0 0 1 1 2
    const fam = [0, 0, 0, 1, 1, 2];
    const out = constrainedOrder([0, 1, 2, 3, 4, 5], [], fam, 60, 3);
    // 0 (family 0); 3 (first card not of family 0); 5 (not 0 or 1); then every remaining card repeats a recent family, so the easiest
    // remaining card is taken (1), and finally 2 then 4.
    expect(out).toEqual([0, 3, 5, 1, 2, 4]);
  });

  it('falls back to the easiest card when every card in the window repeats a recent family', () => {
    expect(constrainedOrder([0, 1, 2], [], [0, 0, 0], 60, 3)).toEqual([0, 1, 2]);
  });

  it('only looks ahead `window` cards', () => {
    // card 3 is the only card of another family. With a window of 1 it is never reached; with a window of 3 it is taken first.
    expect(constrainedOrder([1, 2, 3], [0], [0, 0, 0, 1], 1, 3)).toEqual([1, 2, 3]);
    expect(constrainedOrder([1, 2, 3], [0], [0, 0, 0, 1], 3, 3)).toEqual([3, 1, 2]);
  });

  it('uses the tail of the previous order as memory', () => {
    expect(constrainedOrder([0, 1], [9], [5, 6], 60, 3).length).toBe(2);
    expect(constrainedOrder([0, 1], [9], [5, 6, 0, 0, 0, 0, 0, 0, 0, 5], 60, 3)).toEqual([1, 0]);
  });

  it('never loses or duplicates a card', () => {
    const idx = Array.from({ length: 200 }, (_, i) => i);
    const fam = idx.map((i) => (i * 7) % 5);
    const out = constrainedOrder(idx, [], fam);
    expect([...out].sort((a, b) => a - b)).toEqual(idx);
  });
});

describe('introductionOrder', () => {
  it('puts the basics first in the fixed order, then tiers in ascending order', () => {
    const names = ['Zed', 'Blue', 'Red', 'Light Pink', 'Alpha'];
    const tier = [3, 0, 0, 1, 2];
    const { order, missingBasics } = introductionOrder(names, [0.9, 0, 0, 0, 0.1], tier, [0, 1, 2, 3, 4]);
    expect(order).toEqual([2, 1, 3, 4, 0]); // Red, Blue, then T1, T2, T3
    expect(missingBasics).toContain('Yellow');
  });
});

describe('the interleave rule on the provisional deck (DECISIONS.md section 4)', () => {
  const fams = provisional().deck.cards.map((c) => c.fam);

  it('repeats a family seen in the previous 3 cards for at most 0.5% of the cards (the report measured 0.2%)', () => {
    expect(familyRepeatShare(fams)).toBeLessThan(0.005);
  });

  it('has no run of more than 3 cards of one family', () => {
    let longest = 1;
    let run = 1;
    for (let i = 1; i < fams.length; i += 1) {
      run = fams[i] === fams[i - 1] ? run + 1 : 1;
      longest = Math.max(longest, run);
    }
    expect(longest).toBeLessThanOrEqual(3);
  });

  it('stays close to easiest-first: the mean score rank shift is small', () => {
    const { deck, built } = provisional();
    expect(deck.cards.length).toBe(built.cards.length);
    const byTier = new Map<number, number[]>();
    built.cards.forEach((c, pos) => byTier.set(c.tier, [...(byTier.get(c.tier) ?? []), pos]));
    let shift = 0;
    let count = 0;
    for (const [tier, positions] of byTier) {
      if (tier < 2) continue;
      const scores = positions.map((p) => built.cards[p]!.score);
      const ideal = [...scores].sort((a, b) => a - b);
      const idealRank = new Map(ideal.map((s, r) => [s, r]));
      scores.forEach((s, r) => {
        shift += Math.abs(idealRank.get(s)! - r);
        count += 1;
      });
    }
    expect(shift / count).toBeLessThan(5); // the report measured 2.4 places
  });
});
