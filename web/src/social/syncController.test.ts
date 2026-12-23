// @vitest-environment jsdom
// Sync scheduling with fake timers: never when not joined, debounce, one request in flight, backoff, 401/409/422.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyAnswer, type Deck, type Progress } from '@shared/index';
import { createSocialApiForTest } from './apiTestHelper';
import { createCredentialStore, newPendingRecord, type CredentialStore } from './credentials';
import { BACKOFF_BASE_MS, createSyncController, DEBOUNCE_MS, KEEPALIVE_LIMIT_BYTES, MAX_WAIT_MS, REJECTED_COOLDOWN_MS, type SyncController } from './syncController';
import { cardState, jsonResponse, memoryStorage, progressWith, tinyDeck, TODAY } from './testkit';
import type { SyncBody } from './types';

interface Rig {
  deck: Deck;
  store: CredentialStore;
  controller: SyncController;
  fetch: ReturnType<typeof vi.fn>;
  bodies: () => SyncBody[];
  queue: (...responses: Array<Response | Error | (() => Promise<Response>)>) => void;
}

function rig(opts: { joined?: boolean; ackedOn?: string | null; rev?: number } = {}): Rig {
  const deck = tinyDeck(6);
  const store = createCredentialStore(memoryStorage());
  if (opts.joined !== false) {
    store.save({ ...newPendingRecord({ username: 'hue_hunter', deckId: deck.manifest.deckId }), pending: false, ackedOn: opts.ackedOn ?? null, rev: opts.rev ?? 0 });
  }
  const queued: Array<Response | Error | (() => Promise<Response>)> = [];
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    const next = queued.shift();
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next();
    if (next) return next;
    const body = JSON.parse(String(init?.body)) as SyncBody;
    return jsonResponse(200, { rev: body.rev, counts: {}, levels: {}, issues: [], rank: 1 });
  });
  const controller = createSyncController({ api: createSocialApiForTest(fetch), store, random: () => 0.5 });
  return {
    deck,
    store,
    controller,
    fetch,
    bodies: () => fetch.mock.calls.map((c) => JSON.parse(String(c[1]?.body)) as SyncBody),
    queue: (...r) => queued.push(...r),
  };
}

const answerCard = (p: Progress, deck: Deck, i: number): Progress => applyAnswer(p, deck.cards[i]!.id, true, TODAY, deck);

