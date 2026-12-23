import { addDays, type Progress } from '@shared';
import { makeTinyDeck } from '../../shared/__fixtures__/reference-deck';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  START,
  bearer,
  cardAtStreak,
  dumpTables,
  handBody,
  handSnapshot,
  joinOk,
  json,
  playHonest,
  put,
  rowCounts,
  startServer,
  syncBody,
  type Player,
  type TestServer,
} from './test-helpers';

let s: TestServer;
let anna: Player;
beforeAll(async () => {
  s = await startServer({ deck: makeTinyDeck(20) });
});
afterAll(() => s.close());
beforeEach(async () => {
  await s.db.exec('truncate users cascade');
  s.clock.setDay(addDays(START, 40));
  anna = await joinOk(s.app, s.deck, 'Anna');
});

const codesOf = (res: { body: string }): string[] => [...new Set((JSON.parse(res.body).issues as Array<{ code: string }>).map((i) => i.code))].sort();

/** Sends a forged snapshot and proves: HTTP 422 and not one stored row changed. */
async function expectRejected(body: unknown, expectCode: string, player: Player = anna) {
  const before = JSON.stringify(await dumpTables(s.db));
  const res = await put(s.app, player.secret, body);
  expect(res.statusCode, res.body).toBe(422);
  expect(JSON.parse(res.body).code).toBe('implausible');
  expect(codesOf(res)).toContain(expectCode);
  expect(JSON.stringify(await dumpTables(s.db)), 'a rejected sync must store nothing').toBe(before);
}

describe('an honest 90-day player syncs, and the server recomputes the counts', () => {
  it('daily deltas plus a full resync: counts equal the client, levels latch, rev counts accepted syncs', async () => {
    let rev = 0;
    let lastBody: Record<string, any> = {};
    const sent = new Map<string, string>();
    let level3Day = -1;
    const final = await playHonest(s.deck, 90, 0.95, 7, async (progress, today, d) => {
      if (d % 3 !== 0 && d !== 89) return; // sync every third day and on the last day
      s.clock.setDay(today);
      const changed = new Set<string>();
      for (const [id, c] of Object.entries(progress.cards)) {
        const sig = JSON.stringify(c);
        if (sent.get(id) !== sig) changed.add(id);
        sent.set(id, sig);
      }
      const full = d === 0 || d === 89;
      const body = syncBody(progress, s.deck, { today, rev, full, only: full ? undefined : changed });
      const res = await put(s.app, anna.secret, body);
      expect(res.statusCode, `day ${d}: ${res.body}`).toBe(200);
      const out = json(res);
      expect(out.rev).toBe(++rev);
      lastBody = out;
      if (out.levels.level3 && level3Day < 0) level3Day = d;
    });
    // The server's recomputed counts match what the shared code derives on the device.
    const mine = final.cards;
    const streaks = s.deck.cards.map((c) => mine[c.id]?.streak ?? 0);
    expect(lastBody.counts).toMatchObject({
      deckSize: 20,
      introduced: 20,
      out1: streaks.filter((x) => x >= 1).length,
      out2: streaks.filter((x) => x >= 3).length,
      out3: streaks.filter((x) => x >= 5).length,
    });
    expect(lastBody.issues).toEqual([]);
    expect(lastBody.levels.level1).toBe(true);
    expect(level3Day).toBeGreaterThanOrEqual(30); // answer 5 cannot happen sooner than day 30 after the first answer
    expect(lastBody.levels.level3).toBe(true);
    expect(lastBody.levels.level3On).not.toBeNull();
    expect(lastBody.rank).toBe(1);
    expect(lastBody.total).toBe(1);
    const stored = (await s.db.query<{ rev: number; cards: Record<string, unknown> }>('select rev, cards from progress')).rows[0]!;
    expect(stored.rev).toBe(rev);
    expect(Object.keys(stored.cards)).toHaveLength(20);
  });

  it('the client cannot claim counts: extra fields are refused, and the stored counts come from the cards', async () => {
    const body = handBody(s.deck, [5, 5, 3, 1, 0, 0], { today: s.clock.day() });
    const res = await put(s.app, anna.secret, { ...body, counts: { out1: 99, out2: 99, out3: 99 } });
    expect(res.statusCode).toBe(400); // zod strict: no claimed totals are even read
    const ok = await put(s.app, anna.secret, body);
    expect(ok.statusCode).toBe(200);
    const st = (await s.db.query<{ out1: number; out2: number; out3: number; level: number }>('select out1, out2, out3, level from stats')).rows[0]!;
    expect(st).toEqual({ out1: 4, out2: 3, out3: 2, level: 0 });
    // GET /api/me reports the same recomputed numbers in camelCase
    const me = json(await s.app.inject({ method: 'GET', url: '/api/me', headers: bearer(anna.secret) }));
    expect(me.stats).toMatchObject({ deckId: s.deck.manifest.deckId, deckSize: 20, out1: 4, out2: 3, out3: 2, level: 0, answers: 14, correct: 14, level3On: null });
    expect(me).toMatchObject({ rev: 1, rank: 1, deckId: s.deck.manifest.deckId });
  });
});

