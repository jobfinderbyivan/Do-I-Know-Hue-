import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameMachine, INITIAL_STATE, holdFor, reduce, type MachineState } from './machine';
import { FAST_MS, HOLD_CORRECT_MS, HOLD_WRONG_MS, REDUCED_FADE_MS, REVEAL_MS, timingFor } from './timing';

describe('timing (docs/DECISIONS.md section 10)', () => {
  it('uses the specified hold times and reveal', () => {
    expect(HOLD_CORRECT_MS).toBe(750);
    expect(HOLD_WRONG_MS).toBe(1600);
    expect(REVEAL_MS).toBe(450);
    expect(timingFor({ reducedMotion: false, fast: false })).toEqual({ holdCorrectMs: 750, holdWrongMs: 1600, revealMs: 450 });
  });
  it('reduced motion keeps the hold times and shortens the reveal to a 150 ms cross-fade', () => {
    expect(timingFor({ reducedMotion: true, fast: false })).toEqual({ holdCorrectMs: 750, holdWrongMs: 1600, revealMs: REDUCED_FADE_MS });
    expect(REDUCED_FADE_MS).toBe(150);
  });
  it('fast mode makes every wait 40 ms', () => {
    expect(timingFor({ reducedMotion: false, fast: true })).toEqual({ holdCorrectMs: FAST_MS, holdWrongMs: FAST_MS, revealMs: FAST_MS });
    expect(FAST_MS).toBe(40);
  });
});

describe('reduce (pure transitions)', () => {
  it('idle + correct answer -> feedback-correct', () => {
    const s = reduce(INITIAL_STATE, { type: 'ANSWER', index: 2, correctIndex: 2 });
    expect(s).toEqual({ phase: 'feedback-correct', picked: 2, correctIndex: 2 });
  });
  it('idle + wrong answer -> feedback-wrong', () => {
    const s = reduce(INITIAL_STATE, { type: 'ANSWER', index: 0, correctIndex: 3 });
    expect(s).toEqual({ phase: 'feedback-wrong', picked: 0, correctIndex: 3 });
  });
  it('ignores answers in every phase except idle (returns the same object)', () => {
    const phases: MachineState[] = [
      { phase: 'feedback-correct', picked: 1, correctIndex: 1 },
      { phase: 'feedback-wrong', picked: 0, correctIndex: 1 },
      { phase: 'advancing', picked: 0, correctIndex: 1 },
      { phase: 'done', picked: null, correctIndex: null },
    ];
    for (const s of phases) expect(reduce(s, { type: 'ANSWER', index: 2, correctIndex: 2 })).toBe(s);
  });
  it('rejects an invalid index', () => {
    expect(reduce(INITIAL_STATE, { type: 'ANSWER', index: -1, correctIndex: 0 })).toBe(INITIAL_STATE);
    expect(reduce(INITIAL_STATE, { type: 'ANSWER', index: 1.5, correctIndex: 0 })).toBe(INITIAL_STATE);
  });
  it('feedback -> advancing when a next card exists, done when not', () => {
    const fb: MachineState = { phase: 'feedback-correct', picked: 1, correctIndex: 1 };
    expect(reduce(fb, { type: 'HOLD_ELAPSED', hasNext: true }).phase).toBe('advancing');
    expect(reduce(fb, { type: 'HOLD_ELAPSED', hasNext: false }).phase).toBe('done');
    const wrong: MachineState = { phase: 'feedback-wrong', picked: 0, correctIndex: 1 };
    expect(reduce(wrong, { type: 'HOLD_ELAPSED', hasNext: true }).phase).toBe('advancing');
  });
  it('HOLD_ELAPSED and REVEAL_DONE are ignored in the wrong phase', () => {
    expect(reduce(INITIAL_STATE, { type: 'HOLD_ELAPSED', hasNext: true })).toBe(INITIAL_STATE);
    expect(reduce(INITIAL_STATE, { type: 'REVEAL_DONE' })).toBe(INITIAL_STATE);
    const fb: MachineState = { phase: 'feedback-wrong', picked: 0, correctIndex: 1 };
    expect(reduce(fb, { type: 'REVEAL_DONE' })).toBe(fb);
  });
  it('advancing -> idle clears the picked option', () => {
    const adv: MachineState = { phase: 'advancing', picked: 3, correctIndex: 1 };
    expect(reduce(adv, { type: 'REVEAL_DONE' })).toEqual({ phase: 'idle', picked: null, correctIndex: null });
  });
  it('LOAD goes to idle with cards and to done without (also from done)', () => {
    const done: MachineState = { phase: 'done', picked: null, correctIndex: null };
    expect(reduce(done, { type: 'LOAD', hasCards: true }).phase).toBe('idle');
    expect(reduce(INITIAL_STATE, { type: 'LOAD', hasCards: false }).phase).toBe('done');
  });
  it('holdFor reads the timing table', () => {
    const t = timingFor({ reducedMotion: false, fast: false });
    expect(holdFor('feedback-correct', t)).toBe(750);
    expect(holdFor('feedback-wrong', t)).toBe(1600);
    expect(holdFor('advancing', t)).toBe(450);
    expect(holdFor('idle', t)).toBeNull();
    expect(holdFor('done', t)).toBeNull();
  });
});

