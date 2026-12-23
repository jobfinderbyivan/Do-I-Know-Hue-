/**
 * The question generator: "show a color, pick its name" (docs/DECISIONS.md section 3; the evidence is in
 * docs/research/data-and-ordering.md sections 4 and 5).
 *
 * WHAT MAKES A GOOD QUESTION
 *  - Number of options: 3 while the card's introduction index is below 15 (the 11 basics and the first 4
 *    "transparent" names), 4 afterwards. Chance accuracy is 33.3% and then 25% (CALCULATED).
 *  - Distractors come from the cards of the same or an easier tier ("names the learner has met or is meeting").
 *  - Distance bands in Oklab from the target, getting tighter with each tier (JUDGMENT): T0 at least 0.15, T1 at
 *    least 0.12 and a different color family, T2 0.08 to 0.25, T3 0.06 to 0.16, T4 0.045 to 0.11, T5 0.04 to 0.07.
 *  - Floor: every pair of options (target-to-option and option-to-option) is at least 0.04 apart, because two
 *    colors closer than about one just-noticeable difference (0.02) look identical.
 *  - Rejection rules: no option whose word set is a subset or superset of the target's ("Blue" next to "Pastel
 *    Blue"); no option within edit distance 1 of another option's normalised spelling ("Acorn"/"Corn", "Star
 *    Dust"/"Stardust"); never two options with the same normalised name.
 *  - Two soft rules that remove ways to guess without knowing the color: the COLOR-WORD LEAK GUARD (when the
 *    target's name contains a color word, at least one distractor does too; when it does not, at most one does)
 *    and the SHARED-WORD rule (two distractors may not share a word that the correct answer lacks, otherwise
 *    the odd one out is the answer). Section 4.4.4 of the research proposed the shared-word fix but did not
 *    re-measure it; the test in quiz.test.ts measures that every card in the real deck can satisfy it.
 *  - The correct option's position is uniformly random (a Fisher-Yates shuffle of the finished option list).
 *
 * NEVER WIDEN SILENTLY. When no valid set of distractors exists, the generator relaxes things in this fixed,
 * documented ladder, and every step is reported on the Question (`widened`, `widenSteps`, and the two relaxed
 * flags):
 *    1. soft rules first: the strict band is tried with the leak guard and shared-word rule, then without them
 *       (`leakGuardRelaxed` / `sharedWordRelaxed` say which rule the final options actually violate);
 *    2. widening steps 1 to 3: lower bound x 0.85 per step (never below the 0.04 floor), upper bound x 1.3 per
 *       step (the research procedure, section 4.3);
 *    3. step 4: no upper bound, lower bound = floor;
 *    4. step 5: also drop the "different family" rule (T0 and T1);
 *    5. step 6, last resort for degenerate decks only: any other cards.
 * `widened` is true for every step from 1 up. The real 4,447-card deck needs none of this (tested).
 *
 * PERFORMANCE. buildQuizIndex() does the per-deck work once (Oklab coordinates, word sets, spelling keys,
 * tier pools). A question then scans one pool (at most the deck size) with three subtractions per card, and only
 * runs the expensive name tests on cards that already passed the distance band. Measured in quiz.test.ts.
 */

import { hexToOklab } from './oklab';
import { shuffleInPlace, type Rng } from './rng';
import type { Deck, Question, QuestionOption } from './types';

// ---------------------------------------------------------------------------------------------------------
// Constants (section 3)
// ---------------------------------------------------------------------------------------------------------

/** Minimum Oklab distance between any two options (2 x the 0.02 just-noticeable difference; JUDGMENT). */
export const FLOOR = 0.04;
/** Cards with an introduction index below this get FEW_OPTIONS options (section 3). */
export const FEW_OPTIONS_BELOW_INDEX = 15;
export const FEW_OPTIONS = 3;
export const MANY_OPTIONS = 4;
/** Band widening (data-and-ordering.md 4.3): lower bound x 0.85, upper bound x 1.3, at most 3 times. */
export const MAX_BAND_WIDENINGS = 3;
export const BAND_LOWER_FACTOR = 0.85;
export const BAND_UPPER_FACTOR = 1.3;
/** Highest widening step (see the ladder in the header comment). */
export const LAST_RESORT_STEP = 6;

