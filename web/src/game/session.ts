/**
 * The game session: everything between "the deck and the saved progress are loaded" and "the screen shows
 * a card" (docs/DECISIONS.md sections 2, 3, 5 and 7). It is plain TypeScript with no React, so it is unit tested
 * with fake timers and a fake store; React only subscribes to its snapshot (useSyncExternalStore).
 *
 * What it does, in order:
 *  1. Moves saved progress onto the loaded deck when the deck changed (checkDeck, rebaseProgress).
 *  2. Calls beginDay and SAVES the result at once, so the day's new-card quota survives a reload (shared README).
 *  3. Builds today's plan with a session order seeded from `deckId:today`, and builds each question with an rng
 *     seeded from `deckId:today:cardId`, so a reload shows the same options (section 3, shared/session.ts).
 *  4. Runs the one-tap loop through the state machine: one answer, feedback hold, auto-advance, no other input.
 *  5. Applies each answer to progress (applyAnswer with the deck, so levels latch), saves debounced, and notes a
 *     level-up to celebrate after the feedback ends.
 *  6. Rolls the day over at 04:00 local time (checkDay), but never in the middle of a feedback animation.
 */

import {
  addDays,
  applyAnswer,
  beginDay,
  buildSession,
  canLearnMore,
  checkDeck,
  createProgress,
  DEFAULT_SETTINGS,
  deckIndex,
  extendNewQuota,
  makeQuestion,
  nextMilestone,
  rebaseProgress,
  rngFromString,
  type Deck,
  type ISODate,
  type Milestone,
  type Progress,
  type Question,
  type QuizIndex,
  type Settings,
} from '@shared/index';
import { doneMessage, feedbackMessage, levelMessage } from './a11y';
import { GameMachine, type MachineEvent, type MachineState, type Phase } from './machine';
import { CELEBRATION_MS, timingFor, type Timing } from './timing';

export interface Point {
  x: number;
  y: number;
}

/** The tapped pill: its centre (the reveal and ripple start there) and, when known, its size. */
export interface Origin extends Point {
  w?: number;
  h?: number;
}

export interface DaySummary {
  /** Cards due tomorrow (wrong answers and ladder returns): "N colors return tomorrow". */
  tomorrow: number;
  /** True when the optional "Learn 10 more" button may be shown. */
  canMore: boolean;
  /** The next milestone, shown as a ring on the done screen. */
  milestone: Milestone | null;
  /** Up to three card colors ('rrggbb') the calm done-gradient is built from. */
  colors: string[];
}

export interface Celebration {
  level: 1 | 2 | 3;
  /** Changes for every celebration, so the view restarts its animation. */
  key: number;
}

export interface GameSnapshot {
  phase: Phase;
  today: ISODate;
  progress: Progress;
  /** The card on screen (kept after the last answer so the done screen can dissolve from it). */
  question: Question | null;
  /** The next card, present only while `phase === 'advancing'`. */
  incoming: Question | null;
  picked: number | null;
  correctIndex: number | null;
  /** Where the circular reveal starts: the centre of the tapped pill (null: no origin, so a plain fade). */
  origin: Origin | null;
  /** Cards answered today and the size of today's plan (for the hairline progress arc). */
  day: { done: number; total: number };
  /** First-run hint: shown on the very first card only, until the first answer exists. */
  showHint: boolean;
  celebration: Celebration | null;
  summary: DaySummary | null;
  /** The timing in force (hold times and reveal length), so the views animate for exactly as long as the machine waits. */
  timing: Timing;
  /** Polite live-region text; `key` changes whenever the same text must be announced again. */
  announcement: { key: number; text: string };
}

export interface SessionEffects {
  /** Haptics and sound for one answer. The session passes the current settings (both default to off or best effort). */
  feedback?: (correct: boolean, settings: Settings) => void;
}

export interface SessionStore {
  saveNow(progress: Progress): Promise<void>;
  scheduleSave(progress: Progress): void;
  flush(): Promise<void>;
}

