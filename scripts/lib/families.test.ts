import { describe, expect, it } from 'vitest';
import { FAMILIES, classifyFamily, familyIndex, type Family } from './families';
import { hexToOklab, oklabToOklch } from './oklab';
import { provisional } from './test-support';

const family = (hex: string): Family => classifyFamily(oklabToOklch(hexToOklab(hex)));

describe('13-family classifier (research report section 3.1)', () => {
  it('has the 13 families in the manifest order of DECISIONS.md section 4', () => {
    expect([...FAMILIES]).toEqual(['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'magenta', 'pink', 'brown', 'white', 'grey', 'black']);
  });

  it('classifies the 11 basics (as they are spelled in the dataset) into their own families', () => {
    const cases: [string, Family][] = [
      ['#ff0000', 'red'], ['#0000ff', 'blue'], ['#ffff00', 'yellow'], ['#00ff00', 'green'], ['#ffa500', 'orange'], ['#800080', 'purple'],
      ['#ffc0cb', 'pink'], ['#000000', 'black'], ['#ffffff', 'white'], ['#653700', 'brown'], ['#808080', 'grey'],
    ];
    for (const [hex, fam] of cases) expect(family(hex), hex).toBe(fam);
  });

  it('classifies a few other well-known colors', () => {
    expect(family('#06c2ac')).toBe('teal'); // Turquoise
    expect(family('#ff00ff')).toBe('magenta');
    expect(family('#4b0082')).toBe('purple'); // Indigo
    expect(family('#808010')).toBe('green'); // Olive
  });

  it('treats low chroma as neutral and lets lightness choose white, grey or black', () => {
    expect(family('#f2f2f2')).toBe('white');
    expect(family('#777777')).toBe('grey');
    expect(family('#1a1a1a')).toBe('black');
  });

  it('uses every family at least once in the built deck, and every card has a valid index', () => {
    const { deck } = provisional();
    const used = new Set(deck.cards.map((c) => c.fam));
    expect(used.size).toBe(13);
    expect(deck.cards.every((c) => Number.isInteger(c.fam) && c.fam >= 0 && c.fam < 13)).toBe(true);
    expect(familyIndex('black')).toBe(12);
  });

  it('matches the family counts of Deck A in the research report (section 3.2)', () => {
    const counts = new Array<number>(13).fill(0);
    for (const c of provisional().deck.cards) counts[c.fam]! += 1;
    expect(counts).toEqual([698, 265, 276, 501, 183, 455, 303, 45, 152, 578, 305, 591, 95]);
  });
});
