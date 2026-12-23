import { describe, expect, it } from 'vitest';
import { loadReferenceDeck, makeTinyDeck } from './__fixtures__/reference-deck';
import { hexDistance } from './oklab';
import {
  buildQuizIndex,
  cardDistance,
  checkQuestion,
  COLOR_WORDS,
  FEW_OPTIONS_BELOW_INDEX,
  FLOOR,
  LAST_RESORT_STEP,
  makeQuestion,
  optionCount,
  TIER_RULES,
} from './quiz';
import { rngFromString } from './rng';
import type { Deck, DeckCard, Question } from './types';

const deck = loadReferenceDeck();
const ix = buildQuizIndex(deck);
const seedFor = (id: string, salt = 'q') => rngFromString(`${salt}:${id}`);

function deckOf(cards: Array<Partial<DeckCard> & { name: string; hex: string }>, deckId = 'quiz-test-0001'): Deck {
  return {
    manifest: { schema: 1, deckId, size: cards.length, kind: 'provisional', source: { name: '', url: '', license: '', commit: '', retrievedAt: '' }, families: [], attribution: '' },
    cards: cards.map((c, i) => ({ id: c.id ?? c.hex, tier: 0, fam: i, ...c })),
  };
}

describe('constants from DECISIONS.md section 3', () => {
  it('floor and bands', () => {
    expect(FLOOR).toBe(0.04);
    expect(TIER_RULES.map((r) => [r.lo, r.hi])).toEqual([[0.15, Infinity], [0.12, Infinity], [0.08, 0.25], [0.06, 0.16], [0.045, 0.11], [0.04, 0.07]]);
    expect(TIER_RULES.map((r) => r.differentFamily)).toEqual([true, true, false, false, false, false]);
  });
  it('3 options below introduction index 15, else 4', () => {
    expect(FEW_OPTIONS_BELOW_INDEX).toBe(15);
    expect([0, 14, 15, 4000].map(optionCount)).toEqual([3, 3, 4, 4]);
  });
});