export interface SessionOptions {
  deck: Deck;
  quiz: QuizIndex;
  /** Progress read from storage, or null for a new player. */
  saved: Progress | null;
  store: SessionStore;
  /** The current game day (rolls over at 04:00 local; the `today=` test hook freezes it). */
  getToday: () => ISODate;
  /** Extra seed text from the `rng=` test hook (empty in production). */
  seedSalt?: string;
  /** The `fast=1` test hook. */
  fast?: boolean;
  reducedMotion?: boolean;
  effects?: SessionEffects;
}

function countAnsweredOn(progress: Progress, deck: Deck, day: ISODate): number {
  const idx = deckIndex(deck);
  let n = 0;
  for (const [id, c] of Object.entries(progress.cards)) if (c.last === day && idx.has(id)) n++;
  return n;
}

/** The highest level that latched between two progress objects, or null. */
export function newestLevel(before: Progress, after: Progress): 1 | 2 | 3 | null {
  if (before.levelsReached === after.levelsReached) return null;
  for (const n of [3, 2, 1] as const) {
    const key = `level${n}` as const;
    if (after.levelsReached[key] !== undefined && before.levelsReached[key] === undefined) return n;
  }
  return null;
}

export class GameSession {
  private readonly listeners = new Set<() => void>();
  private snap!: GameSnapshot;
  private readonly machine: GameMachine;
  private readonly salt: string;

  private progress: Progress;
  private today: ISODate;
  private ids: string[] = [];
  private pointer = 0;
  private question: Question | null = null;
  private incoming: Question | null = null;
  private origin: Origin | null = null;
  private doneToday = 0;
  private totalToday = 0;
  private recentHex: string[] = [];
  private pendingLevel: 1 | 2 | 3 | null = null;
  private celebration: Celebration | null = null;
  private celebrationTimer: ReturnType<typeof setTimeout> | null = null;
  private celebrationSeq = 0;
  private summary: DaySummary | null = null;
  private announcement = { key: 0, text: '' };
  private rolloverPending = false;
  private reducedMotion: boolean;
  /** True when saved progress belonged to another deck and was moved onto this one (for tests and diagnostics). */
  readonly rebased: boolean;

  constructor(private readonly opts: SessionOptions) {
    const { deck, saved } = opts;
    this.salt = opts.seedSalt ? `:${opts.seedSalt}` : '';
    this.reducedMotion = opts.reducedMotion ?? false;
    this.today = opts.getToday();

    let base: Progress;
    if (saved) {
      this.rebased = checkDeck(saved, deck).status === 'rebase';
      base = this.rebased ? rebaseProgress(saved, deck) : saved;
      // An older save may lack a settings field added later; fill it from the defaults.
      base = { ...base, settings: { ...DEFAULT_SETTINGS, ...base.settings } };
    } else {
      this.rebased = false;
      base = createProgress(deck, this.today);
    }
    this.progress = beginDay(base, deck, this.today);
    // Save the day's quota (and a rebase) immediately: a reload must not recompute it (shared/README.md).
    void opts.store.saveNow(this.progress);

    this.machine = new GameMachine({
      timing: () => this.timing(),
      hasNext: () => this.pointer + 1 < this.ids.length,
      onChange: (next, prev, event) => this.onMachineChange(next, prev, event),
    });
    this.rebuildPlan();
  }

  // -- React binding (useSyncExternalStore) ---------------------------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): GameSnapshot => this.snap;

  /** The question the player can answer next (during the reveal that is already the incoming card). */
  getActiveQuestion(): Question | null {
    return this.machine.state.phase === 'advancing' ? this.incoming : this.machine.state.phase === 'done' ? null : this.question;
  }

  getProgress(): Progress {
    return this.progress;
  }

  getToday(): ISODate {
    return this.today;
  }

  getPhase(): Phase {
    return this.machine.state.phase;
  }

  // -- Player actions ------------------------------------------------------------------------------------

