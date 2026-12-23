/**
 * Loads the deck (docs/DECISIONS.md section 4). The file is `/deck.json`; the service worker serves it
 * stale-while-revalidate, so a second visit is instant and works offline.
 */

import { deckFromFile, type Deck, type DeckFile } from '@shared/index';

/** Cheap structural check: enough to fail loudly on a wrong file, not a full validation. */
export function isDeckFile(value: unknown): value is DeckFile {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Partial<DeckFile>;
  const m = v.manifest;
  return (
    typeof m === 'object' &&
    m !== null &&
    m.schema === 1 &&
    typeof m.deckId === 'string' &&
    Array.isArray(m.families) &&
    Array.isArray(v.cards) &&
    v.cards.length > 0 &&
    v.cards.length === m.size
  );
}

export async function loadDeck(fetcher: typeof fetch = fetch, url = '/deck.json'): Promise<Deck> {
  const response = await fetcher(url);
  if (!response.ok) throw new Error(`deck.json: HTTP ${response.status}`);
  const json: unknown = await response.json();
  if (!isDeckFile(json)) throw new Error('deck.json: unexpected format');
  return deckFromFile(json);
}
