import { describe, expect, it } from 'vitest';
import { hash32, int, mulberry32, pick, rngFromString, shuffle, shuffleInPlace } from './rng';

describe('mulberry32', () => {
  it('is deterministic and stays in [0, 1)', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    for (let i = 0; i < 1000; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
  it('matches an independent Python implementation for seed 1 (cross-platform stability)', () => {
    const r = mulberry32(1);
    expect([r(), r(), r()].map((x) => Math.round(x * 1e6))).toEqual([627074, 2736, 527447]);
  });
  it('different seeds give different streams', () => {
    expect(mulberry32(1)()).not.toBe(mulberry32(2)());
  });
});

describe('string seeds', () => {
  it('rngFromString is deterministic and spreads similar strings apart', () => {
    expect(rngFromString('deck:2026-01-01')()).toBe(rngFromString('deck:2026-01-01')());
    expect(rngFromString('deck:2026-01-01')()).not.toBe(rngFromString('deck:2026-01-02')());
  });
  it('hash32 is stable', () => {
    expect(hash32('')).toBe(0x811c9dc5);
    expect(hash32('a')).toBe(0xe40c292c);
  });
});

describe('helpers', () => {
  it('int covers the range evenly enough', () => {
    const r = rngFromString('int');
    const counts = [0, 0, 0, 0];
    for (let i = 0; i < 40000; i++) counts[int(r, 4)]!++;
    for (const c of counts) expect(Math.abs(c - 10000)).toBeLessThan(500);
    expect(() => int(r, 0)).toThrow(RangeError);
  });
  it('pick returns members and throws on empty', () => {
    const r = rngFromString('pick');
    for (let i = 0; i < 50; i++) expect(['a', 'b', 'c']).toContain(pick(r, ['a', 'b', 'c']));
    expect(() => pick(r, [])).toThrow(RangeError);
  });
  it('shuffle returns a permutation, leaves the input alone, and is uniform on 3 items', () => {
    const r = rngFromString('shuffle');
    const input = [1, 2, 3];
    const out = shuffle(r, input);
    expect(input).toEqual([1, 2, 3]);
    expect([...out].sort()).toEqual([1, 2, 3]);
    const seen = new Map<string, number>();
    for (let i = 0; i < 12000; i++) {
      const k = shuffleInPlace(r, [1, 2, 3]).join('');
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
    expect(seen.size).toBe(6);
    for (const c of seen.values()) expect(Math.abs(c - 2000)).toBeLessThan(250);
  });
});