  /**
   * The one tap. Returns true when the answer was accepted. Everything that is not `idle` ignores it, so a
   * double tap or a key repeat during feedback can never answer the next card (docs/DECISIONS.md section 2).
   */
  answer(index: number, origin: Origin | null = null): boolean {
    const q = this.question;
    if (!q || this.machine.state.phase !== 'idle') return false;
    if (!Number.isInteger(index) || index < 0 || index >= q.options.length) return false;

    const correct = index === q.correctIndex;
    const before = this.progress;
    this.progress = applyAnswer(before, q.cardId, correct, this.today, this.opts.deck);
    if (this.progress !== before) {
      this.opts.store.scheduleSave(this.progress);
      this.doneToday += 1;
    }
    this.pendingLevel = newestLevel(before, this.progress);
    this.origin = origin;
    this.recentHex = [...this.recentHex, q.hex].slice(-3);
    const correctName = q.options[q.correctIndex]?.name ?? '';
    this.announcement = { key: this.announcement.key + 1, text: feedbackMessage(correct, correctName) };

    const accepted = this.machine.answer(index, q.correctIndex);
    if (accepted) this.opts.effects?.feedback?.(correct, this.progress.settings);
    return accepted;
  }

  /** "Learn 10 more" on the done screen: raises today's new-card quota and continues. */
  learnMore(): boolean {
    if (this.machine.state.phase !== 'done') return false;
    if (!canLearnMore(this.progress, this.opts.deck, this.today)) return false;
    const next = extendNewQuota(this.progress, this.opts.deck, this.today);
    if (next === this.progress) return false;
    this.progress = next;
    void this.opts.store.saveNow(next);
    this.rebuildPlan();
    return true;
  }

  setSettings(patch: Partial<Settings>): void {
    this.progress = { ...this.progress, settings: { ...this.progress.settings, ...patch } };
    this.opts.store.scheduleSave(this.progress);
    this.emit();
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
  }

  /** Called on `visibilitychange` and once a minute. Applies the 04:00 rollover when it is safe to. */
  checkDay(): void {
    const next = this.opts.getToday();
    if (next === this.today) return;
    const phase = this.machine.state.phase;
    if (phase === 'idle' || phase === 'done') this.rollover(next);
    else this.rolloverPending = true; // finish the feedback animation first
  }

  dismissCelebration(): void {
    if (this.celebrationTimer !== null) clearTimeout(this.celebrationTimer);
    this.celebrationTimer = null;
    if (this.celebration) {
      this.celebration = null;
      this.emit();
    }
  }

  /** Saves any pending progress now (page hidden). */
  flush(): Promise<void> {
    return this.opts.store.flush();
  }

  dispose(): void {
    this.machine.dispose();
    if (this.celebrationTimer !== null) clearTimeout(this.celebrationTimer);
    this.listeners.clear();
  }

  // -- Internals ------------------------------------------------------------------------------------------

  private timing(): Timing {
    return timingFor({ reducedMotion: this.reducedMotion, fast: this.opts.fast === true });
  }

  private makeQ(id: string): Question {
    const seed = `${this.opts.deck.manifest.deckId}:${this.today}:${id}${this.salt}`;
    return makeQuestion(this.opts.quiz, this.opts.deck, id, rngFromString(seed));
  }

  private rebuildPlan(): void {
    const { deck } = this.opts;
    const plan = buildSession(this.progress, deck, this.today, rngFromString(`${deck.manifest.deckId}:${this.today}${this.salt}`));
    this.ids = plan.ids;
    this.pointer = 0;
    this.incoming = null;
    this.origin = null;
    this.summary = null;
    this.rolloverPending = false;
    this.doneToday = countAnsweredOn(this.progress, deck, this.today);
    this.totalToday = this.doneToday + plan.ids.length;
    const first = plan.ids[0];
    this.question = first === undefined ? null : this.makeQ(first);
    this.machine.load(plan.ids.length > 0); // emits through onMachineChange
    if (plan.ids.length === 0) this.enterDone();
    this.emit();
  }