export interface TierRule {
  /** Smallest allowed Oklab distance from the target to a distractor. */
  lo: number;
  /** Largest allowed distance (Infinity = none). */
  hi: number;
  /** Distractors must come from a different color family than the target. */
  differentFamily: boolean;
}

/** Bands by tier, T0 to T5 (section 3). */
export const TIER_RULES: readonly TierRule[] = [
  { lo: 0.15, hi: Infinity, differentFamily: true },
  { lo: 0.12, hi: Infinity, differentFamily: true },
  { lo: 0.08, hi: 0.25, differentFamily: false },
  { lo: 0.06, hi: 0.16, differentFamily: false },
  { lo: 0.045, hi: 0.11, differentFamily: false },
  { lo: FLOOR, hi: 0.07, differentFamily: false },
];

function tierRule(tier: number): TierRule {
  return TIER_RULES[Math.min(Math.max(0, tier | 0), TIER_RULES.length - 1)] as TierRule;
}

/** Number of options for the card at this introduction index. */
export function optionCount(introIndex: number): number {
  return introIndex < FEW_OPTIONS_BELOW_INDEX ? FEW_OPTIONS : MANY_OPTIONS;
}

// ---------------------------------------------------------------------------------------------------------
// Name handling
// ---------------------------------------------------------------------------------------------------------

/** Words that carry no color information; ignored when comparing names (same list as the research code). */
const STOP_WORDS = new Set(['of', 'the', 'and', 'a', 'an', 'in', 'on', 'at', 'to', 'for', 'by', 'with', 'from', 'as', 'is', 'it', 'or']);

/** Everyday color words (the 11 basics plus a secondary list, as in the research code). Used by the color-word leak guard. */
export const COLOR_WORDS: ReadonlySet<string> = new Set([
  'red', 'blue', 'yellow', 'green', 'orange', 'purple', 'pink', 'brown', 'black', 'white', 'grey', 'gray',
  'violet', 'indigo', 'cyan', 'magenta', 'teal', 'turquoise', 'navy', 'gold', 'silver', 'lime', 'maroon', 'beige',
  'lavender', 'coral', 'salmon', 'ivory', 'olive', 'tan', 'khaki', 'peach', 'mint', 'rose', 'cream', 'lemon', 'aqua',
  'crimson', 'scarlet', 'amber', 'lilac', 'mauve', 'plum', 'charcoal', 'azure',
]);

function stripDiacritics(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '');
}

/** Lower-case alphanumeric words of a name, diacritics removed. */
function tokenize(name: string): string[] {
  return stripDiacritics(name).toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

/** Word set used by the subset/superset and shared-word rules (stop words removed unless nothing is left). */
function wordSet(name: string, key: string): ReadonlySet<string> {
  const tokens = tokenize(name);
  const kept = tokens.filter((t) => !STOP_WORDS.has(t));
  const words = kept.length > 0 ? kept : tokens;
  return new Set(words.length > 0 ? words : [key || name]);
}

/** Aggressive spelling key: lower-case, diacritics removed, '&' as 'and', only letters and digits (as research norm_key). */
function spellingKey(name: string): string {
  return stripDiacritics(name).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]/g, '');
}

/** True when the two (different) strings are exactly one insertion, deletion or substitution apart. */
function withinOneEdit(a: string, b: string): boolean {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  if (i === la && i === lb) return false; // identical: handled by the same-name rule
  if (la === lb) return a.slice(i + 1) === b.slice(i + 1);
  return la < lb ? a.slice(i) === b.slice(i + 1) : a.slice(i + 1) === b.slice(i);
}