describe('the real 4,447-card deck (reference deck A)', () => {
  const t0 = performance.now();
  const questions: Question[] = deck.cards.map((c) => makeQuestion(ix, deck, c.id, seedFor(c.id)));
  const buildMs = performance.now() - t0;

  it('has the expected size and tier layout', () => {
    expect(deck.cards).toHaveLength(4447);
    expect(deck.cards.slice(0, 11).every((c) => c.tier === 0)).toBe(true);
  });

  it('EVERY card gets a valid question under its tier rules with no widening', () => {
    const bad: string[] = [];
    for (const q of questions) {
      const problems = checkQuestion(ix, q);
      if (problems.length || q.widened || q.widenSteps !== 0) bad.push(`${q.cardId}: widened=${q.widened} ${problems.join('; ')}`);
    }
    expect(bad).toEqual([]);
  });

  it('uses 3 options for the first 15 introduced cards and 4 afterwards, with the correct card among them', () => {
    questions.forEach((q, i) => {
      expect(q.options).toHaveLength(i < 15 ? 3 : 4);
      expect(q.options[q.correctIndex]!.id).toBe(deck.cards[i]!.id);
      expect(q.options[q.correctIndex]!.name).toBe(deck.cards[i]!.name);
      expect(q.hex).toBe(deck.cards[i]!.hex);
      expect(q.tier).toBe(deck.cards[i]!.tier);
    });
  });

  it('keeps every distractor inside its tier band and every pair of options at least 0.04 apart (re-measured from the hex values)', () => {
    for (const q of questions.filter((_, i) => i % 7 === 0)) {
      const target = deck.cards.find((c) => c.id === q.cardId)!;
      const rule = TIER_RULES[target.tier]!;
      const opts = q.options.map((o) => deck.cards.find((c) => c.id === o.id)!);
      for (const o of opts) {
        if (o.id !== target.id) {
          const d = hexDistance(target.hex, o.hex);
          expect(d).toBeGreaterThanOrEqual(Math.max(rule.lo, FLOOR) - 1e-9);
          expect(d).toBeLessThanOrEqual(rule.hi + 1e-9);
          if (target.tier <= 1) expect(o.fam).not.toBe(target.fam);
          expect(o.tier).toBeLessThanOrEqual(target.tier); // distractors come from the same or an easier tier
        }
      }
      for (let a = 0; a < opts.length; a++) for (let b = a + 1; b < opts.length; b++) expect(hexDistance(opts[a]!.hex, opts[b]!.hex)).toBeGreaterThanOrEqual(FLOOR - 1e-9);
    }
  });

  it('almost never needs a soft rule relaxed, and when it does the question says so', () => {
    const relaxed = questions.filter((q) => q.leakGuardRelaxed || q.sharedWordRelaxed);
    console.log(`soft rules relaxed (inside the strict band, flagged on the question): ${relaxed.length} of ${questions.length}`);
    expect(relaxed.length).toBeLessThanOrEqual(10);
    const clean = questions.filter((q) => !q.leakGuardRelaxed && !q.sharedWordRelaxed);
    for (const q of clean) {
      const names = q.options.filter((o) => o.id !== q.cardId).map((o) => o.name.toLowerCase());
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it('the color-word leak guard holds: a target with a color word is never the only option with one', () => {
    // Re-tokenised here on purpose, independent of the index the generator used.
    const hasColor = (name: string) => (name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[a-z]+/g) ?? []).some((w) => COLOR_WORDS.has(w));
    let checked = 0;
    let noColorTargets = 0;
    for (const q of questions) {
      if (q.leakGuardRelaxed) continue;
      const target = q.options[q.correctIndex]!;
      const others = q.options.filter((o) => o.id !== target.id);
      if (hasColor(target.name)) {
        checked++;
        expect(others.some((o) => hasColor(o.name)), target.name).toBe(true);
      } else {
        noColorTargets++;
        expect(others.filter((o) => hasColor(o.name)).length, target.name).toBeLessThanOrEqual(1);
      }
    }
    expect(checked).toBeGreaterThan(500);
    expect(noColorTargets).toBeGreaterThan(500);
  });

  it('the shared-word rule holds: no two distractors share a word that the correct answer lacks', () => {
    const words = (name: string) => new Set(name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[a-z0-9]+/g) ?? []);
    const stop = new Set(['of', 'the', 'and', 'a', 'an', 'in', 'on', 'at', 'to', 'for', 'by', 'with', 'from', 'as', 'is', 'it', 'or']);
    let checked = 0;
    for (const q of questions) {
      if (q.sharedWordRelaxed) continue;
      checked++;
      const target = words(q.options[q.correctIndex]!.name);
      const seen = new Set<string>();
      for (const o of q.options) {
        if (o.id === q.cardId) continue;
        const mine = [...words(o.name)].filter((w) => !target.has(w) && !stop.has(w));
        for (const w of mine) expect(seen.has(w), `${q.options.map((x) => x.name).join(' | ')} share "${w}"`).toBe(false);
        mine.forEach((w) => seen.add(w));
      }
    }
    expect(checked).toBeGreaterThan(4400);
  });

  it('is deterministic for a seed and differs between seeds', () => {
    const sample = deck.cards.filter((_, i) => i % 11 === 0);
    for (const c of sample) {
      expect(makeQuestion(ix, deck, c.id, seedFor(c.id))).toEqual(makeQuestion(ix, deck, c.id, seedFor(c.id)));
    }
    const differing = sample.filter((c) => JSON.stringify(makeQuestion(ix, deck, c.id, seedFor(c.id, 'a'))) !== JSON.stringify(makeQuestion(ix, deck, c.id, seedFor(c.id, 'b'))));
    expect(differing.length).toBeGreaterThan(sample.length * 0.9);
  });

  it('puts the correct answer at each position about equally often (uniform)', () => {
    const counts4 = [0, 0, 0, 0];
    let n4 = 0;
    for (let salt = 0; salt < 4; salt++) {
      for (let i = 15; i < deck.cards.length; i += 2) {
        const c = deck.cards[i]!;
        counts4[makeQuestion(ix, deck, c.id, seedFor(c.id, `pos${salt}`)).correctIndex]!++;
        n4++;
      }
    }
    for (const c of counts4) expect(Math.abs(c / n4 - 0.25)).toBeLessThan(0.02);
    const counts3 = [0, 0, 0];
    for (let salt = 0; salt < 600; salt++) counts3[makeQuestion(ix, deck, deck.cards[12]!.id, seedFor('x', `p3-${salt}`)).correctIndex]!++;
    for (const c of counts3) expect(Math.abs(c / 600 - 1 / 3)).toBeLessThan(0.06);
  });

  it('is fast: well under 5 ms per question (measured)', () => {
    const times: number[] = [];
    for (const c of deck.cards) {
      const s = performance.now();
      makeQuestion(ix, deck, c.id, seedFor(c.id, 'timing'));
      times.push(performance.now() - s);
    }
    times.sort((a, b) => a - b);
    const mean = times.reduce((a, b) => a + b, 0) / times.length;
    const p99 = times[Math.floor(times.length * 0.99)]!;
    console.log(`makeQuestion on ${deck.cards.length} cards: mean ${mean.toFixed(3)} ms, p99 ${p99.toFixed(3)} ms, max ${times[times.length - 1]!.toFixed(3)} ms; first pass incl. warm-up ${buildMs.toFixed(0)} ms total; index build ${(() => { const s = performance.now(); buildQuizIndex(deck); return (performance.now() - s).toFixed(1); })()} ms`);
    expect(mean).toBeLessThan(5);
    expect(p99).toBeLessThan(5);
  });
});

describe('name rules on a controlled deck', () => {
  // 27 colors from the corners, edges and centre of the sRGB cube: far apart, so only the NAME rules decide.
  const cube: string[] = [];
  for (const r of ['00', '80', 'ff']) for (const g of ['00', '80', 'ff']) for (const b of ['00', '80', 'ff']) cube.push(r + g + b);
  const names = [
    'Blue', 'Pastel Blue', 'Corn', 'Acorn', 'Star Dust', 'Stardust', 'Rock', 'Roc', 'River', 'Lamp', 'Quartz', 'Harbor', 'Velvet', 'Meadow', 'Pebble',
    'Quill', 'Saffron', 'Tundra', 'Wicker', 'Zephyr', 'Ember', 'Fjord', 'Glacier', 'Hazel', 'Ivy', 'Jungle', 'Kelp',
  ];
  const d = deckOf(names.map((name, i) => ({ name, hex: cube[i]!, tier: 2, fam: i })));
  const dix = buildQuizIndex(d);
  const id = (name: string) => d.cards.find((c) => c.name === name)!.id;

  it('never puts a word-set superset or subset of the target next to it ("Blue" vs "Pastel Blue")', () => {
    for (let s = 0; s < 300; s++) {
      const q = makeQuestion(dix, d, id('Blue'), seedFor('b', String(s)));
      expect(q.options.map((o) => o.name)).not.toContain('Pastel Blue');
      const q2 = makeQuestion(dix, d, id('Pastel Blue'), seedFor('b', String(s)));
      expect(q2.options.map((o) => o.name)).not.toContain('Blue');
    }
  });

  it('never puts near-identical spellings together ("Corn"/"Acorn", "Star Dust"/"Stardust", "Rock"/"Roc") as target and distractor, or as two distractors', () => {
    const pairs: Array<[string, string]> = [['Corn', 'Acorn'], ['Star Dust', 'Stardust'], ['Rock', 'Roc']];
    for (let s = 0; s < 300; s++) {
      for (const [a, b] of pairs) {
        for (const [t, other] of [[a, b], [b, a]] as const) {
          expect(makeQuestion(dix, d, id(t), seedFor(t, String(s))).options.map((o) => o.name)).not.toContain(other);
        }
      }
      // as two distractors of a third card
      for (const q of [makeQuestion(dix, d, id('River'), seedFor('r', String(s)))]) {
        const names = new Set(q.options.map((o) => o.name));
        for (const [a, b] of pairs) expect(names.has(a) && names.has(b)).toBe(false);
      }
    }
  });

  it('checkQuestion reports a tampered question', () => {
    const q = makeQuestion(dix, d, id('River'), seedFor('r'));
    expect(checkQuestion(dix, q)).toEqual([]);
    const dup: Question = { ...q, options: [q.options[0]!, q.options[0]!, q.options[2]!] };
    expect(checkQuestion(dix, dup).length).toBeGreaterThan(0);
    const bad: Question = { ...q, correctIndex: (q.correctIndex + 1) % q.options.length };
    expect(checkQuestion(dix, bad)).toContain('correctIndex does not point at the target');
  });

  it('a tier-1 card needs distractors from other color families', () => {
    const t1 = deckOf(names.slice(0, 10).map((name, i) => ({ name: `${name}${i}x`, hex: cube[i]!, tier: 1, fam: i < 5 ? 0 : 1 })));
    const tix = buildQuizIndex(t1);
    for (const c of t1.cards.slice(0, 5)) {
      for (let s = 0; s < 50; s++) {
        const q = makeQuestion(tix, t1, c.id, seedFor(c.id, String(s)));
        expect(q.widened).toBe(false);
        for (const o of q.options) if (o.id !== c.id) expect(t1.cards.find((x) => x.id === o.id)!.fam).not.toBe(c.fam);
      }
    }
  });
});

describe('widening is documented and never silent', () => {
  const cube: string[] = [];
  for (const r of ['00', '80', 'ff']) for (const g of ['00', '80', 'ff']) for (const b of ['00', '80', 'ff']) cube.push(r + g + b);

  it('a tier-5 deck whose colors are all far apart needs the "no upper bound" step and says so', () => {
    const d = deckOf(['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel'].map((name, i) => ({ name, hex: [cube[0], cube[26], cube[13], cube[4], cube[22], cube[9], cube[17], cube[2]][i]!, tier: 5, fam: i })));
    const dix = buildQuizIndex(d);
    for (const c of d.cards.slice(0, 5)) {
      const q = makeQuestion(dix, d, c.id, seedFor(c.id));
      expect(q.widened).toBe(true);
      expect(q.widenSteps).toBeGreaterThanOrEqual(1);
      expect(q.widenSteps).toBeLessThan(LAST_RESORT_STEP);
      expect(q.options).toHaveLength(3); // cards at introduction index < 15 get 3 options
      // the floor is never given up before the last resort
      const idx = q.options.map((o) => dix.indexById.get(o.id)!);
      for (let a = 0; a < idx.length; a++) for (let b = a + 1; b < idx.length; b++) expect(cardDistance(dix, idx[a]!, idx[b]!)).toBeGreaterThanOrEqual(FLOOR);
    }
  });

  it('a deck of identical colors reaches the documented last resort without throwing', () => {
    const d = deckOf(['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((name) => ({ name, hex: '336699', tier: 3, id: undefined })).map((c, i) => ({ ...c, id: `00000${i}` })));
    const dix = buildQuizIndex(d);
    const q = makeQuestion(dix, d, '000000', seedFor('same'));
    expect(q.widened).toBe(true);
    expect(q.widenSteps).toBe(LAST_RESORT_STEP);
    expect(q.options).toHaveLength(3);
    expect(new Set(q.options.map((o) => o.id)).size).toBe(3);
  });

  it('a deck smaller than the option count returns as many options as it has', () => {
    const d = makeTinyDeck(2);
    const q = makeQuestion(buildQuizIndex(d), d, d.cards[0]!.id, seedFor('s'));
    expect(q.options).toHaveLength(2);
    const one = makeTinyDeck(1);
    expect(makeQuestion(buildQuizIndex(one), one, one.cards[0]!.id, seedFor('s')).options).toHaveLength(1);
  });

  it('rejects an unknown card id and an index built from a different deck', () => {
    expect(() => makeQuestion(ix, deck, 'nope', seedFor('x'))).toThrow(RangeError);
    const other = makeTinyDeck(20);
    expect(() => makeQuestion(ix, other, other.cards[0]!.id, seedFor('x'))).toThrow(RangeError);
  });
});
