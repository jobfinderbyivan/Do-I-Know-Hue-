import { addDays } from '@shared';
import { makeTinyDeck } from '../../shared/__fixtures__/reference-deck';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { START, bearer, handBody, joinOk, json, put, startServer, type Player, type TestServer } from './test-helpers';

let s: TestServer;
beforeAll(async () => {
  s = await startServer({ deck: makeTinyDeck(12) });
});
afterAll(() => s.close());
beforeEach(async () => {
  await s.db.exec('truncate users cascade');
  s.clock.setDay(addDays(START, 40));
});

/** n5 cards at streak 5, n3 at streak 3, n1 at streak 1: out3 = n5, out2 = n5 + n3, out1 = n5 + n3 + n1. */
const mix = (n5: number, n3: number, n1: number): number[] => [...Array(n5).fill(5), ...Array(n3).fill(3), ...Array(n1).fill(1)];

async function player(name: string, streaks: number[], day = s.clock.day()): Promise<Player> {
  const p = await joinOk(s.app, s.deck, name);
  s.clock.setDay(day);
  const res = await put(s.app, p.secret, handBody(s.deck, streaks, { today: day }));
  expect(res.statusCode, res.body).toBe(200);
  return p;
}
const board = async (q = '', secret?: string) => json(await s.app.inject({ method: 'GET', url: `/api/leaderboard${q}`, ...(secret ? { headers: bearer(secret) } : {}) }));
const names = (b: Record<string, any>): string[] => (b.entries as Array<{ username: string }>).map((e) => e.username);

describe('ordering: deepest first (out3, out2, out1), then who reached it first, then username', () => {
  it('shallow counts never beat deep ones, and each board puts its own rung first', async () => {
    await player('user1', mix(3, 0, 0)); // out 3/3/3
    await player('user2', mix(3, 2, 0)); // out 3/5/5
    await player('user3', mix(3, 2, 3)); // out 3/5/8
    await player('user4', mix(6, 0, 0)); // out 6/6/6
    await player('user5', mix(0, 0, 10)); // out 0/0/10: the most cards "unlocked" but none deep (a random clicker)
    expect(names(await board())).toEqual(['user4', 'user3', 'user2', 'user1', 'user5']);
    expect(names(await board('?board=overall'))).toEqual(['user4', 'user3', 'user2', 'user1', 'user5']);
    expect(names(await board('?board=monthly'))).toEqual(['user4', 'user3', 'user2', 'user1', 'user5']);
    expect(names(await board('?board=weekly'))).toEqual(['user4', 'user3', 'user2', 'user1', 'user5']);
    expect(names(await board('?board=daily'))).toEqual(['user5', 'user3', 'user4', 'user2', 'user1']);
  });

  it('entries carry rank, counts, level, memory span, day streak and accuracy; the deck size and total are reported', async () => {
    await player('Anna', mix(2, 1, 1));
    const b = await board();
    expect(b).toMatchObject({ board: 'overall', deckId: s.deck.manifest.deckId, deckSize: 12, total: 1, limit: 50, offset: 0 });
    expect(b.entries[0]).toEqual({ rank: 1, username: 'Anna', out1: 4, out2: 3, out3: 2, level: 0, memorySpanDays: 0, dayStreak: 0, accuracy: 1 });
    expect(JSON.stringify(b)).not.toMatch(/secret|hash|user_?id|consent/i);
  });

  it('the day streak counts only while the last played day is today or yesterday', async () => {
    const day = s.clock.day();
    const p = await joinOk(s.app, s.deck, 'Fresh');
    await put(s.app, p.secret, handBody(s.deck, [1, 1], { today: day, first: day })); // answered today
    expect((await board()).entries[0].dayStreak).toBe(1);
    s.clock.setDay(addDays(day, 1));
    expect((await board()).entries[0].dayStreak).toBe(1);
    s.clock.setDay(addDays(day, 2));
    expect((await board()).entries[0].dayStreak).toBe(0);
  });

  it('equal counts: whoever reached them first ranks higher, even when later syncs change nothing', async () => {
    const d0 = s.clock.day();
    await player('Bravo', mix(2, 0, 0), d0);
    await player('Alpha', mix(2, 0, 0), addDays(d0, 1)); // same counts, a day later
    expect(names(await board())).toEqual(['Bravo', 'Alpha']);
  });

  it('a re-sync with unchanged counts keeps the tie-break time; a real change moves it', async () => {
    const d0 = s.clock.day();
    const bravo = await player('Bravo', mix(2, 0, 0), d0);
    await player('Alpha', mix(2, 0, 0), addDays(d0, 1));
    s.clock.setDay(addDays(d0, 5));
    const again = await put(s.app, bravo.secret, handBody(s.deck, mix(2, 0, 0), { today: s.clock.day(), rev: 1 }));
    expect(again.statusCode, again.body).toBe(200);
    expect(names(await board())).toEqual(['Bravo', 'Alpha']);
    const t = (await s.db.query<{ username: string; updated_at: Date }>('select u.username, s.updated_at from stats s join users u on u.id = s.user_id order by u.username')).rows;
    expect(new Date(t[1]!.updated_at).toISOString()).toBe(`${d0}T12:00:00.000Z`); // Bravo
    expect(new Date(t[0]!.updated_at).toISOString()).toBe(`${addDays(d0, 1)}T12:00:00.000Z`); // Alpha
  });

  it('same counts reached at the same moment: username decides (case-blind, C collation)', async () => {
    for (const n of ['zed', 'Mia', 'alpha', 'Bob']) await player(n, mix(1, 0, 0));
    expect(names(await board())).toEqual(['alpha', 'Bob', 'Mia', 'zed']);
  });
});