function isSubset(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size > b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

// ---------------------------------------------------------------------------------------------------------
// The per-deck index
// ---------------------------------------------------------------------------------------------------------

/** Everything cheap to precompute about a deck. Build once with buildQuizIndex() and reuse for every question. */
export interface QuizIndex {
  readonly deckId: string;
  readonly size: number;
  readonly ids: readonly string[];
  readonly names: readonly string[];
  readonly tier: Uint8Array;
  readonly fam: Int16Array;
  /** Oklab coordinates, three numbers per card (L, a, b). */
  readonly lab: Float64Array;
  /** Spelling key per card (see spellingKey). */
  readonly keys: readonly string[];
  /** Word set per card (see wordSet). */
  readonly words: readonly ReadonlySet<string>[];
  /** 1 when the name contains an everyday color word. */
  readonly colorWord: Uint8Array;
  /** `pools[t]` = indices of all cards with tier <= t, ascending. */
  readonly pools: readonly Int32Array[];
  readonly indexById: ReadonlyMap<string, number>;
}

export function buildQuizIndex(deck: Deck): QuizIndex {
  const n = deck.cards.length;
  const ids: string[] = new Array(n);
  const names: string[] = new Array(n);
  const keys: string[] = new Array(n);
  const words: ReadonlySet<string>[] = new Array(n);
  const tier = new Uint8Array(n);
  const fam = new Int16Array(n);
  const colorWord = new Uint8Array(n);
  const lab = new Float64Array(n * 3);
  const indexById = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const c = deck.cards[i]!;
    ids[i] = c.id;
    names[i] = c.name;
    keys[i] = spellingKey(c.name);
    words[i] = wordSet(c.name, keys[i]!);
    tier[i] = Math.min(Math.max(0, c.tier | 0), TIER_RULES.length - 1);
    fam[i] = c.fam;
    colorWord[i] = tokenize(c.name).some((t) => COLOR_WORDS.has(t)) ? 1 : 0;
    const o = hexToOklab(c.hex);
    lab[3 * i] = o.L;
    lab[3 * i + 1] = o.a;
    lab[3 * i + 2] = o.b;
    indexById.set(c.id, i);
  }
  const pools: Int32Array[] = [];
  for (let t = 0; t < TIER_RULES.length; t++) {
    const list: number[] = [];
    for (let i = 0; i < n; i++) if (tier[i]! <= t) list.push(i);
    pools.push(Int32Array.from(list));
  }
  return { deckId: deck.manifest.deckId, size: n, ids, names, tier, fam, lab, keys, words, colorWord, pools, indexById };
}

function dist2(ix: QuizIndex, i: number, j: number): number {
  const a = 3 * i;
  const b = 3 * j;
  const dL = ix.lab[a]! - ix.lab[b]!;
  const da = ix.lab[a + 1]! - ix.lab[b + 1]!;
  const db = ix.lab[a + 2]! - ix.lab[b + 2]!;
  return dL * dL + da * da + db * db;
}

/** Oklab distance between two cards of the index. */
export function cardDistance(ix: QuizIndex, i: number, j: number): number {
  return Math.sqrt(dist2(ix, i, j));
}

/** Hard name rules between two cards: same normalised name, or spelling within one edit. */
function spellingClash(ix: QuizIndex, i: number, j: number): boolean {
  const a = ix.keys[i]!;
  const b = ix.keys[j]!;
  if (a === b) return true;
  return Math.max(a.length, b.length) >= 4 && withinOneEdit(a, b);
}

/** Word-set containment either way ("Blue" vs "Pastel Blue"). */
function wordContainment(ix: QuizIndex, i: number, j: number): boolean {
  const a = ix.words[i]!;
  const b = ix.words[j]!;
  return isSubset(a, b) || isSubset(b, a);
}

// ---------------------------------------------------------------------------------------------------------
// Building one question
// ---------------------------------------------------------------------------------------------------------

