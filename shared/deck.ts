/**
 * Small helpers around the Deck type (docs/DECISIONS.md section 4).
 *
 * The deck file stores cards as compact tuples; the app works with objects. `cards` is already in
 * INTRODUCTION ORDER, so a card's position in the array is its "introduction index".
 */

import type { Deck, DeckCard, DeckFile } from './types';

/** Converts the on-disk deck format (tuples) to a Deck (objects). Does not validate the content. */
export function deckFromFile(file: DeckFile): Deck {
  const cards: DeckCard[] = file.cards.map(([id, name, hex, tier, fam]) => ({ id, name, hex, tier, fam }));
  return { manifest: file.manifest, cards };
}

const indexCache = new WeakMap<Deck, ReadonlyMap<string, number>>();

/**
 * Card id to introduction index. Cached per Deck object (decks are treated as immutable after loading),
 * so the many callers (session, stages, validate) do not each rebuild a 4,447-entry map.
 */
export function deckIndex(deck: Deck): ReadonlyMap<string, number> {
  let map = indexCache.get(deck);
  if (!map) {
    map = new Map(deck.cards.map((c, i) => [c.id, i] as const));
    indexCache.set(deck, map);
  }
  return map;
}

/** The card with this id, or undefined. */
export function cardById(deck: Deck, id: string): DeckCard | undefined {
  const i = deckIndex(deck).get(id);
  return i === undefined ? undefined : deck.cards[i];
}

/** Number of cards in the deck (read from the cards, never hard-coded; DECISIONS section 4). */
export function deckSize(deck: Deck): number {
  return deck.cards.length;
}
