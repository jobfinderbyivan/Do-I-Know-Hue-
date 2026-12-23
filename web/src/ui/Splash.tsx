import type { ReactElement } from 'react';

/** The calm screen shown while the deck and saved progress load (a fraction of a second on a repeat visit). */
export function Splash(): ReactElement {
  return (
    <div className="splash" data-testid="splash" role="status" aria-label="Loading colors">
      <div className="splash__ring" aria-hidden="true" />
    </div>
  );
}

export function LoadError({ onRetry }: { onRetry: () => void }): ReactElement {
  return (
    <div className="splash" data-testid="load-error" role="alert">
      <h1 className="splash__title">The colors did not load</h1>
      <p className="splash__text">Check your connection. Once the colors have loaded one time, the game also works offline.</p>
      <button type="button" className="splash__button" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}