/** Upper limit on search steps per attempt, so a pathological deck cannot make a question slow. */
const SEARCH_NODE_LIMIT = 4000;

interface Attempt {
  lo: number;
  hi: number;
  differentFamily: boolean;
  /** Apply the leak guard and the shared-word rule. */
  soft: boolean;
  /** Apply the name rules (containment and spelling) between target and options and between options. */
  nameRules: boolean;
  /** Apply the 0.04 floor between options (and as the band's lower bound). */
  floor: boolean;
  /** Restrict to the tier pool (false = every card, last resort). */
  tierPool: boolean;
}

function attemptsFor(rule: TierRule): Array<{ step: number; attempt: Attempt }> {
  const out: Array<{ step: number; attempt: Attempt }> = [];
  const base = { nameRules: true, floor: true, tierPool: true };
  let lo = rule.lo;
  let hi = rule.hi;
  for (let step = 0; step <= MAX_BAND_WIDENINGS; step++) {
    if (step > 0) {
      lo = Math.max(FLOOR, lo * BAND_LOWER_FACTOR);
      hi = hi * BAND_UPPER_FACTOR;
    }
    for (const soft of [true, false]) out.push({ step, attempt: { ...base, lo, hi, differentFamily: rule.differentFamily, soft } });
  }
  for (const soft of [true, false]) out.push({ step: 4, attempt: { ...base, lo: FLOOR, hi: Infinity, differentFamily: rule.differentFamily, soft } });
  for (const soft of [true, false]) out.push({ step: 5, attempt: { ...base, lo: FLOOR, hi: Infinity, differentFamily: false, soft } });
  out.push({
    step: LAST_RESORT_STEP,
    attempt: { lo: 0, hi: Infinity, differentFamily: false, soft: false, nameRules: false, floor: false, tierPool: false },
  });
  return out;
}

/** One ladder per tier, built once at module load (the ladder depends only on the tier's rule). */
const LADDERS: ReadonlyArray<ReturnType<typeof attemptsFor>> = TIER_RULES.map(attemptsFor);

interface SearchContext {
  ix: QuizIndex;
  target: number;
  attempt: Attempt;
  targetWords: ReadonlySet<string>;
  targetHasColorWord: boolean;
}

/** Words of card j that the target does not have (for the shared-word rule). */
function foreignWords(ctx: SearchContext, j: number): string[] {
  const out: string[] = [];
  for (const w of ctx.ix.words[j]!) if (!ctx.targetWords.has(w)) out.push(w);
  return out;
}

/** Depth-first search with a node budget for `need` mutually compatible candidates, in the given order. */
function pickDistractors(ctx: SearchContext, candidates: number[], need: number): number[] | null {
  const { ix, attempt } = ctx;
  const chosen: number[] = [];
  const foreign = new Map<number, string[]>();
  const usedWords = new Map<string, number>();
  let colorCount = 0;
  let nodes = 0;
  const floor2 = FLOOR * FLOOR;

  const compatible = (c: number): boolean => {
    for (const d of chosen) {
      if (attempt.floor && dist2(ix, c, d) < floor2) return false;
      if (attempt.nameRules && spellingClash(ix, c, d)) return false;
    }
    if (attempt.soft) {
      const slotsAfter = need - chosen.length - 1;
      const isColor = ix.colorWord[c] === 1;
      if (ctx.targetHasColorWord) {
        // The final set must contain at least one color-word name: force it on the last slot if still missing.
        if (slotsAfter === 0 && colorCount === 0 && !isColor) return false;
      } else if (isColor && colorCount >= 1) {
        return false;
      }
      let f = foreign.get(c);
      if (!f) foreign.set(c, (f = foreignWords(ctx, c)));
      for (const w of f) if ((usedWords.get(w) ?? 0) > 0) return false;
    }
    return true;
  };

  const push = (c: number): void => {
    chosen.push(c);
    if (ix.colorWord[c] === 1) colorCount++;
    if (attempt.soft) for (const w of foreign.get(c) ?? foreignWords(ctx, c)) usedWords.set(w, (usedWords.get(w) ?? 0) + 1);
  };
  const pop = (): void => {
    const c = chosen.pop() as number;
    if (ix.colorWord[c] === 1) colorCount--;
    if (attempt.soft) for (const w of foreign.get(c) ?? foreignWords(ctx, c)) usedWords.set(w, (usedWords.get(w) ?? 0) - 1);
  };

  const rec = (start: number): boolean => {
    if (chosen.length === need) return true;
    if (++nodes > SEARCH_NODE_LIMIT) return false;
    for (let p = start; p < candidates.length; p++) {
      if (candidates.length - p < need - chosen.length) return false;
      const c = candidates[p]!;
      if (!compatible(c)) continue;
      push(c);
      if (rec(p + 1)) return true;
      pop();
      if (nodes > SEARCH_NODE_LIMIT) return false;
    }
    return false;
  };
  return rec(0) ? chosen.slice() : null;
}

