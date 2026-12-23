/**
 * Seeded pseudo-random numbers.
 *
 * WHY: every random choice in the app (distractors, answer positions, tie-breaks in a session) must be
 * reproducible from a seed, so tests are deterministic and a question can be rebuilt after a reload.
 * Nothing in the shared package calls Math.random().
 *
 * mulberry32 is a small, fast, well-known 32-bit generator (public domain). It is NOT cryptographically
 * secure and must never be used for secrets. Its statistical quality is plenty for shuffling quiz options.
 */

/** A random source: returns a float in [0, 1), like Math.random(). */
export type Rng = () => number;

/** mulberry32 generator from a 32-bit integer seed. */
export function mulberry32(seed: number): Rng {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 32-bit FNV-1a hash of a string (over UTF-16 code units). Stable across platforms.
 * Used to turn text seeds and card ids into integers.
 */
export function hash32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** xmur3 string-seeding function: spreads similar strings (for example 'deck:2026-01-01' and 'deck:2026-01-02') far apart. */
function xmur3(text: string): () => number {
  let h = 1779033703 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return h >>> 0;
  };
}

/** Deterministic generator from any string seed, for example `${deckId}:${today}:${cardId}`. */
export function rngFromString(seed: string): Rng {
  return mulberry32(xmur3(seed)());
}

/** Integer in [0, maxExclusive). */
export function int(rng: Rng, maxExclusive: number): number {
  if (!(maxExclusive >= 1)) throw new RangeError('int() needs maxExclusive >= 1');
  return Math.floor(rng() * maxExclusive);
}

/** A uniformly random element. Throws on an empty array. */
export function pick<T>(rng: Rng, items: readonly T[]): T {
  if (items.length === 0) throw new RangeError('pick() needs a non-empty array');
  return items[int(rng, items.length)] as T;
}

/** Fisher-Yates shuffle in place (uniform over all permutations). Returns the same array. */
export function shuffleInPlace<T>(rng: Rng, items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = int(rng, i + 1);
    const tmp = items[i] as T;
    items[i] = items[j] as T;
    items[j] = tmp;
  }
  return items;
}

/** A shuffled copy; the input is not changed. */
export function shuffle<T>(rng: Rng, items: readonly T[]): T[] {
  return shuffleInPlace(rng, items.slice());
}