describe('own rank, pagination, hidden players', () => {
  it('pagination: limit, offset, continuing ranks, a stable total, nothing past the end', async () => {
    for (let i = 1; i <= 5; i++) await player(`pl_${i}`, mix(6 - i, 0, 0)); // p1 is deepest
    const first = await board('?limit=2');
    expect(names(first)).toEqual(['pl_1', 'pl_2']);
    expect(first.entries.map((e: { rank: number }) => e.rank)).toEqual([1, 2]);
    expect(first.total).toBe(5);
    const second = await board('?limit=2&offset=2');
    expect(names(second)).toEqual(['pl_3', 'pl_4']);
    expect(second.entries.map((e: { rank: number }) => e.rank)).toEqual([3, 4]);
    const last = await board('?limit=2&offset=4');
    expect(names(last)).toEqual(['pl_5']);
    expect((await board('?offset=50')).entries).toEqual([]);
    for (const bad of ['?limit=0', '?limit=101', '?limit=abc', '?offset=-1', '?board=weird', '?extra=1']) {
      expect((await s.app.inject({ method: 'GET', url: `/api/leaderboard${bad}` })).statusCode, bad).toBe(400);
    }
  });

  it('the bearer secret adds `me` with the caller\'s own rank, also far down the list and on each board', async () => {
    const players: Player[] = [];
    for (let i = 1; i <= 5; i++) players.push(await player(`pl_${i}`, mix(6 - i, 0, 0)));
    const page = await board('?limit=1', players[3]!.secret); // p4, not on the first page
    expect(names(page)).toEqual(['pl_1']);
    expect(page.me).toMatchObject({ rank: 4, username: 'pl_4', out3: 2 });
    expect((await board('?board=daily', players[3]!.secret)).me.rank).toBe(4);
    expect((await board('')).me).toBeUndefined();
    expect((await board('', 'x'.repeat(43))).me).toBeUndefined(); // an unknown secret is simply ignored on a public endpoint
  });

  it('a joined player who has not synced yet, and a hidden player, get `me` without a rank', async () => {
    const quiet = await joinOk(s.app, s.deck, 'Quiet');
    expect((await board('', quiet.secret)).me).toEqual({ username: 'Quiet', rank: null, visible: true, onBoard: false });
    const shy = await player('Shy', mix(2, 0, 0));
    await s.app.inject({ method: 'PATCH', url: '/api/me', headers: bearer(shy.secret), payload: { visible: false } });
    expect((await board('', shy.secret)).me).toEqual({ username: 'Shy', rank: null, visible: false, onBoard: false });
  });

  it('hidden players disappear from entries, totals and ranks, and come back when restored', async () => {
    const a = await player('Top', mix(4, 0, 0));
    const b = await player('Mid', mix(3, 0, 0));
    await player('Low', mix(2, 0, 0));
    expect(names(await board())).toEqual(['Top', 'Mid', 'Low']);
    await s.app.inject({ method: 'PATCH', url: '/api/me', headers: bearer(b.secret), payload: { visible: false } });
    const hidden = await board('', a.secret);
    expect(names(hidden)).toEqual(['Top', 'Low']);
    expect(hidden.total).toBe(2);
    expect(hidden.entries.map((e: { rank: number }) => e.rank)).toEqual([1, 2]);
    // a hidden player can keep syncing; the sync answer gives no rank while hidden
    const sync = json(await put(s.app, b.secret, handBody(s.deck, mix(3, 0, 0), { today: s.clock.day(), rev: 1 })));
    expect(sync.rank).toBeNull();
    await s.app.inject({ method: 'PATCH', url: '/api/me', headers: bearer(b.secret), payload: { visible: true } });
    expect(names(await board())).toEqual(['Top', 'Mid', 'Low']);
  });
});
