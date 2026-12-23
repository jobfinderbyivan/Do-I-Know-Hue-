/**
 * TEST-ONLY helpers (not imported by production code): an in-memory PGlite database with the real migrations, a
 * controllable clock, and an honest-player simulator that uses the shared scheduler and session code.
 */

import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  addDays,
  applyAnswer,
  beginDay,
  buildSession,
  createProgress,
  intervalDays,
  minDaysForStreak,
  mulberry32,
  rngFromString,
  type Deck,
  type Progress,
} from '@shared';
import { makeTinyDeck } from '../../shared/__fixtures__/reference-deck';
import { buildApp, type BuildAppOptions } from './app';
import { createPgDb, createPgliteDb, migrate } from './db';
import type { Db } from './db/types';
import type { CardTuple } from './progress-store';

export const START = '2026-01-01';
export const SIGNING_KEY = 'test-signing-key-0123456789abcdef0123456789abcdef';
export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));

export interface Clock {
  now: () => Date;
  /** Sets the server's date; the time of day is noon UTC so a player's local date is the same date. */
  setDay: (day: string) => void;
  day: () => string;
}

export function makeClock(day = START): Clock {
  let current = day;
  return { now: () => new Date(`${current}T12:00:00.000Z`), setDay: (d) => void (current = d), day: () => current };
}

export interface TestServer {
  app: FastifyInstance;
  db: Db;
  deck: Deck;
  clock: Clock;
  close: () => Promise<void>;
}

/**
 * In-memory PGlite by default. With TEST_DATABASE_URL set (a scratch PostgreSQL you do not mind wiping: its public schema is
 * dropped) the same tests run through the node-postgres adapter instead; run them one file at a time:
 *   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/scratch npx vitest run server --no-file-parallelism
 */
async function openTestDb(): Promise<Db> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) return createPgliteDb();
  const db = await createPgDb({ connectionString: url, ssl: 'disable', max: 4 });
  await db.exec('drop schema public cascade; create schema public;');
  return db;
}

/** A fresh database, migrated, with an app on top. Rate limiting is off unless `rateLimit` is given. */
export async function startServer(opts: Partial<Omit<BuildAppOptions, 'db' | 'signingKey'>> & { db?: Db; signingKey?: string } = {}): Promise<TestServer> {
  const db = opts.db ?? (await openTestDb());
  if (!opts.db) await migrate(db, MIGRATIONS_DIR);
  const clock = makeClock();
  const deck = opts.deck ?? makeTinyDeck(20);
  const app = await buildApp({
    rateLimit: false,
    now: clock.now,
    staticDir: null,
    ...opts,
    db,
    deck,
    signingKey: opts.signingKey ?? SIGNING_KEY,
  });
  return {
    app,
    db,
    deck,
    clock,
    close: async () => {
      await app.close();
      await db.close().catch(() => undefined);
    },
  };
}

export const newSecret = (): string => randomBytes(32).toString('base64url');
export const bearer = (secret: string): Record<string, string> => ({ authorization: `Bearer ${secret}` });

export interface Player {
  name: string;
  secret: string;
}

export async function join(app: FastifyInstance, deck: Deck, name: string, secret = newSecret(), extra: Record<string, unknown> = {}): Promise<{ player: Player; res: LightMyRequestResponse }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/join',
    payload: { username: name, secret, consent: true, policyVersion: '2026-12', deckId: deck.manifest.deckId, ...extra },
  });
  return { player: { name, secret }, res };
}

export async function joinOk(app: FastifyInstance, deck: Deck, name: string): Promise<Player> {
  const { player, res } = await join(app, deck, name);
  if (res.statusCode !== 201) throw new Error(`join ${name} failed: ${res.statusCode} ${res.body}`);
  return player;
}

