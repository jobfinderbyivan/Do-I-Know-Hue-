/**
 * Usernames, joining, and the player's own profile (docs/DECISIONS.md sections 7 and 9).
 */

import type { FastifyInstance } from 'fastify';
import { validateUsername } from '@shared';
import { requireUser } from '../auth';
import { type AppContext, serverToday } from '../context';
import { SECRET_PATTERN, hashSecret } from '../crypto';
import { isUniqueViolation } from '../db/types';
import { HttpError } from '../errors';
import { parse } from '../http';
import { joinBody, patchMeBody, usernameAvailableQuery } from '../schemas';
import { ownEntry } from './leaderboard';

/** Database column names to the camelCase used everywhere in the API. */
function camelStats(r: Record<string, unknown>) {
  const iso = (v: unknown): string | null => (v === null || v === undefined ? null : new Date(v as Date).toISOString());
  return {
    deckId: r.deck_id,
    deckSize: r.deck_size,
    out1: r.out1,
    out2: r.out2,
    out3: r.out3,
    level: r.level,
    level1On: r.level1_on ?? null,
    level2On: r.level2_on ?? null,
    level3On: r.level3_on ?? null,
    memorySpanDays: r.memory_span_days,
    monthProven: r.month_proven,
    answers: r.answers,
    correct: r.correct,
    dayStreak: r.day_streak,
    longestDayStreak: r.longest_day_streak,
    lastPlayedOn: r.last_played_on ?? null,
    countsChangedAt: iso(r.updated_at),
  };
}

export function registerUserRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get('/api/username/available', { ...ctx.limit('username') }, async (req) => {
    const { name } = parse(usernameAvailableQuery, req.query, 'query');
    const check = validateUsername(name);
    if (!check.ok) return { available: false, normalized: check.display, reason: check.code, message: check.message };
    const { rows } = await db.query('select 1 from users where username_key = $1', [check.key]);
    if (rows.length > 0) return { available: false, normalized: check.display, reason: 'taken', message: 'That name is already taken.' };
    return { available: true, normalized: check.display };
  });

  app.post('/api/join', { ...ctx.limit('join') }, async (req, reply) => {
    const body = parse(joinBody, req.body, 'body');
    // Section 7: consent must be explicit and literally true, and it is recorded with a time and the policy version.
    if (body.consent !== true) throw new HttpError(400, 'consent-required', 'Joining the leaderboard needs your explicit consent (consent: true).');
    if (!SECRET_PATTERN.test(body.secret)) {
      throw new HttpError(400, 'bad-secret', 'The secret must be 32 random bytes written as base64url (43 characters or more).');
    }
    const check = validateUsername(body.username);
    if (!check.ok) throw new HttpError(400, 'invalid-username', check.message ?? 'That username is not allowed.', { reason: check.code });
    if (body.deckId !== ctx.deck.deckId) {
      throw new HttpError(409, 'deck-mismatch', 'This app version uses a different deck than the server. Reload the app.', { activeDeckId: ctx.deck.deckId });
    }
    const wait = ctx.joinGate();
    if (wait > 0) {
      reply.header('retry-after', String(wait));
      throw new HttpError(429, 'rate-limited', `The leaderboard is very busy right now. Try again in ${wait} seconds.`, { retryAfterSeconds: wait });
    }
    const at = ctx.now().toISOString();
    try {
      await db.query(
        `insert into users (username, username_key, secret_hash, consent_at, policy_version, visible, created_at)
         values ($1, $2, $3, $4::timestamptz, $5, true, $4::timestamptz)`,
        [check.display, check.key, hashSecret(body.secret), at, body.policyVersion],
      );
    } catch (err) {
      const unique = isUniqueViolation(err);
      if (unique) {
        // A device that never saw the answer to its join (the network dropped after the server stored it) asks again with the
        // SAME name and the SAME secret. That is the same player, not a clash: answer as for a new join and change nothing
        // (the original consent time and policy version stay). A different secret on a taken name, or the same secret on a
        // different name, are real conflicts.
        const mine = await db.query<{ username: string; visible: boolean; consent_at: Date; policy_version: string }>(
          'select username, visible, consent_at, policy_version from users where username_key = $1 and secret_hash = $2',
          [check.key, hashSecret(body.secret)],
        );
        const again = mine.rows[0];
        if (again) {
          return { username: again.username, visible: again.visible, joinedAt: new Date(again.consent_at).toISOString(), policyVersion: again.policy_version, deckId: ctx.deck.deckId };
        }
        if (unique.constraint?.includes('secret_hash')) {
          throw new HttpError(409, 'secret-in-use', 'That secret is already in use. Generate a new random secret.');
        }
        throw new HttpError(409, 'username-taken', 'That name is already taken.');
      }
      throw err;
    }
    reply.code(201);
    return { username: check.display, visible: true, joinedAt: at, policyVersion: body.policyVersion, deckId: ctx.deck.deckId };
  });

  app.get('/api/me', { ...ctx.limit('me') }, async (req) => {
    const user = await requireUser(db, req);
    const today = serverToday(ctx);
    const [stats, progress, badges] = await Promise.all([
      db.query<Record<string, unknown>>(
        `select deck_id, deck_size, out1, out2, out3, level, level1_on::text as level1_on, level2_on::text as level2_on,
                level3_on::text as level3_on, memory_span_days, month_proven, answers, correct, day_streak, longest_day_streak,
                last_played_on::text as last_played_on, updated_at
           from stats where user_id = $1`,
        [user.id],
      ),
      db.query<{ deck_id: string; rev: number }>('select deck_id, rev from progress where user_id = $1', [user.id]),
      db.query<{ serial: string; style: string; issued_at: Date }>('select serial, style, issued_at from badges where user_id = $1 order by issued_at desc, serial', [user.id]),
    ]);
    const s = stats.rows[0];
    const onBoard = s && s.deck_id === ctx.deck.deckId ? await ownEntry(db, ctx.deck.deckId, user.id, 'overall', today) : null;
    return {
      username: user.username,
      visible: user.visible,
      consentAt: user.consentAt.toISOString(),
      policyVersion: user.policyVersion,
      createdAt: user.createdAt.toISOString(),
      lastSyncAt: user.lastSyncAt?.toISOString() ?? null,
      activeDeckId: ctx.deck.deckId,
      deckId: progress.rows[0]?.deck_id ?? null,
      rev: progress.rows[0]?.rev ?? 0,
      stats: s ? camelStats(s) : null,
      rank: onBoard?.rank ?? null,
      badges: badges.rows.map((b) => ({ serial: b.serial, style: b.style, issuedAt: new Date(b.issued_at).toISOString(), verifyPath: `/verify/${b.serial}` })),
    };
  });

  // Withdraw or restore consent to be shown: the player is hidden from every board but keeps their data.
  app.patch('/api/me', { ...ctx.limit('me') }, async (req) => {
    const user = await requireUser(db, req);
    const { visible } = parse(patchMeBody, req.body, 'body');
    await db.query('update users set visible = $1 where id = $2', [visible, user.id]);
    return { username: user.username, visible };
  });

  // Section 7: "Deletion must actually delete." One statement; progress, stats and badges go with it (ON DELETE CASCADE).
  app.delete('/api/me', { ...ctx.limit('me') }, async (req, reply) => {
    const user = await requireUser(db, req);
    await db.query('delete from users where id = $1', [user.id]);
    reply.code(204);
    return reply.send();
  });
}
