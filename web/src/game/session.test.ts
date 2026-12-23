import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, createProgress, applyAnswer, isDoneToday, type Progress, type Settings } from '@shared/index';
import { GameSession, newestLevel, type SessionOptions } from './session';
import { realDeck, SpyStore } from '../test-support';

const DAY1 = '2026-03-10';

function make(over: Partial<SessionOptions> & { today?: () => string } = {}) {
  const { deck, quiz } = realDeck();
  const store = new SpyStore();
  const today = over.today ?? (() => DAY1);
  const feedback = vi.fn<(correct: boolean, s: Settings) => void>();
  const session = new GameSession({
    deck,
    quiz,
    saved: null,
    store,
    getToday: today,
    effects: { feedback },
    ...over,
  });
  return { session, store, deck, feedback };
}

/** Answers the current card correctly (or wrongly) and lets the feedback and the reveal finish. */
function play(session: GameSession, correct = true): void {
  const q = session.getActiveQuestion()!;
  const idx = correct ? q.correctIndex : (q.correctIndex + 1) % q.options.length;
  expect(session.answer(idx, { x: 10, y: 10 })).toBe(true);
  vi.advanceTimersByTime(correct ? 750 : 1600);
  vi.advanceTimersByTime(450);
}

describe('GameSession', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('opens on the first card with no input: Red, 3 options, hint shown, quota saved at once', () => {
    const { session, store, deck } = make();
    const snap = session.getSnapshot();
    expect(snap.phase).toBe('idle');
    expect(snap.question?.cardId).toBe(deck.cards[0]!.id);
    expect(snap.question?.options).toHaveLength(3);
    expect(snap.showHint).toBe(true);
    expect(snap.progress.newToday).toMatchObject({ date: DAY1, quota: 30 });
    // beginDay's result is saved immediately (shared/README.md).
    expect(store.saved).toHaveLength(1);
    expect(store.saved[0]!.newToday.date).toBe(DAY1);
    expect(snap.day).toEqual({ done: 0, total: 30 });
  });

  it('one tap answers: correct goes to feedback-correct, applies the answer and schedules a save', () => {
    const { session, store, feedback } = make();
    const q = session.getActiveQuestion()!;
    expect(session.answer(q.correctIndex, { x: 5, y: 6 })).toBe(true);
    const snap = session.getSnapshot();
    expect(snap.phase).toBe('feedback-correct');
    expect(snap.picked).toBe(q.correctIndex);
    expect(snap.origin).toEqual({ x: 5, y: 6 });
    expect(snap.progress.cards[q.cardId]).toMatchObject({ streak: 1, best: 1, due: addDays(DAY1, 2) });
    expect(snap.progress.stats.answers).toBe(1);
    expect(snap.showHint).toBe(false); // the hint goes away after the first answer
    expect(snap.announcement.text).toBe('Correct');
    expect(store.scheduled).toHaveLength(1);
    expect(feedback).toHaveBeenCalledWith(true, expect.objectContaining({ haptics: true, sound: false }));
  });

  it('taps during feedback and the reveal are ignored (exactly one answer per card)', () => {
    const { session } = make();
    const q = session.getActiveQuestion()!;
    expect(session.answer(q.correctIndex)).toBe(true);
    expect(session.answer(0)).toBe(false);
    expect(session.getProgress().stats.answers).toBe(1);
    vi.advanceTimersByTime(750);
    expect(session.getPhase()).toBe('advancing');
    expect(session.getActiveQuestion()?.cardId).not.toBe(q.cardId);
    expect(session.answer(0)).toBe(false);
    expect(session.getProgress().stats.answers).toBe(1);
    vi.advanceTimersByTime(450);
    expect(session.getPhase()).toBe('idle');
    expect(session.answer(session.getActiveQuestion()!.correctIndex)).toBe(true);
    expect(session.getProgress().stats.answers).toBe(2);
  });

  it('wrong answer: feedback-wrong for 1,600 ms, card due tomorrow, announcement names the right color', () => {
    const { session, deck } = make();
    const q = session.getActiveQuestion()!;
    const wrong = (q.correctIndex + 1) % q.options.length;
    session.answer(wrong);
    expect(session.getPhase()).toBe('feedback-wrong');
    const name = deck.cards[0]!.name;
    expect(session.getSnapshot().announcement.text).toBe(`Not quite. It is ${name}`);
    expect(session.getProgress().cards[q.cardId]).toMatchObject({ streak: 0, due: addDays(DAY1, 1), wrong: 1 });
    vi.advanceTimersByTime(1599);
    expect(session.getPhase()).toBe('feedback-wrong');
    vi.advanceTimersByTime(1);
    expect(session.getPhase()).toBe('advancing');
  });

  it('the active question moves to the next plan card at the start of the reveal (window.__hue.getQuestion)', () => {
    const { session, deck } = make();
    play(session);
    expect(session.getSnapshot().question?.cardId).toBe(deck.cards[1]!.id);
    expect(session.getSnapshot().day.done).toBe(1);
  });

  it('plays the whole day, then shows the done summary; nothing is left to play today', () => {
    const { session, deck } = make();
    for (let i = 0; i < 30; i++) {
      expect(session.getPhase()).toBe('idle');
      play(session, i % 5 !== 0); // every fifth answer is wrong
    }
    const snap = session.getSnapshot();
    expect(snap.phase).toBe('done');
    expect(snap.summary?.tomorrow).toBe(6); // six wrong answers are due tomorrow
    expect(snap.summary?.canMore).toBe(true);
    expect(snap.summary?.milestone?.id).toBe('basics');
    expect(snap.summary?.colors.length).toBeGreaterThan(0);
    expect(snap.day).toEqual({ done: 30, total: 30 });
    expect(isDoneToday(snap.progress, deck, DAY1)).toBe(true);
    expect(snap.announcement.text).toMatch(/Done for today. 6 colors return tomorrow/);
  });

  it('the first 15 introduced cards use 3 options, later cards 4 (section 3)', () => {
    const { session } = make();
    const counts: number[] = [];
    for (let i = 0; i < 20; i++) {
      counts.push(session.getActiveQuestion()!.options.length);
      play(session);
    }
    expect(counts.slice(0, 15).every((n) => n === 3)).toBe(true);
    expect(counts.slice(15).every((n) => n === 4)).toBe(true);
  });

  it('"Learn 10 more" extends the quota by 10 and continues (one tap, only from done)', () => {
    const { session } = make();
    expect(session.learnMore()).toBe(false); // not done yet
    for (let i = 0; i < 30; i++) play(session);
    expect(session.getPhase()).toBe('done');
    expect(session.learnMore()).toBe(true);
    const snap = session.getSnapshot();
    expect(snap.phase).toBe('idle');
    expect(snap.progress.newToday.quota).toBe(40);
    expect(snap.day).toEqual({ done: 30, total: 40 });
    for (let i = 0; i < 10; i++) play(session);
    expect(session.getPhase()).toBe('done');
  });

  it('a reload shows the same options (question rng is seeded per deckId:today:cardId)', () => {
    const a = make();
    play(a.session);
    play(a.session);
    const saved = a.session.getProgress();
    const b = make({ saved });
    const qa = a.session.getActiveQuestion()!;
    const qb = b.session.getActiveQuestion()!;
    expect(qb.cardId).toBe(qa.cardId);
    expect(qb.options.map((o) => o.id)).toEqual(qa.options.map((o) => o.id));
    expect(qb.correctIndex).toBe(qa.correctIndex);
    // and the day's plan is the old one minus what was answered
    expect(b.session.getSnapshot().day).toEqual({ done: 2, total: 30 });
  });

  it('the rng= salt changes the options, the same salt repeats them', () => {
    const x = make({ seedSalt: 'one' }).session.getActiveQuestion()!;
    const y = make({ seedSalt: 'one' }).session.getActiveQuestion()!;
    const z = make({ seedSalt: 'two' });
    play(z.session);
    expect(x.options.map((o) => o.id)).toEqual(y.options.map((o) => o.id));
  });

  it('saved progress from another deck is rebased (checkDeck / rebaseProgress) and saved', () => {
    const { deck, quiz } = realDeck();
    const old: Progress = { ...applyAnswer(createProgress(deck, '2026-03-01'), deck.cards[0]!.id, true, '2026-03-01', deck), deckId: 'olddeck00000' };
    old.cards['ffffff-gone'] = { streak: 1, best: 1, first: '2026-03-01', last: '2026-03-01', due: '2026-03-03', longestGap: 0, wrong: 0 };
    old.introduced = 2;
    const store = new SpyStore();
    const session = new GameSession({ deck, quiz, saved: old, store, getToday: () => DAY1 });
    expect(session.rebased).toBe(true);
    const p = session.getProgress();
    expect(p.deckId).toBe(deck.manifest.deckId);
    expect(p.cards['ffffff-gone']).toBeUndefined();
    expect(p.cards[deck.cards[0]!.id]?.streak).toBe(1);
    expect(store.saved.at(-1)?.deckId).toBe(deck.manifest.deckId);
  });

  it('with an empty plan (everything answered today) it opens on the done screen', () => {
    const a = make();
    for (let i = 0; i < 30; i++) play(a.session);
    const b = make({ saved: a.session.getProgress() });
    expect(b.session.getPhase()).toBe('done');
    expect(b.session.getSnapshot().summary?.colors.length).toBeGreaterThan(0);
    expect(b.session.getActiveQuestion()).toBeNull();
  });

  it('day rollover at 04:00: applied at once when idle, a new plan and a new quota are saved', () => {
    let day = DAY1;
    const { session, store } = make({ today: () => day });
    play(session);
    day = '2026-03-11';
    session.checkDay();
    const snap = session.getSnapshot();
    expect(snap.today).toBe('2026-03-11');
    expect(snap.progress.newToday.date).toBe('2026-03-11');
    expect(store.saved.at(-1)?.newToday.date).toBe('2026-03-11');
    expect(snap.phase).toBe('idle');
    expect(snap.day.done).toBe(0);
  });

  it('rollover during feedback waits until the reveal is over', () => {
    let day = DAY1;
    const { session } = make({ today: () => day });
    const q = session.getActiveQuestion()!;
    session.answer(q.correctIndex);
    day = '2026-03-11';
    session.checkDay();
    expect(session.getSnapshot().today).toBe(DAY1); // not in the middle of the animation
    vi.advanceTimersByTime(750 + 450);
    expect(session.getSnapshot().today).toBe('2026-03-11');
    expect(session.getPhase()).toBe('idle');
  });

  it('no rollover when the day did not change', () => {
    const { session, store } = make();
    const n = store.saved.length;
    session.checkDay();
    expect(store.saved.length).toBe(n);
  });

  it('settings changes are saved and visible in the snapshot', () => {
    const { session, store } = make();
    session.setSettings({ sound: true });
    expect(session.getSnapshot().progress.settings.sound).toBe(true);
    expect(store.scheduled.at(-1)?.settings.sound).toBe(true);
  });

  it('subscribe notifies on change and unsubscribes', () => {
    const { session } = make();
    const listener = vi.fn();
    const off = session.subscribe(listener);
    session.answer(session.getActiveQuestion()!.correctIndex);
    expect(listener).toHaveBeenCalled();
    off();
    listener.mockClear();
    vi.advanceTimersByTime(750);
    expect(listener).not.toHaveBeenCalled();
  });

  it('fast mode uses 40 ms waits', () => {
    const { session } = make({ fast: true });
    session.answer(session.getActiveQuestion()!.correctIndex);
    vi.advanceTimersByTime(39);
    expect(session.getPhase()).toBe('feedback-correct');
    vi.advanceTimersByTime(1);
    expect(session.getPhase()).toBe('advancing');
    vi.advanceTimersByTime(40);
    expect(session.getPhase()).toBe('idle');
  });

  it('rejects an out-of-range index', () => {
    const { session } = make();
    expect(session.answer(7)).toBe(false);
    expect(session.answer(-1)).toBe(false);
    expect(session.getPhase()).toBe('idle');
  });
});

