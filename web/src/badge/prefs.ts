/**
 * The badge display name is remembered on this device only (localStorage 'hue.badge.v1'). Every access is wrapped in
 * try/catch: if storage fails the name is simply not remembered.
 */
export const BADGE_PREFS_KEY = 'hue.badge.v1';
export const MAX_DISPLAY_NAME = 40;

export function loadDisplayName(storage?: Pick<Storage, 'getItem'> | null): string {
  try {
    const s = storage === undefined ? globalThis.localStorage : storage;
    const raw = s?.getItem(BADGE_PREFS_KEY);
    if (!raw) return '';
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && typeof (parsed as { displayName?: unknown }).displayName === 'string') {
      return (parsed as { displayName: string }).displayName.slice(0, MAX_DISPLAY_NAME);
    }
  } catch {
    /* unreadable or blocked storage: no remembered name */
  }
  return '';
}

export function saveDisplayName(name: string, storage?: Pick<Storage, 'setItem'> | null): boolean {
  try {
    const s = storage === undefined ? globalThis.localStorage : storage;
    if (!s) return false;
    s.setItem(BADGE_PREFS_KEY, JSON.stringify({ v: 1, displayName: name.slice(0, MAX_DISPLAY_NAME) }));
    return true;
  } catch {
    return false;
  }
}
