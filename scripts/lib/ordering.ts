/**
 * Introduction order (docs/DECISIONS.md section 4, "Ordering"; research report section 3.3).
 *
 * The 11 basics come first in a fixed order. Then tier by tier, easiest first (lowest score S), BUT never repeat a color
 * family seen in the previous 3 cards: take the easiest remaining card whose family is not among them, looking ahead at
 * most 60 cards. Measured on the 4,447-card deck: longest same-family run 3, only 0.2% of cards still share a family with
 * one of the 3 before, mean shift from pure easiest-first 2.4 places. (Strict round-robin by family is worse: it leaves a
 * 70-card same-family tail.)
 */

import { INTERLEAVE_MEMORY, INTERLEAVE_WINDOW, BASIC_ORDER, basicName } from './vocab';
import { compareCodePoints } from './text';

/** Greedy constrained ordering of `idx` (already sorted easiest first). `prev` is the tail of the order built so far. */
export function constrainedOrder(idx: readonly number[], prev: readonly number[], fam: ArrayLike<number>, window = INTERLEAVE_WINDOW, memory = INTERLEAVE_MEMORY): number[] {
  const rest = [...idx];
  const out: number[] = [];
  const hist = [...prev];
  while (rest.length > 0) {
    const recent = new Set(hist.slice(-memory).map((i) => fam[i]));
    let pick = 0;
    const limit = Math.min(window, rest.length);
    for (let k = 0; k < limit; k += 1) {
      if (!recent.has(fam[rest[k]!])) {
        pick = k;
        break;
      }
    }
    const [i] = rest.splice(pick, 1) as [number];
    out.push(i);
    hist.push(i);
  }
  return out;
}

export interface OrderResult {
  /** Deck positions in introduction order. Contains every card exactly once. */
  order: number[];
  /** Basics that are not in the deck (empty for the provisional deck). */
  missingBasics: string[];
}

/** Full introduction order over a deck. `tier`, `S` and `fam` are indexed by deck position. */
export function introductionOrder(names: readonly string[], S: ArrayLike<number>, tier: readonly number[], fam: ArrayLike<number>, window = INTERLEAVE_WINDOW, memory = INTERLEAVE_MEMORY): OrderResult {
  const t0 = new Map<string, number>();
  names.forEach((name, i) => {
    const b = basicName(name);
    if (tier[i] === 0 && b !== undefined) t0.set(b, i);
  });
  const order: number[] = [];
  const missingBasics: string[] = [];
  for (const b of BASIC_ORDER) {
    const i = t0.get(b);
    if (i === undefined) missingBasics.push(b);
    else order.push(i);
  }
  const maxTier = tier.reduce((m, t) => Math.max(m, t), 0);
  for (let t = 1; t <= maxTier; t += 1) {
    const idx: number[] = [];
    for (let i = 0; i < names.length; i += 1) if (tier[i] === t) idx.push(i);
    idx.sort((i, j) => S[i]! - S[j]! || compareCodePoints(names[i]!, names[j]!) || i - j);
    order.push(...constrainedOrder(idx, order.slice(-memory), fam, window, memory));
  }
  if (order.length !== names.length) throw new Error(`introduction order lost cards: ${order.length} of ${names.length}`);
  return { order, missingBasics };
}

/** Share of cards (after the first `memory`) whose family equals the family of one of the `memory` cards before it. */
export function familyRepeatShare(fams: readonly number[], memory = INTERLEAVE_MEMORY): number {
  if (fams.length <= memory) return 0;
  let repeats = 0;
  for (let i = memory; i < fams.length; i += 1) {
    for (let k = 1; k <= memory; k += 1) {
      if (fams[i] === fams[i - k]) {
        repeats += 1;
        break;
      }
    }
  }
  return repeats / (fams.length - memory);
}