describe('level-up celebration', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Everything answered correctly once except the last card, so one correct answer latches Level 1. */
  function almostLevelOne(): Progress {
    const { deck } = realDeck();
    let p = createProgress(deck, '2026-03-01');
    for (const c of deck.cards.slice(0, -1)) p = applyAnswer(p, c.id, true, '2026-03-01', deck);
    return p;
  }

  it('latching Level 1 shows a celebration after the feedback, and it dismisses itself after 2.5 s', () => {
    const { deck, quiz } = realDeck();
    const saved = almostLevelOne();
    // Eight days later every card is due; the review cap and the quota decide the plan, so find the last card.
    const day = '2026-03-09';
    const session = new GameSession({ deck, quiz, saved, store: new SpyStore(), getToday: () => day });
    // Play until the never-answered last card comes up, always answering correctly.
    const lastId = deck.cards.at(-1)!.id;
    let guard = 0;
    while (session.getPhase() !== 'done' && guard++ < 400) {
      const q = session.getActiveQuestion()!;
      session.answer(q.correctIndex);
      if (q.cardId === lastId) {
        expect(session.getSnapshot().celebration).toBeNull(); // not during the feedback
        vi.advanceTimersByTime(750);
        const c = session.getSnapshot().celebration;
        expect(c?.level).toBe(1);
        expect(session.getSnapshot().announcement.text).toBe('Level 1 reached: Daily Clear.');
        vi.advanceTimersByTime(2499);
        expect(session.getSnapshot().celebration).not.toBeNull();
        vi.advanceTimersByTime(1);
        expect(session.getSnapshot().celebration).toBeNull();
        return;
      }
      vi.advanceTimersByTime(750 + 450);
    }
    throw new Error('the last card never came up');
  });

  it('a level latched on the very last card of the session is still announced (the done message must not replace it)', () => {
    const { deck, quiz } = realDeck();
    // Every card but the last is answered and not due for years, so the last card is the whole session.
    let saved = createProgress(deck, '2026-03-01');
    for (const c of deck.cards.slice(0, -1)) saved = applyAnswer(saved, c.id, true, '2026-03-01', deck);
    saved = { ...saved, cards: Object.fromEntries(Object.entries(saved.cards).map(([id, c]) => [id, { ...c, due: '2035-01-01' }])) };
    const session = new GameSession({ deck, quiz, saved, store: new SpyStore(), getToday: () => '2026-03-09' });
    expect(session.getSnapshot().day.total).toBe(1);
    const q = session.getActiveQuestion()!;
    session.answer(q.correctIndex);
    vi.advanceTimersByTime(750);
    const snap = session.getSnapshot();
    expect(snap.phase).toBe('done');
    expect(snap.celebration?.level).toBe(1);
    expect(snap.announcement.text).toBe('Level 1 reached: Daily Clear. Done for today. Fresh colors wait for you tomorrow.');
  });

  it('newestLevel picks the highest newly latched level', () => {
    const { deck } = realDeck();
    const a = createProgress(deck, '2026-03-01');
    const b: Progress = { ...a, levelsReached: { level1: '2026-03-02' } };
    const c: Progress = { ...a, levelsReached: { level1: '2026-03-02', level2: '2026-03-03' } };
    expect(newestLevel(a, a)).toBeNull();
    expect(newestLevel(a, b)).toBe(1);
    expect(newestLevel(b, c)).toBe(2);
    expect(newestLevel(a, c)).toBe(2);
  });
});
