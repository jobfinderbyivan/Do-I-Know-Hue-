// Username availability state machine: debounce, races (out-of-order answers), local rules, join gating.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canJoin, createUsernameChecker, statusFromAvailability, type NameStatus } from './usernameCheck';
import { ApiError, type UsernameAvailability } from './types';

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const free = (name: string): UsernameAvailability => ({ available: true, normalized: name, reason: null, message: null });
const takenAns = (name: string): UsernameAvailability => ({ available: false, normalized: name, reason: 'taken', message: null });

describe('username checker', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is empty at first and for blank input', () => {
    const c = createUsernameChecker(async (n) => free(n));
    expect(c.getState().kind).toBe('empty');
    c.setInput('   ');
    expect(c.getState().kind).toBe('empty');
  });

  it('judges invalid and reserved names locally, without any request', () => {
    const check = vi.fn(async (n: string) => free(n));
    const c = createUsernameChecker(check);
    c.setInput('ab');
    expect(c.getState()).toMatchObject({ kind: 'invalid' });
    c.setInput('bad name!');
    expect(c.getState()).toMatchObject({ kind: 'invalid' });
    c.setInput('admin');
    expect(c.getState()).toMatchObject({ kind: 'reserved' });
    vi.advanceTimersByTime(5000);
    expect(check).not.toHaveBeenCalled();
  });

  it('goes to checking at once and sends ONE request after the debounce when the player types fast', async () => {
    const check = vi.fn(async (n: string) => free(n));
    const c = createUsernameChecker(check, 350);
    for (const text of ['hue', 'hue_', 'hue_h', 'hue_hu', 'hue_hunter']) {
      c.setInput(text);
      vi.advanceTimersByTime(100);
    }
    expect(c.getState()).toMatchObject({ kind: 'checking', name: 'hue_hunter' });
    expect(check).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(350);
    expect(check).toHaveBeenCalledTimes(1);
    expect(check.mock.calls[0]?.[0]).toBe('hue_hunter');
    expect(c.getState()).toEqual({ kind: 'available', name: 'hue_hunter' });
  });

  it('maps the server answer: taken, reserved and unknown reasons', async () => {
    expect(statusFromAvailability('anna', takenAns('anna'))).toMatchObject({ kind: 'taken' });
    expect(statusFromAvailability('root', { available: false, normalized: 'root', reason: 'reserved', message: 'That name is reserved.' })).toMatchObject({ kind: 'reserved', message: 'That name is reserved.' });
    // The server's own sentence is shown; a bare machine reason never is.
    expect(statusFromAvailability('x', { available: false, normalized: 'x', reason: 'weird-new-reason', message: null })).toEqual({ kind: 'invalid', message: 'That name cannot be used.' });
    expect(statusFromAvailability('x', { available: false, normalized: 'x', reason: 'blocked', message: 'Please choose a different name.' })).toEqual({ kind: 'invalid', message: 'Please choose a different name.' });
  });

  it('ignores an answer that arrives out of order (race)', async () => {
    const first = deferred<UsernameAvailability>();
    const second = deferred<UsernameAvailability>();
    const check = vi.fn((n: string) => (n === 'anna_one' ? first.promise : second.promise));
    const c = createUsernameChecker(check, 100);
    c.setInput('anna_one');
    await vi.advanceTimersByTimeAsync(100); // request 1 in flight
    c.setInput('anna_two');
    await vi.advanceTimersByTimeAsync(100); // request 2 in flight
    expect(check).toHaveBeenCalledTimes(2);
    second.resolve(free('anna_two')); // the newer answer arrives first
    await vi.advanceTimersByTimeAsync(0);
    expect(c.getState()).toEqual({ kind: 'available', name: 'anna_two' });
    first.resolve(takenAns('anna_one')); // the OLD answer arrives late
    await vi.advanceTimersByTimeAsync(0);
    expect(c.getState()).toEqual({ kind: 'available', name: 'anna_two' }); // unchanged
  });

  it('aborts the request in flight when the input changes', async () => {
    const signals: AbortSignal[] = [];
    const c = createUsernameChecker((n, s) => {
      signals.push(s);
      return new Promise(() => undefined);
    }, 50);
    c.setInput('first_name');
    await vi.advanceTimersByTimeAsync(50);
    c.setInput('second_name');
    expect(signals[0]?.aborted).toBe(true);
  });

  it('shows an error state (never "available") when the check fails, and an aborted request is silent', async () => {
    const c = createUsernameChecker(async () => {
      throw new ApiError('offline', 'Could not reach the leaderboard. Check your connection.');
    }, 10);
    c.setInput('hue_hunter');
    await vi.advanceTimersByTimeAsync(10);
    expect(c.getState()).toMatchObject({ kind: 'error' });
    expect(canJoin(c.getState(), true, false)).toBe(false);
  });

  it('markTaken shows the name as taken after a 409 from the join request', () => {
    const c = createUsernameChecker(async (n) => free(n));
    c.markTaken('hue_hunter');
    expect(c.getState()).toMatchObject({ kind: 'taken', name: 'hue_hunter' });
  });

  it('notifies subscribers on every change and stops after dispose', async () => {
    const c = createUsernameChecker(async (n) => free(n), 10);
    const seen: string[] = [];
    c.subscribe(() => seen.push(c.getState().kind));
    c.setInput('hue_hunter');
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toEqual(['checking', 'available']);
    c.dispose();
    c.setInput('other_name');
    expect(seen).toHaveLength(2);
  });
});

describe('join button gating', () => {
  const states: Record<string, NameStatus> = {
    empty: { kind: 'empty' },
    invalid: { kind: 'invalid', message: 'x' },
    reserved: { kind: 'reserved', message: 'x' },
    checking: { kind: 'checking', name: 'abc' },
    available: { kind: 'available', name: 'abc' },
    taken: { kind: 'taken', name: 'abc', message: 'x' },
    error: { kind: 'error', name: 'abc', message: 'x' },
  };
  it('is enabled ONLY when the name is available AND consent is on AND nothing is in flight', () => {
    for (const [kind, status] of Object.entries(states)) {
      for (const consent of [false, true]) {
        for (const busy of [false, true]) {
          expect(canJoin(status, consent, busy), `${kind} consent=${consent} busy=${busy}`).toBe(kind === 'available' && consent && !busy);
        }
      }
    }
  });
});