/** Which soft rules the finished set violates (reported on the Question, never hidden). */
function softViolations(ix: QuizIndex, target: number, distractors: readonly number[]): { leak: boolean; shared: boolean } {
  const targetWords = ix.words[target]!;
  const targetHas = ix.colorWord[target] === 1;
  const colorCount = distractors.filter((d) => ix.colorWord[d] === 1).length;
  const leak = targetHas ? colorCount === 0 : colorCount >= 2;
  const seen = new Set<string>();
  let shared = false;
  for (const d of distractors) {
    const mine = new Set<string>();
    for (const w of ix.words[d]!) if (!targetWords.has(w)) mine.add(w);
    for (const w of mine) {
      if (seen.has(w)) shared = true;
    }
    for (const w of mine) seen.add(w);
  }
  return { leak, shared };
}

/**
 * Builds one question for card `cardId`. Deterministic for the same rng stream: every random choice comes from
 * `rng`. `deck` must be the deck `index` was built from.
 *
 * @throws RangeError for an unknown card id or when `index` was built from a different deck.
 */
export function makeQuestion(index: QuizIndex, deck: Deck, cardId: string, rng: Rng): Question {
  if (index.deckId !== deck.manifest.deckId || index.size !== deck.cards.length) {
    throw new RangeError('QuizIndex was built from a different deck');
  }
  const target = index.indexById.get(cardId);
  if (target === undefined) throw new RangeError(`Unknown card id: ${cardId}`);
  const tier = index.tier[target]!;
  const ladder = LADDERS[tier]!;
  const k = Math.min(optionCount(target), index.size);
  const need = k - 1;

  let distractors: number[] = [];
  let widenSteps = 0;

  if (need > 0) {
    const ctx: SearchContext = {
      ix: index,
      target,
      attempt: ladder[0]!.attempt,
      targetWords: index.words[target]!,
      targetHasColorWord: index.colorWord[target] === 1,
    };
    const pool = index.pools[tier]!;
    // One pass over the pool: squared distance to the target, reused by every widening step.
    const d2 = new Float64Array(pool.length);
    for (let p = 0; p < pool.length; p++) d2[p] = dist2(index, target, pool[p]!);

    let found: number[] | null = null;
    for (const { step, attempt } of ladder) {
      ctx.attempt = attempt;
      const lo2 = Math.max(attempt.lo, attempt.floor ? FLOOR : 0) ** 2;
      const hi2 = attempt.hi === Infinity ? Infinity : attempt.hi ** 2;
      const candidates: number[] = [];
      const source: Int32Array | null = attempt.tierPool ? pool : null;
      const count = source ? source.length : index.size;
      for (let p = 0; p < count; p++) {
        const j = source ? source[p]! : p;
        if (j === target) continue;
        const dd = source ? d2[p]! : dist2(index, target, j);
        if (dd < lo2 || dd > hi2) continue;
        if (attempt.differentFamily && index.fam[j] === index.fam[target]) continue;
        if (attempt.nameRules && (spellingClash(index, target, j) || wordContainment(index, target, j))) continue;
        candidates.push(j);
      }
      if (candidates.length < need) continue;
      shuffleInPlace(rng, candidates);
      if (attempt.soft && ctx.targetHasColorWord) {
        // Put one color-word candidate first so the leak guard is met without searching the whole list.
        const at = candidates.findIndex((j) => index.colorWord[j] === 1);
        if (at > 0) {
          const [cw] = candidates.splice(at, 1);
          candidates.unshift(cw as number);
        }
      }
      found = pickDistractors(ctx, candidates, need);
      if (found) {
        widenSteps = step;
        break;
      }
    }
    if (!found) {
      // Cannot happen for size >= k: the last-resort attempt accepts any other card. Guard anyway.
      throw new RangeError(`No options could be built for card ${cardId}`);
    }
    distractors = found;
  }

  const { leak, shared } = softViolations(index, target, distractors);
  const options: QuestionOption[] = [...distractors, target].map((j) => ({ id: index.ids[j]!, name: index.names[j]! }));
  shuffleInPlace(rng, options);
  const card = deck.cards[target]!;
  return {
    cardId,
    hex: card.hex,
    options,
    correctIndex: options.findIndex((o) => o.id === cardId),
    tier,
    widened: widenSteps > 0,
    widenSteps,
    leakGuardRelaxed: leak,
    sharedWordRelaxed: shared,
  };
}

