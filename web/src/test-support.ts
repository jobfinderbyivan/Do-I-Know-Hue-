/** Test-only helpers (never imported by the app): the real deck and a fake key-value store. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildQuizIndex, deckFromFile, type Deck, type DeckFile, type Progress, type QuizIndex } from '@shared/index';
import type { KeyValueStore } from './data/persistence';
import type { SessionStore } from './game/session';

let cached: { deck: Deck; quiz: QuizIndex } | null = null;

/** The shipped deck (web/public/deck.json) and its quiz index, built once per test file. */
export function realDeck(): { deck: Deck; quiz: QuizIndex } {
  if (!cached) {
    // Vitest runs from the repository root (vitest.config.ts); jsdom tests cannot rely on import.meta.url being a file URL.
    const path = resolve(process.cwd(), 'web/public/deck.json');
    const deck = deckFromFile(JSON.parse(readFileSync(path, 'utf8')) as DeckFile);
    cached = { deck, quiz: buildQuizIndex(deck) };
  }
  return cached;
}

/** An in-memory KeyValueStore; set `failGet` / `failSet` to simulate private-mode IndexedDB errors. */
export class FakeKv implements KeyValueStore {
  data = new Map<string, unknown>();
  failGet = false;
  failSet = false;
  sets = 0;
  async get(key: string): Promise<unknown> {
    if (this.failGet) throw new Error('IndexedDB unavailable');
    return this.data.get(key);
  }
  async set(key: string, value: unknown): Promise<void> {
    if (this.failSet) throw new Error('IndexedDB unavailable');
    this.sets += 1;
    this.data.set(key, structuredClone(value));
  }
  async del(key: string): Promise<void> {
    this.data.delete(key);
  }
}

/** A SessionStore that records what was saved. */
export class SpyStore implements SessionStore {
  saved: Progress[] = [];
  scheduled: Progress[] = [];
  flushes = 0;
  async saveNow(p: Progress): Promise<void> {
    this.saved.push(p);
  }
  scheduleSave(p: Progress): void {
    this.scheduled.push(p);
  }
  async flush(): Promise<void> {
    this.flushes += 1;
  }
}
