/**
 * Priority order and greedy perceptual thinning (docs/research/data-and-ordering.md section 1.3).
 *
 * WHY thin: the data is extremely dense in color space. 91% of the 5,000 "Best of" cards have another card closer than
 * 0.02 Oklab (one just-noticeable difference), so without thinning many questions cannot be answered by sight.
 * Thinning at 0.005 (upstream's own "nearly identical" threshold) is the least aggressive cut that has an independent
 * justification; it keeps 4,449 of the 5,000 (4,447 after the two hygiene drops).
 */

import { basicName } from './vocab';
import { codePointLength, compareCodePoints, wordCount } from './text';

export interface Prioritizable {
  name: string;
  hex: string;
  good: boolean;
}

/**
 * Keep-priority, highest first (JUDGMENT, from the research): the 11 basics, then "good name" cards, then fewer words,
 * then shorter names, then alphabetical (by code point). Hex and input position break any remaining tie so the order
 * never depends on the order of the input file.
 */
export function priorityCompare(a: Prioritizable, b: Prioritizable): number {
  const ba = basicName(a.name) ? 0 : 1;
  const bb = basicName(b.name) ? 0 : 1;
  if (ba !== bb) return ba - bb;
  if (a.good !== b.good) return a.good ? -1 : 1;
  const wa = wordCount(a.name);
  const wb = wordCount(b.name);
  if (wa !== wb) return wa - wb;
  const la = codePointLength(a.name);
  const lb = codePointLength(b.name);
  if (la !== lb) return la - lb;
  return compareCodePoints(a.name, b.name) || compareCodePoints(a.hex, b.hex);
}

/** Stable sort by priority (the sort is stable, so equal elements keep their input order). */
export function sortByPriority<T extends Prioritizable>(items: readonly T[]): T[] {
  return [...items].sort(priorityCompare);
}

/**
 * Greedy thinning. `lab` holds Oklab triples (L, a, b) for the items in PRIORITY order. An item is kept only when its
 * distance to every already-kept item is at least `delta`. Returns the kept positions in ascending order.
 * Complexity is O(n times kept); fine for the 32,004-row full list (about 0.3 s) and trivial for decks.
 */
export function greedyThin(lab: Float64Array, delta: number): number[] {
  const n = lab.length / 3;
  const d2 = delta * delta;
  const kept = new Float64Array(lab.length);
  let k = 0;
  const keptIdx: number[] = [];
  for (let j = 0; j < n; j += 1) {
    const L = lab[3 * j]!;
    const a = lab[3 * j + 1]!;
    const b = lab[3 * j + 2]!;
    let tooClose = false;
    for (let m = 0; m < k; m += 1) {
      const dL = kept[3 * m]! - L;
      const da = kept[3 * m + 1]! - a;
      const db = kept[3 * m + 2]! - b;
      if (dL * dL + da * da + db * db < d2) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;
    kept[3 * k] = L;
    kept[3 * k + 1] = a;
    kept[3 * k + 2] = b;
    k += 1;
    keptIdx.push(j);
  }
  return keptIdx;
}

/** Distance from each point to its nearest OTHER point (Infinity when there is only one point). Exact, O(n squared). */
export function nearestNeighbourDistances(lab: Float64Array): Float64Array {
  const n = lab.length / 3;
  const out = new Float64Array(n).fill(Infinity);
  for (let i = 0; i < n; i += 1) {
    const L = lab[3 * i]!;
    const a = lab[3 * i + 1]!;
    const b = lab[3 * i + 2]!;
    let best = Infinity;
    for (let j = 0; j < n; j += 1) {
      if (j === i) continue;
      const dL = lab[3 * j]! - L;
      const da = lab[3 * j + 1]! - a;
      const db = lab[3 * j + 2]! - b;
      const d = dL * dL + da * da + db * db;
      if (d < best) best = d;
    }
    out[i] = Math.sqrt(best);
  }
  return out;
}
