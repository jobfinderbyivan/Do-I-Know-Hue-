/**
 * Test and demo hooks (task item 6). They work ONLY in development and in the `e2e` build mode:
 *   ?today=YYYY-MM-DD   override the clock (no 04:00 rollover while it is set)
 *   ?rng=<seed>         salt for the session order and the question options
 *   ?reset=1            clear the saved progress once (the parameter is then removed from the address)
 *   ?fast=1             every hold and reveal lasts 40 ms
 * and `window.__hue = { getProgress, getQuestion }` for the end-to-end tests.
 *
 * A production build must never honour any of this, because a player could set `today=` and fake streaks. Two
 * layers keep that true: main.tsx only imports this module behind a compile-time constant (so the production
 * bundle does not contain it at all; checked by grepping the bundle), and every function here also takes an
 * `enabled` flag that is false outside development and e2e (checked by the unit tests).
 */

import { isISODate, type ISODate, type Progress, type Question } from '@shared/index';

export interface DebugParams {
  today: ISODate | null;
  rng: string | null;
  reset: boolean;
  fast: boolean;
}

export const NO_DEBUG: DebugParams = Object.freeze({ today: null, rng: null, reset: false, fast: false });

interface EnvLike {
  DEV?: boolean;
  MODE?: string;
}

/** True in `vite dev` and in `vite build --mode e2e`; false in a normal production build. */
export function debugEnabled(env: EnvLike = import.meta.env): boolean {
  return env.DEV === true || env.MODE === 'e2e';
}

/** Reads the four parameters from a query string. Returns NO_DEBUG when hooks are disabled. */
export function readDebugParams(search: string, enabled: boolean = debugEnabled()): DebugParams {
  if (!enabled) return NO_DEBUG;
  const q = new URLSearchParams(search);
  const today = q.get('today');
  const rng = q.get('rng');
  return {
    today: today !== null && isISODate(today) ? today : null,
    rng: rng !== null && rng.length > 0 ? rng.slice(0, 64) : null,
    reset: q.get('reset') === '1',
    fast: q.get('fast') === '1',
  };
}

export interface HueDebugHooks {
  getProgress: () => Progress;
  getQuestion: () => Question | null;
  /** Extras for the integrator: where the state machine is, and which local day the app believes it is. */
  getPhase: () => string;
  getToday: () => ISODate;
}

declare global {
  interface Window {
    __hue?: HueDebugHooks;
  }
}

/** Installs `window.__hue`. Does nothing (and returns false) when hooks are disabled. */
export function installDebugHooks(target: Window, hooks: HueDebugHooks, enabled: boolean = debugEnabled()): boolean {
  if (!enabled) return false;
  target.__hue = hooks;
  return true;
}

/** Removes `reset=1` from the address so a later reload keeps the progress that was just made. */
export function consumeResetParam(win: Window): void {
  const url = new URL(win.location.href);
  if (url.searchParams.get('reset') !== '1') return;
  url.searchParams.delete('reset');
  win.history.replaceState(win.history.state, '', url.pathname + url.search + url.hash);
}
