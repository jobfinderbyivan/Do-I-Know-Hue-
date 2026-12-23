/**
 * The sync engine behind useLeaderboardSync (docs/DECISIONS.md sections 7 and 9).
 *
 * WHAT IT GUARANTEES
 *  - Sends NOTHING unless the player has joined (explicit consent, a completed join record).
 *  - First sync after joining is a full snapshot; later ones are deltas (delta.ts).
 *  - Debounced: about 20 s after the last answer, but never later than 90 s after the first unsent answer
 *    (a long play session must still reach the server). Flushed at once, with fetch keepalive, when the page is
 *    hidden or unloading (keepalive bodies are limited to 64 KiB by browsers, so a bigger body goes without it).
 *  - One request in flight at a time. A flush request during a flight is remembered and runs afterwards.
 *  - Errors never create a storm:
 *      network, timeout, 5xx, bad body   exponential backoff 15 s, 30 s, 60 s ... capped at 10 min, with jitter
 *      429                               the larger of the backoff and Retry-After
 *      409 'full-required' (or any 409    ONE immediate full resend; a second 409 backs off. (The real server never
 *          that is not a deck problem)    reports a revision conflict: it counts accepted syncs itself and ignores
 *                                        the client's `rev`; see server/src/routes/sync.ts.)
 *      409 'deck-mismatch'               the server uses another color deck: the player is asked to reload; nothing is
 *                                        re-sent until the progress changes again and 60 s have passed
 *      400 / 422 / 403                   the problem goes into lastError in words (messages.ts); nothing is re-sent until
 *                                        the progress changes again and at least 60 s have passed (never a loop)
 *      401                               the secret was rejected: credentials are forgotten, the player is "not
 *                                        joined" and lastError says so in plain words
 */
import type { CardState, Deck, ISODate, Progress } from '@shared/index';
import { api as defaultApi, type SocialApi } from './api';
import { credentials as defaultCredentials, type CredentialStore } from './credentials';
import { buildSyncBody, changedCardIds } from './delta';
import { RELOAD_TEXT, rejectedSyncText } from './messages';
import { ApiError, type SyncStatusDetail } from './types';

export const DEBOUNCE_MS = 20_000;
export const MAX_WAIT_MS = 90_000;
export const BACKOFF_BASE_MS = 15_000;
export const BACKOFF_MAX_MS = 600_000;
export const REJECTED_COOLDOWN_MS = 60_000;
/** Browsers cap the total keepalive body in flight at 64 KiB; stay below it. */
export const KEEPALIVE_LIMIT_BYTES = 60_000;

export type SyncOutcome =
  | { ok: true; sent: boolean }
  | { ok: false; reason: 'not-joined' | 'no-snapshot' | 'backoff' | 'rejected' | 'deck-mismatch' | 'error' | 'unauthorized' };

export interface SyncControllerDeps {
  api?: SocialApi;
  store?: CredentialStore;
  random?: () => number;
  now?: () => number;
  debounceMs?: number;
  maxWaitMs?: number;
}

export interface SyncController {
  /** Registers page listeners (visibility, pagehide, online). Returns the detach function. Reference counted. */
  attach(): () => void;
  /** Tell the controller about the newest progress. Cheap; schedules a sync when something changed. */
  update(progress: Progress, deck: Deck, today: ISODate): void;
  /** Sync right now (used right after joining: `full: true`). Resolves with what happened. */
  syncNow(opts?: { full?: boolean }): Promise<SyncOutcome>;
  subscribe(listener: () => void): () => void;
  getStatus(): SyncStatusDetail;
  /** Clears timers and listeners (tests). */
  dispose(): void;
}

const UNAUTHORIZED_MESSAGE =
  'The leaderboard no longer recognises this device, so you are not joined any more. Join again from the leaderboard to reappear on the board.';