/**
 * Re-checks a finished question against the tier's STRICT rules and returns a list of violations (empty = valid).
 * Used by the tests, and handy when debugging a deck. A widened question is checked against the floor and the
 * name rules only, since its band was relaxed on purpose.
 */
export function checkQuestion(index: QuizIndex, q: Question): string[] {
  const problems: string[] = [];
  const t = index.indexById.get(q.cardId);
  if (t === undefined) return [`unknown card ${q.cardId}`];
  const rule = tierRule(index.tier[t]!);
  const want = Math.min(optionCount(t), index.size);
  if (q.options.length !== want) problems.push(`expected ${want} options, got ${q.options.length}`);
  if (new Set(q.options.map((o) => o.id)).size !== q.options.length) problems.push('duplicate option ids');
  if (q.options[q.correctIndex]?.id !== q.cardId) problems.push('correctIndex does not point at the target');
  const idx = q.options.map((o) => index.indexById.get(o.id) ?? -1);
  if (idx.includes(-1)) return [...problems, 'option id not in deck'];
  const wrong = idx.filter((j) => j !== t);
  for (const j of wrong) {
    const d = cardDistance(index, t, j);
    if (!q.widened && (d < Math.max(rule.lo, FLOOR) - 1e-12 || d > rule.hi + 1e-12)) problems.push(`${index.ids[j]} outside the band (d=${d.toFixed(4)})`);
    if (!q.widened && rule.differentFamily && index.fam[j] === index.fam[t]) problems.push(`${index.ids[j]} shares the target's family`);
    if (wordContainment(index, t, j)) problems.push(`${index.ids[j]} word set contains or is contained by the target's`);
  }
  for (let a = 0; a < idx.length; a++) {
    for (let b = a + 1; b < idx.length; b++) {
      const x = idx[a]!;
      const y = idx[b]!;
      if (cardDistance(index, x, y) < FLOOR - 1e-12) problems.push(`${index.ids[x]} and ${index.ids[y]} closer than the floor`);
      if (spellingClash(index, x, y)) problems.push(`${index.ids[x]} and ${index.ids[y]} spelled alike`);
    }
  }
  const v = softViolations(index, t, wrong);
  if (v.leak && !q.leakGuardRelaxed) problems.push('color-word leak present but not flagged');
  if (v.shared && !q.sharedWordRelaxed) problems.push('shared-word give-away present but not flagged');
  return problems;
}
