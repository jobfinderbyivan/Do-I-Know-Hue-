/**
 * Plausibility checks for a leaderboard snapshot, run by the SERVER (docs/DECISIONS.md section 5, "Card state").
 *
 * HONEST LIMITS. This is plausibility checking, NOT tamper-proofing. The server has no way to see the answers:
 * it only receives the card states the device claims to have. A determined cheater can build a snapshot that is
 * perfectly consistent (right dates, right intervals, right growth) without ever playing, and no rule here can
 * tell. What the checks DO achieve:
 *  - They reject accidents and crude edits: impossible dates, a streak above its own best, a card "learned" in
 *    less time than the schedule allows, a due date that does not follow the ladder, more new cards in a day than
 *    the app can hand out, ids that are not in the deck.
 *  - They make a forged snapshot have to CLAIM a long history: answer number s on a card cannot happen sooner than
 *    2^s - 2 days after the first answer (answers on days 0, 2, 6, 14, 30 ...), so a faked Level 3 snapshot must
 *    claim at least ~30 days. They do NOT make faking expensive in real time: nothing here compares the claimed
 *    history with the server's own clock since the account first synced, so one request can carry a whole history.
 *  - They never trust the client's own totals: every count the server stores is RECOMPUTED here from the card
 *    states that passed (`sanitisedCounts`). `settings`, `newToday` and `levelsReached` are ignored.
 * Everything is deterministic and offline: no network, and the clock is the `serverToday` argument.
 *
 * Dates: the server's date can differ from the player's local date by up to a day, so dates up to
 * `serverToday + 1 day` are accepted.
 */

import { addDays, daysBetween, isISODate } from './dates';
import { intervalDays } from './scheduler';
import { MAX_REVIEWS_PER_DAY } from './session';
import { MONTH_PROVEN_DAYS } from './stages';
import type { ISODate, Progress } from './types';

/** Most cards a player can start on one day. The app never hands out more than 30; 60 leaves slack (section 5). */
export const MAX_NEW_PER_DAY_PLAUSIBLE = 60;
/** Most answers on one day: the review cap plus the new-card allowance. */
export const MAX_ANSWERS_PER_DAY_PLAUSIBLE = MAX_REVIEWS_PER_DAY + MAX_NEW_PER_DAY_PLAUSIBLE;
/** Stop listing issues after this many; `ok` is already false by then. */
export const MAX_ISSUES = 100;

export interface ValidationIssue {
  /** Stable machine-readable code, for example 'too-fast' or 'due-mismatch'. */
  code: string;
  message: string;
  cardId?: string;
}

/** Counts recomputed by the server from the card states that passed every check. */
export interface SanitisedCounts {
  deckSize: number;
  /** Valid cards answered at least once. */
  introduced: number;
  /** #(streak >= 1 / 3 / 5): the leaderboard counts (current state). */
  out1: number;
  out2: number;
  out3: number;
  /** #(best >= 1 / 3 / 5): the latched counts that decide the levels. */
  best1: number;
  best3: number;
  best5: number;
  /** Min over ALL deck cards of the longest proven recall gap; 0 unless every deck card is present and valid. */
  memorySpanDays: number;
  level1: boolean;
  level2: boolean;
  level3: boolean;
  monthProven: boolean;
}

export interface ValidationResult {
  ok: boolean;
  issues: ValidationIssue[];
  sanitisedCounts: SanitisedCounts;
}

/** Nothing played before this date can be genuine: the app did not exist. A cheap floor against backdated forgeries. */
export const EARLIEST_PLAUSIBLE_DATE: ISODate = '2026-01-01';

export interface ValidateOptions {
  /**
   * Exact deck membership test. Without it only the id shape and `deckSize` are checked, which lets a forger invent
   * well-formed ids. The server must NOT use this low-level function directly: call validateForServer(), which requires it.
   */
  isKnownCardId?: (id: string) => boolean;
  maxNewPerDay?: number;
  /** Earliest plausible startedOn / first-answer date (default EARLIEST_PLAUSIBLE_DATE). */
  earliestDate?: ISODate;
}

/** A card id is lowercase 'rrggbb' hex, with an optional '-2', '-3' collision suffix (section 4). */
const ID_SHAPE = /^[0-9a-f]{6}(?:-\d{1,4})?$/;

/**
 * Fewest whole days after the first answer on which answer number `s` (the s-th correct answer in a row) can
 * happen: the sum of the intervals after answers 1 to s-1. This equals 2^s - 2 up to s = 9 (answers on days 0,
 * 2, 6, 14, 30, 62, 126, 254, 510) and is smaller above that, because intervals are capped at 365 days (section 5).
 */
