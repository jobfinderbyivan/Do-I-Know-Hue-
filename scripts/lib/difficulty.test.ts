import { describe, expect, it } from 'vitest';
import { assignTiers, combineScore, documentFrequency, isTransparentName, percentileLinear, percentileRank, scoreComponents } from './difficulty';
import { BASIC_ORDER, WEIGHTS } from './vocab';
import { provisional } from './test-support';

describe('percentileLinear (numpy default method)', () => {
  it('interpolates linearly between order statistics', () => {
    // numpy.percentile([1, 2, 3, 4], [25, 50, 75]) == [1.75, 2.5, 3.25]
    expect([0.25, 0.5, 0.75].map((q) => percentileLinear([1, 2, 3, 4], q))).toEqual([1.75, 2.5, 3.25]);
    // numpy.percentile([10, 20, 30, 40, 50], 25) == 20.0
    expect(percentileLinear([10, 20, 30, 40, 50], 0.25)).toBe(20);
    expect(percentileLinear([7], 0.75)).toBe(7);
  });
});

describe('percentileRank', () => {
  it('ranks 0..1 and breaks ties by index', () => {
    expect([...percentileRank([0.3, 0.1, 0.1, 0.9])]).toEqual([2 / 3, 0, 1 / 3, 1]);
    expect([...percentileRank([5])]).toEqual([0]);
  });
});

describe('transparent names (tier T1 rule)', () => {
  it('accepts names made only of color words and modifiers, with at least one color word', () => {
    for (const n of ['Olive', 'Mint', 'Light Pink', 'Dark Orange', 'Pastel Green', 'Hot Magenta', 'Royal Lavender', 'Sky Blue']) expect(isTransparentName(n), n).toBe(true);
  });
  it('rejects names with any other word, and names with only modifiers', () => {
    for (const n of ['Crimson Boy', 'Orange Delight', 'Light Dark', 'Epic Blue', 'Kale', '']) expect(isTransparentName(n), n).toBe(false);
  });
});

describe('score components', () => {
  const names = ['Red', 'Café Au Lait Macchiato Supreme', 'Zzyzx'];
  const df = documentFrequency(['Red', 'Red Rose', 'Dark Red', 'Café Au Lait Macchiato Supreme', 'Zzyzx']);
  const comp = scoreComponents(names, df, [0.01, 0.02, 0.03]);

  it('counts each word once per name when building document frequency', () => {
    expect(df.get('red')).toBe(3);
    expect(df.get('zzyzx')).toBe(1);
    expect(documentFrequency(['Red Red Red']).get('red')).toBe(1);
  });

  it('scores a short, common color word as easy and a long foreign-looking name as hard', () => {
    expect(comp.anchor[0]).toBe(0); // contains "red"
    expect(comp.anchor[2]).toBe(1);
    expect(comp.foreign[1]).toBe(1); // "é"
    expect(comp.foreign[0]).toBe(0);
    expect(comp.length[1]!).toBeGreaterThan(comp.length[0]!);
    expect(comp.rarity[0]!).toBeLessThan(comp.rarity[2]!); // "red" is common, "zzyzx" appears once
    expect(comp.distinct[0]).toBe(1); // smallest nn distance gets rank 0
    expect(comp.distinct[2]).toBe(0);
  });

  it('keeps every term inside [0, 1] and the combined score inside [0, 1]', () => {
    const S = combineScore(comp);
    for (const arr of [comp.length, comp.rarity, comp.anchor, comp.foreign, comp.distinct, S]) {
      for (const v of arr) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
    expect(Object.values(WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
  });
});

describe('tier assignment', () => {
  it('puts the basics in T0 (case-insensitively, once each), transparent names in T1, and splits the rest into quartiles', () => {
    const names = ['Red', 'grey', 'Light Pink', ...Array.from({ length: 8 }, (_, i) => `Thing ${i}`)];
    const S = [0.5, 0.5, 0.5, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8];
    const { tier, cuts } = assignTiers(names, S);
    expect(tier.slice(0, 3)).toEqual([0, 0, 1]);
    expect(tier.slice(3)).toEqual([2, 2, 3, 3, 4, 4, 5, 5]);
    expect(cuts).toHaveLength(3);
  });

  it('does not make a second card with the same basic name a second basic', () => {
    const { tier } = assignTiers(['Red', 'Red', 'Other'], [0.1, 0.2, 0.3]);
    expect(tier[0]).toBe(0);
    expect(tier[1]).toBe(1); // a duplicate "Red" is merely a transparent name
  });

  it('copes with a deck that has no cards left for T2 to T5', () => {
    expect(assignTiers(['Red'], [0.1])).toEqual({ tier: [0], cuts: [] });
  });
});

describe('the provisional deck: basics first and tier sizes (research report sections 2.3 and 2.4)', () => {
  const { deck, built } = provisional();

  it('starts with the 11 basics in exactly the order of DECISIONS.md section 4, all in tier 0', () => {
    expect(deck.cards.slice(0, 11).map((c) => c.name)).toEqual([...BASIC_ORDER]);
    expect(deck.cards.slice(0, 11).every((c) => c.tier === 0)).toBe(true);
    expect(deck.cards.filter((c) => c.tier === 0)).toHaveLength(11);
  });

  it('has 79 transparent names in T1 and quartile tiers 1,089 / 1,089 / 1,089 / 1,090 in T2 to T5', () => {
    expect(built.tierSizes).toEqual([11, 79, 1089, 1089, 1089, 1090]);
    expect(built.tierCuts[0]).toBeCloseTo(0.4692, 3);
    expect(built.tierCuts[1]).toBeCloseTo(0.548, 3);
    expect(built.tierCuts[2]).toBeCloseTo(0.6249, 3);
  });

  it('is ordered by tier: tiers never go down after the basics', () => {
    const tiers = deck.cards.map((c) => c.tier);
    for (let i = 1; i < tiers.length; i += 1) expect(tiers[i]!).toBeGreaterThanOrEqual(tiers[i - 1]!);
  });

  it('starts T1 with the introduction order printed in the report (Olive, Lavender, Peach, Turquoise, Mint)', () => {
    expect(deck.cards.slice(11, 16).map((c) => c.name)).toEqual(['Olive', 'Lavender', 'Peach', 'Turquoise', 'Mint']);
  });
});
