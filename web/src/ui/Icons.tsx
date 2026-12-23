import type { ReactElement } from 'react';

/** The one stats icon: three rising bars. */
export function StatsIcon(): ReactElement {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M6 19v-6" />
      <path d="M12 19V5" />
      <path d="M18 19v-9" />
    </svg>
  );
}

export function CloseIcon(): ReactElement {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

export function ChevronIcon(): ReactElement {
  return (
    <svg className="row__chevron" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M9 5l7 7-7 7" />
    </svg>
  );
}

/** Check and cross for the answer pills. `pathLength="1"` lets one CSS rule draw both on (section 10). */
export function FeedbackIcon({ kind }: { kind: 'check' | 'cross' }): ReactElement {
  return (
    <svg className="pill__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" data-icon={kind}>
      {kind === 'check' ? (
        <path d="M5 12.5l4.6 4.6L19 7.4" pathLength="1" />
      ) : (
        <>
          <path d="M6.5 6.5l11 11" pathLength="1" />
          <path d="M17.5 6.5l-11 11" pathLength="1" />
        </>
      )}
    </svg>
  );
}
