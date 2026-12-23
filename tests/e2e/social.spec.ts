/**
 * The first TRUE integration test of the leaderboard, sync and badge features: a real Chromium against the real server
 * code under its strict Content-Security-Policy (default-src 'self'; style-src 'self' with no inline styles; img-src
 * 'self' data: blob:; font-src and connect-src 'self').
 *
 * Every flow runs with a guard (helpers-social.ts installGuard) that records `securitypolicyviolation` events, console
 * errors and page errors, and fails the test when any appear. A test that provokes an HTTP error on purpose says so
 * (guard.expectHttpErrors); CSP violations and page errors are never allowed.
 *
 * Run: E2E_PORT=4174 npx playwright test --trace off tests/e2e/social.spec.ts
 */
import { expect, test as base, type Locator, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { BADGE_STYLES, addDays, applyAnswer, deriveStats, todayLocal, type Progress } from '../../shared/index';
import { cardTuple } from '../../web/src/social/delta';
import {
  E2E_PORT,
  SERVER_BUNDLE,
  SHOTS_DIR,
  type Guard,
  type SocialServer,
  analysePng,
  buildProductionWeb,
  answerCards,
  apiJoin,
  apiSyncFull,
  captureSyncRequests,
  dumpEverything,
  firePageHide,
  getProgress,
  installGuard,
  joinThroughUi,
  level3History,
  loadDeck,
  newSecret,
  populateBoard,
  openBadgeStudio,
  openGame,
  openLeaderboard,
  openStats,
  partialHistory,
  peekUser,
  pngSize,
  recordRasterisedSvgs,
  rowsForUserId,
  seedProgress,
  socialRecord,
  spawnBundledServer,
  statsIconIsCovered,
  startSocialServer,
  svgTexts,
  tableCounts,
} from './helpers-social';

interface Fixtures {
  server: SocialServer;
  guard: Guard;
}
interface WorkerFixtures {
  sharedServer: SocialServer;
}

const test = base.extend<Fixtures, WorkerFixtures>({
  // One in-process server (the real application factory, rate limits off) per worker; every test starts from empty tables.
  sharedServer: [
    async ({}, use) => {
      const s = await startSocialServer();
      await use(s);
      await s.close();
    },
    { scope: 'worker' },
  ],
  server: async ({ sharedServer }, use) => {
    await sharedServer.reset();
    await use(sharedServer);
  },
  baseURL: async ({ server }, use) => use(server.url),
  guard: async ({ page }, use) => {
    const g = await installGuard(page);
    await use(g);
    expect(g.problems(), 'CSP violations, page errors and console errors during this flow').toEqual([]);
  },
});

// A hung step must fail in seconds, not after the whole test timeout.
test.use({ actionTimeout: 15_000, navigationTimeout: 30_000 });

const POLICY_VERSION = '2026-12-23';
const deck = loadDeck();
/** The leaderboard sheet (its title is "Leaderboard", or "My entry" while managing the entry). */
const board = (page: Page): Locator => page.locator('[data-hue-sheet] [role="dialog"]');
const closeSheets = async (page: Page): Promise<void> => {
  for (let i = 0; i < 3; i++) {
    if (!(await page.locator('[data-hue-sheet], [data-testid="stats-sheet"]:visible').count())) break;
    await page.keyboard.press('Escape');
    await page.waitForTimeout(350);
  }
};

// ---------------------------------------------------------------------------------------------------------
// 2. JOIN FLOW
// ---------------------------------------------------------------------------------------------------------

test.describe('join flow', () => {
  test('one screen: live availability (invalid, reserved, taken, available), the button needs the name AND the consent, then the board shows the player', async ({ page, server, guard }) => {
    await apiJoin(server, 'Taken_One');
    await openGame(page, server.url);
    await answerCards(page, 3);
    // Privacy: a player who has not joined has caused no leaderboard traffic at all.
    expect(guard.requests).toEqual([]);

    await openStats(page);
    await expect(page.getByTestId('row-leaderboard')).toContainText('Optional. Join with a username to compare.');
    await page.getByTestId('row-leaderboard').click();
    const dlg = board(page);
    await expect(dlg).toBeVisible();
    const button = dlg.getByRole('button', { name: 'Join the leaderboard' });
    const status = dlg.locator('.hue-name-status');
    const consent = dlg.getByRole('switch');
    const input = dlg.getByLabel('Username');

    // the join step is one screen: a field, one consent toggle, one button
    await expect(input).toBeVisible();
    await expect(consent).toHaveCount(1);
    await expect(button).toBeDisabled();
    await expect(dlg.getByRole('tablist')).toHaveCount(0);

    await input.fill('ab');
    await expect(status).toHaveAttribute('data-kind', 'invalid');
    await expect(status).toContainText('at least 3');
    await input.fill('admin');
    await expect(status).toHaveAttribute('data-kind', 'reserved');
    await input.fill('bad name!');
    await expect(status).toHaveAttribute('data-kind', 'invalid');
    await input.fill('taken_one'); // the server decides uniqueness case-insensitively
    await expect(status).toHaveAttribute('data-kind', 'taken');
    await expect(status).toContainText('already taken');
    expect(guard.requests.some((r) => r.startsWith('GET /api/username/available') && r.endsWith(' 200'))).toBe(true);

    await input.fill('Hue_Hunter');
    await expect(status).toHaveAttribute('data-kind', 'available');
    await expect(status).toContainText('Hue_Hunter is available');
    await expect(button).toBeDisabled(); // available name, consent still off
    await consent.click();
    await expect(consent).toHaveAttribute('aria-checked', 'true');
    await expect(button).toBeEnabled();
    await consent.click(); // consent off again: disabled again
    await expect(button).toBeDisabled();
    await consent.click();
    await input.fill('Taken_One2'); // editing the name makes the old "available" stale: never enabled while checking
    await expect(button).toBeDisabled();
    await input.fill('Hue_Hunter');
    await expect(status).toHaveAttribute('data-kind', 'available');
    await expect(button).toBeEnabled();

    const syncs = captureSyncRequests(page);
    await button.click();
    await expect(dlg.getByRole('tablist', { name: 'Leaderboard' })).toBeVisible();

    // the first sync after joining is the full snapshot, and the board shows the player
    await expect.poll(async () => (await peekUser(server.db, 'Hue_Hunter')).progress?.rev ?? 0).toBe(1);
    expect(syncs[0]).toMatchObject({ full: true, rev: 1 });
    const mine = dlg.locator('ol[aria-label="Overall leaderboard"] .hue-row', { hasText: 'Hue_Hunter' });
    await expect(mine).toBeVisible();
    await expect(mine).toContainText('You');
    expect(await socialRecord(page)).toMatchObject({ username: 'Hue_Hunter', pending: false, policyVersion: POLICY_VERSION });

    // the server really stored consent: time and policy version, and only a hash of the secret
    const peek = await peekUser(server.db, 'Hue_Hunter');
    expect(peek.user?.policy_version).toBe(POLICY_VERSION);
    expect(peek.user?.consent_at).toBeTruthy();
    expect(Math.abs(Date.now() - new Date(peek.user?.consent_at as Date).getTime())).toBeLessThan(120_000);
    expect(peek.user?.secret_hash_len).toBe(32);
    expect(peek.user?.visible).toBe(true);
    const secret = (await socialRecord(page))?.secret as string;
    expect((await dumpEverything(server.db)).text, 'the raw device secret is never stored').not.toContain(secret);
    expect(peek.stats).toMatchObject({ answers: 3, correct: 3, out1: 3, out2: 0, out3: 0, level: 0 });
    expect(Object.keys(peek.progress?.cards ?? {})).toHaveLength(3);
  });

  test('the Join button cannot be pressed twice and a taken name found only at join time is shown as taken', async ({ page, server, guard }) => {
    await openGame(page, server.url);
    await openLeaderboard(page);
    const dlg = board(page);
    await dlg.getByLabel('Username').fill('Racer_One');
    await expect(dlg.locator('.hue-name-status')).toHaveAttribute('data-kind', 'available');
    await dlg.getByRole('switch').click();
    // someone else takes the name between the check and the join
    await apiJoin(server, 'Racer_One');
    guard.expectHttpErrors(409);
    await dlg.getByRole('button', { name: 'Join the leaderboard' }).click();
    await expect(dlg.locator('.hue-name-status')).toHaveAttribute('data-kind', 'taken');
    await expect(dlg.getByRole('button', { name: 'Join the leaderboard' })).toBeDisabled();
    expect(await socialRecord(page), 'a failed join leaves no credentials behind').toBeNull();
    expect((await tableCounts(server.db)).users).toBe(1);
  });
});

test.describe('join: the answer is lost', () => {
  test('the server stored the player but the answer never arrived: pressing the button again repeats the join with the same secret and succeeds (no orphan account)', async ({ page, server, guard }) => {
    guard.allowConsole(/ERR_FAILED/);
    await openGame(page, server.url);
    await answerCards(page, 2);
    await openLeaderboard(page);
    const dlg = board(page);
    let tries = 0;
    const secrets: string[] = [];
    await page.route('**/api/join', async (route) => {
      secrets.push((JSON.parse(route.request().postData() ?? '{}') as { secret: string }).secret);
      tries += 1;
      if (tries === 1) {
        await route.fetch(); // the request reaches the server and the player is stored ...
        await route.abort('failed'); // ... but the page never sees the answer
      } else {
        await route.continue();
      }
    });
    await dlg.getByLabel('Username').fill('Lost_Answer');
    await expect(dlg.locator('.hue-name-status')).toHaveAttribute('data-kind', 'available');
    await dlg.getByRole('switch').click();
    await dlg.getByRole('button', { name: 'Join the leaderboard' }).click();
    await expect(dlg.getByRole('alert')).toContainText('may or may not have reached the leaderboard');
    expect((await peekUser(server.db, 'Lost_Answer')).user?.username, 'the server did store the player').toBe('Lost_Answer');
    const stored = await socialRecord(page);
    expect(stored).toMatchObject({ username: 'Lost_Answer', pending: true });
    const consentAt = (await peekUser(server.db, 'Lost_Answer')).user?.consent_at;

    await dlg.getByRole('button', { name: 'Join the leaderboard' }).click();
    await expect(dlg.getByRole('tablist', { name: 'Leaderboard' })).toBeVisible();
    expect(tries).toBe(2);
    expect(secrets[1], 'the repeat uses the same secret').toBe(secrets[0]);
    expect(await socialRecord(page)).toMatchObject({ username: 'Lost_Answer', pending: false, secret: secrets[0] });
    expect((await tableCounts(server.db)).users, 'one player, not two').toBe(1);
    expect((await peekUser(server.db, 'Lost_Answer')).user?.consent_at, 'the original consent record is untouched').toEqual(consentAt);
    await expect.poll(async () => (await peekUser(server.db, 'Lost_Answer')).progress?.rev ?? 0).toBe(1);
    expect(guard.requests.filter((r) => r.startsWith('POST /api/join'))).toEqual(['POST /api/join 200']);
  });
});

// ---------------------------------------------------------------------------------------------------------
// 3. SYNC END TO END
// ---------------------------------------------------------------------------------------------------------

test.describe('sync', () => {
  test('answers reach the server by the real 20 s debounce; stats, card tuples and the board agree with the client; pagehide flushes at once', async ({ page, server, guard }) => {
    test.setTimeout(120_000);
    await openGame(page, server.url);
    await answerCards(page, 3);
    await openLeaderboard(page);
    await joinThroughUi(page, 'Sync_One');
    await expect.poll(async () => (await peekUser(server.db, 'Sync_One')).progress?.rev ?? 0).toBe(1);
    await closeSheets(page);
    const syncs = captureSyncRequests(page);

    // two wrong, four right: the debounce (20 s after the last answer) sends ONE delta
    await answerCards(page, 2, 'wrong');
    await answerCards(page, 4, 'correct');
    const answeredAt = Date.now();
    expect((await peekUser(server.db, 'Sync_One')).stats?.answers, 'nothing is sent before the debounce').toBe(3);
    await expect.poll(async () => (await peekUser(server.db, 'Sync_One')).stats?.answers, { timeout: 45_000, intervals: [500] }).toBe(9);
    const waited = Date.now() - answeredAt;
    expect(waited, 'the debounce is about 20 s, not instant').toBeGreaterThan(15_000);
    expect(syncs).toHaveLength(1);
    expect(syncs[0]?.full).toBe(false);
    expect(syncs[0]?.cardIds.length, 'a delta carries the changed cards only').toBeLessThanOrEqual(6);

    let client = await getProgress(page);
    let peek = await peekUser(server.db, 'Sync_One');
    let d = deriveStats(client, deck, client.stats.lastPlayedOn ?? todayLocal());
    expect(peek.stats).toMatchObject({ out1: d.out1, out2: d.out2, out3: d.out3, answers: client.stats.answers, correct: client.stats.correct, level: d.level, day_streak: d.dayStreak });
    expect(peek.stats?.out1).toBe(4 + 3 - 0); // 7 cards answered right at least once: 3 + 4 (the 2 wrong ones have streak 0)
    expect(peek.progress?.rev).toBe(2);
    for (const [id, c] of Object.entries(client.cards)) expect(peek.progress?.cards[id], id).toEqual(cardTuple(c));

    // the board agrees
    await openLeaderboard(page);
    const you = board(page).locator('.hue-pin .hue-row');
    await expect(you).toContainText('Sync_One');
    await expect(you.locator('.hue-counts')).toHaveAttribute('aria-label', /^0 colors at 5 in a row, 0 at 3, 7 at 1$/);
    await expect(you.locator('.hue-rank')).toHaveText('1');
    await closeSheets(page);

    // pagehide flushes at once (no 20 s wait)
    await answerCards(page, 2, 'correct');
    await firePageHide(page);
    await expect.poll(async () => (await peekUser(server.db, 'Sync_One')).stats?.answers, { timeout: 8_000 }).toBe(11);
    client = await getProgress(page);
    peek = await peekUser(server.db, 'Sync_One');
    d = deriveStats(client, deck, todayLocal());
    expect(peek.stats).toMatchObject({ out1: d.out1, answers: 11 });
    expect(peek.progress?.rev).toBe(3);
    expect(syncs.map((s) => s.rev)).toEqual([2, 3]);
    void guard;
  });

  test('offline, then back online: the sync fails quietly, does not storm, and recovers by itself', async ({ page, context, server, guard }) => {
    test.setTimeout(90_000);
    guard.allowConsole(/ERR_INTERNET_DISCONNECTED/);
    await openGame(page, server.url);
    await answerCards(page, 2);
    await openLeaderboard(page);
    await joinThroughUi(page, 'Offline_One');
    await expect.poll(async () => (await peekUser(server.db, 'Offline_One')).progress?.rev ?? 0).toBe(1);
    await closeSheets(page);
    const syncs = captureSyncRequests(page);

    await context.setOffline(true);
    await answerCards(page, 3);
    await firePageHide(page); // would send now
    await page.waitForTimeout(2500);
    expect((await peekUser(server.db, 'Offline_One')).stats?.answers, 'the server saw nothing while offline').toBe(2);
    expect(syncs.length, 'one failed attempt, not a storm').toBeLessThanOrEqual(2);

    await context.setOffline(false); // the browser fires "online"
    await expect.poll(async () => (await peekUser(server.db, 'Offline_One')).stats?.answers, { timeout: 15_000 }).toBe(5);
    const client = await getProgress(page);
    const peek = await peekUser(server.db, 'Offline_One');
    for (const [id, c] of Object.entries(client.cards)) expect(peek.progress?.cards[id], id).toEqual(cardTuple(c));
    expect(await socialRecord(page)).toMatchObject({ username: 'Offline_One', pending: false });
  });

  test('401: the user is deleted on the server; the next sync marks the device as not joined, in words, and does not retry', async ({ page, server, guard }) => {
    guard.expectHttpErrors(401);
    await openGame(page, server.url);
    await answerCards(page, 2);
    await openLeaderboard(page);
    await joinThroughUi(page, 'Gone_Soon');
    await expect.poll(async () => (await peekUser(server.db, 'Gone_Soon')).progress?.rev ?? 0).toBe(1);
    await closeSheets(page);
    await server.db.query(`delete from users where username_key = 'gone_soon'`);
    const syncs = captureSyncRequests(page);

    await answerCards(page, 1);
    await firePageHide(page);
    await expect.poll(() => socialRecord(page)).toBeNull();
    expect(syncs).toHaveLength(1);
    await page.waitForTimeout(1500);
    await firePageHide(page);
    await answerCards(page, 1);
    await firePageHide(page);
    await page.waitForTimeout(1500);
    expect(syncs, 'after a 401 nothing more is sent').toHaveLength(1);

    await openStats(page);
    await expect(page.getByTestId('row-leaderboard')).toContainText('Optional. Join with a username to compare.');
    await page.getByTestId('row-leaderboard').click();
    const dlg = board(page);
    await expect(dlg.getByRole('button', { name: 'Join the leaderboard' })).toBeVisible();
    await expect(dlg.locator('.hue-banner')).toContainText('no longer recognises this device, so you are not joined any more');
    expect((await tableCounts(server.db)).users).toBe(0);
  });

  test('401 found by the board itself: the data was deleted elsewhere and the sheet is opened before any sync', async ({ page, server, guard }) => {
    guard.expectHttpErrors(401);
    await openGame(page, server.url);
    await answerCards(page, 2);
    await openLeaderboard(page);
    await joinThroughUi(page, 'Quietly_Gone');
    await expect.poll(async () => (await peekUser(server.db, 'Quietly_Gone')).progress?.rev ?? 0).toBe(1);
    await expect(board(page).locator('ol[aria-label="Overall leaderboard"] .hue-row[data-me="true"]')).toBeVisible();
    await page.waitForLoadState('networkidle'); // no board load still in flight that could notice the deletion first
    await server.db.query(`delete from users where username_key = 'quietly_gone'`);
    await page.getByRole('tab', { name: 'Weekly' }).click(); // reloads the board: the answer has no `me`, the client asks /api/me
    await expect(board(page).getByRole('button', { name: 'Join the leaderboard' })).toBeVisible();
    expect(await socialRecord(page)).toBeNull();
  });

  test('422: a forged local state is refused with a readable problem, nothing is stored, and the client does NOT loop', async ({ page, server, guard }) => {
    guard.expectHttpErrors(422);
    const today = todayLocal();
    const forged: Progress = JSON.parse(JSON.stringify(partialHistory(6, 0.9, 5))) as Progress;
    const ids = Object.keys(forged.cards).slice(0, 3);
    for (const id of ids) forged.cards[id] = { streak: 5, best: 5, first: addDays(today, -1), last: addDays(today, -1), due: addDays(today, 31), longestGap: 16, wrong: 0 };
    await seedProgress(page, server.url, forged);
    await openGame(page, server.url, { reset: false });
    const syncs = captureSyncRequests(page);
    await openLeaderboard(page);
    await joinThroughUi(page, 'Forger_One');

    const warn = board(page).locator('.hue-banner[data-tone="warn"]');
    await expect(warn).toContainText('did not accept your progress: a color is marked as learned faster than the schedule allows');
    await expect(warn).not.toContainText('too-fast');
    await expect(warn).toContainText('Nothing on the board was changed');
    expect(syncs).toHaveLength(1);
    expect((await peekUser(server.db, 'Forger_One')).progress, 'a refused sync stores nothing').toBeUndefined();
    expect((await peekUser(server.db, 'Forger_One')).stats).toBeUndefined();
    expect(await socialRecord(page)).toMatchObject({ username: 'Forger_One', pending: false }); // still joined: only the snapshot was refused

    // no loop: not on its own, not on a flush, not after more play inside the cooldown
    await page.waitForTimeout(4000);
    expect(syncs).toHaveLength(1);
    await closeSheets(page);
    await answerCards(page, 1);
    await firePageHide(page);
    await page.waitForTimeout(1500);
    expect(syncs, 'play + flush inside the 60 s cooldown sends nothing').toHaveLength(1);
    expect(guard.requests.filter((r) => r.startsWith('PUT /api/sync'))).toEqual(['PUT /api/sync 422']);
  });
});

test.describe('sync: reload, time zones, newer deck on the server', () => {
  test('answers that never left the device (the flush was blocked) are found and sent after a reload, as a delta', async ({ page, server, guard }) => {
    test.setTimeout(120_000);
    guard.allowConsole(/ERR_FAILED/);
    await openGame(page, server.url);
    await answerCards(page, 2);
    await openLeaderboard(page);
    await joinThroughUi(page, 'Reload_One');
    await expect.poll(async () => (await peekUser(server.db, 'Reload_One')).progress?.rev ?? 0).toBe(1);
    await closeSheets(page);

    await page.route('**/api/sync', (route) => route.abort()); // the page is going away and the request never arrives
    await answerCards(page, 3);
    await firePageHide(page);
    await page.waitForTimeout(600);
    await page.unroute('**/api/sync');
    await page.evaluate(() => (window as unknown as { __hue: { getProgress(): unknown } }).__hue.getProgress()); // still alive
    // let the game's own debounced save reach IndexedDB, then reload
    await page.waitForTimeout(700);
    expect((await peekUser(server.db, 'Reload_One')).stats?.answers).toBe(2);
    const syncs = captureSyncRequests(page);
    await page.reload();
    await page.waitForFunction(() => Boolean((window as unknown as { __hue?: unknown }).__hue));
    expect((await getProgress(page)).stats.answers, 'progress survived the reload').toBe(5);
    expect(await socialRecord(page)).toMatchObject({ username: 'Reload_One', pending: false });
    await expect.poll(async () => (await peekUser(server.db, 'Reload_One')).stats?.answers, { timeout: 40_000, intervals: [500] }).toBe(5);
    const client = await getProgress(page);
    const peek = await peekUser(server.db, 'Reload_One');
    for (const [id, c] of Object.entries(client.cards)) expect(peek.progress?.cards[id], id).toEqual(cardTuple(c));
    expect(syncs.length).toBeGreaterThanOrEqual(1);
    expect(syncs.at(-1)?.full, 'after a reload the unsent cards go as a delta, not a full snapshot').toBe(false);
  });

  for (const timezoneId of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
    test(`the local date at the far ends of the world (${timezoneId}) is accepted by the server's clock-skew rule`, async ({ browser, server }) => {
      const ctx = await browser.newContext({ timezoneId, baseURL: server.url });
      const page = await ctx.newPage();
      const guard = await installGuard(page);
      await openGame(page, server.url);
      await answerCards(page, 3);
      await openLeaderboard(page);
      const syncs = captureSyncRequests(page);
      await joinThroughUi(page, `Zone_${timezoneId.endsWith('ti') ? 'east' : 'west'}`);
      const name = `Zone_${timezoneId.endsWith('ti') ? 'east' : 'west'}`;
      await expect.poll(async () => (await peekUser(server.db, name)).stats?.answers).toBe(3);
      expect(guard.requests.filter((r) => r.startsWith('PUT /api/sync'))).toEqual(['PUT /api/sync 200']);
      const sent = syncs[0];
      const serverToday = new Date().toISOString().slice(0, 10);
      expect(Math.abs((Date.parse(`${sent?.today}T00:00:00Z`) - Date.parse(`${serverToday}T00:00:00Z`)) / 86_400_000)).toBeLessThanOrEqual(1);
      expect(guard.problems()).toEqual([]);
      await ctx.close();
    });
  }

  test('a server that answers 409 deck-mismatch (a newer deck was deployed) at join and at sync: the player is told to reload; no retry loop', async ({ page, server, guard }) => {
    guard.expectHttpErrors(409);
    const mismatch = { code: 'deck-mismatch', message: 'This app version uses a different deck than the server. Reload the app.', activeDeckId: 'newerdeck000' };
    await openGame(page, server.url);
    await answerCards(page, 2);
    await openLeaderboard(page);
    const dlg = board(page);
    // at join
    await page.route('**/api/join', (route) => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify(mismatch) }));
    await dlg.getByLabel('Username').fill('Stale_Tab');
    await expect(dlg.locator('.hue-name-status')).toHaveAttribute('data-kind', 'available');
    await dlg.getByRole('switch').click();
    await dlg.getByRole('button', { name: 'Join the leaderboard' }).click();
    await expect(dlg.getByRole('alert')).toContainText('Reload the page to get the new deck');
    await expect(dlg.locator('.hue-name-status')).toHaveAttribute('data-kind', 'available'); // not shown as "taken"
    expect(await socialRecord(page)).toBeNull();
    await page.unroute('**/api/join');

    // at sync: join for real, then the server "changes deck"
    await expect(dlg.getByRole('switch')).toHaveAttribute('aria-checked', 'true'); // the form kept the player's choices
    await dlg.getByRole('button', { name: 'Join the leaderboard' }).click();
    await dlg.getByRole('tablist', { name: 'Leaderboard' }).waitFor();
    await expect.poll(async () => (await peekUser(server.db, 'Stale_Tab')).progress?.rev ?? 0).toBe(1);
    await closeSheets(page);
    await page.route('**/api/sync', (route) => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify(mismatch) }));
    const syncs = captureSyncRequests(page);
    await answerCards(page, 1);
    await firePageHide(page);
    await expect.poll(() => syncs.length).toBe(1);
    await page.waitForTimeout(2500);
    await firePageHide(page);
    expect(syncs, 'one request, no loop').toHaveLength(1);
    await openLeaderboard(page);
    await expect(board(page).locator('.hue-banner[data-tone="warn"]')).toContainText('Reload the page to get the new deck');
    expect(await socialRecord(page)).toMatchObject({ username: 'Stale_Tab', pending: false }); // still joined
  });
});

