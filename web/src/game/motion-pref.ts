/**
 * prefers-reduced-motion as a React hook (docs/DECISIONS.md section 10, "Reduced motion"). Written on top of
 * matchMedia so it is easy to fake in tests; the animations read it through `data-motion` on the app root.
 */

import { useSyncExternalStore } from 'react';

const QUERY = '(prefers-reduced-motion: reduce)';

export function prefersReducedMotion(win: Pick<Window, 'matchMedia'> | undefined = typeof window === 'undefined' ? undefined : window): boolean {
  if (!win || typeof win.matchMedia !== 'function') return false;
  return win.matchMedia(QUERY).matches;
}

function subscribe(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => undefined;
  const mq = window.matchMedia(QUERY);
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}

export function useReducedMotionPreference(): boolean {
  return useSyncExternalStore(subscribe, () => prefersReducedMotion(), () => false);
}
