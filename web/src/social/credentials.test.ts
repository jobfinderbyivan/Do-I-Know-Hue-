import { describe, expect, it } from 'vitest';
import { createCredentialStore, generateSecret, newPendingRecord, POLICY_VERSION, STORAGE_KEY } from './credentials';
import { memoryStorage } from './testkit';

describe('device secret', () => {
  it('is 32 random bytes as 43 base64url characters, different every time', () => {
    const a = generateSecret();
    const b = generateSecret();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    // 43 base64url characters decode to exactly 32 bytes.
    const bytes = Uint8Array.from(atob(a.replace(/-/g, '+').replace(/_/g, '/') + '='), (c) => c.charCodeAt(0));
    expect(bytes.length).toBe(32);
  });
});

describe('credential store', () => {
  it('round-trips a record through storage (a second store instance reads what the first wrote)', () => {
    const storage = memoryStorage();
    const writer = createCredentialStore(storage);
    const rec = { ...newPendingRecord({ username: 'hue_hunter', deckId: 'deck1', now: new Date('2026-12-23T10:00:00Z') }), pending: false };
    expect(writer.save(rec)).toBe(true);
    expect(storage.data.has(STORAGE_KEY)).toBe(true);
    const reader = createCredentialStore(storage);
    expect(reader.joined()).toEqual(rec);
    expect(rec.consentAt).toBe('2026-12-23T10:00:00.000Z');
    expect(rec.policyVersion).toBe(POLICY_VERSION);
  });

  it('a pending record is saved but does not count as joined', () => {
    const store = createCredentialStore(memoryStorage());
    const pending = newPendingRecord({ username: 'hue_hunter', deckId: 'd' });
    expect(store.save(pending)).toBe(true);
    expect(store.get()?.pending).toBe(true);
    expect(store.joined()).toBeNull();
    store.update({ pending: false });
    expect(store.joined()?.username).toBe('hue_hunter');
  });

  it('notifies subscribers on save, update and clear', () => {
    const store = createCredentialStore(memoryStorage());
    let n = 0;
    const off = store.subscribe(() => n++);
    store.save({ ...newPendingRecord({ username: 'abc', deckId: 'd' }), pending: false });
    store.update({ rev: 4 });
    store.clear();
    expect(n).toBe(3);
    off();
    store.clear();
    expect(n).toBe(3);
  });

  it('clear forgets the record (deletion flow) and a fresh store sees nothing', () => {
    const storage = memoryStorage();
    const store = createCredentialStore(storage);
    store.save({ ...newPendingRecord({ username: 'abc', deckId: 'd' }), pending: false });
    store.clear();
    expect(store.get()).toBeNull();
    expect(storage.data.has(STORAGE_KEY)).toBe(false);
    expect(createCredentialStore(storage).joined()).toBeNull();
  });

  it('STORAGE FAILURE on write: save returns false and the player is not joined', () => {
    const store = createCredentialStore(memoryStorage({ failSet: true }));
    expect(store.save({ ...newPendingRecord({ username: 'abc', deckId: 'd' }), pending: false })).toBe(false);
    expect(store.joined()).toBeNull();
  });

  it('STORAGE FAILURE on read: not joined, no exception', () => {
    const store = createCredentialStore(memoryStorage({ failGet: true }));
    expect(store.get()).toBeNull();
    expect(store.joined()).toBeNull();
  });

  it('STORAGE FAILURE on remove: clear still forgets the in-memory copy and does not throw', () => {
    const storage = memoryStorage();
    const store = createCredentialStore(storage);
    store.save({ ...newPendingRecord({ username: 'abc', deckId: 'd' }), pending: false });
    storage.fail.failRemove = true;
    expect(() => store.clear()).not.toThrow();
    expect(store.joined()).toBeNull();
  });

  it('no storage at all (null): never joined', () => {
    const store = createCredentialStore(null);
    expect(store.save({ ...newPendingRecord({ username: 'abc', deckId: 'd' }), pending: false })).toBe(false);
    expect(store.joined()).toBeNull();
  });

  it('ignores corrupt or foreign data in the key', () => {
    for (const raw of ['not json', '{"v":2}', JSON.stringify({ v: 1, username: 'x' }), 'null', '[]']) {
      const storage = memoryStorage();
      storage.data.set(STORAGE_KEY, raw);
      expect(createCredentialStore(storage).joined()).toBeNull();
    }
  });
});