export function createSyncController(deps: SyncControllerDeps = {}): SyncController {
  const api = deps.api ?? defaultApi;
  const store = deps.store ?? defaultCredentials;
  const random = deps.random ?? Math.random;
  const now = deps.now ?? Date.now;
  const debounceMs = deps.debounceMs ?? DEBOUNCE_MS;
  const maxWaitMs = deps.maxWaitMs ?? MAX_WAIT_MS;

  const listeners = new Set<() => void>();
  let latest: { progress: Progress; deck: Deck; today: ISODate } | null = null;
  let seenProgress: Progress | null = null;
  let baseline: Readonly<Record<string, CardState>> | null = null;
  let needFull = false;
  let dirty = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  let backoffTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<SyncOutcome> | null = null;
  let again = false;
  let failures = 0;
  let blockedUntil = 0;
  let rejectedProgress: Progress | null = null;
  let lastError: string | null = null;
  let lastSyncAt: number | null = null;
  let attached = 0;
  let detachListeners: (() => void) | null = null;
  let knownSecret: string | null = store.joined()?.secret ?? null;

  let status: SyncStatusDetail = { joined: knownSecret !== null, username: store.joined()?.username ?? null, lastError: null, syncing: false, lastSyncAt: null };

  function publish(): void {
    const rec = store.joined();
    const next: SyncStatusDetail = { joined: rec !== null, username: rec?.username ?? null, lastError, syncing: inFlight !== null, lastSyncAt };
    if (
      next.joined !== status.joined ||
      next.username !== status.username ||
      next.lastError !== status.lastError ||
      next.syncing !== status.syncing ||
      next.lastSyncAt !== status.lastSyncAt
    ) {
      status = next;
      listeners.forEach((l) => l());
    }
  }

  function clearTimers(): void {
    if (debounceTimer) clearTimeout(debounceTimer);
    if (maxWaitTimer) clearTimeout(maxWaitTimer);
    if (backoffTimer) clearTimeout(backoffTimer);
    debounceTimer = maxWaitTimer = backoffTimer = null;
  }

  function resetSession(): void {
    clearTimers();
    baseline = null;
    needFull = false;
    dirty = false;
    again = false;
    failures = 0;
    blockedUntil = 0;
    rejectedProgress = null;
    lastSyncAt = null;
    seenProgress = null;
  }

  function markDirty(): void {
    if (store.joined() === null) return;
    dirty = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(onTimer, debounceMs);
    if (!maxWaitTimer) maxWaitTimer = setTimeout(onTimer, maxWaitMs);
  }

  function onTimer(): void {
    clearTimers();
    void run({});
  }

  function backoffDelay(retryAfterMs: number | null): number {
    const exp = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, failures - 1));
    const jittered = exp * (0.8 + 0.4 * random());
    return Math.max(jittered, retryAfterMs ?? 0);
  }

  async function doSync(opts: { full?: boolean; keepalive?: boolean }): Promise<SyncOutcome> {
    const rec = store.joined();
    if (rec === null) return { ok: false, reason: 'not-joined' };
    if (latest === null) return { ok: false, reason: 'no-snapshot' };
    const { progress, deck, today } = latest;
    if (progress.deckId !== deck.manifest.deckId) {
      lastError = 'Your saved progress belongs to a different color deck; it will sync once it has been updated.';
      return { ok: false, reason: 'deck-mismatch' };
    }
    const secret = rec.secret;
    let full = opts.full === true || needFull || rec.ackedOn === null;

    for (let attempt = 0; attempt < 2; attempt++) {
      const current = store.joined();
      if (current === null || current.secret !== secret) return { ok: false, reason: 'not-joined' };
      const { body, ids } = buildSyncBody({ progress, deck, today, rev: current.rev + 1, full, baseline, sinceDate: current.ackedOn });
      if (!full && ids.length === 0) {
        dirty = false;
        return { ok: true, sent: false };
      }
      const keepalive = opts.keepalive === true && JSON.stringify(body).length <= KEEPALIVE_LIMIT_BYTES;
      try {
        const res = await api.sync(secret, body, { keepalive });
        if (store.joined()?.secret !== secret) return { ok: false, reason: 'not-joined' }; // deleted while in flight
        store.update({ rev: res.rev, ackedOn: today });
        baseline = progress.cards;
        needFull = false;
        failures = 0;
        blockedUntil = 0;
        rejectedProgress = null;
        lastSyncAt = now();
        const codes = [...new Set(res.issues.map((i) => i.code))].slice(0, 5);
        lastError = codes.length > 0 ? `The leaderboard did not accept some card states (${codes.join(', ')}).` : null;
        dirty = latest.progress !== progress; // answers arrived while the request was in flight
        if (dirty) markDirty();
        return { ok: true, sent: true };
      } catch (e) {
        if (!(e instanceof ApiError)) {
          failures++;
          lastError = 'Sync failed unexpectedly. It will be retried.';
          return scheduleRetry(null);
        }
        if (e.kind === 'aborted') return { ok: false, reason: 'error' };
        if (e.kind === 'conflict' && e.code === 'deck-mismatch') {
          // The server serves another deck (a newer app version was deployed). Resending cannot help; reloading does.
          lastError = RELOAD_TEXT;
          rejectedProgress = progress;
          blockedUntil = now() + REJECTED_COOLDOWN_MS;
          dirty = false;
          return { ok: false, reason: 'deck-mismatch' };
        }
        if (e.kind === 'conflict' && !full) {
          // 'full-required' (the stored progress is for an older deck) or a revision conflict: the server and this device
          // disagree about what was acknowledged. Resend EVERYTHING once.
          const serverRev = e.body?.rev;
          if (typeof serverRev === 'number') store.update({ rev: serverRev });
          full = true;
          needFull = true;
          continue;
        }
        if (e.kind === 'unauthorized') {
          store.clear();
          resetSession();
          lastError = UNAUTHORIZED_MESSAGE;
          return { ok: false, reason: 'unauthorized' };
        }
        if (e.kind === 'invalid' || e.kind === 'forbidden') {
          lastError = rejectedSyncText(e);
          rejectedProgress = progress;
          blockedUntil = now() + REJECTED_COOLDOWN_MS;
          dirty = false;
          return { ok: false, reason: 'rejected' };
        }
        failures++;
        lastError = e.kind === 'conflict' ? 'The leaderboard and this device disagree about the sync state. Retrying shortly.' : e.message;
        return scheduleRetry(e.retryAfterMs);
      }
    }
    return { ok: false, reason: 'error' };
  }

  function scheduleRetry(retryAfterMs: number | null): SyncOutcome {
    const delay = backoffDelay(retryAfterMs);
    blockedUntil = now() + delay;
    if (backoffTimer) clearTimeout(backoffTimer);
    backoffTimer = setTimeout(onTimer, delay);
    dirty = true;
    return { ok: false, reason: 'error' };
  }

  function run(opts: { full?: boolean; keepalive?: boolean; force?: boolean }): Promise<SyncOutcome> {
    if (store.joined() === null) return Promise.resolve({ ok: false, reason: 'not-joined' });
    if (inFlight) {
      again = true;
      if (opts.full) needFull = true;
      return inFlight;
    }
    if (!opts.force) {
      if (now() < blockedUntil) {
        if (!backoffTimer) backoffTimer = setTimeout(onTimer, blockedUntil - now());
        return Promise.resolve({ ok: false, reason: 'backoff' });
      }
      if (rejectedProgress !== null && rejectedProgress === latest?.progress) return Promise.resolve({ ok: false, reason: 'rejected' });
    }
    const p = doSync(opts).finally(() => {
      inFlight = null;
      publish();
      if (again) {
        again = false;
        if (dirty || needFull) void run({});
      }
    });
    inFlight = p;
    publish();
    void p.then(publish, publish);
    return p;
  }

  function flushOnHide(): void {
    if (!dirty || store.joined() === null) return;
    clearTimers();
    void run({ keepalive: true });
  }

  const unsubscribeStore = store.subscribe(() => {
    const secret = store.joined()?.secret ?? null;
    if (secret !== knownSecret) {
      const wasJoined = knownSecret !== null;
      knownSecret = secret;
      if (secret === null) {
        resetSession();
        if (wasJoined) lastError = lastError ?? null;
      } else {
        resetSession();
        lastError = null;
        needFull = true;
        if (latest) {
          seenProgress = latest.progress;
          markDirty();
        }
      }
    }
    publish();
  });

  return {
    attach() {
      attached++;
      if (attached === 1 && typeof document !== 'undefined') {
        const onVisibility = (): void => {
          if (document.visibilityState === 'hidden') flushOnHide();
        };
        const onPageHide = (): void => flushOnHide();
        const onOnline = (): void => {
          failures = 0;
          blockedUntil = 0;
          if (dirty && store.joined() !== null) {
            clearTimers();
            debounceTimer = setTimeout(onTimer, 1000);
          }
        };
        document.addEventListener('visibilitychange', onVisibility);
        globalThis.addEventListener('pagehide', onPageHide);
        globalThis.addEventListener('online', onOnline);
        detachListeners = () => {
          document.removeEventListener('visibilitychange', onVisibility);
          globalThis.removeEventListener('pagehide', onPageHide);
          globalThis.removeEventListener('online', onOnline);
        };
      }
      return () => {
        attached = Math.max(0, attached - 1);
        if (attached === 0 && detachListeners) {
          detachListeners();
          detachListeners = null;
        }
      };
    },

    update(progress, deck, today) {
      latest = { progress, deck, today };
      const rec = store.joined();
      if (rec === null) {
        seenProgress = progress;
        return;
      }
      if (seenProgress === null) {
        // First look in this page session: do not send a request on every page load, only when something is unsent.
        seenProgress = progress;
        const unsent = rec.ackedOn === null || changedCardIds(progress.cards, null, rec.ackedOn).length > 0;
        if (unsent) markDirty();
        return;
      }
      if (progress !== seenProgress) {
        seenProgress = progress;
        markDirty();
      }
    },

    syncNow(opts = {}) {
      clearTimers();
      return run({ full: opts.full, force: true });
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    getStatus() {
      return status;
    },

    dispose() {
      clearTimers();
      unsubscribeStore();
      detachListeners?.();
      detachListeners = null;
      listeners.clear();
    },
  };
}

/** The page-wide controller shared by useLeaderboardSync and LeaderboardSheet. */
export const syncController: SyncController = createSyncController();
