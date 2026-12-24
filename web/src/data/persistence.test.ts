import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProgress, applyAnswer } from '@shared/index';
import { GameSession } from '../game/session';
import { PROGRESS_KEY, ProgressStore, SAVE_DEBOUNCE_MS, resetStorageProblemForTests, storageProblem } from './persistence';
import { FakeKv, realDeck } from '../test-support';

const TODAY = '2026-03-10';

describe('ProgressStore', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('round trip: what is saved is what loads (key hue.progress.v1)', async () => {
    const { deck } = realDeck();
    const kv = new FakeKv();
    const store = new ProgressStore(kv);
    let p = createProgress(deck, TODAY);
    p = applyAnswer(p, deck.cards[0]!.id, true, TODAY, deck);
    await store.saveNow(p);
    expect(kv.data.has('hue.progress.v1')).toBe(true);
    expect(PROGRESS_KEY).toBe('hue.progress.v1');
    const loaded = await new ProgressStore(kv).load();
    expect(loaded).toEqual(p);
    expect(loaded?.cards[deck.cards[0]!.id]?.streak).toBe(1);
  });

  it('load returns null for an empty store and for invalid data', async () => {
    const kv = new FakeKv();
    expect(await new ProgressStore(kv).load()).toBeNull();
    kv.data.set(PROGRESS_KEY, { schema: 2, nonsense: true });
    expect(await new ProgressStore(kv).load()).toBeNull();
  });

  it('debounces: many answers, one write after the quiet period', async () => {
    const { deck } = realDeck();
    const kv = new FakeKv();
    const store = new ProgressStore(kv);
    let p = createProgress(deck, TODAY);
    for (let i = 0; i < 5; i++) {
      p = applyAnswer(p, deck.cards[i]!.id, true, TODAY, deck);
      store.scheduleSave(p);
      await vi.advanceTimersByTimeAsync(Math.floor(SAVE_DEBOUNCE_MS / 3)); // a burst: each step is shorter than the quiet period
    }
    expect(kv.sets).toBe(0);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(kv.sets).toBe(1);
    expect((kv.data.get(PROGRESS_KEY) as typeof p).introduced).toBe(5);
  });

  it('flush() writes the pending value at once (pagehide / visibilitychange)', async () => {
    const { deck } = realDeck();
    const kv = new FakeKv();
    const store = new ProgressStore(kv);
    const p = applyAnswer(createProgress(deck, TODAY), deck.cards[0]!.id, false, TODAY, deck);
    store.scheduleSave(p);
    expect(kv.sets).toBe(0);
    await store.flush();
    expect(kv.sets).toBe(1);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS * 2);
    expect(kv.sets).toBe(1); // the debounce timer was cancelled
  });

  it('private mode: failing writes are swallowed and play continues from memory', async () => {
    const { deck } = realDeck();
    const kv = new FakeKv();
    kv.failSet = true;
    const store = new ProgressStore(kv);
    await expect(store.saveNow(createProgress(deck, TODAY))).resolves.toBeUndefined();
    expect(store.degraded).toBe(true);
  });

  it('a failed LOAD switches saving off, so a transient read error cannot overwrite real progress', async () => {
    const { deck } = realDeck();
    const kv = new FakeKv();
    kv.failGet = true;
    const store = new ProgressStore(kv);
    expect(await store.load()).toBeNull();
    kv.failGet = false;
    await store.saveNow(createProgress(deck, TODAY));
    expect(kv.sets).toBe(0);
    expect(store.degraded).toBe(true);
  });

  it('clear() removes the saved progress and re-enables saving', async () => {
    const { deck } = realDeck();
    const kv = new FakeKv();
    const store = new ProgressStore(kv);
    await store.saveNow(createProgress(deck, TODAY));
    await store.clear();
    expect(kv.data.has(PROGRESS_KEY)).toBe(false);
  });

  it('end to end with a real session: answer, flush on page hide, reopen, and the same card and options come back', async () => {
    const { deck, quiz } = realDeck();
    const kv = new FakeKv();
    const store = new ProgressStore(kv);
    const first = new GameSession({ deck, quiz, saved: await store.load(), store, getToday: () => TODAY, fast: true });
    for (let i = 0; i < 4; i++) {
      first.answer(first.getActiveQuestion()!.correctIndex);
      await vi.advanceTimersByTimeAsync(40 + 40);
    }
    await first.flush(); // what the pagehide handler does
    expect((kv.data.get(PROGRESS_KEY) as { stats: { answers: number } }).stats.answers).toBe(4);

    const loaded = await new ProgressStore(kv).load();
    expect(loaded?.newToday.date).toBe(TODAY); // the day's quota survived (beginDay was saved)
    const second = new GameSession({ deck, quiz, saved: loaded, store: new ProgressStore(kv), getToday: () => TODAY });
    expect(second.getActiveQuestion()?.cardId).toBe(first.getActiveQuestion()?.cardId);
    expect(second.getActiveQuestion()?.options.map((o) => o.id)).toEqual(first.getActiveQuestion()?.options.map((o) => o.id));
    expect(second.getProgress().stats.answers).toBe(4);
  });
});


describe('a storage failure is visible to the player (one quiet line), not silent', () => {
  beforeEach(() => resetStorageProblemForTests());

  it('flags a failed read and notifies subscribers once', async () => {
    const kv = new FakeKv();
    kv.get = () => Promise.reject(new Error('blocked'));
    const seen = vi.fn();
    const off = storageProblem.subscribe(seen);
    expect(storageProblem.get()).toBe(false);
    await new ProgressStore(kv).load();
    expect(storageProblem.get()).toBe(true);
    expect(seen).toHaveBeenCalledTimes(1);
    await new ProgressStore(kv).load(); // a second failure does not notify again
    expect(seen).toHaveBeenCalledTimes(1);
    off();
  });

  it('flags a failed write', async () => {
    const kv = new FakeKv();
    kv.set = () => Promise.reject(new Error('quota'));
    const store = new ProgressStore(kv);
    await store.saveNow(createProgress(realDeck().deck, '2026-12-23'));
    expect(storageProblem.get()).toBe(true);
    expect(store.degraded).toBe(true);
  });
});