describe('sync controller', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('NEVER sends anything unless joined, however long it waits and whatever is flushed', async () => {
    const r = rig({ joined: false });
    r.controller.attach();
    let p = progressWith(r.deck, { 0: {} });
    r.controller.update(p, r.deck, TODAY);
    p = answerCard(p, r.deck, 1);
    r.controller.update(p, r.deck, TODAY);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pagehide'));
    await r.controller.syncNow({ full: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.fetch).not.toHaveBeenCalled();
    expect(r.controller.getStatus().joined).toBe(false);
    r.controller.dispose();
  });

  it('the first sync after joining is a FULL snapshot, sent about 20 s after the first look', async () => {
    const r = rig({ ackedOn: null });
    r.controller.update(progressWith(r.deck, { 0: {}, 1: {}, 2: {} }), r.deck, TODAY);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 1);
    expect(r.fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(r.fetch).toHaveBeenCalledTimes(1);
    const [body] = r.bodies();
    expect(body).toMatchObject({ full: true, rev: 1, deckId: r.deck.manifest.deckId });
    expect(Object.keys(body!.cards)).toHaveLength(3);
    expect(r.store.joined()).toMatchObject({ rev: 1, ackedOn: TODAY });
    r.controller.dispose();
  });

  it('later syncs are DELTAS carrying only the changed card, with the revision counting up', async () => {
    const r = rig({ ackedOn: null });
    let p = progressWith(r.deck, { 0: {}, 1: {}, 2: {} });
    r.controller.update(p, r.deck, TODAY);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    p = answerCard(p, r.deck, 4);
    r.controller.update(p, r.deck, TODAY);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(r.fetch).toHaveBeenCalledTimes(2);
    const [first, second] = r.bodies();
    expect(first?.full).toBe(true);
    expect(second).toMatchObject({ full: false, rev: 2 });
    expect(Object.keys(second!.cards)).toEqual([r.deck.cards[4]!.id]);
    r.controller.dispose();
  });

  it('debounces: answers keep pushing the send back, but never later than the maximum wait', async () => {
    const r = rig({ ackedOn: '2026-12-22', rev: 5 });
    let p = progressWith(r.deck, { 0: { last: '2026-12-01' } });
    r.controller.update(p, r.deck, TODAY); // first look: nothing unsent (last < ackedOn)
    expect(r.fetch).not.toHaveBeenCalled();
    // One answer every 10 s for a while: the 20 s debounce never expires...
    let sentAt = -1;
    for (let t = 0; t < MAX_WAIT_MS + 30_000; t += 10_000) {
      p = answerCard(p, r.deck, 1 + ((t / 10_000) % 5));
      r.controller.update(p, r.deck, TODAY);
      await vi.advanceTimersByTimeAsync(10_000);
      if (sentAt < 0 && r.fetch.mock.calls.length > 0) sentAt = t + 10_000;
    }
    // ...so it is the max wait (90 s after the first unsent answer) that forces the send.
    expect(sentAt).toBeGreaterThan(DEBOUNCE_MS);
    expect(sentAt).toBeLessThanOrEqual(MAX_WAIT_MS + 10_000);
    r.controller.dispose();
  });

  it('keeps ONE request in flight: a flush during a flight waits and runs afterwards', async () => {
    const r = rig({ ackedOn: '2026-12-22', rev: 1 });
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    r.queue(async () => {
      await gate;
      return jsonResponse(200, { rev: 2, issues: [] });
    });
    let p = progressWith(r.deck, { 0: {} });
    r.controller.update(p, r.deck, TODAY);
    p = answerCard(p, r.deck, 1);
    r.controller.update(p, r.deck, TODAY);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS); // request 1 starts and hangs
    expect(r.fetch).toHaveBeenCalledTimes(1);
    expect(r.controller.getStatus().syncing).toBe(true);
    // More answers and a page-hide flush while it is in flight: still only one request.
    p = answerCard(p, r.deck, 2);
    r.controller.update(p, r.deck, TODAY);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    r.controller.attach();
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 2);
    expect(r.fetch).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(r.fetch).toHaveBeenCalledTimes(2); // the card answered during the flight goes in a second request
    expect(Object.keys(r.bodies()[1]!.cards)).toContain(r.deck.cards[2]!.id);
    r.controller.dispose();
  });

  it('flushes at once with fetch keepalive when the page is hidden', async () => {
    const r = rig({ ackedOn: '2026-12-22', rev: 1 });
    r.controller.attach();
    let p = progressWith(r.deck, { 0: {} });
    r.controller.update(p, r.deck, TODAY);
    p = answerCard(p, r.deck, 3);
    r.controller.update(p, r.deck, TODAY);
    expect(r.fetch).not.toHaveBeenCalled();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(r.fetch).toHaveBeenCalledTimes(1);
    expect(r.fetch.mock.calls[0]?.[1]?.keepalive).toBe(true);
    r.controller.dispose();
  });

  it('flushes on pagehide too, and skips keepalive when the body is too big for it', async () => {
    const r = rig({ ackedOn: null });
    // A body above the keepalive limit: many cards in a full snapshot.
    const big = tinyDeck(1500);
    const byIndex: Record<number, object> = {};
    big.cards.forEach((_, i) => (byIndex[i] = {}));
    const store = createCredentialStore(memoryStorage());
    store.save({ ...newPendingRecord({ username: 'hue_hunter', deckId: big.manifest.deckId }), pending: false });
    const fetchBig = vi.fn(async (_u: string, init?: RequestInit) => jsonResponse(200, { rev: (JSON.parse(String(init?.body)) as SyncBody).rev }));
    const c = createSyncController({ api: createSocialApiForTest(fetchBig), store });
    c.attach();
    c.update(progressWith(big, byIndex), big, TODAY);
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchBig).toHaveBeenCalledTimes(1);
    expect(String(fetchBig.mock.calls[0]?.[1]?.body).length).toBeGreaterThan(KEEPALIVE_LIMIT_BYTES);
    expect(fetchBig.mock.calls[0]?.[1]?.keepalive).toBeUndefined();
    c.dispose();
    r.controller.dispose();
  });

  it('backs off after a network error (15 s, then 30 s, ...) and does not hammer the server', async () => {
    const r = rig({ ackedOn: null });
    r.queue(new TypeError('Failed to fetch'), new TypeError('Failed to fetch'));
    r.controller.update(progressWith(r.deck, { 0: {} }), r.deck, TODAY);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(r.fetch).toHaveBeenCalledTimes(1);
    expect(r.controller.getStatus().lastError).toMatch(/reach the leaderboard/i);
    await vi.advanceTimersByTimeAsync(BACKOFF_BASE_MS - 1_000); // still inside the first backoff
    expect(r.fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(r.fetch).toHaveBeenCalledTimes(2); // second try after ~15 s, fails again
    await vi.advanceTimersByTimeAsync(BACKOFF_BASE_MS * 2 - 2_000); // second backoff is ~30 s, so not yet
    expect(r.fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(r.fetch).toHaveBeenCalledTimes(3); // succeeds
    expect(r.controller.getStatus().lastError).toBeNull();
    expect(r.controller.getStatus().lastSyncAt).not.toBeNull();
    r.controller.dispose();
  });

  it('honours Retry-After on a 429', async () => {
    const r = rig({ ackedOn: null });
    r.queue(jsonResponse(429, { error: 'rate' }, { 'retry-after': '120' }));
    r.controller.update(progressWith(r.deck, { 0: {} }), r.deck, TODAY);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(r.fetch).toHaveBeenCalledTimes(1); // 100 s < 120 s
    await vi.advanceTimersByTimeAsync(25_000);
    expect(r.fetch).toHaveBeenCalledTimes(2);
    r.controller.dispose();
  });

  it('401: the secret was rejected, so the player is forgotten (not joined) with a clear message, and nothing is retried', async () => {
    const r = rig({ ackedOn: null });
    r.queue(jsonResponse(401, { error: 'unauthorized' }));
    r.controller.update(progressWith(r.deck, { 0: {} }), r.deck, TODAY);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(r.store.joined()).toBeNull();
    const st = r.controller.getStatus();
    expect(st.joined).toBe(false);
    expect(st.lastError).toMatch(/no longer recognises this device/i);
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(r.fetch).toHaveBeenCalledTimes(1);
    r.controller.dispose();
  });

  it("409 'full-required' (the real server's answer to a delta onto an older deck): resends EVERYTHING once, immediately, then carries on with deltas", async () => {
    const r = rig({ ackedOn: '2026-12-22', rev: 7 });
    r.queue(jsonResponse(409, { code: 'full-required', message: 'The stored progress is for an older deck.', rev: 9 }));
    let p = progressWith(r.deck, { 0: {}, 1: {}, 2: {} });
    r.controller.update(p, r.deck, TODAY);
    p = answerCard(p, r.deck, 3);
    r.controller.update(p, r.deck, TODAY);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(r.fetch).toHaveBeenCalledTimes(2);
    const [delta, full] = r.bodies();
    expect(delta?.full).toBe(false);
    expect(full?.full).toBe(true);
    expect(Object.keys(full!.cards)).toHaveLength(4);
    expect(full?.rev).toBe(10); // server said 9, so the full resend is revision 10
    expect(r.store.joined()?.rev).toBe(10);
    expect(r.controller.getStatus().lastError).toBeNull();
    r.controller.dispose();
  });

  it("409 'deck-mismatch': asks the player to reload, does NOT resend, and tries again only after more play and the cooldown", async () => {
    const r = rig({ ackedOn: '2026-12-22', rev: 7 });
    r.queue(jsonResponse(409, { code: 'deck-mismatch', message: 'different deck', activeDeckId: 'other' }));
    let p = progressWith(r.deck, { 0: {}, 1: {} });
    r.controller.update(p, r.deck, TODAY);
    p = answerCard(p, r.deck, 2);
    r.controller.update(p, r.deck, TODAY);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(r.fetch).toHaveBeenCalledTimes(1);
    expect(r.controller.getStatus().lastError).toMatch(/Reload the page/);
    expect(r.store.joined()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(r.fetch).toHaveBeenCalledTimes(1);
    r.controller.dispose();
  });

  it('409 on the full resend too: backs off instead of looping', async () => {
    const r = rig({ ackedOn: '2026-12-22', rev: 7 });
    r.queue(jsonResponse(409, {}), jsonResponse(409, {}));
    r.controller.update(progressWith(r.deck, { 0: {} }), r.deck, TODAY);
    r.controller.update(answerCard(progressWith(r.deck, { 0: {} }), r.deck, 1), r.deck, TODAY);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(r.fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(BACKOFF_BASE_MS - 3_000);
    expect(r.fetch).toHaveBeenCalledTimes(2);
    r.controller.dispose();
  });

  it('422: shows the server issue codes in lastError and NEVER loops', async () => {
    const r = rig({ ackedOn: null });
    r.queue(jsonResponse(422, { issues: [{ code: 'too-fast', message: 'x', cardId: 'a' }, { code: 'due-mismatch', message: 'y' }, { code: 'too-fast', message: 'z' }] }));
    const p = progressWith(r.deck, { 0: {} });
    r.controller.update(p, r.deck, TODAY);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(r.controller.getStatus().lastError).toMatch(/did not accept your progress: a color is marked as learned faster than the schedule allows, and a color is due on a day/);
    expect(r.controller.getStatus().lastError).not.toContain('too-fast'); // never a bare machine code
    expect(r.store.joined()).not.toBeNull(); // still joined: a rejected snapshot is not a sign-out
    await vi.advanceTimersByTimeAsync(60 * 60_000); // an hour of nothing
    expect(r.fetch).toHaveBeenCalledTimes(1);
    // Only new play after the cool-down triggers exactly one more attempt.
    await vi.advanceTimersByTimeAsync(REJECTED_COOLDOWN_MS);
    r.controller.update(answerCard(p, r.deck, 1), r.deck, TODAY);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(r.fetch).toHaveBeenCalledTimes(2);
    r.controller.dispose();
  });

  it('syncNow({full:true}) right after joining sends a full snapshot at once and reports the outcome', async () => {
    const r = rig({ ackedOn: null });
    r.controller.update(progressWith(r.deck, { 0: {}, 1: {} }), r.deck, TODAY);
    const outcome = await r.controller.syncNow({ full: true });
    expect(outcome).toEqual({ ok: true, sent: true });
    expect(r.bodies()[0]?.full).toBe(true);
    r.controller.dispose();
  });

  it('does not send when nothing changed since the last acknowledgement (page reload with a clean state)', async () => {
    const r = rig({ ackedOn: TODAY, rev: 4 });
    r.controller.update(progressWith(r.deck, { 0: { last: '2026-12-01' }, 1: { last: '2026-12-02' } }), r.deck, TODAY);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(r.fetch).not.toHaveBeenCalled();
    r.controller.dispose();
  });

  it('a deck mismatch is reported, not sent', async () => {
    const r = rig({ ackedOn: null });
    const other = { ...r.deck, manifest: { ...r.deck.manifest, deckId: 'otherdeck000' } };
    r.controller.update(progressWith(r.deck, { 0: {} }), other, TODAY);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(r.fetch).not.toHaveBeenCalled();
    expect(r.controller.getStatus().lastError).toMatch(/different color deck/i);
    r.controller.dispose();
  });

  it('forgetting the credentials (deletion) cancels pending work', async () => {
    const r = rig({ ackedOn: null });
    r.controller.update(progressWith(r.deck, { 0: {} }), r.deck, TODAY);
    r.store.clear();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(r.fetch).not.toHaveBeenCalled();
    expect(r.controller.getStatus().joined).toBe(false);
    r.controller.dispose();
  });

  it('carries the sent cards in the right wire shape', async () => {
    const r = rig({ ackedOn: null });
    const p = progressWith(r.deck, { 2: { streak: 3, best: 3, first: '2026-11-01', last: '2026-12-20', due: '2026-12-28', longestGap: 6, wrong: 2 } });
    r.controller.update(p, r.deck, TODAY);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(r.bodies()[0]?.cards[r.deck.cards[2]!.id]).toEqual([3, 3, '2026-11-01', '2026-12-20', '2026-12-28', 6, 2]);
    expect(cardState().streak).toBe(1); // helper sanity
    r.controller.dispose();
  });
});