export function minDaysForStreak(s: number): number {
  // Closed form (a loop over `s` let one request with best = 999,999,999 block the server for tens of seconds).
  // Intervals are 2^k for k = 1..8 and 365 from k = 9 on (section 5), so the sum is 2^s - 2 up to s = 9 and
  // 510 + 365 * (s - 9) above that.
  if (!(s > 1)) return 0;
  if (s <= 9) return 2 ** s - 2;
  return 510 + intervalDays(9) * (s - 9);
}

/**
 * Highest streak the validator accepts. Past streak 9 every step adds a year, so 99 is already about 90 years of
 * daily-ladder answers; anything higher is a forgery or a bug, and the cap keeps all arithmetic below cheap.
 */
export const MAX_STREAK = 99;

const COUNT_FIELDS = ['streak', 'best', 'longestGap', 'wrong'] as const;

function isCount(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1e9;
}

function emptyCounts(deckSize: number): SanitisedCounts {
  return {
    deckSize,
    introduced: 0,
    out1: 0,
    out2: 0,
    out3: 0,
    best1: 0,
    best3: 0,
    best5: 0,
    memorySpanDays: 0,
    level1: false,
    level2: false,
    level3: false,
    monthProven: false,
  };
}

/**
 * Checks one uploaded progress snapshot.
 *
 * @param progress   the uploaded snapshot (untrusted; any JSON value is safe to pass).
 * @param deckSize   number of cards in the deck the server knows (never taken from the client).
 * @param serverToday the server's calendar date 'YYYY-MM-DD'.
 * @param previous   the last snapshot stored for this player, if any (enables the growth and no-regression checks).
 */
