/**
 * Mapping between the wire/stored card format and the shared `Progress` type, and the rules for turning a validated
 * snapshot into rows (docs/DECISIONS.md section 9, `PUT /api/sync`).
 */

import { DEFAULT_SETTINGS, type CardState, type Progress, type SanitisedCounts } from '@shared';

/** Wire and storage format of one card: [streak, best, first, last, due, longestGap, wrong]. */
export type CardTuple = [number, number, string | null, string | null, string | null, number, number];

export interface StoredStats {
  answers: number;
  correct: number;
  dayStreak: number;
  longestDayStreak: number;
  lastPlayedOn: string | null;
}

export function tupleToState(t: CardTuple): CardState {
  return { streak: t[0], best: t[1], first: t[2], last: t[3], due: t[4], longestGap: t[5], wrong: t[6] };
}

/**
 * Builds the `Progress` object that validateForServer() checks. Fields the server ignores (settings, newToday,
 * levelsReached) get neutral values; `introduced` is derived from the card table, never taken from the client.
 */
export function buildProgress(deckId: string, startedOn: string, cards: Record<string, CardTuple>, stats: StoredStats): Progress {
  const states: Record<string, CardState> = {};
  for (const [id, t] of Object.entries(cards)) states[id] = tupleToState(t);
  return {
    schema: 1,
    deckId,
    startedOn,
    cards: states,
    introduced: Object.keys(states).length,
    newToday: { date: '', quota: 0, taken: 0 },
    levelsReached: {},
    stats,
    settings: { ...DEFAULT_SETTINGS },
  };
}

/** The first non-null `last` date over all cards: the day the player last answered anything. */
export function newestLast(cards: Record<string, CardTuple>): string | null {
  let best: string | null = null;
  for (const t of Object.values(cards)) if (typeof t[3] === 'string' && (best === null || t[3] > best)) best = t[3];
  return best;
}

export function levelOf(counts: Pick<SanitisedCounts, 'level1' | 'level2' | 'level3'>): 0 | 1 | 2 | 3 {
  return counts.level3 ? 3 : counts.level2 ? 2 : counts.level1 ? 1 : 0;
}

/** SQL fragment: the board orderings (section 9: deepest first, then earlier `updated_at`, then username). Fixed text, never user input. */
export const BOARD_ORDER: Record<'overall' | 'daily' | 'weekly' | 'monthly', string> = {
  // 'C' collation: the same username order on every Postgres, whatever the database's locale.
  overall: 's.out3 DESC, s.out2 DESC, s.out1 DESC, s.updated_at ASC, u.username_key COLLATE "C" ASC',
  monthly: 's.out3 DESC, s.out2 DESC, s.out1 DESC, s.updated_at ASC, u.username_key COLLATE "C" ASC',
  weekly: 's.out2 DESC, s.out3 DESC, s.out1 DESC, s.updated_at ASC, u.username_key COLLATE "C" ASC',
  daily: 's.out1 DESC, s.out3 DESC, s.out2 DESC, s.updated_at ASC, u.username_key COLLATE "C" ASC',
};
