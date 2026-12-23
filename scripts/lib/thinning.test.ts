import { describe, expect, it } from 'vitest';
import { greedyThin, nearestNeighbourDistances, priorityCompare, sortByPriority } from './thinning';
import { hexToOklab } from './oklab';
import { readColorNameList } from './sources';
import { ROOT } from './test-support';

const labOf = (hexes: string[]): Float64Array => {
  const lab = new Float64Array(hexes.length * 3);
  hexes.forEach((h, i) => {
    const { L, a, b } = hexToOklab(h);
    lab.set([L, a, b], 3 * i);
  });
  return lab;
};

describe('priority order', () => {
  const c = (name: string, good = true, hex = '#000001') => ({ name, hex, good });
  it('puts the basics first, then curated names, then fewer words, then shorter names, then alphabetical', () => {
    const sorted = sortByPriority([c('Zebra Stripe'), c('Azure Dream', false), c('Zed'), c('Red', false), c('Aaa'), c('Bbbbbb'), c('Grey')]).map((x) => x.name);
    expect(sorted).toEqual(['Grey', 'Red', 'Aaa', 'Zed', 'Bbbbbb', 'Zebra Stripe', 'Azure Dream']);
  });

  it('matches basics case-insensitively and breaks exact ties by hex, so input order never matters', () => {
    expect(priorityCompare(c('RED'), c('Aaa'))).toBeLessThan(0);
    const a = c('Same', true, '#000001');
    const b = c('Same', true, '#000002');
    expect(sortByPriority([b, a]).map((x) => x.hex)).toEqual(['#000001', '#000002']);
  });

  it('counts characters by code point, like Python len', () => {
    const astral = c('\u{1F600}\u{1F600}'); // 2 code points, 4 UTF-16 units
    expect(priorityCompare(astral, c('abc'))).toBeLessThan(0);
  });
});

describe('greedy thinning', () => {
  it('keeps the higher-priority card of a too-close pair and drops the later one', () => {
    const lab = labOf(['#ff0000', '#ff0101', '#00ff00']);
    expect(greedyThin(lab, 0.005)).toEqual([0, 2]);
  });

  it('keeps everything at delta 0 and drops exact duplicates at any positive delta', () => {
    const lab = labOf(['#102030', '#102030', '#304050']);
    expect(greedyThin(lab, 0)).toEqual([0, 1, 2]);
    expect(greedyThin(lab, 1e-9)).toEqual([0, 2]);
  });

  it('keeps cards whose distance is exactly at least delta (strictly closer than delta is dropped)', () => {
    const lab = new Float64Array([0, 0, 0, 0.005, 0, 0, 0.0049999, 0, 0]);
    // point 1 is exactly 0.005 from point 0 (kept); point 2 is 0.0049999 from point 0 (dropped)
    expect(greedyThin(lab, 0.005)).toEqual([0, 1]);
  });

  it('leaves every kept pair at least delta apart (property check on pseudo-random points)', () => {
    let seed = 12345;
    const rnd = (): number => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const lab = new Float64Array(300 * 3).map(() => rnd() * 0.2);
    const kept = greedyThin(lab, 0.05);
    for (let i = 0; i < kept.length; i += 1) {
      for (let j = i + 1; j < kept.length; j += 1) {
        const a = kept[i]!;
        const b = kept[j]!;
        const d = Math.hypot(lab[3 * a]! - lab[3 * b]!, lab[3 * a + 1]! - lab[3 * b + 1]!, lab[3 * a + 2]! - lab[3 * b + 2]!);
        expect(d).toBeGreaterThanOrEqual(0.05);
      }
    }
  });

  it('computes exact nearest-neighbour distances', () => {
    const lab = new Float64Array([0, 0, 0, 3, 4, 0, 3, 4.5, 0]);
    const nn = nearestNeighbourDistances(lab);
    expect(nn[0]).toBeCloseTo(5, 12);
    expect(nn[1]).toBeCloseTo(0.5, 12);
    expect(nn[2]).toBeCloseTo(0.5, 12);
    expect(nearestNeighbourDistances(new Float64Array([1, 2, 3]))[0]).toBe(Infinity);
  });
});

describe('thinning counts from the research report (section 1.3), recomputed on the vendored data', () => {
  const { rows } = readColorNameList(ROOT);
  const run = (subset: typeof rows, delta: number): number => {
    const sorted = sortByPriority(subset);
    return greedyThin(labOf(sorted.map((r) => r.hex)), delta).length;
  };
  const best = rows.filter((r) => r.good);

  it('Best of (5,000) survives at 0.005, 0.010 and 0.020 as 4,449, 3,323 and 1,653', () => {
    expect(best.length).toBe(5000);
    expect(run(best, 0.005)).toBe(4449);
    expect(run(best, 0.01)).toBe(3323);
    expect(run(best, 0.02)).toBe(1653);
  });

  it('the full 32,004-name list survives at 0.005 as 21,199', () => {
    expect(run(rows, 0.005)).toBe(21199);
  });
});
