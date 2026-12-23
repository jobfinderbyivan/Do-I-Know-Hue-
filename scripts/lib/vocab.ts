/**
 * Word lists and constants of the ordering pipeline (docs/DECISIONS.md section 4, "Ordering").
 *
 * Everything here is JUDGMENT, not measurement: there is no human response data to fit it against
 * (docs/research/data-and-ordering.md section 2.7). It is kept in one file so a reviewer can read and change it.
 */

/** The 11 basic color names. Compared case-insensitively; the canonical spelling is the one listed here. */
export const BASIC = ['Red', 'Blue', 'Yellow', 'Green', 'Orange', 'Purple', 'Pink', 'Brown', 'Black', 'White', 'Grey'] as const;

/**
 * Order in which the 11 basics are introduced and in which they fill tier T0 (DECISIONS.md section 4): the user named
 * Red, Blue, Yellow, Green first; the rest is rainbow continuation, then neutrals and earth tones.
 */
export const BASIC_ORDER = ['Red', 'Blue', 'Yellow', 'Green', 'Orange', 'Purple', 'Pink', 'Black', 'White', 'Brown', 'Grey'] as const;

const BASIC_BY_KEY: ReadonlyMap<string, string> = new Map(BASIC.map((b) => [b.toLowerCase(), b]));

/** The canonical basic name for `name` ("grey" gives "Grey"), or undefined when `name` is not one of the 11 basics. */
export function basicName(name: string): string | undefined {
  return BASIC_BY_KEY.get(name.trim().toLowerCase());
}

/** Words ignored when finding a name's rarest word. */
export const STOP: ReadonlySet<string> = new Set(['of', 'the', 'and', 'a', 'an', 'in', 'on', 'at', 'to', 'for', 'by', 'with', 'from', 'as', 'is', 'it', 'or']);

/** Secondary "everyone knows this color word" lexicon (JUDGMENT). Used as a familiarity anchor and by the T1 rule. */
export const SECONDARY: ReadonlySet<string> = new Set([
  'violet', 'indigo', 'cyan', 'magenta', 'teal', 'turquoise', 'navy', 'gold', 'silver', 'lime', 'maroon', 'beige', 'lavender', 'coral',
  'salmon', 'ivory', 'olive', 'tan', 'khaki', 'peach', 'mint', 'rose', 'cream', 'lemon', 'gray', 'aqua', 'crimson', 'scarlet', 'amber',
  'lilac', 'mauve', 'plum', 'charcoal', 'azure',
]);

/** Words that only modify a color word ("Light Blue", "Hot Pink"); used by the T1 "transparent name" rule. */
export const MODIFIERS: ReadonlySet<string> = new Set([
  'light', 'dark', 'deep', 'bright', 'pale', 'dusty', 'soft', 'hot', 'baby', 'royal', 'sky', 'vivid', 'medium', 'pastel', 'forest', 'sea',
]);

/** Lowercase basic color words plus the American spelling "gray". */
export const BASIC_LOWER: ReadonlySet<string> = new Set([...BASIC.map((b) => b.toLowerCase()), 'gray']);

/** Difficulty score weights (JUDGMENT): S = 0.20 length + 0.25 rarity + 0.20 anchor + 0.10 foreign + 0.25 distinct. */
export const WEIGHTS = { length: 0.2, rarity: 0.25, anchor: 0.2, foreign: 0.1, distinct: 0.25 } as const;

/** Greedy perceptual thinning distance in Oklab: upstream's own "nearly identical" threshold (research report section 1.3). */
export const THIN_DELTA = 0.005;

/** Interleave rule (DECISIONS.md section 4): never repeat a family seen in the previous MEMORY cards; look ahead WINDOW cards. */
export const INTERLEAVE_MEMORY = 3;
export const INTERLEAVE_WINDOW = 60;
