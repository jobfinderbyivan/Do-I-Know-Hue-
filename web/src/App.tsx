import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { bootGame, type Booted } from './boot';
import { Shell } from './ui/Shell';
import { LoadError, Splash } from './ui/Splash';

type BootState = { status: 'loading' } | { status: 'error' } | ({ status: 'ready' } & Booted);

/**
 * One boot per page load. React StrictMode runs effects twice in development; booting twice would build two game
 * sessions and leave `window.__hue` pointing at the one that is not on screen. Sharing one promise avoids that.
 * `retry` (after a failed load) clears it.
 */
let booting: Promise<Booted> | null = null;
function bootOnce(): Promise<Booted> {
  booting ??= bootGame().catch((error: unknown) => {
    booting = null; // allow a retry after a failed load
    throw error;
  });
  return booting;
}

export function App(): ReactElement {
  const [state, setState] = useState<BootState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    bootOnce().then(
      (booted) => {
        if (!cancelled) setState({ status: 'ready', ...booted });
      },
      () => {
        if (!cancelled) setState({ status: 'error' });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  if (state.status === 'error') return <LoadError onRetry={retry} />;
  if (state.status === 'loading') return <Splash />;
  return <Shell session={state.session} deck={state.deck} />;
}
