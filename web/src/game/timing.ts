/**
 * Hold times and animation durations (docs/DECISIONS.md section 10, "Correct feedback", "Incorrect feedback",
 * "Advance" and "Reduced motion"). They live in one file so the state machine, the animations and the tests
 * all read the same numbers.
 */

/** Total hold after a correct answer, then auto-advance (section 10). */
export const HOLD_CORRECT_MS = 750;
/** Total hold after a wrong answer, long enough to read the correct name (section 10). */
export const HOLD_WRONG_MS = 1600;
/** Circular reveal of the next color (section 10, "Advance"). */
export const REVEAL_MS = 450;
/** Cross-fade that replaces the reveal under prefers-reduced-motion (section 10, "Reduced motion"). */
export const REDUCED_FADE_MS = 150;
/** Hold time used by the `fast=1` test hook (development and e2e builds only). */
export const FAST_MS = 40;
/** Level-up celebration length before it dismisses itself (section 10, "Level-up moments"). */
export const CELEBRATION_MS = 2500;
/** Delay between the pills sliding in (section 10, "Advance": 40 ms stagger). */
export const PILL_STAGGER_S = 0.04;
/** The reveal easing curve, cubic-bezier(.2,.8,.2,1) (section 10). */
export const REVEAL_EASE = [0.2, 0.8, 0.2, 1] as const;

export interface Timing {
  holdCorrectMs: number;
  holdWrongMs: number;
  /** Length of the "advancing" phase: circular reveal, or the 150 ms cross-fade when motion is reduced. */
  revealMs: number;
}

export interface TimingOptions {
  /** prefers-reduced-motion: reduce. Hold times stay as they are; only the reveal becomes a short fade. */
  reducedMotion: boolean;
  /** The `fast=1` test hook: every wait becomes 40 ms. Never true in a production build. */
  fast: boolean;
}

export function timingFor({ reducedMotion, fast }: TimingOptions): Timing {
  if (fast) return { holdCorrectMs: FAST_MS, holdWrongMs: FAST_MS, revealMs: FAST_MS };
  return {
    holdCorrectMs: HOLD_CORRECT_MS,
    holdWrongMs: HOLD_WRONG_MS,
    revealMs: reducedMotion ? REDUCED_FADE_MS : REVEAL_MS,
  };
}
