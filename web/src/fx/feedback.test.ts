// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@shared/index';

const playFeedbackTone = vi.fn();
vi.mock('./sound', () => ({ playFeedbackTone: (correct: boolean) => playFeedbackTone(correct) }));

import { answerFeedback } from './feedback';
import { HAPTIC_CORRECT, HAPTIC_WRONG, vibrate } from './haptics';

describe('haptics and sound (docs/DECISIONS.md section 10)', () => {
  const vibrateSpy = vi.fn(() => true);
  beforeEach(() => {
    vibrateSpy.mockClear();
    playFeedbackTone.mockClear();
    Object.defineProperty(navigator, 'vibrate', { value: vibrateSpy, configurable: true });
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'vibrate');
  });

  it('patterns: 12 ms for a correct answer, 20, 40, 20 ms for a wrong one', () => {
    expect(HAPTIC_CORRECT).toBe(12);
    expect(HAPTIC_WRONG).toEqual([20, 40, 20]);
    answerFeedback(true, { ...DEFAULT_SETTINGS, haptics: true });
    expect(vibrateSpy).toHaveBeenLastCalledWith(12);
    answerFeedback(false, { ...DEFAULT_SETTINGS, haptics: true });
    expect(vibrateSpy).toHaveBeenLastCalledWith([20, 40, 20]);
  });

  it('sound is off by default (the shipped defaults), haptics are on', () => {
    expect(DEFAULT_SETTINGS.sound).toBe(false);
    answerFeedback(true, { ...DEFAULT_SETTINGS });
    expect(playFeedbackTone).not.toHaveBeenCalled();
    expect(vibrateSpy).toHaveBeenCalledTimes(1);
  });

  it('each toggle only controls its own effect', () => {
    answerFeedback(false, { sound: true, haptics: false, hint: false });
    expect(playFeedbackTone).toHaveBeenCalledWith(false);
    expect(vibrateSpy).not.toHaveBeenCalled();
  });

  it('without the Vibration API (iOS Safari) nothing happens and nothing throws', () => {
    Reflect.deleteProperty(navigator, 'vibrate');
    expect(vibrate(12)).toBe(false);
    expect(() => answerFeedback(true, { ...DEFAULT_SETTINGS, haptics: true })).not.toThrow();
  });
});
