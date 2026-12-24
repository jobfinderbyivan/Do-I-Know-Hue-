/**
 * Local persistence (docs/DECISIONS.md section 7: "Local-first ... Progress lives in IndexedDB").
 *
 * Progress is one object under the key 'hue.progress.v1' in IndexedDB (through idb-keyval). Saves are debounced
 * after each answer and flushed when the page is hidden (`pagehide`, `visibilitychange`), because a phone can
 * kill a background tab without warning.
 *
 * PRIVATE MODE: IndexedDB can fail (some private-browsing modes, storage full, blocked). The game must keep
 * working from memory without any message, so every storage call is wrapped, and after the first failure the
 * store goes quiet ("degraded") instead of retrying or throwing.
 *
 * DATA SAFETY: if LOADING fails, saving is switched off for the session. A transient read error followed by a
 * successful write of a fresh object would otherwise overwrite the player's real progress.
 */

import { clear as idbClear, del as idbDel, get as idbGet, set as idbSet } from 'idb-keyval';
import { isProgress, type Progress } from '@shared/index';

export const PROGRESS_KEY = 'hue.progress.v1';
/**
 * Quiet time after the last answer before the debounced save runs. It is SHORT on purpose. Answers arrive at least
 * 750 ms apart, so a long debounce coalesces nothing, and it opens a window in which closing or reloading the tab
 * loses the answer: an IndexedDB transaction started in `pagehide` is not guaranteed to commit before the page is
 * destroyed (tests/e2e/game.spec.ts reproduced the loss with the old 400 ms: reload within 400 ms of a tap forgot
 * the answer). 30 ms still merges a burst of settings toggles; one clone of a full-deck progress costs about 3.5 ms.
 */
export const SAVE_DEBOUNCE_MS = 30;

/** The three storage calls the app needs; a fake implements them in tests. */
export interface KeyValueStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
}

export const idbStore: KeyValueStore = {
  get: (key) => idbGet(key),
  set: (key, value) => idbSet(key, value),
  del: (key) => idbDel(key),
};

/** Clears everything the app keeps in IndexedDB (used by the `reset=1` test hook only). */
export async function clearAllLocalData(): Promise<void> {
  try {
    await idbClear();
  } catch {
    /* nothing to clear, or storage unavailable */
  }
}

/**
 * True once local storage has failed (private browsing, blocked or full IndexedDB). The game keeps playing from memory,
 * and the shell shows one quiet line so the player knows progress will not survive closing the tab.
 */
const problemListeners = new Set<() => void>();
let storageProblemFlag = false;
export const storageProblem = {
  get: (): boolean => storageProblemFlag,
  subscribe: (cb: () => void): (() => void) => {
    problemListeners.add(cb);
    return () => problemListeners.delete(cb);
  },
};
function markStorageProblem(): void {
  if (storageProblemFlag) return;
  storageProblemFlag = true;
  for (const cb of problemListeners) cb();
}
/** Test hook. */
export function resetStorageProblemForTests(): void {
  storageProblemFlag = false;
}

export class ProgressStore {
  private pending: Progress | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writable = true;
  private failed = false;

  constructor(
    private readonly kv: KeyValueStore = idbStore,
    private readonly debounceMs: number = SAVE_DEBOUNCE_MS,
  ) {}

  /** True after any storage failure: the game keeps running from memory. Shown to the player through `storageProblem`. */
  get degraded(): boolean {
    return this.failed || !this.writable;
  }

  /** Saved progress, or null when there is none, it is invalid, or storage failed. Never throws. */
  async load(): Promise<Progress | null> {
    try {
      const value = await this.kv.get(PROGRESS_KEY);
      if (value === undefined || value === null) return null;
      return isProgress(value) ? value : null;
    } catch {
      this.failed = true;
      markStorageProblem();
      this.writable = false; // see "DATA SAFETY" above
      return null;
    }
  }

  /** Debounced save: the latest value wins, written once the player pauses. */
  scheduleSave(progress: Progress): void {
    this.pending = progress;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.debounceMs);
  }

  /** Writes at once (cancels a pending debounce). Used for the day-start save and the page-hide flush. */
  async saveNow(progress: Progress): Promise<void> {
    this.pending = progress;
    await this.flush();
  }

  /** Writes the pending value, if any. Safe to call from `pagehide`. */
  async flush(): Promise<void> {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const value = this.pending;
    this.pending = null;
    if (value === null || !this.writable) return;
    try {
      await this.kv.set(PROGRESS_KEY, value);
    } catch {
      this.failed = true;
      markStorageProblem();
    }
  }

  /** Deletes the saved progress (the test hook `reset=1`). Re-enables writing. */
  async clear(): Promise<void> {
    this.pending = null;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    try {
      await this.kv.del(PROGRESS_KEY);
      this.writable = true;
    } catch {
      this.failed = true;
    }
  }
}
