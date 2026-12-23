/**
 * Device credentials for the leaderboard (docs/DECISIONS.md section 7): a random secret generated on the device,
 * the username, the consent record (timestamp and policy version) and the sync revision bookkeeping, all kept in
 * localStorage under 'hue.social.v1'.
 *
 * FAILURE RULE (task spec): every storage access is wrapped in try/catch; if storage fails the player simply is not
 * joined. The join flow writes a `pending` record FIRST and reads it back before it contacts the server, so a browser
 * that cannot persist the secret never creates a server account whose key would be lost at once.
 *
 * PRIVACY: nothing here is sent anywhere except the secret in the Authorization header of API calls. The server only
 * ever stores sha256(secret).
 */
import type { ISODate } from '@shared/index';

export const STORAGE_KEY = 'hue.social.v1';
/** Version of the consent text shown on the join screen. Bump when the wording changes materially. */
export const POLICY_VERSION = '2026-12-23';

export interface SocialRecord {
  v: 1;
  username: string;
  /** 32 random bytes, base64url. */
  secret: string;
  /** ISO timestamp of the consent. */
  consentAt: string;
  policyVersion: string;
  deckId: string;
  /** Last revision the server acknowledged (0 before the first sync). */
  rev: number;
  /** Local date of the last acknowledged sync; the delta rule after a page reload (see delta.ts). */
  ackedOn: ISODate | null;
  /** The local copy of the visibility switch (the server is the source of truth, refreshed when the sheet opens). */
  visible: boolean;
  /** True between "secret saved" and "server said 201". A pending record never counts as joined. */
  pending: boolean;
}

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // accessing localStorage can itself throw (blocked cookies, sandboxed iframe)
  }
}

function isRecord(v: unknown): v is SocialRecord {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Partial<SocialRecord>;
  return (
    r.v === 1 &&
    typeof r.username === 'string' &&
    typeof r.secret === 'string' &&
    r.secret.length >= 16 &&
    typeof r.consentAt === 'string' &&
    typeof r.policyVersion === 'string' &&
    typeof r.deckId === 'string' &&
    typeof r.rev === 'number' &&
    (r.ackedOn === null || typeof r.ackedOn === 'string') &&
    typeof r.visible === 'boolean' &&
    typeof r.pending === 'boolean'
  );
}

/** 32 random bytes as base64url without padding (43 characters). Uses crypto.getRandomValues only. */
export function generateSecret(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(buf);
  let bin = '';
  for (const b of buf) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export interface CredentialStore {
  /** Current record, or null (never joined, deleted, or storage unavailable). */
  get(): SocialRecord | null;
  /** The record only when the join completed. */
  joined(): SocialRecord | null;
  /** Writes and reads back; returns false when storage refused (the caller then treats the player as not joined). */
  save(record: SocialRecord): boolean;
  update(patch: Partial<SocialRecord>): SocialRecord | null;
  clear(): void;
  subscribe(listener: () => void): () => void;
  /** Stable snapshot for React's useSyncExternalStore. */
  getSnapshot(): SocialRecord | null;
}

export function createCredentialStore(storageOverride?: StorageLike | null): CredentialStore {
  const listeners = new Set<() => void>();
  let cache: SocialRecord | null | undefined; // undefined = not read yet
  const storage = (): StorageLike | null => (storageOverride === undefined ? defaultStorage() : storageOverride);

  function read(): SocialRecord | null {
    try {
      const raw = storage()?.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  const emit = (): void => listeners.forEach((l) => l());

  const store: CredentialStore = {
    get() {
      if (cache === undefined) cache = read();
      return cache;
    },
    joined() {
      const r = store.get();
      return r !== null && !r.pending ? r : null;
    },
    save(record) {
      try {
        const s = storage();
        if (!s) return false;
        s.setItem(STORAGE_KEY, JSON.stringify(record));
        const back = read();
        if (back === null || back.secret !== record.secret) return false;
        cache = back;
        emit();
        return true;
      } catch {
        return false;
      }
    },
    update(patch) {
      const cur = store.get();
      if (cur === null) return null;
      const next = { ...cur, ...patch };
      // A failed write keeps the in-memory copy so a running session stays consistent; after a reload the player is
      // simply not joined (the spec's failure rule).
      if (!store.save(next)) {
        cache = next;
        emit();
      }
      return next;
    },
    clear() {
      try {
        storage()?.removeItem(STORAGE_KEY);
      } catch {
        /* nothing to do: the in-memory copy is cleared below either way */
      }
      cache = null;
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot() {
      return store.get();
    },
  };

  // Another tab joined or deleted: re-read.
  if (typeof globalThis.addEventListener === 'function') {
    globalThis.addEventListener('storage', (ev) => {
      if ((ev as StorageEvent).key === null || (ev as StorageEvent).key === STORAGE_KEY) {
        cache = undefined;
        emit();
      }
    });
  }
  return store;
}

/** The app-wide store. */
export const credentials: CredentialStore = createCredentialStore();

/** A fresh pending record for a join attempt. */
export function newPendingRecord(args: { username: string; deckId: string; now?: Date }): SocialRecord {
  return {
    v: 1,
    username: args.username,
    secret: generateSecret(),
    consentAt: (args.now ?? new Date()).toISOString(),
    policyVersion: POLICY_VERSION,
    deckId: args.deckId,
    rev: 0,
    ackedOn: null,
    visible: true,
    pending: true,
  };
}
