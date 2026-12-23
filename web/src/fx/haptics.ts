/**
 * Haptics (docs/DECISIONS.md section 10, "Sound and haptics"): best effort. iOS Safari has no Vibration API, so on
 * those devices this does nothing, silently. Patterns: 12 ms for a correct answer, 20, 40, 20 ms for a wrong one.
 */

export const HAPTIC_CORRECT: number = 12;
export const HAPTIC_WRONG: number[] = [20, 40, 20];

export function vibrate(pattern: number | number[], nav: Pick<Navigator, 'vibrate'> | undefined = typeof navigator === 'undefined' ? undefined : navigator): boolean {
  if (!nav || typeof nav.vibrate !== 'function') return false;
  try {
    return nav.vibrate(pattern);
  } catch {
    return false;
  }
}
