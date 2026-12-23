/**
 * Live username availability as a small state machine (docs/DECISIONS.md section 2: "username field with live
 * availability"). Pure of React so the race rules can be tested with fake timers.
 *
 * RULES
 *  - Local rules first (shared/username.ts validateUsername): an invalid or reserved name never costs a request and
 *    its reason shows instantly.
 *  - A valid name goes to `checking` at once (so the Join button can never stay enabled on a stale "available"),
 *    and the request is sent after a debounce, so typing "anna" does not send "a", "an", "ann", "anna".
 *  - RACES: every input bumps a sequence number and aborts the request in flight. A response is applied only if its
 *    sequence is still current, so an old answer arriving late (out of order) is ignored.
 *  - A network failure is its own state ('error'): joining stays disabled until a check succeeded, because the join
 *    request would otherwise be the first to learn the name is taken.
 */
import { validateUsername } from '@shared/index';
import { ApiError } from './types';
import type { UsernameAvailability } from './types';

export type NameStatus =
  | { kind: 'empty' }
  | { kind: 'invalid'; message: string }
  | { kind: 'reserved'; message: string }
  | { kind: 'checking'; name: string }
  | { kind: 'available'; name: string }
  | { kind: 'taken'; name: string; message: string }
  | { kind: 'error'; name: string; message: string };

export const DEFAULT_DEBOUNCE_MS = 350;

export type CheckFn = (name: string, signal: AbortSignal) => Promise<UsernameAvailability>;

export interface UsernameChecker {
  setInput(raw: string): void;
  /** The join request answered 409: show the name as taken without another round trip. */
  markTaken(name: string): void;
  getState(): NameStatus;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

/** Maps the server's `{available, reason}` to a state. Unknown reasons are shown verbatim, never swallowed. */
export function statusFromAvailability(name: string, a: UsernameAvailability): NameStatus {
  if (a.available) return { kind: 'available', name: a.normalized || name };
  const reason = (a.reason ?? '').toLowerCase();
  if (reason.includes('reserved')) return { kind: 'reserved', message: 'That name is reserved.' };
  if (reason === '' || reason.includes('taken') || reason.includes('exist') || reason.includes('in use')) {
    return { kind: 'taken', name, message: 'That name is already taken.' };
  }
  if (reason.includes('block') || reason.includes('profan') || reason.includes('invalid')) {
    return { kind: 'invalid', message: 'Please choose a different name.' };
  }
  return { kind: 'invalid', message: a.reason ?? 'That name cannot be used.' };
}

export function createUsernameChecker(check: CheckFn, debounceMs = DEFAULT_DEBOUNCE_MS): UsernameChecker {
  let state: NameStatus = { kind: 'empty' };
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;
  const listeners = new Set<() => void>();

  const set = (s: NameStatus): void => {
    state = s;
    listeners.forEach((l) => l());
  };
  const cancel = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    controller?.abort();
    controller = null;
  };

  return {
    setInput(raw) {
      seq += 1;
      const mine = seq;
      cancel();
      const trimmed = raw.trim();
      if (trimmed === '') return set({ kind: 'empty' });
      const local = validateUsername(raw);
      if (!local.ok) {
        return set(local.code === 'reserved' ? { kind: 'reserved', message: local.message ?? 'That name is reserved.' } : { kind: 'invalid', message: local.message ?? 'That name cannot be used.' });
      }
      const name = local.display;
      set({ kind: 'checking', name });
      timer = setTimeout(() => {
        timer = null;
        const ctl = new AbortController();
        controller = ctl;
        check(name, ctl.signal).then(
          (res) => {
            if (mine !== seq) return; // a newer input exists: this answer is stale
            set(statusFromAvailability(name, res));
          },
          (e: unknown) => {
            if (mine !== seq) return;
            if (e instanceof ApiError && e.kind === 'aborted') return;
            set({ kind: 'error', name, message: e instanceof ApiError ? e.message : 'Could not check the name. Check your connection.' });
          },
        );
      }, debounceMs);
    },

    markTaken(name) {
      seq += 1;
      cancel();
      set({ kind: 'taken', name, message: 'That name is already taken.' });
    },

    getState: () => state,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    dispose() {
      seq += 1;
      cancel();
      listeners.clear();
    },
  };
}

/** The Join button rule: the name is available AND consent is on (and nothing is in flight). */
export function canJoin(status: NameStatus, consent: boolean, busy: boolean): boolean {
  return status.kind === 'available' && consent && !busy;
}
