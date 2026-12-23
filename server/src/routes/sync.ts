/**
 * PUT /api/sync (docs/DECISIONS.md section 9).
 *
 * The device sends its card states; the server never trusts totals. Flow, all inside one transaction that first locks
 * the player's row (so two syncs of the same player, or a sync racing a delete, run one after the other):
 *   1. merge: `full: true` replaces the stored cards, otherwise the sent cards are merged into the stored ones;
 *   2. validate the MERGED snapshot with shared/validate.ts validateForServer() against the stored previous state;
 *   3. not ok: answer 422 with the issues and write NOTHING (the transaction only read);
 *   4. ok: store cards, store the RECOMPUTED counts (sanitisedCounts), answer with them and the player's rank.
 */

import type { FastifyInstance } from 'fastify';
import { daysBetween, isISODate, validateForServer } from '@shared';
import { requireUser } from '../auth';
import { type AppContext, serverToday } from '../context';
import { HttpError } from '../errors';
import { parse } from '../http';
import { type CardTuple, type StoredStats, buildProgress, levelOf, newestLast } from '../progress-store';
import { syncBody } from '../schemas';
import { countRanked, ownEntry } from './leaderboard';

interface ProgressRow {
  deck_id: string;
  rev: number;
  started_on: string;
  cards: Record<string, CardTuple>;
  stats: StoredStats;
}

/** Local dates may differ from the server's UTC date by one day either way (see shared/validate.ts, "Dates"). */
const MAX_CLOCK_SKEW_DAYS = 1;

