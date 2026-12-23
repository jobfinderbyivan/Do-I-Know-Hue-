/**
 * Player-facing wording for what the leaderboard server says when it turns a request down.
 *
 * The server answers errors as `{ code, message, ...extra }` and, for a rejected sync (422 'implausible'), a list of
 * `issues` with the machine codes of shared/validate.ts. A player must never be shown a bare code such as "too-fast"
 * (docs/DECISIONS.md section 9 is the written contract; this file is the client's reading of the codes).
 */
import type { ApiError } from './types';

/** One short clause per validator issue code (shared/validate.ts). Unknown codes fall back to a general sentence. */
const ISSUE_TEXT: Record<string, string> = {
  'too-fast': 'a color is marked as learned faster than the schedule allows',
  'due-mismatch': 'a color is due on a day that does not follow the schedule',
  'streak-best': 'a color has a current streak above its best streak',
  'too-many-answers': 'a color has more answers than days',
  gap: 'a color has a recall gap longer than its own history',
  order: 'some dates are in the wrong order',
  date: 'some dates are not real or lie in the future',
  'null-mix': 'a color has only some of its dates filled in',
  'unanswered-state': 'a color that was never answered has counters above zero',
  number: 'a counter is not a whole number',
  shape: 'the saved progress has an unexpected shape',
  'unknown-card': 'a color is not part of this deck',
  'too-many-cards': 'there are more colors than the deck has',
  'new-per-day': 'more new colors were started on one day than the app hands out',
  'introduced-mismatch': 'the number of colors met does not match the colors listed',
  stats: 'the answer totals do not match the colors',
  regression: 'the progress goes backwards compared with what the board already holds',
  growth: 'more answers than the app allows since the last sync',
};

export function issueText(code: string): string {
  return ISSUE_TEXT[code] ?? 'some of the saved progress looks impossible';
}

/** "a color is marked ..., and the answer totals ...": the first two distinct issues, in words. */
export function describeIssueList(codes: readonly string[]): string {
  const unique = [...new Set(codes)].filter((c) => c !== 'truncated');
  if (unique.length === 0) return '';
  const first = issueText(unique[0] as string);
  if (unique.length === 1) return first;
  return `${first}, and ${issueText(unique[1] as string)}${unique.length > 2 ? ` (and ${unique.length - 2} more kind${unique.length - 2 === 1 ? '' : 's'} of problem)` : ''}`;
}

export const RELOAD_TEXT = 'The leaderboard now uses a newer set of colors than this copy of the app. Reload the page to get the new deck; your progress stays on this device.';

/** The sentence shown when a sync was refused as not acceptable (HTTP 400, 403 or 422). Never loops: see syncController. */
export function rejectedSyncText(e: ApiError): string {
  if (e.code === 'clock-skew') {
    return 'The date on this device is more than a day away from the leaderboard\u2019s date, so the leaderboard did not take your progress. Check the date and time on this device.';
  }
  const issues = describeIssueList(e.issues.map((i) => i.code));
  const tail = 'Nothing on the board was changed and your progress on this device is untouched. It will be tried again after you play more.';
  if (issues !== '') return `The leaderboard did not accept your progress: ${issues}. ${tail}`;
  return `The leaderboard did not accept your progress (${e.message}). ${tail}`;
}
