/**
 * PARITY CHECK: the TypeScript pipeline against the verified Python reference (data/reference/deckA.python.json,
 * format {families, cards: [[name, hex, tier, familyIndex]]}).
 *
 * The Python pipeline produced the numbers in docs/research/data-and-ordering.md. This test proves the port reproduces
 * them. The thresholds allow for tiny floating-point differences between numpy and V8 (cbrt, pow, hypot may differ in the
 * last bit) that could flip a near-tie; the card SET must match exactly.
 *
 * Measured at the time of writing: 4,447 of 4,447 positions, tiers and families identical (100%).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ROOT, provisional } from './lib/test-support';

interface Reference {
  families: string[];
  cards: [name: string, hex: string, tier: number, fam: number][];
}
const ref = JSON.parse(readFileSync(`${ROOT}data/reference/deckA.python.json`, 'utf8')) as Reference;

/** Largest share of cards allowed to differ. DECISIONS: investigate anything above 0.5%. */
const MAX_DIFFERENT_SHARE = 0.005;

describe('parity with the Python reference (deckA.python.json)', () => {
  const { deck } = provisional();
  const n = ref.cards.length;
  const key = (name: string, hex: string): string => `${name}\u0000${hex}`;

  it('uses the same 13 families in the same order', () => {
    expect(deck.manifest.families).toEqual(ref.families);
  });

  it('contains exactly the same card set (name and hex), nothing more and nothing less', () => {
    expect(deck.cards.length).toBe(n);
    const mine = new Set(deck.cards.map((c) => key(c.name, c.hex)));
    const theirs = new Set(ref.cards.map(([name, hex]) => key(name, hex)));
    expect([...theirs].filter((k) => !mine.has(k))).toEqual([]);
    expect([...mine].filter((k) => !theirs.has(k))).toEqual([]);
  });

  it(`puts at least ${100 - MAX_DIFFERENT_SHARE * 100}% of the cards in the identical introduction position`, () => {
    let same = 0;
    ref.cards.forEach(([name, hex], i) => {
      const c = deck.cards[i]!;
      if (c.name === name && c.hex === hex) same += 1;
    });
    console.log(`parity: ${same}/${n} positions identical (${((100 * same) / n).toFixed(3)}%)`);
    expect(same / n).toBeGreaterThanOrEqual(1 - MAX_DIFFERENT_SHARE);
  });

  it(`gives at least ${100 - MAX_DIFFERENT_SHARE * 100}% of the cards the identical tier and the identical family (compared card by card)`, () => {
    const mine = new Map(deck.cards.map((c) => [key(c.name, c.hex), c]));
    let tierSame = 0;
    let famSame = 0;
    for (const [name, hex, tier, fam] of ref.cards) {
      const c = mine.get(key(name, hex));
      if (c?.tier === tier) tierSame += 1;
      if (c?.fam === fam) famSame += 1;
    }
    console.log(`parity: tier ${((100 * tierSame) / n).toFixed(3)}% identical, family ${((100 * famSame) / n).toFixed(3)}% identical`);
    expect(tierSame / n).toBeGreaterThanOrEqual(1 - MAX_DIFFERENT_SHARE);
    expect(famSame / n).toBeGreaterThanOrEqual(1 - MAX_DIFFERENT_SHARE);
  });

  it('agrees with the tier and family at every position too (not only by card identity)', () => {
    let tierSame = 0;
    let famSame = 0;
    ref.cards.forEach(([, , tier, fam], i) => {
      if (deck.cards[i]!.tier === tier) tierSame += 1;
      if (deck.cards[i]!.fam === fam) famSame += 1;
    });
    expect(tierSame / n).toBeGreaterThanOrEqual(1 - MAX_DIFFERENT_SHARE);
    expect(famSame / n).toBeGreaterThanOrEqual(1 - MAX_DIFFERENT_SHARE);
  });

  it('reproduces the tier cut points recorded in deckA.provenance.json to 1e-9', () => {
    const prov = JSON.parse(readFileSync(`${ROOT}data/reference/deckA.provenance.json`, 'utf8')) as { tier_cuts_T2_T5_on_S: number[]; counts: { hygiene_dropped: number; deckA: number } };
    const { built } = provisional();
    built.tierCuts.forEach((c, i) => expect(Math.abs(c - prov.tier_cuts_T2_T5_on_S[i]!)).toBeLessThan(1e-9));
    expect(built.thinning.after).toBe(prov.counts.deckA);
  });
});
