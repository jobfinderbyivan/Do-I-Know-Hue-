import { describe, expect, it } from 'vitest';
import { keyToIndex, pillState, pillsFor } from './pills';
import type { Question } from '@shared/index';

const q = (n: number, correctIndex: number): Question => ({
  cardId: 'ff0000',
  hex: 'ff0000',
  options: Array.from({ length: n }, (_, i) => ({ id: `id${i}`, name: `Name ${i}` })),
  correctIndex,
  tier: 0,
  widened: false,
  widenSteps: 0,
  leakGuardRelaxed: false,
  sharedWordRelaxed: false,
});

describe('question to pill mapping', () => {
  it('pill N is option N with hotkey N+1', () => {
    const pills = pillsFor(q(4, 2));
    expect(pills.map((p) => p.name)).toEqual(['Name 0', 'Name 1', 'Name 2', 'Name 3']);
    expect(pills.map((p) => p.hotkey)).toEqual(['1', '2', '3', '4']);
    expect(pills.map((p) => p.index)).toEqual([0, 1, 2, 3]);
  });
  it('3 options give 3 pills', () => {
    expect(pillsFor(q(3, 0))).toHaveLength(3);
  });
  it('keys 1 to 4 map to indexes 0 to 3; other keys and out-of-range keys do not', () => {
    expect(keyToIndex('1', 4)).toBe(0);
    expect(keyToIndex('4', 4)).toBe(3);
    expect(keyToIndex('4', 3)).toBeNull();
    expect(keyToIndex('0', 4)).toBeNull();
    expect(keyToIndex('a', 4)).toBeNull();
    expect(keyToIndex('Enter', 4)).toBeNull();
    expect(keyToIndex('12', 4)).toBeNull();
  });
});

describe('pill state during feedback', () => {
  it('idle shows every pill idle', () => {
    expect(pillState('idle', 0, null, null)).toBe('idle');
  });
  it('correct answer: picked pill is solid, the others dim', () => {
    expect(pillState('feedback-correct', 1, 1, 1)).toBe('picked-correct');
    expect(pillState('feedback-correct', 0, 1, 1)).toBe('dim');
    expect(pillState('feedback-correct', 2, 1, 1)).toBe('dim');
  });
  it('wrong answer: picked pill shakes with a cross, the right pill is revealed, the rest fade', () => {
    expect(pillState('feedback-wrong', 0, 0, 2)).toBe('picked-wrong');
    expect(pillState('feedback-wrong', 2, 0, 2)).toBe('reveal-correct');
    expect(pillState('feedback-wrong', 1, 0, 2)).toBe('dim');
    expect(pillState('feedback-wrong', 3, 0, 2)).toBe('dim');
  });
  it('the same picture stays through the reveal phase', () => {
    expect(pillState('advancing', 0, 0, 2)).toBe('picked-wrong');
    expect(pillState('advancing', 2, 0, 2)).toBe('reveal-correct');
  });
});