describe('delta merges, full replaces', () => {
  it('a delta adds to the stored cards; a full snapshot replaces them', async () => {
    const day = s.clock.day();
    const first = handBody(s.deck, [1, 1, 1], { today: day });
    expect((await put(s.app, anna.secret, first)).statusCode).toBe(200);
    const ids = s.deck.cards.map((c) => c.id);

    // delta: one more card, nothing else sent
    const more = handSnapshot(s.deck, [1, 1, 1, 2]);
    const delta = { ...first, full: false, rev: 1, cards: { [ids[3]!]: more.cards[ids[3]!] }, stats: more.stats };
    const r2 = await put(s.app, anna.secret, delta);
    expect(r2.statusCode, r2.body).toBe(200);
    const cardsNow = async () => (await s.db.query<{ cards: Record<string, number[]> }>('select cards from progress')).rows[0]!.cards;
    expect(Object.keys(await cardsNow()).sort()).toEqual(ids.slice(0, 4).sort());

    // delta that changes an existing card (a card moves forward: streak 1 -> 2)
    const adv = cardAtStreak(2, START);
    const r3 = await put(s.app, anna.secret, { ...delta, rev: 2, cards: { [ids[0]!]: adv }, stats: { answers: 6, correct: 6, dayStreak: 1, longestDayStreak: 1, lastPlayedOn: adv[3] } });
    expect(r3.statusCode, r3.body).toBe(200);
    const c = await cardsNow();
    expect(Object.keys(c)).toHaveLength(4);
    expect(c[ids[0]!]![0]).toBe(2);

    // full: replaces the table (here with a superset, 6 cards)
    const bigger = handSnapshot(s.deck, [2, 1, 1, 2, 1, 1]);
    const r4 = await put(s.app, anna.secret, { deckId: s.deck.manifest.deckId, rev: 3, today: day, startedOn: START, full: true, cards: bigger.cards, stats: bigger.stats });
    expect(r4.statusCode, r4.body).toBe(200);
    expect(Object.keys(await cardsNow())).toHaveLength(6);
    expect(json(r4).rev).toBe(4);
  });

  it('a full snapshot that drops an answered card is a regression, not a way to reset', async () => {
    const day = s.clock.day();
    expect((await put(s.app, anna.secret, handBody(s.deck, [3, 3, 3], { today: day }))).statusCode).toBe(200);
    await expectRejected(handBody(s.deck, [3, 3], { today: day }), 'regression');
  });
});

