/**
 * GET /api/leaderboard (docs/DECISIONS.md section 9). Current deck only, deepest first, hidden players excluded.
 *
 * Board variants (JUDGMENT, section 9 names the boards but not their order): each board puts its own rung first.
 *   overall and monthly  out3, out2, out1   (deepest first; the monthly rung IS the deepest rung)
 *   weekly               out2, out3, out1
 *   daily                out1, out3, out2
 * then the earlier time the counts last changed, then the username (see BOARD_ORDER).
 */

import type { FastifyInstance } from 'fastify';
import { daysBetween } from '@shared';
import { bearerSecret, findUserBySecret } from '../auth';
import { type AppContext, serverToday } from '../context';
import type { Queryable } from '../db/types';
import { parse } from '../http';
import { BOARD_ORDER } from '../progress-store';
import { leaderboardQuery } from '../schemas';

export type Board = keyof typeof BOARD_ORDER;

interface EntryRow {
  rank: number;
  username: string;
  out1: number;
  out2: number;
  out3: number;
  level: number;
  memory_span_days: number;
  day_streak: number;
  last_played_on: string | null;
  answers: number;
  correct: number;
}

const ENTRY_COLUMNS = `u.username, s.out1, s.out2, s.out3, s.level, s.memory_span_days, s.day_streak,
  s.last_played_on::text as last_played_on, s.answers, s.correct`;

const FROM_VISIBLE = `from stats s join users u on u.id = s.user_id where s.deck_id = $1 and u.visible`;

export function toEntry(row: EntryRow, today: string) {
  // A streak is only alive while the last played day is today or yesterday (same rule as shared deriveStats).
  const alive = row.last_played_on !== null && daysBetween(row.last_played_on, today) <= 1;
  return {
    rank: row.rank,
    username: row.username,
    out1: row.out1,
    out2: row.out2,
    out3: row.out3,
    level: row.level,
    memorySpanDays: row.memory_span_days,
    dayStreak: alive ? row.day_streak : 0,
    accuracy: row.answers > 0 ? Math.round((row.correct / row.answers) * 10_000) / 10_000 : 0,
  };
}

export async function countRanked(q: Queryable, deckId: string): Promise<number> {
  const { rows } = await q.query<{ n: number }>(`select count(*)::int as n ${FROM_VISIBLE}`, [deckId]);
  return rows[0]?.n ?? 0;
}

/** One player's row with their rank on `board`, or null when they are hidden or have no snapshot for this deck. */
export async function ownEntry(q: Queryable, deckId: string, userId: string, board: Board, today: string) {
  const { rows } = await q.query<EntryRow>(
    `select * from (
       select ${ENTRY_COLUMNS}, u.id as user_id, (row_number() over (order by ${BOARD_ORDER[board]}))::int as rank
       ${FROM_VISIBLE}
     ) r where r.user_id = $2`,
    [deckId, userId],
  );
  const row = rows[0];
  return row ? toEntry(row, today) : null;
}

export function registerLeaderboardRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/leaderboard', { ...ctx.limit('leaderboard') }, async (req) => {
    const q = parse(leaderboardQuery, req.query, 'query');
    const today = serverToday(ctx);
    const deckId = ctx.deck.deckId;
    const [total, page] = await Promise.all([
      countRanked(ctx.db, deckId),
      ctx.db.query<EntryRow>(
        `select ${ENTRY_COLUMNS}, (row_number() over (order by ${BOARD_ORDER[q.board]}))::int as rank
         ${FROM_VISIBLE} order by ${BOARD_ORDER[q.board]} limit $2 offset $3`,
        [deckId, q.limit, q.offset],
      ),
    ]);

    let me: Record<string, unknown> | undefined;
    const secret = bearerSecret(req);
    const user = secret ? await findUserBySecret(ctx.db, secret) : null;
    if (user) {
      const entry = await ownEntry(ctx.db, deckId, user.id, q.board, today);
      me = entry ?? { username: user.username, rank: null, visible: user.visible, onBoard: false };
    }
    return {
      board: q.board,
      deckId,
      deckSize: ctx.deck.size,
      total,
      limit: q.limit,
      offset: q.offset,
      entries: page.rows.map((r) => toEntry(r, today)),
      ...(me ? { me } : {}),
    };
  });
}
