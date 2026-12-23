import type { Settings } from '@shared/index';
import { HAPTIC_CORRECT, HAPTIC_WRONG, vibrate } from './haptics';
import { playFeedbackTone } from './sound';

/** Haptics and sound for one answer; each only when its own toggle is on (section 10: sound off by default). */
export function answerFeedback(correct: boolean, settings: Settings): void {
  if (settings.haptics) vibrate(correct ? HAPTIC_CORRECT : HAPTIC_WRONG);
  if (settings.sound) playFeedbackTone(correct);
}
