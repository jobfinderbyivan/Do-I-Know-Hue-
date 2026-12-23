/**
 * Sync payload building: which cards go in a delta, and the PUT /api/sync body (docs/DECISIONS.md section 9).
 *
 * DELTA RULE. The server merges a delta into stored state and replaces it on `full: true`, so a delta only has to
 * carry the cards whose state changed since the last ACKNOWLEDGED sync:
 *  1. Inside one page session we keep the `cards` object that was acknowledged (`baseline`). Progress is immutable
 *     (shared/progress.ts replaces only the answered card's entry), so an unchanged card is the same object and the
 *     comparison is exact and cheap.
 *  2. After a reload there is no baseline. A card can only change by being answered, and an answer stamps
 *     `last = today`, so every card with `last >= ackedOn` (the local date of the last acknowledged sync) is
 *     included. That is a safe superset (cards answered earlier the same day are re-sent once), never a miss.
 *  3. With neither, everything is sent.
 */
import { deriveStats, type CardState, type Deck, type ISODate, type Progress } from '@shared/index';
import type { CardTuple, SyncBody } from './types';

export function cardTuple(c: CardState): CardTuple {
  return [c.streak, c.best, c.first, c.last, c.due, c.longestGap, c.wrong];
}

export function sameCard(a: CardState, b: CardState): boolean {
  return (
    a === b ||
    (a.streak === b.streak &&
      a.best === b.best &&
      a.first === b.first &&
      a.last === b.last &&
      a.due === b.due &&
      a.longestGap === b.longestGap &&
      a.wrong === b.wrong)
  );
}

/** Ids of the cards a delta must carry (see the rule above). `sinceDate` null and `baseline` null means all cards. */
export function changedCardIds(
  cards: Readonly<Record<string, CardState>>,
  baseline: Readonly<Record<string, CardState>> | null,
  sinceDate: ISODate | null,
): string[] {
  const ids = Object.keys(cards);
  if (baseline !== null) {
    return ids.filter((id) => {
      const before = baseline[id];
      const now = cards[id];
      return before === undefined || now === undefined || !sameCard(before, now);
    });
  }
  if (sinceDate !== null) {
    return ids.filter((id) => {
      const last = cards[id]?.last ?? null;
      return last !== null && last >= sinceDate;
    });
  }
  return ids;
}

export interface BuildBodyArgs {
  progress: Progress;
  deck: Deck;
  today: ISODate;
  rev: number;
  full: boolean;
  baseline: Readonly<Record<string, CardState>> | null;
  sinceDate: ISODate | null;
}

/** Builds the PUT /api/sync body. `stats` come from deriveStats so the day streak is as of `today`. */
export function buildSyncBody(a: BuildBodyArgs): { body: SyncBody; ids: string[] } {
  const ids = a.full ? Object.keys(a.progress.cards) : changedCardIds(a.progress.cards, a.baseline, a.sinceDate);
  const cards: Record<string, CardTuple> = {};
  for (const id of ids) {
    const c = a.progress.cards[id];
    if (c) cards[id] = cardTuple(c);
  }
  const s = deriveStats(a.progress, a.deck, a.today);
  return {
    ids,
    body: {
      deckId: a.progress.deckId,
      rev: a.rev,
      today: a.today,
      startedOn: a.progress.startedOn,
      full: a.full,
      cards,
      stats: { answers: s.answers, correct: a.progress.stats.correct, dayStreak: s.dayStreak, longestDayStreak: s.longestDayStreak },
    },
  };
}