describe('forged syncs are rejected with 422 and nothing is stored', () => {
  const day = () => s.clock.day();

  it('an impossible streak (answer 5 on the first day)', async () => {
    const body = handBody(s.deck, [1, 1], { today: day() });
    const id = s.deck.cards[0]!.id;
    (body.cards as Record<string, unknown>)[id] = [5, 5, START, START, addDays(START, 32), 0, 0];
    await expectRejected(body, 'too-fast');
    expect((await rowCounts(s.db)).progress).toBe(0);
    expect((await rowCounts(s.db)).stats).toBe(0);
  });

  it('a streak above its own best', async () => {
    const body = handBody(s.deck, [2], { today: day() });
    const id = s.deck.cards[0]!.id;
    const c = (body.cards as Record<string, any>)[id];
    c[0] = 4;
    await expectRejected(body, 'streak-best');
  });

  it('card ids that are not in the deck (even well formed ones)', async () => {
    const body = handBody(s.deck, [1, 1], { today: day() });
    (body.cards as Record<string, unknown>)['abcdef'] = cardAtStreak(1, START);
    (body.cards as Record<string, unknown>)['zzzzzz'] = cardAtStreak(1, START);
    await expectRejected(body, 'unknown-card');
  });

  it('dates in the future', async () => {
    const body = handBody(s.deck, [1, 1], { today: day() });
    const id = s.deck.cards[0]!.id;
    (body.cards as Record<string, any>)[id][3] = addDays(day(), 9);
    await expectRejected(body, 'date');
    const b2 = handBody(s.deck, [1], { today: day() });
    b2.startedOn = addDays(day(), 5);
    await expectRejected(b2, 'date');
  });

  it('too many new cards in one day (100 first answers on one date)', async () => {
    const big = await startServer({ deck: makeTinyDeck(150) });
    try {
      big.clock.setDay(addDays(START, 40));
      const p = await joinOk(big.app, big.deck, 'Forger');
      const body = handBody(big.deck, Array.from({ length: 100 }, () => 1), { today: big.clock.day() });
      const before = JSON.stringify(await dumpTables(big.db));
      const res = await put(big.app, p.secret, body);
      expect(res.statusCode).toBe(422);
      expect(codesOf(res)).toContain('new-per-day');
      expect(JSON.stringify(await dumpTables(big.db))).toBe(before);
      // exactly 60 is what the app can hand out in a day, and is accepted
      const ok = await put(big.app, p.secret, handBody(big.deck, Array.from({ length: 60 }, () => 1), { today: big.clock.day() }));
      expect(ok.statusCode, ok.body).toBe(200);
    } finally {
      await big.close();
    }
  });

  it('statistics that cannot add up', async () => {
    const mk = () => handBody(s.deck, [3, 3], { today: day() });
    const a = mk();
    const aStats = a.stats as Record<string, number>;
    aStats.correct = aStats.answers! + 1;
    await expectRejected(a, 'stats');
    const b = mk();
    (b.stats as Record<string, number>).answers = 9_999_999;
    (b.stats as Record<string, number>).correct = 9_999_999;
    await expectRejected(b, 'stats');
    const c = mk();
    (c.stats as Record<string, number>).correct = 0;
    await expectRejected(c, 'stats');
    const d = mk();
    (d.stats as Record<string, number>).longestDayStreak = 5_000;
    await expectRejected(d, 'stats');
  });

  it('regression against the stored snapshot (best goes down, first changes, totals shrink, startedOn moves)', async () => {
    expect((await put(s.app, anna.secret, handBody(s.deck, [3, 3, 3], { today: day() }))).statusCode).toBe(200);
    const ids = s.deck.cards.map((c) => c.id);
    const lowered = handBody(s.deck, [3, 3, 3], { today: day(), rev: 1 });
    (lowered.cards as Record<string, any>)[ids[0]!][1] = 2;
    await expectRejected(lowered, 'regression');
    const shifted = handBody(s.deck, [3, 3, 3], { today: day(), rev: 1 });
    (shifted.cards as Record<string, any>)[ids[1]!][2] = addDays(START, 1);
    await expectRejected(shifted, 'regression');
    const fewer = handBody(s.deck, [3, 3, 3], { today: day(), rev: 1 });
    const fStats = fewer.stats as Record<string, number>;
    fStats.answers = fStats.answers! - 1;
    await expectRejected(fewer, 'regression');
    const moved = handBody(s.deck, [3, 3, 3], { today: day(), rev: 1, first: START });
    moved.startedOn = addDays(START, 1);
    await expectRejected(moved, 'regression');
  });

  it('a due date that does not follow the ladder', async () => {
    const body = handBody(s.deck, [2], { today: day() });
    const id = s.deck.cards[0]!.id;
    (body.cards as Record<string, any>)[id][4] = addDays((body.cards as Record<string, any>)[id][4], 3);
    await expectRejected(body, 'due-mismatch');
  });

  it('a faked Level 3 in 10 days is refused: answer 5 cannot come sooner than 30 days after the first answer', async () => {
    // Honest limit (shared/validate.ts): a forger who claims a legal 30-day history is not caught, because the server
    // sees card states, not answers. The rules only make faking cost real time.
    const first = addDays(day(), -12);
    const last = addDays(first, 10);
    const cards: Record<string, unknown> = {};
    for (const c of s.deck.cards) cards[c.id] = [5, 5, first, last, addDays(last, 32), 16, 0];
    const body = {
      deckId: s.deck.manifest.deckId, rev: 0, today: day(), startedOn: first, full: true, cards,
      stats: { answers: 100, correct: 100, dayStreak: 2, longestDayStreak: 2, lastPlayedOn: last },
    };
    await expectRejected(body, 'too-fast');
  });
});

