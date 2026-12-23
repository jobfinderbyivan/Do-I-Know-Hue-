/**
 * Difficulty score and tiers (docs/research/data-and-ordering.md sections 2.2 and 2.3; DECISIONS.md section 4).
 *
 *   S = 0.20 length + 0.25 rarity + 0.20 anchor + 0.10 foreign + 0.25 distinct     (higher = harder, each term in [0, 1])
 *
 * Tiers: T0 = the 11 basics (explicit rule, because they are NOT the lowest-scoring cards under any reasonable score),
 * T1 = "transparent" names (the name itself says the color), T2 to T5 = quartiles of S over the remaining cards.
 * Weights and cut points are JUDGMENT; T2 to T5 are a soft ramp, not hard boundaries.
 */

import { BASIC_LOWER, MODIFIERS, SECONDARY, STOP, WEIGHTS, basicName } from './vocab';
import { codePointLength, isAscii, tokens, wordCount } from './text';

/** How many names contain each word, over the WHOLE corpus (not just the deck). Counts each name once per word. */
export function documentFrequency(names: Iterable<string>): Map<string, number> {
  const df = new Map<string, number>();
  for (const name of names) {
    for (const t of new Set(tokens(name))) df.set(t, (df.get(t) ?? 0) + 1);
  }
  return df;
}

/** Percentile rank in [0, 1]: position in the stable ascending order divided by (n - 1). Ties are broken by index. */
export function percentileRank(x: ArrayLike<number>): Float64Array {
  const n = x.length;
  const order = Array.from({ length: n }, (_, i) => i).sort((i, j) => x[i]! - x[j]! || i - j);
  const rank = new Float64Array(n);
  const denom = Math.max(n - 1, 1);
  order.forEach((idx, pos) => {
    rank[idx] = pos / denom;
  });
  return rank;
}

export interface ScoreComponents {
  length: Float64Array;
  rarity: Float64Array;
  anchor: Float64Array;
  foreign: Float64Array;
  distinct: Float64Array;
}

/**
 * The five terms for every card. `nn` is each card's nearest-neighbour Oklab distance inside the deck.
 *  - length: 0.5 x min((words - 1) / 3, 1) + 0.5 x clip((characters - 4) / 20, 0, 1)
 *  - rarity: 1 - log(1 + df) / log(1 + max df) of the name's RAREST non-stopword word
 *  - anchor: 0 when the name contains a basic or secondary color word, else 1
 *  - foreign: 1 when the name has a non-ASCII character
 *  - distinct: 1 - percentile rank of nn (isolated colors are easier to tell apart)
 * A name with no letters or digits at all (for example "???") counts its missing word as appearing once.
 */
export function scoreComponents(names: readonly string[], df: ReadonlyMap<string, number>, nn: ArrayLike<number>): ScoreComponents {
  const n = names.length;
  let maxDf = 1;
  for (const v of df.values()) if (v > maxDf) maxDf = v;
  const maxlog = Math.log1p(maxDf);
  const length = new Float64Array(n);
  const rarity = new Float64Array(n);
  const anchor = new Float64Array(n);
  const foreign = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const name = names[i]!;
    const words = Math.min((wordCount(name) - 1) / 3, 1);
    const chars = Math.min(Math.max((codePointLength(name) - 4) / 20, 0), 1);
    length[i] = 0.5 * words + 0.5 * chars;
    const all = tokens(name);
    const content = all.filter((t) => !STOP.has(t));
    const tk = content.length > 0 ? content : all;
    let minLog = Math.log1p(1);
    if (tk.length > 0) minLog = Math.min(...tk.map((t) => Math.log1p(df.get(t) ?? 1)));
    rarity[i] = 1 - minLog / maxlog;
    anchor[i] = tk.some((t) => BASIC_LOWER.has(t) || SECONDARY.has(t)) ? 0 : 1;
    foreign[i] = isAscii(name) ? 0 : 1;
  }
  const rank = percentileRank(nn);
  const distinct = new Float64Array(n);
  for (let i = 0; i < n; i += 1) distinct[i] = 1 - rank[i]!;
  return { length, rarity, anchor, foreign, distinct };
}

/** Weighted sum, accumulated in the fixed order length, rarity, anchor, foreign, distinct (matches the reference). */
export function combineScore(c: ScoreComponents, w: typeof WEIGHTS = WEIGHTS): Float64Array {
  const n = c.length.length;
  const S = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    S[i] = w.length * c.length[i]! + w.rarity * c.rarity[i]! + w.anchor * c.anchor[i]! + w.foreign * c.foreign[i]! + w.distinct * c.distinct[i]!;
  }
  return S;
}

/** T1 rule: every word is a basic color, a secondary color or a modifier, and at least one is a color word. */
export function isTransparentName(name: string): boolean {
  const tk = tokens(name);
  const isColor = (t: string): boolean => BASIC_LOWER.has(t) || SECONDARY.has(t);
  return tk.length > 0 && tk.every((t) => isColor(t) || MODIFIERS.has(t)) && tk.some(isColor);
}

/**
 * Linear-interpolation percentile of an ASCENDING array, written to match numpy's default method bit for bit:
 * virtual index (n - 1) x q, then numpy's `_lerp` (interpolates from the nearer end for numerical symmetry).
 */
export function percentileLinear(sortedAsc: readonly number[], q: number): number {
  const n = sortedAsc.length;
  const virtual = (n - 1) * q;
  const lo = Math.floor(virtual);
  const hi = Math.min(lo + 1, n - 1);
  const gamma = virtual - lo;
  const a = sortedAsc[lo]!;
  const b = sortedAsc[hi]!;
  const diff = b - a;
  return gamma >= 0.5 ? b - diff * (1 - gamma) : a + diff * gamma;
}

export interface TierResult {
  /** Tier 0 to 5 for every card. */
  tier: number[];
  /** The three cut points on S between T2|T3|T4|T5 (empty when no card was left for T2 to T5). */
  cuts: number[];
}

/**
 * T0 = the first card carrying each basic name (a second card with the same name, possible in a register with
 * duplicate names, is NOT a second basic); T1 = transparent names; T2 to T5 = quartiles of S over the rest.
 * A card is in T(2 + number of cuts that are less than or equal to its S).
 */
export function assignTiers(names: readonly string[], S: ArrayLike<number>): TierResult {
  const n = names.length;
  const tier = new Array<number>(n).fill(-1);
  const seenBasic = new Set<string>();
  for (let i = 0; i < n; i += 1) {
    const name = names[i]!;
    const b = basicName(name);
    if (b !== undefined && !seenBasic.has(b)) {
      tier[i] = 0;
      seenBasic.add(b);
    } else if (isTransparentName(name)) tier[i] = 1;
  }
  const rest: number[] = [];
  for (let i = 0; i < n; i += 1) if (tier[i] === -1) rest.push(i);
  if (rest.length === 0) return { tier, cuts: [] };
  const sorted = rest.map((i) => S[i]!).sort((a, b) => a - b);
  const cuts = [0.25, 0.5, 0.75].map((q) => percentileLinear(sorted, q));
  for (const i of rest) tier[i] = 2 + cuts.filter((c) => c <= S[i]!).length;
  return { tier, cuts };
}