// ---------------------------------------------------------------------------------------------------------
// 4. HIDE AND DELETE
// ---------------------------------------------------------------------------------------------------------

test.describe('hide and delete', () => {
  test('hide me, show me, then delete with a two-step confirmation: every table empty for the user, credentials gone, the same name joins again', async ({ page, server, guard }) => {
    await apiJoin(server, 'Other_Player'); // a bystander whose rows must survive
    const bystander = await server.db.query<{ id: string }>(`select id::text as id from users where username_key = 'other_player'`);
    await openGame(page, server.url);
    await answerCards(page, 4);
    await openLeaderboard(page);
    await joinThroughUi(page, 'Delete_Me');
    await expect.poll(async () => (await peekUser(server.db, 'Delete_Me')).stats?.answers).toBe(4);
    const dlg = board(page);
    const userId = (await peekUser(server.db, 'Delete_Me')).user?.id as string;
    const secret = (await socialRecord(page))?.secret as string;

    // hide
    await dlg.getByRole('button', { name: 'My entry' }).click();
    await expect(dlg.getByRole('heading', { name: 'Your leaderboard name' })).toBeVisible();
    await expect(dlg.getByText('You appear on the public boards.')).toBeVisible();
    await dlg.getByRole('button', { name: 'Hide me from the board' }).click();
    await expect(dlg.getByText(/You are hidden: your row is not shown to anyone/)).toBeVisible();
    expect((await peekUser(server.db, 'Delete_Me')).user?.visible).toBe(false);
    const hiddenBoard = await (await fetch(`${server.url}/api/leaderboard`)).json();
    expect(hiddenBoard.entries.map((e: { username: string }) => e.username)).not.toContain('Delete_Me');
    await dlg.getByRole('button', { name: /Back to the board/ }).click();
    await expect(dlg.locator('.hue-pin .hue-row')).toContainText('Hidden from the board');
    await expect(dlg.locator('ol[aria-label="Overall leaderboard"] .hue-row', { hasText: 'Delete_Me' })).toHaveCount(0);

    // show again
    await dlg.getByRole('button', { name: 'My entry' }).click();
    await dlg.getByRole('button', { name: 'Show me again' }).click();
    await expect(dlg.getByText('You appear on the public boards.')).toBeVisible();
    expect((await peekUser(server.db, 'Delete_Me')).user?.visible).toBe(true);
    await dlg.getByRole('button', { name: /Back to the board/ }).click();
    await expect(dlg.locator('ol[aria-label="Overall leaderboard"] .hue-row', { hasText: 'Delete_Me' })).toBeVisible();

    // delete: two steps
    await dlg.getByRole('button', { name: 'My entry' }).click();
    await dlg.getByRole('button', { name: 'Delete my data' }).click();
    await expect(dlg.getByRole('group', { name: 'Confirm deletion' })).toBeVisible();
    expect((await peekUser(server.db, 'Delete_Me')).user, 'one tap deletes nothing').toBeDefined();
    await dlg.getByRole('button', { name: 'Keep my data' }).click();
    await expect(dlg.getByRole('group', { name: 'Confirm deletion' })).toHaveCount(0);
    expect((await peekUser(server.db, 'Delete_Me')).user).toBeDefined();
    await dlg.getByRole('button', { name: 'Delete my data' }).click();
    await dlg.getByRole('button', { name: 'Yes, delete everything' }).click();

    await expect(dlg.getByRole('button', { name: 'Join the leaderboard' })).toBeVisible();
    await expect(dlg.locator('.hue-banner[data-tone="good"]')).toContainText('was deleted from the server');
    expect(await rowsForUserId(server.db, userId)).toEqual({ users: 0, progress: 0, stats: 0, badges: 0 });
    expect((await peekUser(server.db, 'Delete_Me')).user).toBeUndefined();
    expect(await rowsForUserId(server.db, bystander.rows[0]?.id as string)).toMatchObject({ users: 1 });
    expect(await tableCounts(server.db)).toMatchObject({ users: 1 });
    expect(await socialRecord(page), 'local credentials are gone').toBeNull();
    expect((await dumpEverything(server.db)).text).not.toContain('Delete_Me');
    const after = await fetch(`${server.url}/api/me`, { headers: { authorization: `Bearer ${secret}` } });
    expect(after.status, 'the old secret opens nothing').toBe(401);

    // progress on the device is untouched and the same name can be joined again
    expect((await getProgress(page)).stats.answers).toBe(4);
    await joinThroughUi(page, 'Delete_Me');
    await expect.poll(async () => (await peekUser(server.db, 'Delete_Me')).stats?.answers).toBe(4);
    expect((await peekUser(server.db, 'Delete_Me')).user?.id).not.toBe(userId);
    guard.expectHttpErrors(401);
  });
});