describe('request checks', () => {
  it('needs the secret, the active deck, a sane clock, and a body within 1 MiB', async () => {
    const body = handBody(s.deck, [1], { today: s.clock.day() });
    expect((await s.app.inject({ method: 'PUT', url: '/api/sync', payload: body })).statusCode).toBe(401);
    const wrongDeck = await put(s.app, anna.secret, { ...body, deckId: 'other-deck' });
    expect(wrongDeck.statusCode).toBe(409);
    expect(json(wrongDeck)).toMatchObject({ code: 'deck-mismatch', activeDeckId: s.deck.manifest.deckId });
    const skew = await put(s.app, anna.secret, { ...body, today: addDays(s.clock.day(), 3) });
    expect(skew.statusCode).toBe(422);
    expect(json(skew).code).toBe('clock-skew');
    // a date one day ahead (a player east of the server's time zone) is fine
    expect((await put(s.app, anna.secret, { ...body, today: addDays(s.clock.day(), 1) })).statusCode).toBe(200);
    const huge = await s.app.inject({ method: 'PUT', url: '/api/sync', headers: { ...bearer(anna.secret), 'content-type': 'application/json' }, payload: JSON.stringify({ pad: 'x'.repeat(1_100_000) }) });
    expect(huge.statusCode).toBe(413);
    expect(json(huge).code).toBe('too-large');
  });

  it('structurally wrong bodies are 400, not 500', async () => {
    for (const bad of [{}, { deckId: 'x' }, { ...handBody(s.deck, [1], { today: s.clock.day() }), cards: { abcdef: [1, 2] } }, { ...handBody(s.deck, [1], { today: s.clock.day() }), full: 'yes' }]) {
      const res = await put(s.app, anna.secret, bad);
      expect(res.statusCode, JSON.stringify(bad).slice(0, 80)).toBe(400);
    }
    const notJson = await s.app.inject({ method: 'PUT', url: '/api/sync', headers: { ...bearer(anna.secret), 'content-type': 'application/json' }, payload: '{nope' });
    expect(notJson.statusCode).toBe(400);
  });

  it('a prototype-pollution key in the card table is refused', async () => {
    const res = await s.app.inject({
      method: 'PUT',
      url: '/api/sync',
      headers: { ...bearer(anna.secret), 'content-type': 'application/json' },
      payload: '{"deckId":"x","rev":0,"today":"2026-02-10","startedOn":"2026-01-01","full":true,"cards":{"__proto__":[1,1,null,null,null,0,0]},"stats":{"answers":0,"correct":0,"dayStreak":0,"longestDayStreak":0}}',
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('a deck change (docs/DECISIONS.md section 4: the deck id changes whenever the card set changes)', () => {
  it('old progress needs a full snapshot on the new deck; boards show only the active deck', async () => {
    const day = s.clock.day();
    expect((await put(s.app, anna.secret, handBody(s.deck, [3, 3], { today: day }))).statusCode).toBe(200);
    expect(json(await s.app.inject({ method: 'GET', url: '/api/leaderboard' })).total).toBe(1);

    // the same database, now served with a different deck
    const next = makeTinyDeck(25, 'tiny-deck-0002');
    const app2 = await (await import('./app')).buildApp({ db: s.db, deck: next, signingKey: 'k'.repeat(40), now: s.clock.now, rateLimit: false, staticDir: null });
    try {
      const board = json(await app2.inject({ method: 'GET', url: '/api/leaderboard' }));
      expect(board).toMatchObject({ total: 0, deckId: 'tiny-deck-0002', deckSize: 25, entries: [] });
      const delta = handBody(next, [3, 3], { today: day, full: false });
      const r1 = await app2.inject({ method: 'PUT', url: '/api/sync', headers: bearer(anna.secret), payload: delta });
      expect(r1.statusCode).toBe(409);
      expect(json(r1).code).toBe('full-required');
      const r2 = await app2.inject({ method: 'PUT', url: '/api/sync', headers: bearer(anna.secret), payload: handBody(next, [3, 3], { today: day, full: true }) });
      expect(r2.statusCode, r2.body).toBe(200);
      expect(json(await app2.inject({ method: 'GET', url: '/api/leaderboard' })).total).toBe(1);
    } finally {
      await app2.close();
    }
  });
});

export type { Progress };
