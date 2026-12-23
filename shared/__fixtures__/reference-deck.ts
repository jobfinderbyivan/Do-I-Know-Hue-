/**
 * TEST-ONLY helper: loads the research deck (data/reference/deckA.python.json) as a Deck. It uses Node's fs, so
 * it must never be imported from non-test code (the shared package itself is free of Node APIs).
 *
 * File format: { families: string[], cards: [name, hexNoHash, tier, familyIndex][] }, already in introduction
 * order. The hex is used as the card id (it is unique in this deck).
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { Deck } from '../types';

interface PythonDeck {
  families: string[];
  cards: Array<[string, string, number, number]>;
}

let cached: Deck | undefined;

export function loadReferenceDeck(): Deck {
  if (cached) return cached;
  const here = dirname(fileURLToPath(import.meta.url));
  const raw = JSON.parse(readFileSync(join(here, '../../data/reference/deckA.python.json'), 'utf8')) as PythonDeck;
  const cards = raw.cards.map(([name, hex, tier, fam]) => ({ id: hex, name, hex, tier, fam }));
  cached = {
    manifest: {
      schema: 1,
      deckId: 'ref-deck-a-01',
      size: cards.length,
      kind: 'provisional',
      source: { name: 'color-name-list', url: '', license: 'MIT', commit: '', retrievedAt: '' },
      families: raw.families,
      attribution: '',
    },
    cards,
  };
  return cached;
}

/**
 * A small synthetic deck for fast unit tests: n cards with ids '100000', '100001' ... (valid card-id shape),
 * tier 0 for the first `basics` cards and tier 1 afterwards (the hex equals the id, so colors are arbitrary).
 */
export function makeTinyDeck(n: number, deckId = 'tiny-deck-0001', basics = 3): Deck {
  const cards = Array.from({ length: n }, (_, i) => {
    const id = (0x100000 + i).toString(16);
    return { id, name: `Card ${i}`, hex: id, tier: i < basics ? 0 : 1, fam: i % 13 };
  });
  return {
    manifest: { schema: 1, deckId, size: n, kind: 'provisional', source: { name: '', url: '', license: '', commit: '', retrievedAt: '' }, families: [], attribution: '' },
    cards,
  };
}

/** The first `n` cards of the reference deck as their own deck (a realistic small deck with the 11 basics first). */
export function referenceSubDeck(n: number, deckId = 'ref-sub-0001'): Deck {
  const full = loadReferenceDeck();
  return { manifest: { ...full.manifest, deckId, size: n }, cards: full.cards.slice(0, n) };
}
