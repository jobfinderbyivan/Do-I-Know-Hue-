/**
 * Calendar-date helpers (docs/DECISIONS.md section 5, "Dates").
 *
 * WHY strings and not timestamps: a card's due date is a local calendar date, not a multiple of 24 hours.
 * A 24-hour rule is one day late across daylight-saving changes (CALCULATED in the research). So all date
 * arithmetic here works on 'YYYY-MM-DD' strings through pure integer day counts (proleptic Gregorian
 * calendar), never through local-time Date objects. That makes it daylight-saving-safe by construction.
 *
 * The ONLY function in the shared package that reads the clock is the default argument of todayLocal().
 */

import type { ISODate } from './types';

/** Hour of the local day at which "today" changes: 04:00 (section 5). Playing at 01:00 still counts as yesterday. */
export const DAY_ROLLOVER_HOUR = 4;

const ISO_SHAPE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Days in a month of the proleptic Gregorian calendar. */
function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/**
 * True for a real calendar date written 'YYYY-MM-DD' (so '2026-02-30' and '2026-13-01' are rejected).
 * Years 0000 to 9999 are accepted shape-wise; the server applies tighter plausibility bounds itself.
 */
export function isISODate(value: unknown): value is ISODate {
  if (typeof value !== 'string') return false;
  const m = ISO_SHAPE.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

/**
 * Days since 1970-01-01 for a civil date (Howard Hinnant's public-domain `days_from_civil` algorithm).
 * Pure integer maths, so it behaves the same in every time zone and for every year.
 */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400; // year of era, 0..399
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1; // day of year, March-based
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy; // day of era
  return era * 146097 + doe - 719468;
}

/** Inverse of daysFromCivil. */
function civilFromDays(z0: number): [number, number, number] {
  const z = z0 + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  return [year, month, day];
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0');
}

/** Formats a civil date as 'YYYY-MM-DD'. */
function formatCivil(year: number, month: number, day: number): ISODate {
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

/**
 * Day number (days since 1970-01-01) of an ISO date.
 * Throws RangeError on a malformed or impossible date: a silent NaN would make a card look "never due".
 */
export function toDayNumber(iso: ISODate): number {
  if (!isISODate(iso)) throw new RangeError(`Not a valid ISO date (YYYY-MM-DD): ${String(iso)}`);
  return daysFromCivil(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), Number(iso.slice(8, 10)));
}

/** ISO date for a day number (days since 1970-01-01). */
export function fromDayNumber(days: number): ISODate {
  const [y, m, d] = civilFromDays(days);
  return formatCivil(y, m, d);
}

/** `iso` plus `n` calendar days (n may be negative). Leap days and daylight-saving changes do not matter here. */
export function addDays(iso: ISODate, n: number): ISODate {
  return fromDayNumber(toDayNumber(iso) + n);
}

/** Whole calendar days from `a` to `b` (positive when `b` is later). */
export function daysBetween(a: ISODate, b: ISODate): number {
  return toDayNumber(b) - toDayNumber(a);
}

/**
 * The player's current "game day" in LOCAL time, rolling over at 04:00 local (section 5).
 *
 * Reads the LOCAL wall-clock fields (year, month, day, hour) of `now`. It deliberately does not subtract
 * four hours of elapsed time: on a daylight-saving change day four elapsed hours are not four wall-clock
 * hours, and subtracting them would put 04:30 on the wrong date. Using the wall-clock hour is correct on
 * every day of the year.
 *
 * @param now injectable for tests; defaults to the real clock (the only clock read in the shared package).
 */
export function todayLocal(now: Date = new Date()): ISODate {
  const time = now.getTime();
  if (Number.isNaN(time)) throw new RangeError('todayLocal needs a valid Date');
  const calendar = formatCivil(now.getFullYear(), now.getMonth() + 1, now.getDate());
  return now.getHours() < DAY_ROLLOVER_HOUR ? addDays(calendar, -1) : calendar;
}