  private rollover(next: ISODate): void {
    this.today = next;
    this.progress = beginDay(this.progress, this.opts.deck, next);
    void this.opts.store.saveNow(this.progress);
    this.recentHex = [];
    this.rebuildPlan();
  }

  private onMachineChange(next: MachineState, _prev: MachineState, event: MachineEvent): void {
    if (event.type === 'HOLD_ELAPSED') {
      this.startCelebration();
      if (next.phase === 'advancing') {
        const id = this.ids[this.pointer + 1];
        this.incoming = id === undefined ? null : this.makeQ(id);
      } else if (next.phase === 'done') {
        if (this.rolloverPending) {
          this.rollover(this.opts.getToday());
          return;
        }
        this.enterDone();
      }
    } else if (event.type === 'REVEAL_DONE') {
      this.pointer += 1;
      this.question = this.incoming;
      this.incoming = null;
      this.origin = null;
      if (this.rolloverPending) {
        this.rollover(this.opts.getToday());
        return;
      }
    }
    this.emit();
  }

  private startCelebration(): void {
    if (this.pendingLevel === null) return;
    this.celebrationSeq += 1;
    this.celebration = { level: this.pendingLevel, key: this.celebrationSeq };
    this.announcement = { key: this.announcement.key + 1, text: levelMessage(this.pendingLevel) };
    this.pendingLevel = null;
    if (this.celebrationTimer !== null) clearTimeout(this.celebrationTimer);
    this.celebrationTimer = setTimeout(() => this.dismissCelebration(), CELEBRATION_MS);
  }

  private enterDone(): void {
    const { deck } = this.opts;
    const idx = deckIndex(deck);
    const tomorrow = addDays(this.today, 1);
    let returning = 0;
    const answeredToday: string[] = [];
    for (const [id, c] of Object.entries(this.progress.cards)) {
      if (!idx.has(id)) continue;
      if (c.due !== null && c.due <= tomorrow) returning++;
      if (c.last === this.today) answeredToday.push(id);
    }
    let colors = this.recentHex;
    if (colors.length === 0) {
      // Reloaded after finishing: borrow up to three of today's cards, spread through the list.
      const step = Math.max(1, Math.floor(answeredToday.length / 3));
      for (let i = answeredToday.length - 1; i >= 0 && colors.length < 3; i -= step) {
        const card = deck.cards[idx.get(answeredToday[i] as string) as number];
        if (card) colors = [...colors, card.hex];
      }
    }
    this.summary = {
      tomorrow: returning,
      canMore: canLearnMore(this.progress, deck, this.today),
      milestone: nextMilestone(this.progress, deck),
      colors,
    };
    // A level reached on the very last card of the session was announced by startCelebration() a moment ago in this same
    // turn; replacing it would leave a screen-reader user never hearing it (found by tests/e2e/game.spec.ts). One
    // atomic message says both.
    const lead = this.celebration ? `${levelMessage(this.celebration.level)} ` : '';
    this.announcement = { key: this.announcement.key + 1, text: `${lead}${doneMessage(returning)}` };
  }

  private emit(): void {
    const m = this.machine.state;
    if (m.phase === 'done' && this.summary) {
      // Keep the summary's "learn more" flag fresh after the quota or progress changed.
      this.summary = { ...this.summary, canMore: canLearnMore(this.progress, this.opts.deck, this.today) };
    }
    this.snap = {
      phase: m.phase,
      today: this.today,
      progress: this.progress,
      question: this.question,
      incoming: this.incoming,
      picked: m.picked,
      correctIndex: m.correctIndex,
      origin: this.origin,
      day: { done: Math.min(this.doneToday, this.totalToday), total: this.totalToday },
      showHint: this.progress.stats.answers === 0,
      celebration: this.celebration,
      summary: this.summary,
      timing: this.timing(),
      announcement: this.announcement,
    };
    for (const l of [...this.listeners]) l();
  }
}