export function validateSnapshot(
  progress: unknown,
  deckSize: number,
  serverToday: ISODate,
  previous?: Progress | null,
  options: ValidateOptions = {},
): ValidationResult {
  const issues: ValidationIssue[] = [];
  const issue = (code: string, message: string, cardId?: string): void => {
    if (issues.length < MAX_ISSUES) issues.push(cardId === undefined ? { code, message } : { code, message, cardId });
    else if (issues.length === MAX_ISSUES) issues.push({ code: 'truncated', message: 'More issues were found and not listed.' });
  };
  const counts = emptyCounts(deckSize);

  if (!isISODate(serverToday)) throw new RangeError('validateSnapshot needs a valid serverToday');
  const horizon = addDays(serverToday, 1);

  const p = progress as Partial<Progress> | null;
  if (typeof p !== 'object' || p === null || typeof p.cards !== 'object' || p.cards === null || Array.isArray(p.cards)) {
    issue('shape', 'Snapshot has no card table.');
    return { ok: false, issues, sanitisedCounts: counts };
  }
  if (typeof p.deckId !== 'string' || p.deckId.length === 0) issue('shape', 'deckId is missing.');
  const startedOn = p.startedOn;
  const earliest = options.earliestDate ?? EARLIEST_PLAUSIBLE_DATE;
  const startedOk = isISODate(startedOn) && startedOn <= horizon && startedOn >= earliest;
  if (!startedOk) issue('date', `startedOn is not a valid date between ${earliest} and tomorrow.`);
  const startDay: ISODate = startedOk ? (startedOn as ISODate) : horizon;
  const maxNewPerDay = options.maxNewPerDay ?? MAX_NEW_PER_DAY_PLAUSIBLE;

  const entries = Object.entries(p.cards);
  if (entries.length > deckSize) issue('too-many-cards', `${entries.length} card entries for a deck of ${deckSize}.`);

  let sumBest = 0;
  let sumWrong = 0;
  let newestLast: ISODate | null = null;
  const firstPerDay = new Map<ISODate, number>();
  const valid: Array<{ streak: number; best: number; longestGap: number }> = [];

  for (const [id, raw] of entries) {
    const known = options.isKnownCardId ? options.isKnownCardId(id) : ID_SHAPE.test(id);
    if (!known) {
      issue('unknown-card', `Card id ${id.slice(0, 24)} is not in the deck.`, id);
      continue;
    }
    // `bad` records an issue AND marks this card as failed, so it is left out of the recomputed counts. (Counting
    // issues instead would break once the issue list is truncated.)
    let failed = false;
    const bad = (code: string, message: string): void => {
      failed = true;
      issue(code, message, id);
    };
    const c = raw as unknown as Record<string, unknown> | null;
    if (typeof c !== 'object' || c === null) {
      bad('shape', 'Card state is not an object.');
      continue;
    }
    for (const f of COUNT_FIELDS) if (!isCount(c[f])) bad('number', `${f} must be a non-negative whole number.`);
    if (isCount(c.streak) && c.streak > MAX_STREAK) bad('number', `streak must be at most ${MAX_STREAK}.`);
    if (isCount(c.best) && c.best > MAX_STREAK) bad('number', `best must be at most ${MAX_STREAK}.`);
    const { first, last, due } = c;
    // first and last are real answer dates, so they cannot lie after tomorrow; `due` lies in the future by design.
    const pastOk = (v: unknown): boolean => v === null || (isISODate(v) && v <= horizon);
    if (!pastOk(first) || !pastOk(last) || !(due === null || isISODate(due))) {
      bad('date', 'first, last or due is not a valid date (first and last may not lie after tomorrow).');
    }
    if (!failed) {
      const { streak, best, longestGap, wrong } = c as { streak: number; best: number; longestGap: number; wrong: number };
      const nulls = [first, last, due].filter((v) => v === null).length;
      if (nulls !== 0 && nulls !== 3) {
        bad('null-mix', 'first, last and due must be all set or all empty.');
      } else if (nulls === 3) {
        if (streak !== 0 || best !== 0 || longestGap !== 0 || wrong !== 0) bad('unanswered-state', 'A never-answered card has non-zero counters.');
      } else {
        const f = first as ISODate;
        const l = last as ISODate;
        const d = due as ISODate;
        if (f < startDay) bad('order', 'first is before startedOn.');
        if (l < f) bad('order', 'last is before first.');
        if (streak > best) bad('streak-best', 'streak is above best.');
        const span = daysBetween(f, l);
        const needDays = best >= 1 ? minDaysForStreak(best) : 0;
        if (best >= 1 && span < needDays) {
          bad('too-fast', `best ${best} needs at least ${needDays} days between first and last, got ${span}.`);
        }
        if (longestGap > span) bad('gap', 'longestGap is longer than the card has existed.');
        // A streak of `best` answers needs a wait of at least intervalDays(best - 1) before its last step, because the
        // app only shows a card once it is due. So the longest gap cannot be shorter than that.
        if (best >= 2 && longestGap < intervalDays(best - 1)) bad('gap-too-short', 'longestGap is shorter than the ladder allows for this best streak.');
        if (wrong + best > span + 1) bad('too-many-answers', 'More answers than days (one answer per card per day).');
        const onLadder = d === addDays(l, intervalDays(streak));
        const afterMiss = wrong >= 1 && d === addDays(l, 1);
        if (!onLadder && !afterMiss) bad('due-mismatch', 'due does not follow the interval ladder.');
      }
    }
    if (failed) continue;

    // The card passed every check: it may contribute to the recomputed counts.
    const s = c as { streak: number; best: number; longestGap: number; wrong: number };
    valid.push({ streak: s.streak, best: s.best, longestGap: s.longestGap });
    sumBest += s.best;
    sumWrong += s.wrong;
    if (typeof first === 'string') firstPerDay.set(first, (firstPerDay.get(first) ?? 0) + 1);
    if (typeof last === 'string' && (newestLast === null || last > newestLast)) newestLast = last;
  }

  for (const [day, n] of firstPerDay) {
    if (n > maxNewPerDay) issue('new-per-day', `${n} cards were started on ${day}; the app hands out at most ${maxNewPerDay}.`);
  }
  if (typeof p.introduced === 'number' && p.introduced !== entries.length) {
    issue('introduced-mismatch', 'introduced does not equal the number of card entries.');
  }

  // Player statistics (they feed accuracy and answer totals on the leaderboard).
  const st = p.stats as Partial<Progress['stats']> | undefined;
  if (typeof st !== 'object' || st === null) {
    issue('stats', 'stats are missing.');
  } else if (![st.answers, st.correct, st.dayStreak, st.longestDayStreak].every(isCount)) {
    issue('stats', 'stats counters must be non-negative whole numbers.');
  } else {
    const answers = st.answers as number;
    const correct = st.correct as number;
    const days = daysBetween(startDay, horizon) + 1;
    if (correct > answers) issue('stats', 'correct is above answers.');
    if (correct < sumBest) issue('stats', 'correct is below the sum of the cards\' best streaks.');
    if (answers - correct < sumWrong) issue('stats', 'wrong answers are fewer than the cards\' wrong counters.');
    if (answers > days * MAX_ANSWERS_PER_DAY_PLAUSIBLE) issue('stats', 'More answers than the app allows in this time.');
    if ((st.dayStreak as number) > days || (st.longestDayStreak as number) > days || (st.dayStreak as number) > (st.longestDayStreak as number)) {
      issue('stats', 'Day streak is longer than the player has existed.');
    }
    const lp = st.lastPlayedOn;
    if (lp !== null && lp !== undefined && !(isISODate(lp) && lp <= horizon && lp >= startDay)) issue('stats', 'lastPlayedOn is not a plausible date.');
    if (newestLast !== null && (lp === null || lp === undefined || lp < newestLast)) issue('stats', 'lastPlayedOn is before the newest card answer.');
  }

  // Comparison with the previous snapshot: progress only moves forward, at a plausible speed.
  if (previous && previous.deckId === p.deckId) {
    if (previous.startedOn !== p.startedOn) issue('regression', 'startedOn changed.');
    const cards = p.cards as Record<string, Partial<Progress['cards'][string]>>;
    for (const [id, was] of Object.entries(previous.cards)) {
      const now = cards[id];
      if (!now) {
        issue('regression', 'A previously answered card disappeared.', id);
      } else if (
        now.first !== was.first ||
        (now.best ?? 0) < was.best ||
        (now.wrong ?? 0) < was.wrong ||
        (now.longestGap ?? 0) < was.longestGap ||
        (typeof now.last === 'string' && was.last !== null && now.last < was.last)
      ) {
        issue('regression', 'A card moved backwards (first changed, or best, wrong, longestGap or last went down).', id);
      }
    }
    if (st && isCount(st.answers) && isCount(st.correct)) {
      if (st.answers < previous.stats.answers || st.correct < previous.stats.correct) issue('regression', 'Answer totals went down.');
      const since = daysBetween(previous.stats.lastPlayedOn ?? previous.startedOn, horizon) + 1;
      if (st.answers - previous.stats.answers > since * MAX_ANSWERS_PER_DAY_PLAUSIBLE) {
        issue('growth', 'More answers since the previous snapshot than the app allows in that time.');
      }
    }
  }

  // Recompute every count from the cards that passed. Never read counts from the client.
  const n = Math.min(valid.length, deckSize);
  counts.introduced = n;
  for (const c of valid) {
    if (c.streak >= 1) counts.out1++;
    if (c.streak >= 3) counts.out2++;
    if (c.streak >= 5) counts.out3++;
    if (c.best >= 1) counts.best1++;
    if (c.best >= 3) counts.best3++;
    if (c.best >= 5) counts.best5++;
  }
  for (const k of ['out1', 'out2', 'out3', 'best1', 'best3', 'best5'] as const) counts[k] = Math.min(counts[k], deckSize);
  if (deckSize > 0 && valid.length === deckSize) counts.memorySpanDays = Math.min(...valid.map((c) => c.longestGap));
  counts.level1 = deckSize > 0 && counts.best1 >= deckSize;
  counts.level2 = deckSize > 0 && counts.best3 >= deckSize;
  counts.level3 = deckSize > 0 && counts.best5 >= deckSize;
  counts.monthProven = deckSize > 0 && counts.memorySpanDays >= MONTH_PROVEN_DAYS;

  // A snapshot-level problem (too many new cards in a day, impossible stats, going backwards, wrong card count) means the
  // snapshot as a whole cannot be trusted, so NOTHING from it may be credited. Per-card problems only drop those cards.
  const snapshotLevel = issues.some((i) => SNAPSHOT_LEVEL_CODES.has(i.code));
  return { ok: issues.length === 0, issues, sanitisedCounts: snapshotLevel ? emptyCounts(deckSize) : counts };
}

/** Issue codes that taint the whole snapshot (see the end of validateSnapshot). */
const SNAPSHOT_LEVEL_CODES: ReadonlySet<string> = new Set(['shape', 'date', 'new-per-day', 'introduced-mismatch', 'stats', 'regression', 'growth', 'too-many-cards']);

/**
 * The entry point the SERVER must use. Unlike validateSnapshot it cannot be called without the deck's real card ids,
 * so a forger cannot invent well-formed ids. Returns the same result; when `ok` is false, reject the sync (HTTP 422)
 * and keep the stored state: the zeroed counts must never be stored.
 */
export function validateForServer(
  progress: unknown,
  deck: { size: number; ids: ReadonlySet<string> },
  serverToday: ISODate,
  previous?: Progress | null,
  options: Omit<ValidateOptions, 'isKnownCardId'> = {},
): ValidationResult {
  return validateSnapshot(progress, deck.size, serverToday, previous, { ...options, isKnownCardId: (id) => deck.ids.has(id) });
}
