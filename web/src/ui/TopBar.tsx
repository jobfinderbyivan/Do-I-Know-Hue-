/**
 * The top strip (docs/DECISIONS.md section 10): a hair-thin progress arc for today's session and ONE small stats
 * icon. The arc is one SVG path drawn twice; the filled copy is revealed with clip-path (so it animates cheaply).
 */
import type { ReactElement } from 'react';
import { StatsIcon } from './Icons';
import type { CssVars } from './colors';

export interface TopBarProps {
  done: number;
  total: number;
  onStats: () => void;
  statsRef?: React.Ref<HTMLButtonElement>;
}

const ARC = 'M3 15 Q74 -5 145 15';

export function TopBar({ done, total, onStats, statsRef }: TopBarProps): ReactElement {
  const fraction = total > 0 ? Math.min(1, done / total) : 0;
  return (
    <header className="topbar">
      <div
        className="arc"
        role="progressbar"
        aria-label="Today's colors"
        aria-valuemin={0}
        aria-valuemax={Math.max(total, 1)}
        aria-valuenow={Math.min(done, Math.max(total, 1))}
        aria-valuetext={total > 0 ? `${done} of ${total} colors today` : 'No colors left today'}
        data-testid="progress-arc"
        style={{ gridColumn: 2, '--progress': fraction.toFixed(4) } as CssVars}
      >
        <svg viewBox="0 0 148 18" className="arc__track" aria-hidden="true">
          <path d={ARC} />
        </svg>
        <svg viewBox="0 0 148 18" className="arc__fill" aria-hidden="true">
          <path d={ARC} />
        </svg>
      </div>
      <button ref={statsRef} type="button" className="icon-button" data-testid="stats-button" aria-label="Open stats" aria-haspopup="dialog" onClick={onStats}>
        <StatsIcon />
      </button>
    </header>
  );
}
