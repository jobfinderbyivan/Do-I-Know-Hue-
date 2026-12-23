/**
 * The game loop as an explicit state machine (docs/DECISIONS.md section 2 and section 10).
 *
 *   idle --ANSWER--> feedback-correct | feedback-wrong --HOLD_ELAPSED--> advancing --REVEAL_DONE--> idle
 *                                                            \--(no next card)--> done
 *   done --LOAD(cards)--> idle
 *
 * WHY a machine and not a few booleans: the north-star metric is exactly ONE tap per card (section 2). A second
 * tap during feedback (a double tap, a fast keyboard repeat) must never answer the NEXT card by accident, so
 * every phase other than `idle` ignores answers, and the rule lives in one tested place.
 *
 * `reduce` is pure. `GameMachine` adds the timers (hold time, then reveal time) and calls back on every change.
 */

import type { Timing } from './timing';

export type Phase = 'idle' | 'feedback-correct' | 'feedback-wrong' | 'advancing' | 'done';

export interface MachineState {
  phase: Phase;
  /** Index of the tapped option during feedback, otherwise null. */
  picked: number | null;
  /** Index of the correct option during feedback, otherwise null. */
  correctIndex: number | null;
}

export type MachineEvent =
  | { type: 'ANSWER'; index: number; correctIndex: number }
  /** The hold time is over. `hasNext` says whether another card follows (else the session ends). */
  | { type: 'HOLD_ELAPSED'; hasNext: boolean }
  | { type: 'REVEAL_DONE' }
  /** A new or changed session plan arrived (start, "Learn 10 more", day rollover). */
  | { type: 'LOAD'; hasCards: boolean };

export const INITIAL_STATE: MachineState = { phase: 'idle', picked: null, correctIndex: null };

/** Pure transition. Returns the SAME object when the event is ignored, so callers can compare by reference. */
export function reduce(state: MachineState, event: MachineEvent): MachineState {
  switch (event.type) {
    case 'ANSWER': {
      if (state.phase !== 'idle') return state; // taps during feedback, reveal or done are ignored
      if (!Number.isInteger(event.index) || event.index < 0) return state;
      const correct = event.index === event.correctIndex;
      return {
        phase: correct ? 'feedback-correct' : 'feedback-wrong',
        picked: event.index,
        correctIndex: event.correctIndex,
      };
    }
    case 'HOLD_ELAPSED': {
      if (state.phase !== 'feedback-correct' && state.phase !== 'feedback-wrong') return state;
      if (!event.hasNext) return { phase: 'done', picked: state.picked, correctIndex: state.correctIndex };
      return { phase: 'advancing', picked: state.picked, correctIndex: state.correctIndex };
    }
    case 'REVEAL_DONE': {
      if (state.phase !== 'advancing') return state;
      return INITIAL_STATE;
    }
    case 'LOAD':
      return event.hasCards ? { ...INITIAL_STATE } : { phase: 'done', picked: null, correctIndex: null };
  }
}

/** How long the machine stays in `phase` before the timer fires (null: it waits for an outside event). */
export function holdFor(phase: Phase, timing: Timing): number | null {
  switch (phase) {
    case 'feedback-correct':
      return timing.holdCorrectMs;
    case 'feedback-wrong':
      return timing.holdWrongMs;
    case 'advancing':
      return timing.revealMs;
    default:
      return null;
  }
}

export interface MachineHooks {
  /** Read at every phase change, so reduced-motion or fast-mode changes apply to the next phase. */
  timing: () => Timing;
  /** Asked when the hold time ends: is there another card in today's plan? */
  hasNext: () => boolean;
  onChange: (next: MachineState, prev: MachineState, event: MachineEvent) => void;
}

/** The state machine with its timers. All timers use setTimeout, so fake timers drive it in tests. */
export class GameMachine {
  private current: MachineState = INITIAL_STATE;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly hooks: MachineHooks) {}

  get state(): MachineState {
    return this.current;
  }

  /** The one-tap entry point. Returns true when the answer was accepted, false when it was ignored. */
  answer(index: number, correctIndex: number): boolean {
    return this.send({ type: 'ANSWER', index, correctIndex });
  }

  /** Starts or restarts the machine for a (new) plan: `idle` when there are cards, otherwise `done`. */
  load(hasCards: boolean): void {
    this.clearTimer();
    this.send({ type: 'LOAD', hasCards });
  }

  dispose(): void {
    this.clearTimer();
  }

  private send(event: MachineEvent): boolean {
    const prev = this.current;
    const next = reduce(prev, event);
    if (next === prev) return false;
    this.current = next;
    this.arm(next);
    this.hooks.onChange(next, prev, event);
    return true;
  }

  private arm(state: MachineState): void {
    this.clearTimer();
    const ms = holdFor(state.phase, this.hooks.timing());
    if (ms === null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (state.phase === 'advancing') this.send({ type: 'REVEAL_DONE' });
      else this.send({ type: 'HOLD_ELAPSED', hasNext: this.hooks.hasNext() });
    }, ms);
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