export function registerSyncRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, deck } = ctx;

  app.put('/api/sync', { ...ctx.limit('sync', true) }, async (req) => {
    const user = await requireUser(db, req);
    const body = parse(syncBody, req.body, 'body');
    const today = serverToday(ctx);

    if (body.deckId !== deck.deckId) {
      throw new HttpError(409, 'deck-mismatch', 'The progress belongs to a different deck than the one this server uses.', { activeDeckId: deck.deckId });
    }
    if (!isISODate(body.today) || Math.abs(daysBetween(today, body.today)) > MAX_CLOCK_SKEW_DAYS) {
      throw new HttpError(422, 'clock-skew', 'The date on this device differs from the server date by more than a day. Fix the device clock and try again.', { serverToday: today });
    }
    const sentCount = Object.keys(body.cards).length;
    if (sentCount > deck.size) {
      throw new HttpError(422, 'implausible', 'More card entries than the deck has.', { issues: [{ code: 'too-many-cards', message: `${sentCount} entries for a deck of ${deck.size}.` }] });
    }

    const nowIso = ctx.now().toISOString();
    const outcome = await db.transaction(async (tx) => {
      // Lock the player's row first: serialises concurrent syncs, and a delete that wins leaves nothing to lock.
      const locked = await tx.query('select id from users where id = $1 for update', [user.id]);
      if (locked.rows.length === 0) throw new HttpError(401, 'unauthorized', 'Missing or unknown secret.');

      const { rows } = await tx.query<ProgressRow>('select deck_id, rev, started_on::text as started_on, cards, stats from progress where user_id = $1', [user.id]);
      const stored = rows[0];
      const sameDeck = stored !== undefined && stored.deck_id === deck.deckId;
      if (stored && !sameDeck && !body.full) {
        throw new HttpError(409, 'full-required', 'The stored progress is for an older deck. Send the whole progress with full: true.');
      }
      const previous = sameDeck ? buildProgress(stored.deck_id, stored.started_on, stored.cards, stored.stats) : null;

      const sent = body.cards as Record<string, CardTuple>;
      const cards: Record<string, CardTuple> = body.full || !sameDeck ? { ...sent } : { ...stored.cards, ...sent };
      // lastPlayedOn is not part of the wire stats in section 9; derive it from the newest card answer when absent.
      const lastPlayedOn = body.stats.lastPlayedOn !== undefined ? body.stats.lastPlayedOn : newestLast(cards);
      const stats: StoredStats = {
        answers: body.stats.answers,
        correct: body.stats.correct,
        dayStreak: body.stats.dayStreak,
        longestDayStreak: body.stats.longestDayStreak,
        lastPlayedOn,
      };
      const candidate = buildProgress(deck.deckId, body.startedOn, cards, stats);
      const result = validateForServer(candidate, { size: deck.size, ids: deck.ids }, today, previous);
      if (!result.ok) return { ok: false as const, issues: result.issues };

      const c = result.sanitisedCounts;
      const rev = (stored?.rev ?? 0) + 1;
      const level = levelOf(c);
      const levelOn = (reached: boolean): string | null => (reached ? today : null);

      await tx.query(
        `insert into progress (user_id, deck_id, rev, started_on, cards, stats, updated_at)
         values ($1, $2, $3, $4::date, $5::jsonb, $6::jsonb, $7::timestamptz)
         on conflict (user_id) do update
           set deck_id = excluded.deck_id, rev = excluded.rev, started_on = excluded.started_on,
               cards = excluded.cards, stats = excluded.stats, updated_at = excluded.updated_at`,
        [user.id, deck.deckId, rev, body.startedOn, JSON.stringify(cards), JSON.stringify(stats), nowIso],
      );

      // `updated_at` moves only when the (out1, out2, out3) triple changes: it is the leaderboard tie-break
      // ("reached it first"), so syncing more often must never push a player down. Level dates are kept once set.
      await tx.query(
        `insert into stats (user_id, deck_id, deck_size, out1, out2, out3, level, level1_on, level2_on, level3_on, memory_span_days,
                            month_proven, answers, correct, day_streak, longest_day_streak, last_played_on, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8::date, $9::date, $10::date, $11, $12, $13, $14, $15, $16, $17::date, $18::timestamptz)
         on conflict (user_id) do update set
           deck_id = excluded.deck_id, deck_size = excluded.deck_size,
           level = excluded.level,
           level1_on = case when stats.deck_id = excluded.deck_id then coalesce(stats.level1_on, excluded.level1_on) else excluded.level1_on end,
           level2_on = case when stats.deck_id = excluded.deck_id then coalesce(stats.level2_on, excluded.level2_on) else excluded.level2_on end,
           level3_on = case when stats.deck_id = excluded.deck_id then coalesce(stats.level3_on, excluded.level3_on) else excluded.level3_on end,
           memory_span_days = excluded.memory_span_days, month_proven = excluded.month_proven,
           answers = excluded.answers, correct = excluded.correct, day_streak = excluded.day_streak,
           longest_day_streak = excluded.longest_day_streak, last_played_on = excluded.last_played_on,
           updated_at = case when stats.deck_id = excluded.deck_id and stats.out1 = excluded.out1 and stats.out2 = excluded.out2
                              and stats.out3 = excluded.out3 then stats.updated_at else excluded.updated_at end,
           out1 = excluded.out1, out2 = excluded.out2, out3 = excluded.out3`,
        [
          user.id, deck.deckId, c.deckSize, c.out1, c.out2, c.out3, level,
          levelOn(c.level1), levelOn(c.level2), levelOn(c.level3), c.memorySpanDays, c.monthProven,
          stats.answers, stats.correct, stats.dayStreak, stats.longestDayStreak, stats.lastPlayedOn, nowIso,
        ],
      );
      await tx.query('update users set last_sync_at = $1::timestamptz where id = $2', [nowIso, user.id]);

      const level1On = await tx.query<{ level1_on: string | null; level2_on: string | null; level3_on: string | null }>(
        'select level1_on::text as level1_on, level2_on::text as level2_on, level3_on::text as level3_on from stats where user_id = $1',
        [user.id],
      );
      const mine = user.visible ? await ownEntry(tx, deck.deckId, user.id, 'overall', today) : null;
      const total = await countRanked(tx, deck.deckId);
      return { ok: true as const, rev, counts: c, level, dates: level1On.rows[0], rank: mine?.rank ?? null, total };
    });

    if (!outcome.ok) {
      throw new HttpError(422, 'implausible', 'This progress is not plausible, so nothing was stored.', { issues: outcome.issues });
    }
    const c = outcome.counts;
    return {
      rev: outcome.rev,
      // Recomputed by the server from the card states: out1, out2, out3 are the leaderboard counts.
      counts: { deckSize: c.deckSize, introduced: c.introduced, out1: c.out1, out2: c.out2, out3: c.out3, best1: c.best1, best3: c.best3, best5: c.best5, memorySpanDays: c.memorySpanDays },
      levels: {
        level: outcome.level,
        level1: c.level1,
        level2: c.level2,
        level3: c.level3,
        monthProven: c.monthProven,
        level1On: outcome.dates?.level1_on ?? null,
        level2On: outcome.dates?.level2_on ?? null,
        level3On: outcome.dates?.level3_on ?? null,
      },
      issues: [] as unknown[],
      rank: outcome.rank,
      total: outcome.total,
    };
  });
}
