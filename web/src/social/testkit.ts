/**
 * Helpers for the unit tests of the social features (nothing in the app imports this file).
 */
import { createProgress, type CardState, type Deck, type Progress } from '@shared/index';
import type { StorageLike } from './credentials';

export const TODAY = '2026-12-23';

export function tinyDeck(n = 6): Deck {
  const cards = Array.from({ length: n }, (_, i) => {
    const hex = (0x203040 + i * 0x0a0b0c).toString(16).padStart(6, '0');
    return { id: hex, name: `Color ${i + 1}`, hex, tier: i < 2 ? 0 : 1, fam: i % 3 };
  });
  return {
    manifest: {
      schema: 1,
      deckId: 'testdeck0001',
      size: n,
      kind: 'provisional',
      source: { name: 'test', url: '', license: 'MIT', commit: '', retrievedAt: '' },
      families: ['red', 'green', 'blue'],
      attribution: '',
    },
    cards,
  };
}

export function cardState(over: Partial<CardState> = {}): CardState {
  return { streak: 1, best: 1, first: '2026-12-01', last: '2026-12-20', due: '2026-12-22', longestGap: 0, wrong: 0, ...over };
}

/** Progress with the given card states keyed by deck index. */
export function progressWith(deck: Deck, byIndex: Record<number, Partial<CardState>>, today = TODAY): Progress {
  const p = createProgress(deck, '2026-11-01');
  const cards: Record<string, CardState> = {};
  for (const [i, over] of Object.entries(byIndex)) {
    const c = deck.cards[Number(i)];
    if (c) cards[c.id] = cardState(over);
  }
  p.cards = cards;
  p.introduced = Object.keys(cards).length;
  p.stats = { answers: 40, correct: 34, dayStreak: 3, longestDayStreak: 5, lastPlayedOn: today };
  return p;
}

/** Every card at best 5 with a 16 day memory span and Level 3 latched: the player may export a badge. */
export function level3Progress(deck: Deck): Progress {
  const byIndex: Record<number, Partial<CardState>> = {};
  deck.cards.forEach((_, i) => {
    byIndex[i] = { streak: 5, best: 5, longestGap: 16 };
  });
  const p = progressWith(deck, byIndex);
  p.levelsReached = { level1: '2026-11-20', level2: '2026-12-01', level3: '2026-12-20' };
  return p;
}

/** In-memory Storage whose operations can be made to throw. */
export function memoryStorage(opts: { failGet?: boolean; failSet?: boolean; failRemove?: boolean } = {}): StorageLike & { data: Map<string, string>; fail: typeof opts } {
  const data = new Map<string, string>();
  const fail = { ...opts };
  return {
    data,
    fail,
    getItem(k) {
      if (fail.failGet) throw new Error('storage blocked');
      return data.get(k) ?? null;
    },
    setItem(k, v) {
      if (fail.failSet) throw new Error('quota exceeded');
      data.set(k, v);
    },
    removeItem(k) {
      if (fail.failRemove) throw new Error('storage blocked');
      data.delete(k);
    },
  };
}

export function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}