describe('GameMachine with fake timers', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function make(opts: { reduced?: boolean; hasNext?: () => boolean } = {}) {
    const log: string[] = [];
    const machine = new GameMachine({
      timing: () => timingFor({ reducedMotion: opts.reduced ?? false, fast: false }),
      hasNext: opts.hasNext ?? (() => true),
      onChange: (next, _prev, event) => log.push(`${event.type}->${next.phase}`),
    });
    return { machine, log };
  }

  it('correct answer: feedback for 750 ms, then 450 ms reveal, then idle', () => {
    const { machine, log } = make();
    expect(machine.answer(1, 1)).toBe(true);
    expect(machine.state.phase).toBe('feedback-correct');
    vi.advanceTimersByTime(749);
    expect(machine.state.phase).toBe('feedback-correct');
    vi.advanceTimersByTime(1);
    expect(machine.state.phase).toBe('advancing');
    vi.advanceTimersByTime(449);
    expect(machine.state.phase).toBe('advancing');
    vi.advanceTimersByTime(1);
    expect(machine.state.phase).toBe('idle');
    expect(log).toEqual(['ANSWER->feedback-correct', 'HOLD_ELAPSED->advancing', 'REVEAL_DONE->idle']);
  });

  it('wrong answer: feedback for 1,600 ms', () => {
    const { machine } = make();
    machine.answer(0, 2);
    expect(machine.state.phase).toBe('feedback-wrong');
    vi.advanceTimersByTime(1599);
    expect(machine.state.phase).toBe('feedback-wrong');
    vi.advanceTimersByTime(1);
    expect(machine.state.phase).toBe('advancing');
  });

  it('ignores taps during feedback-correct, feedback-wrong and advancing', () => {
    const { machine, log } = make();
    machine.answer(1, 1);
    expect(machine.answer(2, 1)).toBe(false);
    vi.advanceTimersByTime(750);
    expect(machine.answer(2, 2)).toBe(false); // advancing
    vi.advanceTimersByTime(450);
    expect(machine.state.phase).toBe('idle');
    machine.answer(0, 3);
    expect(machine.answer(3, 3)).toBe(false); // feedback-wrong
    expect(log.filter((l) => l.startsWith('ANSWER'))).toHaveLength(2);
  });

  it('a double tap in the same instant counts as one answer', () => {
    const { machine } = make();
    expect(machine.answer(1, 1)).toBe(true);
    expect(machine.answer(1, 1)).toBe(false);
  });

  it('the last card goes straight to done (no reveal) and ignores taps', () => {
    const { machine } = make({ hasNext: () => false });
    machine.answer(1, 1);
    vi.advanceTimersByTime(750);
    expect(machine.state.phase).toBe('done');
    expect(machine.answer(0, 0)).toBe(false);
    vi.advanceTimersByTime(5000);
    expect(machine.state.phase).toBe('done');
  });

  it('reduced motion: same hold times, 150 ms cross-fade instead of the 450 ms reveal', () => {
    const { machine } = make({ reduced: true });
    machine.answer(0, 0);
    vi.advanceTimersByTime(750);
    expect(machine.state.phase).toBe('advancing');
    vi.advanceTimersByTime(149);
    expect(machine.state.phase).toBe('advancing');
    vi.advanceTimersByTime(1);
    expect(machine.state.phase).toBe('idle');
  });

  it('load() restarts: done -> idle, and a pending timer does not fire afterwards', () => {
    const { machine } = make({ hasNext: () => false });
    machine.answer(1, 1);
    machine.load(true);
    expect(machine.state.phase).toBe('idle');
    vi.advanceTimersByTime(5000);
    expect(machine.state.phase).toBe('idle');
    machine.load(false);
    expect(machine.state.phase).toBe('done');
    machine.load(true);
    expect(machine.state.phase).toBe('idle');
  });

  it('dispose() stops the timers', () => {
    const { machine } = make();
    machine.answer(1, 1);
    machine.dispose();
    vi.advanceTimersByTime(5000);
    expect(machine.state.phase).toBe('feedback-correct');
  });
});
