/**
 * Shared data types for Do I Know Hue (browser and server both import these).
 *
 * Source of truth: docs/DECISIONS.md. Section numbers below refer to that file.
 * This file contains types only (no logic), so importing it costs nothing at runtime.
 */

/** A calendar date as 'YYYY-MM-DD' in the player's LOCAL time zone, with the day rolling over at 04:00 (section 5). */
export type ISODate = string;

/**
 * Per-card learning state (section 5, "Card state").
 *
 * `streak`     consecutive correct answers right now (0 after a wrong answer).
 * `best`       highest `streak` ever reached. Levels latch on this (section 5, "Queues and levels").
 * `first`      date of the first answer ever given to this card. Needed by the server's plausibility
 *              check: answer number s cannot happen earlier than 2^s - 2 days after `first`.
 * `last`       date of the most recent answer (null while the card has never been answered).
 * `due`        date the card is next due (null while never answered). Due when `due <= today`.
 * `longestGap` longest proven recall gap in days: the largest number of days between two consecutive
 *              answers where the later answer was correct. Basis of the honest "memory span" number.
 * `wrong`      how many wrong answers this card has had.
 */
export interface CardState {
  streak: number;
  best: number;
  first: ISODate | null;
  last: ISODate | null;
  due: ISODate | null;
  longestGap: number;
  wrong: number;
}

/** One card of a deck (section 4). `id` is the lowercase hex, with `-2`, `-3` suffixes on collision. */
export interface DeckCard {
  id: string;
  name: string;
  /** Lowercase 'rrggbb', no '#'. */
  hex: string;
  /** Difficulty tier 0 to 5 (T0 = the 11 basics, T1 = transparent names, T2 to T5 = quartiles of the difficulty score). */
  tier: number;
  /** Index into `DeckManifest.families`. */
  fam: number;
}

export interface DeckSource {
  name: string;
  url: string;
  license: string;
  commit: string;
  retrievedAt: string;
}

/** The deck header (section 4). Never hard-code a card count: read `size`. */
export interface DeckManifest {
  schema: 1;
  /** 12 hex characters: sha1 of the card ids joined by comma. Changes whenever the card set changes. */
  deckId: string;
  size: number;
  kind: 'provisional' | 'register';
  source: DeckSource;
  families: string[];
  attribution: string;
}

/** A deck in memory. `cards` is in INTRODUCTION ORDER (easiest first, basics first). */
export interface Deck {
  manifest: DeckManifest;
  cards: DeckCard[];
}

/**
 * Today's new-card allowance (section 5, "New-card pacing"). Computed once per local day, then stored.
 * `date` is '' (the empty string) while no quota has been computed yet (a brand-new or rebased progress);
 * session.beginDay() fills it in.
 */
export interface NewToday {
  /** The local day this quota belongs to, or '' when it has not been computed yet. */
  date: ISODate;
  /** How many new cards today's plan allows. */
  quota: number;
  /** How many new cards have been answered today (cached convenience; the session logic re-derives it from card states). */
  taken: number;
}

/** Date each level first latched (section 5). Absent until reached. */
export interface LevelsReached {
  level1?: ISODate;
  level2?: ISODate;
  level3?: ISODate;
  monthProven?: ISODate;
}

export interface ProgressStats {
  /** Answers counted (same-day repeats and backwards clocks are ignored and not counted). */
  answers: number;
  correct: number;
  /** Consecutive local days with at least one answer, as of `lastPlayedOn`. See deriveStats for the live value. */
  dayStreak: number;
  longestDayStreak: number;
  lastPlayedOn: ISODate | null;
}

export interface Settings {
  sound: boolean;
  haptics: boolean;
  hint: boolean;
}

/**
 * Everything the app remembers about one player on one device (schema v1).
 *
 * `cards` is SPARSE: a card has an entry only once it has been answered. A missing entry means "never
 * seen" and behaves exactly like a fresh card (streak 0, best 0, nothing due). This keeps the stored
 * and uploaded payload small in the early game.
 */
export interface Progress {
  schema: 1;
  deckId: string;
  startedOn: ISODate;
  cards: Record<string, CardState>;
  /** How many distinct cards have been answered at least once (equals the number of entries in `cards`). */
  introduced: number;
  newToday: NewToday;
  levelsReached: LevelsReached;
  stats: ProgressStats;
  settings: Settings;
}

export interface QuestionOption {
  /** Card id of the option (the correct option has the asked card's id). */
  id: string;
  name: string;
}

/** One "show a color, pick its name" question (section 3). */
export interface Question {
  cardId: string;
  /** 'rrggbb' of the color to paint the whole screen. */
  hex: string;
  /** 3 options for the first 15 introduced cards, 4 afterwards; the correct one is at a uniformly random position. */
  options: QuestionOption[];
  correctIndex: number;
  tier: number;
  /** True when no valid option set existed inside the tier's distance band and the band had to be widened. Never silent. */
  widened: boolean;
  /** How many widening steps were used (0 = strict band). See quiz.ts for the documented steps. */
  widenSteps: number;
  /** True when the color-word leak guard (docs/research/data-and-ordering.md 4.4.3) could not be honoured. */
  leakGuardRelaxed: boolean;
  /** True when the shared-word give-away rule (data-and-ordering.md 4.4.4) could not be honoured. */
  sharedWordRelaxed: boolean;
}

/** The plan for one day's session (see session.ts). `ids` is the ordered list of card ids to play now. */
export interface SessionPlan {
  date: ISODate;
  ids: string[];
  /** Review cards in `ids`. */
  reviews: number;
  /** New cards in `ids`. */
  newCards: number;
  /** Cards due today before any cap (answered-today reviews included, so it is stable through the day). */
  dueTotal: number;
  /** Today's new-card quota. */
  quota: number;
  /** True when more reviews were due than the daily cap allows. */
  capped: boolean;
}

/** Deck file as produced by scripts/build-deck.ts (section 4): cards are tuples to keep the payload small. */
export interface DeckFile {
  manifest: DeckManifest;
  /** [id, name, rrggbb, tier, familyIndex] in introduction order. */
  cards: Array<[string, string, string, number, number]>;
}