/** The PUT /api/sync body for a progress. `only` limits the cards (a delta). */
export function syncBody(progress: Progress, deck: Deck, o: { today: string; rev?: number; full?: boolean; only?: Set<string> | string[] }): Record<string, unknown> {
  const only = o.only ? new Set(o.only) : null;
  const cards: Record<string, CardTuple> = {};
  for (const [id, c] of Object.entries(progress.cards)) {
    if (only && !only.has(id)) continue;
    cards[id] = [c.streak, c.best, c.first, c.last, c.due, c.longestGap, c.wrong];
  }
  const s = progress.stats;
  return {
    deckId: deck.manifest.deckId,
    rev: o.rev ?? 0,
    today: o.today,
    startedOn: progress.startedOn,
    full: o.full ?? true,
    cards,
    stats: { answers: s.answers, correct: s.correct, dayStreak: s.dayStreak, longestDayStreak: s.longestDayStreak, lastPlayedOn: s.lastPlayedOn },
  };
}

export function put(app: FastifyInstance, secret: string, body: unknown): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'PUT', url: '/api/sync', headers: bearer(secret), payload: body as Record<string, unknown> });
}

/** Plays an honest client day by day with the shared scheduler; `onDay` runs after each day's session. */
export async function playHonest(
  deck: Deck,
  days: number,
  p: number,
  seed: number,
  onDay: (progress: Progress, today: string, dayIndex: number) => Promise<void> | void,
): Promise<Progress> {
  const rnd = mulberry32(seed);
  let progress = createProgress(deck, START);
  for (let d = 0; d < days; d++) {
    const today = addDays(START, d);
    progress = beginDay(progress, deck, today);
    for (const id of buildSession(progress, deck, today, rngFromString(`${deck.manifest.deckId}:${today}`)).ids) {
      progress = applyAnswer(progress, id, rnd() < p, today, deck);
    }
    await onDay(progress, today, d);
  }
  return progress;
}

/**
 * A card that is consistent with the validator at streak `s` (answers on days 0, 2, 6, 14, 30 after `first`).
 * Used to build snapshots by hand without playing for weeks.
 */
export function cardAtStreak(s: number, first: string): CardTuple {
  const last = addDays(first, minDaysForStreak(s));
  return [s, s, first, last, addDays(last, intervalDays(s)), s >= 2 ? intervalDays(s - 1) : 0, 0];
}

/** A whole snapshot: card index to streak, over the first cards of `deck`. All cards start on `first`. */
export function handSnapshot(deck: Deck, streaks: number[], first = START): { cards: Record<string, CardTuple>; stats: Record<string, unknown> } {
  const cards: Record<string, CardTuple> = {};
  let answers = 0;
  let newest = first;
  streaks.forEach((s, i) => {
    const id = deck.cards[i]!.id;
    cards[id] = cardAtStreak(s, first);
    answers += s;
    if (cards[id]![3]! > newest) newest = cards[id]![3]!;
  });
  return { cards, stats: { answers, correct: answers, dayStreak: 1, longestDayStreak: 1, lastPlayedOn: newest } };
}

export function handBody(deck: Deck, streaks: number[], o: { today: string; first?: string; rev?: number; full?: boolean }): Record<string, unknown> {
  const snap = handSnapshot(deck, streaks, o.first);
  return { deckId: deck.manifest.deckId, rev: o.rev ?? 0, today: o.today, startedOn: o.first ?? START, full: o.full ?? true, cards: snap.cards, stats: snap.stats };
}

/** Every row of every table, as JSON text: used to prove that a rejected request stored nothing. */
export async function dumpTables(db: Db): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  for (const t of ['users', 'progress', 'stats', 'badges']) {
    out[t] = (await db.query(`select * from ${t} order by 1`)).rows;
  }
  return out;
}

export async function rowCounts(db: Db): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const { rows: tables } = await db.query<{ table_name: string }>(`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`);
  for (const { table_name } of tables) out[table_name] = (await db.query<{ n: number }>(`select count(*)::int as n from "${table_name}"`)).rows[0]!.n;
  return out;
}

export const json = <T = Record<string, any>>(res: LightMyRequestResponse): T => res.json() as T;
