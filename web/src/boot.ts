/**
 * Start-up: read the test hooks (development and e2e builds only), fetch the deck, read saved progress, build the
 * quiz index once and create the game session. Everything happens before the first React render of the game, so
 * the first card appears with no input at all (docs/DECISIONS.md section 2: zero taps to the first card).
 *
 * The test hooks are behind `import.meta.env.DEV || import.meta.env.MODE === 'e2e'`, which Vite replaces with
 * `false` in a production build; the bundler then drops the whole block and the debug module is never emitted.
 */
import { buildQuizIndex, type Deck } from '@shared/index';
import { ProgressStore } from './data/persistence';
import { loadDeck } from './data/deck';
import { answerFeedback } from './fx/feedback';
import { makeClock } from './game/day';
import { prefersReducedMotion } from './game/motion-pref';
import { GameSession } from './game/session';

export interface Booted {
  session: GameSession;
  deck: Deck;
}

export async function bootGame(): Promise<Booted> {
  let params: { today: string | null; rng: string | null; reset: boolean; fast: boolean } = { today: null, rng: null, reset: false, fast: false };
  let debug: typeof import('./game/debug') | null = null;
  if (import.meta.env.DEV || import.meta.env.MODE === 'e2e') {
    debug = await import('./game/debug');
    params = debug.readDebugParams(window.location.search, true);
    if (params.reset) debug.consumeResetParam(window);
  }

  const store = new ProgressStore();
  const [deck, saved] = await Promise.all([loadDeck(), params.reset ? store.clear().then(() => null) : store.load()]);
  const quiz = buildQuizIndex(deck);

  const session = new GameSession({
    deck,
    quiz,
    saved,
    store,
    getToday: makeClock(params.today),
    seedSalt: params.rng ?? undefined,
    fast: params.fast,
    reducedMotion: prefersReducedMotion(),
    effects: { feedback: answerFeedback },
  });

  if (debug) {
    debug.installDebugHooks(
      window,
      {
        getProgress: () => session.getProgress(),
        getQuestion: () => session.getActiveQuestion(),
        getPhase: () => session.getPhase(),
        getToday: () => session.getToday(),
      },
      true,
    );
  }
  return { session, deck };
}
