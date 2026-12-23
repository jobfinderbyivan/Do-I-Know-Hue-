/**
 * Data hygiene: the editable drop list, and the heuristic word lists that found it.
 *
 * Two layers, on purpose:
 *  1. `data/source/hygiene-drops.json` is the DECISION. It is a plain list of names a human reviewed and wants out of
 *     the deck. The build only ever drops names that are on that list, so every removal is visible and editable.
 *  2. The word lists below are a HEURISTIC (docs/research/data-and-ordering.md section 6): whole-token matching,
 *     a small hand-written list, not exhaustive, with false positives and false negatives. They are used to (a) prove
 *     that the drop list matches what the research found, and (b) warn about suspicious names in a new source
 *     (the register) without silently deleting anything.
 */

import { readFileSync } from 'node:fs';
import { nameKey, stripDiacritics, tokens } from './text';

/** category to tokens. DROP categories are the first two; the rest only flag names for human review. */
export const WORDLIST: Record<string, ReadonlySet<string>> = {
  slur_or_hate: new Set(['nigger', 'nigga', 'negro', 'negroid', 'chink', 'gook', 'spic', 'wetback', 'kike', 'paki', 'gypsy', 'gypsies', 'redskin', 'redskins', 'squaw', 'eskimo', 'mulatto', 'jap', 'darkie', 'halfbreed', 'retard', 'retarded', 'spastic', 'cripple', 'tranny', 'fag', 'faggot', 'dyke', 'nazi', 'nazis', 'hitler', 'swastika', 'kkk']),
  sexual_or_vulgar: new Set(['fuck', 'fucking', 'shit', 'bitch', 'cunt', 'whore', 'slut', 'porn', 'porno', 'sex', 'sexy', 'orgasm', 'erotic', 'bondage', 'stripper', 'penis', 'vagina', 'pussy', 'tits', 'boob', 'boobs', 'nipple', 'nipples', 'genital', 'genitals', 'semen', 'sperm', 'cock', 'dick', 'ass', 'arse', 'anal', 'horny', 'naked']),
  crude_bodily: new Set(['poop', 'poo', 'turd', 'vomit', 'puke', 'barf', 'booger', 'boogers', 'snot', 'fart', 'diarrhea', 'feces', 'pee', 'piss', 'bile', 'pus', 'scab', 'zit', 'pimple', 'dung', 'slime']),
  violence_death: new Set(['suicide', 'murder', 'murderer', 'kill', 'killer', 'dead', 'death', 'corpse', 'blood', 'bloody', 'gun', 'bomb', 'war', 'terrorist', 'jihad', 'rape', 'rapist', 'massacre', 'genocide', 'gore', 'grave', 'funeral', 'cancer', 'overdose']),
  demographic_or_skin: new Set(['nude', 'flesh', 'skin', 'caucasian', 'ethnic', 'asian', 'oriental', 'indian', 'native', 'aboriginal', 'tribal']),
};

/** Categories whose hits count as "probably drop" (the rest are review-only). */
export const DROP_CATEGORIES = ['slur_or_hate', 'sexual_or_vulgar'] as const;

/** Brand-like phrases: review flags only ("apple" and "tiffany" have ordinary meanings). */
export const BRAND_SUBSTR = ['coca cola', 'coca-cola', 'pantone', 'crayola', 'benjamin moore', 'sherwin', 'starbucks', 'facebook', 'pepsi', 'lego', 'ferrari', 'tiffany', 'barbie', 'nutella', 'ikea', 'apple', 'google', 'microsoft', 'nintendo', 'pokemon', 'disney', 'harley', 'lamborghini', 'hermes', 'gucci', 'nike', 'adidas', 'tesla', 'spotify', 'twitter', 'instagram'];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Heuristic hits for one name: category to matched tokens (plus `brand_review` for brand phrases). Whole tokens only. */
export function wordlistHits(name: string): Record<string, string[]> {
  const tk = new Set(tokens(name));
  const lname = stripDiacritics(name).toLowerCase();
  const hits: Record<string, string[]> = {};
  for (const [cat, words] of Object.entries(WORDLIST)) {
    const found = [...tk].filter((t) => words.has(t)).sort();
    if (found.length > 0) hits[cat] = found;
  }
  const brands = BRAND_SUBSTR.filter((b) => new RegExp(`\\b${escapeRegExp(b)}\\b`).test(lname));
  if (brands.length > 0) hits.brand_review = brands;
  return hits;
}

/** True when the heuristic would drop this name (a slur or a vulgar token). */
export function heuristicDropHit(name: string): boolean {
  const hits = wordlistHits(name);
  return DROP_CATEGORIES.some((c) => (hits[c]?.length ?? 0) > 0);
}

export interface HygieneEntry {
  name: string;
  reason: string;
}
export interface HygieneFile {
  schema: 1;
  note?: string;
  drop: HygieneEntry[];
  reviewedAndKept: HygieneEntry[];
}

/** Read and validate data/source/hygiene-drops.json. */
export function loadHygieneFile(path: string): HygieneFile {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<HygieneFile>;
  const check = (list: unknown, label: string): HygieneEntry[] => {
    if (!Array.isArray(list)) throw new Error(`${path}: "${label}" must be an array`);
    return list.map((e, i) => {
      const entry = e as Partial<HygieneEntry>;
      if (typeof entry.name !== 'string' || entry.name === '') throw new Error(`${path}: ${label}[${i}].name must be a non-empty string`);
      return { name: entry.name, reason: typeof entry.reason === 'string' ? entry.reason : '' };
    });
  };
  if (raw.schema !== 1) throw new Error(`${path}: unsupported schema ${String(raw.schema)}`);
  return { schema: 1, ...(raw.note !== undefined ? { note: raw.note } : {}), drop: check(raw.drop, 'drop'), reviewedAndKept: check(raw.reviewedAndKept ?? [], 'reviewedAndKept') };
}

export interface HygieneResult<T> {
  kept: T[];
  dropped: T[];
  /** Names on the drop list that matched no record (useful: a typo in the list would otherwise pass silently). */
  unmatched: string[];
}

/** Remove records whose name is on the drop list (matched case-insensitively, whitespace-normalized). */
export function applyHygieneDrops<T extends { name: string }>(records: readonly T[], drops: readonly HygieneEntry[]): HygieneResult<T> {
  const dropKeys = new Map(drops.map((d) => [nameKey(d.name), d.name]));
  const matched = new Set<string>();
  const kept: T[] = [];
  const dropped: T[] = [];
  for (const r of records) {
    const k = nameKey(r.name);
    if (dropKeys.has(k)) {
      dropped.push(r);
      matched.add(k);
    } else kept.push(r);
  }
  const unmatched = [...dropKeys].filter(([k]) => !matched.has(k)).map(([, original]) => original);
  return { kept, dropped, unmatched };
}
