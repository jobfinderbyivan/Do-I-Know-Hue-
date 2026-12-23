// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClock, rolloverTarget, ROLLOVER_CHECK_MS, watchDayRollover } from './day';

/** Local-time Date helper: the constructor with parts uses the machine's local time zone, like todayLocal. */
const at = (y: number, mo: number, d: number, h: number, mi = 0): Date => new Date(y, mo - 1, d, h, mi, 0, 0);

describe('game day (rolls over at 04:00 local time, section 5)', () => {
  it('03:59 still belongs to yesterday, 04:00 starts the new day', () => {
    expect(makeClock(null, () => at(2026, 3, 10, 3, 59))()).toBe('2026-03-09');
    expect(makeClock(null, () => at(2026, 3, 10, 4, 0))()).toBe('2026-03-10');
    expect(makeClock(null, () => at(2026, 3, 10, 23, 59))()).toBe('2026-03-10');
  });
  it('the today= override freezes the day', () => {
    expect(makeClock('2030-01-01', () => at(2026, 3, 10, 12))()).toBe('2030-01-01');
  });
  it('rolloverTarget returns the new day only when it differs', () => {
    expect(rolloverTarget('2026-03-10', () => '2026-03-10')).toBeNull();
    expect(rolloverTarget('2026-03-10', () => '2026-03-11')).toBe('2026-03-11');
  });
});

describe('watchDayRollover', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('checks once a minute and when the page becomes visible; stop() removes both', () => {
    const check = vi.fn();
    const stop = watchDayRollover(check);
    vi.advanceTimersByTime(ROLLOVER_CHECK_MS * 3);
    expect(check).toHaveBeenCalledTimes(3);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(check).toHaveBeenCalledTimes(3);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(check).toHaveBeenCalledTimes(4);
    stop();
    vi.advanceTimersByTime(ROLLOVER_CHECK_MS * 3);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(check).toHaveBeenCalledTimes(4);
  });
});
