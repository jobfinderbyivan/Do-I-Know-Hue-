import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, fromDayNumber, isISODate, toDayNumber, todayLocal } from './dates';

describe('isISODate', () => {
  it('accepts real dates and rejects impossible or malformed ones', () => {
    for (const ok of ['2026-01-01', '2028-02-29', '2000-02-29', '1999-12-31']) expect(isISODate(ok)).toBe(true);
    for (const bad of ['2026-02-29', '2100-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '2026-1-1', '26-01-01', '', ' 2026-01-01', '2026-01-01T00:00', null, undefined, 20260101]) {
      expect(isISODate(bad)).toBe(false);
    }
  });
});

describe('addDays and daysBetween', () => {
  it('crosses months, years and leap days', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2028-02-28', 2)).toBe('2028-03-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2027-09-14', 365)).toBe('2028-09-13'); // leap day inside the span (vector V11)
  });
  it('is daylight-saving safe (pure calendar arithmetic)', () => {
    expect(addDays('2025-03-08', 2)).toBe('2025-03-10'); // US spring forward on 2025-03-09
    expect(daysBetween('2025-03-08', '2025-03-10')).toBe(2);
    expect(daysBetween('2025-11-01', '2025-11-03')).toBe(2); // US fall back on 2025-11-02
  });
  it('daysBetween is signed and round-trips with addDays', () => {
    expect(daysBetween('2026-01-10', '2026-01-01')).toBe(-9);
    expect(daysBetween('2026-01-01', '2026-01-01')).toBe(0);
    for (let n = -800; n <= 800; n += 37) expect(daysBetween('2026-06-15', addDays('2026-06-15', n))).toBe(n);
  });
  it('agrees with Date.UTC over 60 years', () => {
    for (let n = -10000; n < 12000; n += 97) {
      const ref = new Date(Date.UTC(2000, 0, 1) + n * 86400000).toISOString().slice(0, 10);
      expect(addDays('2000-01-01', n)).toBe(ref);
      expect(fromDayNumber(toDayNumber(ref))).toBe(ref);
    }
  });
  it('throws on a malformed date instead of returning NaN', () => {
    expect(() => addDays('2026-02-30', 1)).toThrow(RangeError);
    expect(() => daysBetween('nope', '2026-01-01')).toThrow(RangeError);
  });
});

describe('todayLocal rolls over at 04:00 local time', () => {
  it('counts 00:00 to 03:59 as the previous day', () => {
    expect(todayLocal(new Date(2026, 0, 2, 0, 0, 0))).toBe('2026-01-01');
    expect(todayLocal(new Date(2026, 0, 2, 3, 59, 59))).toBe('2026-01-01');
  });
  it('counts 04:00 onwards as the calendar day', () => {
    expect(todayLocal(new Date(2026, 0, 2, 4, 0, 0))).toBe('2026-01-02');
    expect(todayLocal(new Date(2026, 0, 2, 23, 59, 59))).toBe('2026-01-02');
  });
  it('crosses a month and a year boundary', () => {
    expect(todayLocal(new Date(2026, 2, 1, 2, 0))).toBe('2026-02-28');
    expect(todayLocal(new Date(2027, 0, 1, 1, 0))).toBe('2026-12-31');
    expect(todayLocal(new Date(2028, 2, 1, 3, 0))).toBe('2028-02-29');
  });
  it('rejects an invalid Date', () => {
    expect(() => todayLocal(new Date(NaN))).toThrow(RangeError);
  });
  it('reads the real clock by default and returns a valid date', () => {
    expect(isISODate(todayLocal())).toBe(true);
  });
});