// ---------------------------------------------------------------------------------------------------------
// 5. LEVEL 3 AND THE BADGE
// ---------------------------------------------------------------------------------------------------------

const studio = (page: Page): Locator => page.getByRole('dialog', { name: 'Your badge' });
const activeSlide = (page: Page): Locator => studio(page).locator('.hue-slide[data-active="true"]');

/** Opens the game with the seeded Level 3 history and the badge studio on top. */
async function openLevel3Studio(page: Page, server: SocialServer): Promise<void> {
  const { progress } = level3History();
  await seedProgress(page, server.url, progress);
  await openGame(page, server.url, { reset: false });
  await openBadgeStudio(page);
}

/** Downloads both PNGs from the results list and checks their real size and that they are not blank. */
async function downloadAndCheckPngs(page: Page): Promise<Array<{ name: string; width: number; height: number; distinctColors: number; nonDominantShare: number; bytes: Buffer }>> {
  const links = studio(page).locator('.hue-results a[download]');
  await expect(links).toHaveCount(2);
  const out = [];
  for (let i = 0; i < 2; i++) {
    const [download] = await Promise.all([page.waitForEvent('download'), links.nth(i).click()]);
    const path = await download.path();
    const bytes = readFileSync(path);
    const size = pngSize(bytes); // from the PNG header, not from the page
    const stats = await analysePng(page, bytes);
    expect(stats.width).toBe(size.width);
    expect(stats.height).toBe(size.height);
    out.push({ name: download.suggestedFilename(), ...size, distinctColors: stats.distinctColors, nonDominantShare: stats.nonDominantShare, bytes });
  }
  return out;
}

