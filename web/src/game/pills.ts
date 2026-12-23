/**
 * Question to answer-pill mapping (docs/DECISIONS.md sections 2, 3 and 10): pill N is option N, the keyboard
 * keys 1 to 4 answer pill N, and the state of each pill during feedback follows from three numbers.
 */

import type { Question } from '@shared/index';
import type { Phase } from './machine';

export interface PillModel {
  /** 0-based position, equal to the index in `Question.options`. */
  index: number;
  /** Keyboard shortcut label: '1' to '4'. */
  hotkey: string;
  /** Card id of the option (stable React key). */
  id: string;
  name: string;
}

export function pillsFor(question: Question): PillModel[] {
  return question.options.map((o, index) => ({ index, hotkey: String(index + 1), id: o.id, name: o.name }));
}

/** Maps a key press to an option index, or null (wrong key, or a key beyond the number of options). */
export function keyToIndex(key: string, optionCount: number): number | null {
  if (key.length !== 1 || key < '1' || key > '9') return null;
  const index = Number(key) - 1;
  return index < optionCount ? index : null;
}

export type PillState =
  | 'idle'
  /** The tapped pill, right answer: fills solid, check draws on. */
  | 'picked-correct'
  /** The tapped pill, wrong answer: shakes, dims, dashed outline, cross draws on. */
  | 'picked-wrong'
  /** The right pill after a wrong answer: pulsing outline, scale 1.03, check. */
  | 'reveal-correct'
  /** Every other pill during feedback: fades (and sinks 8 px after a correct answer). */
  | 'dim';

export function pillState(phase: Phase, index: number, picked: number | null, correctIndex: number | null): PillState {
  if (phase === 'idle' || picked === null) return 'idle';
  if (phase === 'feedback-correct') return index === picked ? 'picked-correct' : 'dim';
  // Wrong answer, and later the reveal and done phases of the same card keep the same picture.
  if (index === picked) return picked === correctIndex ? 'picked-correct' : 'picked-wrong';
  if (index === correctIndex) return 'reveal-correct';
  return 'dim';
}
