/**
 * The active deck as the server needs it: id, size, the set of valid card ids (docs/DECISIONS.md section 9:
 * "The server reads dist/web/deck.json at startup for the active deckId, size and the set of valid card ids").
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildBadgeData, createProgress, deckFromFile, type Deck, type DeckFile } from '@shared';

export interface ServerDeck {
  deck: Deck;
  deckId: string;
  size: number;
  ids: ReadonlySet<string>;
  /** Honest default deck name from shared/badge.ts, for example "Provisional deck, 4,447 colors". Never says "official". */
  name: string;
}

export function toServerDeck(deck: Deck): ServerDeck {
  if (deck.cards.length === 0) throw new Error('The deck has no cards.');
  if (deck.manifest.size !== deck.cards.length) {
    throw new Error(`deck.json says size ${deck.manifest.size} but holds ${deck.cards.length} cards.`);
  }
  const ids = new Set(deck.cards.map((c) => c.id));
  if (ids.size !== deck.cards.length) throw new Error('deck.json holds duplicate card ids.');
  // buildBadgeData derives the deck name, so the wording (and the rule that "official" is stripped) stays in one place.
  const name = buildBadgeData(createProgress(deck, '2026-01-01'), deck, { displayName: 'x', verified: true }).deckName;
  return { deck, deckId: deck.manifest.deckId, size: deck.cards.length, ids, name };
}

/** Reads `<staticDir>/deck.json`, falling back to web/public/deck.json (development, before the web build exists). */
export function loadDeckFile(staticDir: string, cwd: string = process.cwd()): { deck: Deck; path: string } {
  const candidates = [join(staticDir, 'deck.json'), resolve(cwd, 'web/public/deck.json')];
  const path = candidates.find((c) => existsSync(c));
  if (!path) throw new Error(`deck.json not found (looked in ${candidates.join(' and ')}). Run \`npm run build\` first.`);
  const file = JSON.parse(readFileSync(path, 'utf8')) as DeckFile;
  if (!file?.manifest?.deckId || !Array.isArray(file.cards)) throw new Error(`${path} is not a deck file.`);
  return { deck: deckFromFile(file), path };
}