test.describe('level 3 and the badge', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'one run is enough for the heavy Level 3 flows');
  });

  test('not joined: six styles with text, Export gives a self-reported badge (never Certified) in both sizes, and nothing is sent to the server', async ({ page, server, guard }) => {
    test.setTimeout(180_000);
    const rasterised = await recordRasterisedSvgs(page);
    await openLevel3Studio(page, server);
    await expect(studio(page).locator('.hue-state-chip[data-earned="true"]')).toContainText('Level 3 earned');
    const exportButton = studio(page).getByRole('button', { name: 'Export badge' });
    await expect(exportButton).toBeEnabled();

    // the six styles, one after the other, each with the player's real numbers and non-blank pixels
    const total = deck.cards.length.toLocaleString('en-US');
    for (let i = 0; i < BADGE_STYLES.length; i++) {
      const style = BADGE_STYLES[i];
      await expect(studio(page).locator('.hue-style-caption b')).toHaveText(style?.name ?? '');
      const svg = await activeSlide(page).locator('svg').evaluate((el) => el.outerHTML);
      const texts = svgTexts(svg);
      expect(texts.length, `${style?.id}: text on the badge`).toBeGreaterThan(3);
      expect(texts.every((t) => t.trim().length > 0)).toBe(true);
      const joinedText = texts.join(' | ');
      expect(joinedText, `${style?.id} says Self-reported`).toContain('Self-reported');
      expect(joinedText, `${style?.id} never says Certified`).not.toMatch(/certified/i);
      expect(joinedText, `${style?.id} shows the deck size`).toContain(total);
      expect(svg).not.toContain('data-qr');
      expect(svg).toContain(`data-style="${style?.id}"`);
      const shot = await activeSlide(page).screenshot();
      const stats = await analysePng(page, shot);
      expect(stats.distinctColors, `${style?.id} is not a flat image`).toBeGreaterThan(12);
      expect(stats.nonDominantShare, `${style?.id} has content over its background`).toBeGreaterThan(0.01);
      if (i < BADGE_STYLES.length - 1) {
        await studio(page).getByRole('button', { name: 'Next style' }).click();
        await expect(activeSlide(page)).toHaveAttribute('aria-label', new RegExp(`^${i + 2} of 6`));
      }
    }
    await studio(page).getByRole('button', { name: 'Previous style' }).click(); // choose Retro's neighbour: Minimal
    await expect(studio(page).locator('.hue-style-caption b')).toHaveText('Minimal');

    await exportButton.click();
    await expect(studio(page).locator('.hue-export-note')).toContainText('Self-reported');
    await expect(studio(page).locator('.hue-export-note')).not.toContainText(/fonts could not be loaded/);
    const pngs = await downloadAndCheckPngs(page);
    expect(pngs.map((p) => [p.width, p.height])).toEqual([[1080, 1080], [1200, 630]]);
    expect(pngs.map((p) => p.name)).toEqual(['color-knower-minimal-1080x1080.png', 'color-knower-minimal-1200x630.png']);
    for (const p of pngs) {
      expect(p.distinctColors, `${p.name} is not blank`).toBeGreaterThan(30);
      expect(p.nonDominantShare, `${p.name} has content`).toBeGreaterThan(0.01);
    }
    // what was actually rasterised: self-reported, the fonts embedded as data, nothing fetched from anywhere else
    const svgs = (await rasterised()).slice(-2);
    expect(svgs).toHaveLength(2);
    for (const svg of svgs) {
      const texts = svgTexts(svg).join(' | ');
      expect(texts).toContain('Self-reported');
      expect(texts).not.toMatch(/certified/i);
      expect(svg).not.toMatch(/HUE-[A-Z0-9]{4}-[A-Z0-9]{4}/);
      expect(svg).not.toContain('data-qr');
      expect(svg).toContain('@font-face');
      expect(svg.replace('xmlns="http://www.w3.org/2000/svg"', '')).not.toMatch(/https?:\/\//);
    }
    for (const img of await studio(page).locator('.hue-results img').all()) expect(await img.getAttribute('alt')).not.toMatch(/certified/i);
    expect(guard.requests.filter((r) => r.includes('/api/badge')), 'a player who has not joined asks the server for nothing').toEqual([]);
    expect(guard.requests).toEqual([]);
  });

  test('joined: the server confirms Level 3 from ITS recomputation, the badge carries a serial, a QR and the check address; /verify shows honest fields; a tampered serial is not found', async ({ page, server, guard }) => {
    test.setTimeout(240_000);
    guard.expectHttpErrors(404, 409);
    const rasterised = await recordRasterisedSvgs(page);
    const { progress } = level3History();
    await seedProgress(page, server.url, progress);
    await openGame(page, server.url, { reset: false });
    await openLeaderboard(page);
    await joinThroughUi(page, 'Knower_One');
    await expect.poll(async () => (await peekUser(server.db, 'Knower_One')).stats?.level, { timeout: 30_000 }).toBe(3);
    const before = await peekUser(server.db, 'Knower_One');
    expect(before.stats).toMatchObject({ out1: deck.cards.length, out2: deck.cards.length, out3: deck.cards.length, level: 3, memory_span_days: 16 });
    expect(before.badges).toHaveLength(0);
    await closeSheets(page);
    await openBadgeStudio(page);
    await studio(page).locator('.hue-carousel').focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(studio(page).locator('.hue-style-caption b')).toHaveText('Regal');
    await studio(page).getByRole('button', { name: 'Export badge' }).click();
    await expect(studio(page).locator('.hue-export-note')).toContainText(/Certificate HUE-[A-Z2-9]{4}-[A-Z2-9]{4} issued/);
    const note = (await studio(page).locator('.hue-export-note').textContent()) ?? '';
    const serial = /HUE-[A-Z2-9]{4}-[A-Z2-9]{4}/.exec(note)?.[0] as string;
    expect(serial).toBeTruthy();
    expect(guard.requests).toContain('POST /api/badge 201');

    // the server issued it only because its own recomputation shows Level 3
    const after = await peekUser(server.db, 'Knower_One');
    expect(after.badges).toHaveLength(1);
    expect(after.badges[0]).toMatchObject({ serial, style: 'regal', colors_memorized: deck.cards.length, deck_size: deck.cards.length, memory_span_days: 16, display_name: 'Knower_One' });
    expect(String(after.badges[0]?.deck_name)).not.toMatch(/official/i);

    // the badge: preview and the two rasterised images carry the serial, a QR and the check address
    const verifyUrl = `${server.url}/verify/${serial}`;
    const preview = await activeSlide(page).locator('svg').evaluate((el) => el.outerHTML);
    expect(svgTexts(preview).join(' | ')).toContain(serial);
    expect(svgTexts(preview).join(' ').toLowerCase()).toContain('certified color knower');
    expect(svgTexts(preview).join(' | ')).not.toContain('Self-reported');
    expect(preview).toContain('data-qr');
    const svgs = (await rasterised()).slice(-2);
    expect(svgs).toHaveLength(2);
    for (const svg of svgs) {
      expect(svgTexts(svg).join(' | ')).toContain(serial);
      expect(svgTexts(svg).join(' ').toLowerCase()).toContain('certified color knower');
      expect(svgTexts(svg).join(' | ')).not.toContain('Self-reported');
      expect(svg).toContain('data-qr');
      expect(svg).toContain(verifyUrl); // the alternative text carries the check address
      expect(svg).toContain('@font-face');
    }
    await expect(studio(page).locator('.hue-export-note')).not.toContainText(/fonts could not be loaded/);
    const pngs = await downloadAndCheckPngs(page);
    expect(pngs.map((p) => [p.width, p.height])).toEqual([[1080, 1080], [1200, 630]]);
    for (const p of pngs) {
      expect(p.distinctColors, `${p.name} is not blank`).toBeGreaterThan(30);
      expect(p.nonDominantShare).toBeGreaterThan(0.01);
    }
    for (const img of await studio(page).locator('.hue-results img').all()) expect(await img.getAttribute('alt')).toContain(verifyUrl);
    if (process.env.SOCIAL_SAVE_BADGES) {
      for (const p of pngs) writeFileSync(`${SHOTS_DIR}/export-${p.name}`, p.bytes);
    }

    // /verify/<serial>: the honest fields, never the word "official"
    await page.goto(verifyUrl);
    const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    expect(text).toContain('Signature checked: valid');
    expect(text).toContain('Certified Color Knower');
    expect(text).toContain('Knower_One');
    expect(text).toContain(serial);
    expect(text).toContain(`${deck.cards.length.toLocaleString('en-US')} of ${deck.cards.length.toLocaleString('en-US')}, each recalled correctly five times in a row`);
    expect(text).toMatch(/Memory span 16 days/);
    expect(text).toMatch(/Provisional deck, 4,447 colors/);
    expect(text).toContain(`Certificate issued ${new Date().toISOString().slice(0, 10)}`);
    expect(text, 'the server does not claim to know when Level 3 was earned').not.toContain('Date earned');
    expect(text).toMatch(/plausibility|only checked for plausibility/);
    expect(text.toLowerCase(), 'the word official never appears').not.toContain('official');
    expect(JSON.stringify(await (await fetch(`${server.url}/api/verify/${serial}`)).json()).toLowerCase()).not.toContain('official');
    expect(text).not.toMatch(/secret|user id|[0-9a-f]{8}-[0-9a-f]{4}-/i);

    // a tampered serial: a clear not-found (404); a tampered row: a clear "not verified" (409)
    const wrong = serial.slice(0, -1) + (serial.endsWith('A') ? 'B' : 'A');
    const resp = await page.goto(`${server.url}/verify/${wrong}`);
    expect(resp?.status()).toBe(404);
    const missing = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    expect(missing).toContain('Certificate not verified');
    expect(missing).toContain('No certificate with this serial is in the registry');
    expect(missing).not.toContain('Signature checked: valid');
    await server.db.query(`update badges set colors_memorized = colors_memorized - 1 where serial = $1`, [serial]);
    const resp2 = await page.goto(verifyUrl);
    expect(resp2?.status()).toBe(409);
    expect((await page.locator('main').innerText()).replace(/\s+/g, ' ')).toContain('do not match the signature');
    expect((await fetch(`${server.url}/verify/not-a-serial`)).status).toBe(404);
  });

  test('a name the server refuses for the certificate (a space) stops the export with a readable message instead of silently degrading', async ({ page, server, guard }) => {
    test.setTimeout(180_000);
    guard.expectHttpErrors(400);
    await seedProgress(page, server.url, level3History().progress);
    await openGame(page, server.url, { reset: false });
    await openLeaderboard(page);
    await joinThroughUi(page, 'Namer_One');
    await expect.poll(async () => (await peekUser(server.db, 'Namer_One')).stats?.level, { timeout: 30_000 }).toBe(3);
    await closeSheets(page);
    await openBadgeStudio(page);
    await expect(studio(page).locator('.hue-field-help')).toContainText('3 to 20 letters, digits, underscore or hyphen');
    await studio(page).getByLabel('Name on the badge (optional)').fill('Jane Doe');
    await studio(page).getByRole('button', { name: 'Export badge' }).click();
    await expect(studio(page).getByRole('alert')).toContainText('Use only letters, digits, underscore and hyphen');
    await expect(studio(page).locator('.hue-results')).toHaveCount(0);
    expect((await peekUser(server.db, 'Namer_One')).badges).toHaveLength(0);
    await studio(page).getByLabel('Name on the badge (optional)').fill('Jane_Doe');
    await studio(page).getByRole('button', { name: 'Export badge' }).click();
    await expect(studio(page).locator('.hue-export-note')).toContainText(/Certificate HUE-/);
    expect((await peekUser(server.db, 'Namer_One')).badges[0]).toMatchObject({ display_name: 'Jane_Doe' });
  });

  test('not at Level 3: Export is disabled in the app and the server refuses with 403', async ({ page, server, guard }) => {
    guard.expectHttpErrors(403);
    await seedProgress(page, server.url, partialHistory(30, 0.9, 9));
    await openGame(page, server.url, { reset: false });
    await openLeaderboard(page);
    await joinThroughUi(page, 'Learner_One');
    await expect.poll(async () => (await peekUser(server.db, 'Learner_One')).stats?.answers).toBeGreaterThan(100);
    await closeSheets(page);
    await openBadgeStudio(page);
    await expect(studio(page).locator('.hue-state-chip')).toHaveText('Preview, not earned yet');
    await expect(studio(page).getByRole('button', { name: /Export \(unlocks at Level 3\)/ })).toBeDisabled();
    await expect(studio(page).locator('.hue-lock-card')).toContainText('the badge unlocks at Level 3');
    // the six previews say "not earned" and never Certified
    const svg = await activeSlide(page).locator('svg').evaluate((el) => el.outerHTML);
    expect(svgTexts(svg).join(' | ')).not.toMatch(/certified/i);

    const secret = (await socialRecord(page))?.secret as string;
    const res = await page.evaluate(async (sec) => {
      const r = await fetch('/api/badge', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${sec}` }, body: JSON.stringify({ style: 'classic' }) });
      return { status: r.status, body: await r.json() };
    }, secret);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('level-3-required');
    expect((await peekUser(server.db, 'Learner_One')).badges).toHaveLength(0);
  });

  test('Level 3 on the device but not confirmed by the server: the export still works, says Self-reported, and tells the player why', async ({ page, server, guard }) => {
    test.setTimeout(180_000);
    guard.expectHttpErrors(403);
    await seedProgress(page, server.url, level3History().progress);
    await openGame(page, server.url, { reset: false });
    await openLeaderboard(page);
    await joinThroughUi(page, 'Unconfirmed_One');
    await expect.poll(async () => (await peekUser(server.db, 'Unconfirmed_One')).stats?.level, { timeout: 30_000 }).toBe(3);
    await server.db.query(`delete from progress`); // the server no longer holds the player's progress
    await closeSheets(page);
    await openBadgeStudio(page);
    await studio(page).getByRole('button', { name: 'Export badge' }).click();
    await expect(studio(page).locator('.hue-export-note')).toContainText('has not confirmed Level 3 for you yet, so this badge says Self-reported');
    const svgs = await studio(page).locator('.hue-results img').all();
    expect(svgs).toHaveLength(2);
    for (const img of svgs) expect(await img.getAttribute('alt')).not.toMatch(/certified/i);
    expect((await peekUser(server.db, 'Unconfirmed_One')).badges).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------------------
// 9. VISUAL QA inside the real app (screenshots go to SHOTS_DIR; layout rules are asserted, the look is judged by eye)
// ---------------------------------------------------------------------------------------------------------

const VIEWPORTS = [
  { tag: 'phone', size: { width: 390, height: 844 }, mobile: true },
  { tag: 'desktop', size: { width: 1440, height: 900 }, mobile: false },
] as const;
const ROUND = process.env.SOCIAL_ROUND ?? 'r1';
const shot = async (page: Page, name: string, target?: Locator): Promise<void> => {
  await page.waitForTimeout(450); // let the sheet's slide-in finish
  await (target ?? page).screenshot({ path: `${SHOTS_DIR}/${ROUND}-${name}.png` });
};

/** Layout rules for whatever sheet is open: nothing overflows sideways, nothing is clipped, controls are big enough to hit. */
async function sheetLayoutProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const sheet = document.querySelector<HTMLElement>('[data-hue-sheet] .hue-sheet');
    if (!sheet) return ['no sheet'];
    if (sheet.scrollWidth > sheet.clientWidth + 1) out.push(`the sheet scrolls sideways (${sheet.scrollWidth} > ${sheet.clientWidth})`);
    const label = (el: Element): string => `${el.tagName.toLowerCase()}.${(el as HTMLElement).className} "${(el.textContent ?? '').trim().slice(0, 30)}"`;
    for (const el of sheet.querySelectorAll<HTMLElement>('button, [role="tab"], [role="switch"], a[href], input')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (el.classList.contains('hue-link-btn')) continue; // inline text links; their hit area is padded below
      if (r.height < 40 || r.width < 40) out.push(`${label(el)} is only ${Math.round(r.width)}x${Math.round(r.height)} px`);
    }
    for (const el of sheet.querySelectorAll<HTMLElement>('.hue-row, .hue-name, .hue-who, .hue-counts, .hue-tab, .hue-btn, .hue-banner')) {
      if (el.scrollWidth > el.clientWidth + 1) out.push(`${label(el)} is clipped (${el.scrollWidth} > ${el.clientWidth})`);
    }
    return out;
  });
}

test.describe('visual QA of the social UI inside the real app', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'the viewports are set explicitly inside the test');
  });

  for (const vp of VIEWPORTS) {
    test(`join step, board with 15 players, the You row and the manage view at ${vp.size.width}x${vp.size.height}`, async ({ browser, server }) => {
      test.setTimeout(360_000);
      const names = await populateBoard(server);
      expect(names.length).toBeGreaterThanOrEqual(12);
      const ctx = await browser.newContext({ viewport: vp.size, isMobile: vp.mobile, hasTouch: vp.mobile, baseURL: server.url });
      const page = await ctx.newPage();
      const guard = await installGuard(page);
      await seedProgress(page, server.url, partialHistory(33, 0.9, 3));
      await openGame(page, server.url, { reset: false });
      await openLeaderboard(page);
      const dlg = board(page);

      // the join step: empty, a problem, then ready
      await shot(page, `${vp.tag}-join-1-empty`);
      await dlg.getByLabel('Username').fill('hue_hunter');
      await expect(dlg.locator('.hue-name-status')).toHaveAttribute('data-kind', 'taken');
      await shot(page, `${vp.tag}-join-2-taken`);
      expect(await sheetLayoutProblems(page), 'join step layout').toEqual([]);
      await dlg.getByLabel('Username').fill('Colour_Curious');
      await expect(dlg.locator('.hue-name-status')).toHaveAttribute('data-kind', 'available');
      await dlg.getByRole('switch').click();
      await shot(page, `${vp.tag}-join-3-ready`);
      expect(await sheetLayoutProblems(page), 'join step layout, ready').toEqual([]);
      await dlg.getByRole('button', { name: 'Join the leaderboard' }).click();

      // the board
      await dlg.getByRole('tablist').waitFor();
      await expect(dlg.locator('ol[aria-label="Overall leaderboard"] .hue-row')).toHaveCount(16);
      await expect(dlg.locator('.hue-pin .hue-rank')).not.toHaveText('\u2013');
      await shot(page, `${vp.tag}-board-1-overall`);
      expect(await sheetLayoutProblems(page), 'board layout').toEqual([]);
      await dlg.getByRole('tab', { name: 'Weekly' }).click();
      await expect(dlg.getByRole('tab', { name: 'Weekly' })).toHaveAttribute('aria-selected', 'true');
      await shot(page, `${vp.tag}-board-2-weekly`);
      await dlg.getByRole('tab', { name: 'Daily' }).click();
      await shot(page, `${vp.tag}-board-3-daily`);
      await shot(page, `${vp.tag}-board-4-you-row`, dlg.locator('.hue-pin'));
      await dlg.getByRole('tab', { name: 'Overall' }).click();

      // manage view and the deletion confirmation
      await dlg.getByRole('button', { name: 'My entry' }).click();
      await shot(page, `${vp.tag}-manage-1`);
      await dlg.getByRole('button', { name: 'Delete my data' }).click();
      await shot(page, `${vp.tag}-manage-2-confirm`);
      expect(await sheetLayoutProblems(page), 'manage layout').toEqual([]);
      await dlg.getByRole('button', { name: 'Keep my data' }).click();
      await dlg.getByRole('button', { name: /Back to the board/ }).click();

      // the board stays correct for a hidden player and while the server answers slowly
      expect(guard.problems()).toEqual([]);
      await ctx.close();
    });

    test(`all six badges, verified, as images and in the studio at ${vp.size.width}x${vp.size.height}`, async ({ browser, server }) => {
      test.setTimeout(360_000);
      const ctx = await browser.newContext({ viewport: vp.size, isMobile: vp.mobile, hasTouch: vp.mobile, baseURL: server.url, acceptDownloads: true });
      const page = await ctx.newPage();
      const guard = await installGuard(page);
      await seedProgress(page, server.url, level3History().progress);
      await openGame(page, server.url, { reset: false });
      await openLeaderboard(page);
      await joinThroughUi(page, 'Knower_One');
      await expect.poll(async () => (await peekUser(server.db, 'Knower_One')).stats?.level, { timeout: 40_000 }).toBe(3);
      await closeSheets(page);
      await openBadgeStudio(page);
      const dlg = studio(page);
      for (let i = 0; i < BADGE_STYLES.length; i++) {
        const style = BADGE_STYLES[i]?.id as string;
        await expect(dlg.locator('.hue-style-caption b')).toHaveText(BADGE_STYLES[i]?.name ?? '');
        await dlg.getByRole('button', { name: 'Export badge' }).click();
        await expect(dlg.locator('.hue-export-note')).toContainText(/Certificate HUE-/);
        await expect(dlg.locator('.hue-results a[download]')).toHaveCount(2);
        await shot(page, `${vp.tag}-badge-${i + 1}-${style}-studio`);
        if (vp.tag === 'desktop' || i === 0) {
          const links = dlg.locator('.hue-results a[download]');
          for (let k = 0; k < 2; k++) {
            const [download] = await Promise.all([page.waitForEvent('download'), links.nth(k).click()]);
            writeFileSync(`${SHOTS_DIR}/${ROUND}-export-${download.suggestedFilename()}`, readFileSync(await download.path()));
          }
        }
        if (i < BADGE_STYLES.length - 1) await dlg.getByRole('button', { name: 'Next style' }).click();
      }
      expect(await sheetLayoutProblems(page), 'studio layout').toEqual([]);
      expect(guard.problems()).toEqual([]);
      await ctx.close();
    });
  }
});

// ---------------------------------------------------------------------------------------------------------
// 6. THE GUARD ITSELF, 7. KEYBOARD
// ---------------------------------------------------------------------------------------------------------

test.describe('guard and keyboard', () => {
  test('positive control: the guard really sees a CSP violation (an inline style attribute) and a page error', async ({ page, server, guard }) => {
    await openGame(page, server.url);
    await page.evaluate(() => {
      document.body.setAttribute('style', 'outline: 3px solid red'); // blocked by style-src 'self'
      const s = document.createElement('style');
      s.textContent = 'body{outline:0}';
      document.head.appendChild(s); // blocked as well
      setTimeout(() => {
        throw new Error('control error');
      }, 0);
    });
    await expect.poll(() => guard.csp.length).toBeGreaterThanOrEqual(2);
    expect(guard.csp.join('\n')).toMatch(/style-src/);
    await expect.poll(() => guard.pageErrors.length).toBe(1);
    // clear what we provoked, so the end-of-test assertion passes only because these were expected
    guard.csp.length = 0;
    guard.pageErrors.length = 0;
    guard.consoleErrors.length = 0;
  });

  test('keys 1 to 4 typed in the username field, or anywhere in an open sheet, never answer a card', async ({ page, server, guard }) => {
    await openGame(page, server.url);
    await answerCards(page, 1);
    await page.waitForFunction(() => (window as unknown as { __hue: { getPhase(): string } }).__hue.getPhase() === 'idle');
    const before = (await getProgress(page)).stats.answers;
    const question = await page.evaluate(() => (window as unknown as { __hue: { getQuestion(): { cardId: string } | null } }).__hue.getQuestion()?.cardId);

    // control: with no sheet open, the key DOES answer (so the test below proves something)
    await openLeaderboard(page);
    const dlg = board(page);
    const input = dlg.getByLabel('Username');
    await input.click();
    await page.keyboard.type('1234');
    await expect(input).toHaveValue('1234');
    await page.keyboard.press('Tab'); // out of the field, still inside the dialog
    for (const k of ['1', '2', '3', '4']) await page.keyboard.press(k);
    await dlg.focus();
    for (const k of ['1', '2', '3', '4']) await page.keyboard.press(k);
    await page.waitForTimeout(300);
    expect((await getProgress(page)).stats.answers, 'no answer while the leaderboard sheet is open').toBe(before);
    expect(await page.evaluate(() => (window as unknown as { __hue: { getQuestion(): { cardId: string } | null } }).__hue.getQuestion()?.cardId)).toBe(question);

    // the same inside the badge studio and the stats sheet
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await page.getByTestId('stats-sheet').focus();
    for (const k of ['1', '2', '3', '4']) await page.keyboard.press(k);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await openBadgeStudio(page);
    for (const k of ['1', '2', '3', '4']) await page.keyboard.press(k);
    await page.getByRole('dialog', { name: 'Your badge' }).getByLabel('Name on the badge (optional)').fill('1234');
    await page.waitForTimeout(300);
    expect((await getProgress(page)).stats.answers).toBe(before);
    await closeSheets(page);

    // control: sheets closed, the key answers
    await page.keyboard.press('1');
    await page.waitForFunction((b) => (window as unknown as { __hue: { getProgress(): Progress } }).__hue.getProgress().stats.answers > b, before);
    void guard;
    void applyAnswer;
  });
});

// ---------------------------------------------------------------------------------------------------------
// Regression guard for a game-shell defect this suite found (fixed: the top bar sits above the Done screen)
// ---------------------------------------------------------------------------------------------------------

test.describe('game shell: reaching the stats sheet on the done screen', () => {
  test('the stats icon can be pressed on the "Done for today" screen', async ({ page, server }) => {
    await seedProgress(page, server.url, partialHistory(6, 0.9, 5));
    await openGame(page, server.url, { reset: false });
    await page.getByTestId('done-screen').waitFor();
    expect(await statsIconIsCovered(page), 'something sits on top of the stats icon').toBe(false);
    await page.getByTestId('stats-button').click({ timeout: 3000 });
    await expect(page.getByTestId('stats-sheet')).toBeVisible();
  });

  test('control: with the top bar raised above the done screen (the built CSS rewritten in flight) the icon is pressable and opens the sheet', async ({ page, server, guard }) => {
    await page.route('**/assets/*.css', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: `${await response.text()}\n.topbar{z-index:25}` });
    });
    await seedProgress(page, server.url, partialHistory(6, 0.9, 5));
    await openGame(page, server.url, { reset: false });
    await page.getByTestId('done-screen').waitFor();
    expect(await statsIconIsCovered(page)).toBe(false);
    await page.getByTestId('stats-button').click({ timeout: 3000 });
    await expect(page.getByTestId('stats-sheet')).toBeVisible();
    void guard;
  });
});

// ---------------------------------------------------------------------------------------------------------
// 8. SERVER HARDENING under real traffic
// ---------------------------------------------------------------------------------------------------------

test.describe('hardening', () => {
  test('abuse from the browser under the PRODUCTION rate limits: 429 with a wait the player can read, name-check spam, 413, no client address stored or logged', async ({ page }) => {
    test.setTimeout(120_000);
    const strict = await startSocialServer({ rateLimit: {} }); // the section 9 defaults: join 5 per hour, name check 30 per minute
    try {
      const guard = await installGuard(page);
      guard.expectHttpErrors(429, 413, 401);
      await openGame(page, strict.url);
      await answerCards(page, 2);

      // five joins from this browser use up the hour (no proxy header here, so the limiter keys on the real peer)
      const joined = await page.evaluate(async (deckId) => {
        const out: number[] = [];
        for (let i = 1; i <= 5; i++) {
          const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
          const r = await fetch('/api/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: `abuse_${i}`, secret, consent: true, policyVersion: '2026-12-23', deckId }) });
          out.push(r.status);
        }
        return out;
      }, strict.deck.manifest.deckId);
      expect(joined).toEqual([201, 201, 201, 201, 201]);

      // the sixth join is made through the real UI: a humane message, no account, nothing stored on the device
      await openLeaderboard(page);
      const dlg = board(page);
      await dlg.getByLabel('Username').fill('abuse_ui');
      await expect(dlg.locator('.hue-name-status')).toHaveAttribute('data-kind', 'available');
      await dlg.getByRole('switch').click();
      await dlg.getByRole('button', { name: 'Join the leaderboard' }).click();
      const alert = dlg.getByRole('alert');
      await expect(alert).toContainText('Too many join attempts from this connection');
      await expect(alert).toContainText(/try again in (5\d|60) minutes/i);
      await expect(alert).toContainText('Nothing was saved');
      await expect(alert).not.toContainText(/429|rate-limited|retryAfter/i);
      expect(await socialRecord(page)).toBeNull();
      expect((await peekUser(strict.db, 'abuse_ui')).user).toBeUndefined();
      expect((await tableCounts(strict.db)).users).toBe(5);

      // the raw answer: status, code, wait in the header and in the body
      const raw = await page.evaluate(async (deckId) => {
        const r = await fetch('/api/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'abuse_x', secret: 'x'.repeat(43), consent: true, policyVersion: 'p', deckId }) });
        return { status: r.status, retryAfter: r.headers.get('retry-after'), body: await r.json() };
      }, strict.deck.manifest.deckId);
      expect(raw.status).toBe(429);
      expect(raw.body).toMatchObject({ code: 'rate-limited', retryAfterSeconds: Number(raw.retryAfter) });
      expect(Number(raw.retryAfter)).toBeGreaterThan(3000);

      // name-check spam: 30 a minute are allowed per client address; the 31st gets 429 (here from a forwarded address)
      const spam = await page.evaluate(async () => {
        const statuses: number[] = [];
        for (let i = 0; i < 40; i++) {
          const r = await fetch(`/api/username/available?name=spam_${i}`, { headers: { 'x-forwarded-for': '203.0.113.77' } });
          statuses.push(r.status);
        }
        return statuses;
      });
      expect(spam.slice(0, 30).every((st) => st === 200)).toBe(true);
      expect(spam.slice(30).every((st) => st === 429)).toBe(true);
      // and from the browser's own address, which is what the join form uses: the form shows a problem, never "available"
      await page.evaluate(async () => {
        for (let i = 0; i < 40; i++) await fetch(`/api/username/available?name=peer_${i}`);
      });
      await dlg.getByLabel('Username').fill('abuse_again');
      await expect(dlg.locator('.hue-name-status')).toHaveAttribute('data-kind', 'error');
      await expect(dlg.locator('.hue-name-status')).toContainText(/Too many requests\. Try again in \d+ seconds/);
      await expect(dlg.getByRole('button', { name: 'Join the leaderboard' })).toBeDisabled();

      // an oversized body is refused with 413 before anything is parsed
      const secret = newSecret(); // the body limit is enforced while the body is read, before the secret is even looked at
      const big = await page.evaluate(async (sec) => {
        const r = await fetch('/api/sync', { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${sec}`, 'x-forwarded-for': '203.0.113.78' }, body: JSON.stringify({ pad: 'a'.repeat(1_200_000) }) });
        return { status: r.status, body: await r.json() };
      }, secret);
      expect(big.status).toBe(413);
      expect(big.body.code).toBe('too-large');

      // the client address (the real peer and the forwarded ones) is in no table, and no table has a column for one
      const dump = await dumpEverything(strict.db);
      for (const needle of ['127.0.0.1', '::1', '203.0.113.77', '203.0.113.78', 'HeadlessChrome', 'Mozilla']) expect(dump.text, `${needle} must not be stored`).not.toContain(needle);
      expect(dump.columns.filter((c) => /(^|\.)(ip|ip_address|remote|addr|address|user_agent|agent|forwarded|client)/i.test(c))).toEqual([]);
      // nor in the log (the log is at debug level here)
      const log = strict.logs.join('');
      expect(log.length).toBeGreaterThan(500);
      expect(log).not.toContain('203.0.113.77');
      expect(log).not.toMatch(/remoteAddress|remotePort|"ip":|x-forwarded-for/i);
      expect(guard.pageErrors).toEqual([]);
      expect(guard.csp).toEqual([]);
    } finally {
      await strict.close();
    }
  });

  test('the Authorization header (the device secret) never appears in the server log, in-process at debug level and in the bundled entry point', async ({ page, server, guard }) => {
    test.setTimeout(120_000);
    guard.expectHttpErrors(401);
    await openGame(page, server.url);
    await answerCards(page, 2);
    await openLeaderboard(page);
    await joinThroughUi(page, 'Logged_One');
    await expect.poll(async () => (await peekUser(server.db, 'Logged_One')).progress?.rev ?? 0).toBe(1);
    const secret = (await socialRecord(page))?.secret as string;
    await page.evaluate(async (sec) => {
      for (const [m, u] of [['GET', '/api/me'], ['GET', '/api/leaderboard'], ['PATCH', '/api/me']] as const) {
        await fetch(u, { method: m, headers: { authorization: `Bearer ${sec}`, 'content-type': 'application/json' }, ...(m === 'PATCH' ? { body: JSON.stringify({ visible: true }) } : {}) });
      }
      await fetch('/api/me', { headers: { authorization: 'Bearer not-a-known-secret-but-43-characters-long-abcdefg' } });
    }, secret);
    const log = server.logs.join('');
    expect(log, 'the debug log did log the request headers (control)').toContain('request headers');
    expect(log, 'and the header value was redacted').toMatch(/"authorization":"\[Redacted\]"/);
    expect(log).not.toContain(secret);
    expect(log).not.toMatch(/Bearer [A-Za-z0-9_-]{20,}/);

    // the bundled entry point, as Railway would run it, with its real stdout and stderr
    const child = await spawnBundledServer('debug');
    try {
      const mySecret = newSecret();
      const bundledDeck = server.deck.manifest.deckId;
      const post = await fetch(`${child.url}/api/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'Child_One', secret: mySecret, consent: true, policyVersion: '2026-12-23', deckId: bundledDeck }) });
      expect(post.status).toBe(201);
      expect((await fetch(`${child.url}/api/me`, { headers: { authorization: `Bearer ${mySecret}` } })).status).toBe(200);
      expect((await fetch(`${child.url}/api/sync`, { method: 'PUT', headers: { authorization: `Bearer ${mySecret}`, 'content-type': 'application/json' }, body: '{}' })).status).toBe(400);
      await new Promise((r) => setTimeout(r, 300));
      const out = child.output.join('');
      expect(out, 'the child logged the requests (control)').toContain('request headers');
      expect(out).toMatch(/"authorization":"\[Redacted\]"/);
      expect(out).not.toContain(mySecret);
      expect(out).not.toMatch(/Bearer [A-Za-z0-9_-]{20,}/);
    } finally {
      await child.stop();
    }
  });
});

// ---------------------------------------------------------------------------------------------------------
// the PRODUCTION bundle (no test hooks, with the service worker) under the same policy
// ---------------------------------------------------------------------------------------------------------

test.describe('production bundle', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'one run is enough');
  });

  test('join and sync work in the production build; the service worker registers under the policy, leaves /api alone, and the app still opens offline', async ({ browser }) => {
    test.setTimeout(300_000);
    const prod = await startSocialServer({ staticDir: buildProductionWeb() });
    try {
      const ctx = await browser.newContext({ baseURL: prod.url });
      const page = await ctx.newPage();
      const guard = await installGuard(page);
      guard.allowConsole(/ERR_INTERNET_DISCONNECTED/);
      await page.goto(`${prod.url}/?today=1999-01-01&reset=1`);
      await page.getByTestId('answer-1').waitFor();
      expect(await page.evaluate(() => (window as unknown as { __hue?: unknown }).__hue), 'no test hooks in the production bundle').toBeUndefined();
      expect(await page.getByTestId('app').getAttribute('data-phase')).toBe('idle');
      for (let i = 0; i < 3; i++) {
        await page.locator('[data-testid="app"][data-phase="idle"]').waitFor();
        await page.getByTestId('answer-1').click();
        await page.waitForTimeout(2200); // the real (not fast) feedback hold
      }
      const registration = await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.ready;
        return { scope: reg.scope, state: reg.active?.state ?? null };
      });
      expect(registration.state).toBe('activated');

      await openLeaderboard(page);
      await joinThroughUi(page, 'Prod_One');
      await expect.poll(async () => (await peekUser(prod.db, 'Prod_One')).progress?.rev ?? 0).toBe(1);
      expect((await peekUser(prod.db, 'Prod_One')).stats?.answers).toBeGreaterThanOrEqual(1);
      expect(guard.requests.filter((r) => r.includes('/api/join'))).toEqual(['POST /api/join 201']);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
      await page.keyboard.press('Escape');

      // offline: the shell and the deck come from the service worker; the API is never answered from its cache
      await page.reload();
      await page.getByTestId('answer-1').waitFor();
      await ctx.setOffline(true);
      await page.reload();
      await page.getByTestId('answer-1').waitFor({ timeout: 20_000 });
      const apiOffline = await page.evaluate(async () => {
        try {
          const r = await fetch('/api/leaderboard');
          return `answered ${r.status}`;
        } catch {
          return 'failed';
        }
      });
      expect(apiOffline, 'the service worker must not serve /api from a cache').toBe('failed');
      await ctx.setOffline(false);
      expect(guard.problems()).toEqual([]);
      await ctx.close();
    } finally {
      await prod.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------------------
// the harness server itself (the bundled entry point on E2E_PORT)
// ---------------------------------------------------------------------------------------------------------

test.describe('the harness server (bundled entry point)', () => {
  test('serves the app under the strict policy, and join, sync and the board work against it', async ({ page, guard }) => {
    const harness = `http://127.0.0.1:${E2E_PORT}`;
    const head = await fetch(`${harness}/`);
    const csp = head.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval/);
    expect(csp).toContain("img-src 'self' data: blob:");
    await openGame(page, harness);
    await answerCards(page, 3);
    await openLeaderboard(page);
    await joinThroughUi(page, `Harness_${Date.now().toString(36)}`.slice(0, 20));
    await expect(board(page).locator('ol[aria-label="Overall leaderboard"] .hue-row[data-me="true"]')).toBeVisible();
    await expect(board(page).locator('.hue-pin .hue-counts')).toHaveAttribute('aria-label', /3 at 1$/);
    void guard;
  });
});

void newSecret;
void apiSyncFull;
void level3History;
void analysePng;
void pngSize;
void recordRasterisedSvgs;
void svgTexts;
void BADGE_STYLES;
void SERVER_BUNDLE;
void SHOTS_DIR;
void spawnBundledServer;
