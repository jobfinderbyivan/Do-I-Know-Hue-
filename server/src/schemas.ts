/** zod schemas for every body and query (docs/DECISIONS.md section 9: "zod validation on every body and query"). */

import { BADGE_STYLES } from '@shared';
import { z } from 'zod';

const isoDateShape = /^\d{4}-\d{2}-\d{2}$/;

export const usernameAvailableQuery = z.object({ name: z.string().max(200) }).strict();

export const joinBody = z
  .object({
    username: z.string().max(200),
    secret: z.string().max(512),
    // Checked as `=== true` by the route so that a missing or false consent gets its own error code.
    consent: z.boolean(),
    policyVersion: z.string().regex(/^[A-Za-z0-9._-]{1,32}$/, 'policyVersion must be 1 to 32 letters, digits, dot, dash or underscore'),
    deckId: z.string().min(1).max(64),
  })
  .strict();

/** Date strings are only shape-limited here: the shared validator decides whether they are real, plausible dates (422, not 400). */
const looseDate = z.string().max(10);
const looseCount = z.number();

export const cardTuple = z.tuple([looseCount, looseCount, looseDate.nullable(), looseDate.nullable(), looseDate.nullable(), looseCount, looseCount]);

export const syncBody = z
  .object({
    deckId: z.string().min(1).max(64),
    rev: z.number().int().min(0).max(2_000_000_000),
    today: z.string().regex(isoDateShape),
    startedOn: looseDate,
    full: z.boolean(),
    cards: z.record(z.string().max(24), cardTuple),
    stats: z
      .object({
        answers: looseCount,
        correct: looseCount,
        dayStreak: looseCount,
        longestDayStreak: looseCount,
        lastPlayedOn: looseDate.nullable().optional(),
      })
      .strict(),
  })
  .strict();
export type SyncBody = z.infer<typeof syncBody>;

export const leaderboardQuery = z
  .object({
    board: z.enum(['overall', 'daily', 'weekly', 'monthly']).default('overall'),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  })
  .strict();

export const patchMeBody = z.object({ visible: z.boolean() }).strict();

const styleIds = BADGE_STYLES.map((s) => s.id) as [string, ...string[]];
export const badgeBody = z.object({ style: z.enum(styleIds), displayName: z.string().max(100).optional() }).strict();
