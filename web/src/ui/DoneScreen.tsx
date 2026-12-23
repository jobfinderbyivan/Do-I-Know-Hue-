/**
 * "Done for today" (docs/DECISIONS.md section 10, "Session end"): the last color dissolves into a calm gradient,
 * then the text, how many colors return tomorrow, the next milestone as a ring, and one optional button.
 * Milestones are shown here and in the stats sheet only (no toasts).
 */
import { useMemo, type ReactElement } from 'react';
import { m } from 'motion/react';
import { formatCount } from '@shared/index';
import type { DaySummary } from '../game/session';
import { REDUCED_FADE_MS } from '../game/timing';
import type { CssVars } from './colors';
import { Ring } from './Ring';

/** Builds the calm gradient from up to three card colors, each darkened toward the ink so white text always reads. */
export function calmGradient(colors: string[]): string {
  const base = '#14121c';
  const mix = (hex: string, pct: number): string => `color-mix(in oklab, #${hex} ${pct}%, ${base})`;
  const a = colors[0] ?? '5b4a8a';
  const b = colors[1] ?? a;
  const c = colors[2] ?? b;
  return [
    `radial-gradient(ellipse 120% 80% at 12% 0%, ${mix(a, 40)}, transparent 62%)`,
    `radial-gradient(ellipse 110% 80% at 100% 18%, ${mix(b, 34)}, transparent 60%)`,
    `radial-gradient(ellipse 120% 90% at 40% 110%, ${mix(c, 38)}, transparent 62%)`,
    base,
  ].join(', ');
}

export interface DoneScreenProps {
  summary: DaySummary;
  reduced: boolean;
  onMore: () => void;
}

export function DoneScreen({ summary, reduced, onMore }: DoneScreenProps): ReactElement {
  const background = useMemo(() => calmGradient(summary.colors), [summary.colors]);
  const ms = summary.milestone;
  const fraction = ms && ms.target > 0 ? ms.current / ms.target : 0;
  return (
    <m.section
      className="done"
      data-testid="done-screen"
      aria-labelledby="done-title"
      style={{ '--done-bg': background } as CssVars}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reduced ? REDUCED_FADE_MS / 1000 : 0.7, ease: 'easeOut' }}
    >
      <div className="done__inner">
        <h1 className="done__title" id="done-title">
          Done for today
        </h1>
        <p className="done__lead" data-testid="done-tomorrow">
          {summary.tomorrow > 0 ? (
            <>
              <strong>{formatCount(summary.tomorrow)}</strong> {summary.tomorrow === 1 ? 'color returns' : 'colors return'} tomorrow.
            </>
          ) : (
            <>Fresh colors wait for you tomorrow.</>
          )}
        </p>
        {summary.colors.length > 0 && (
          <div className="done__dots" aria-hidden="true">
            {summary.colors.map((hex, i) => (
              <span key={`${hex}-${i}`} className="done__dot" style={{ background: `#${hex}` }} />
            ))}
          </div>
        )}
        {ms && (
          <div className="done__milestone" data-testid="done-milestone">
            <Ring fraction={fraction} size={132} stroke={6} label={`${ms.label}: ${ms.current} of ${ms.target}`}>
              <span className="ring__number">{formatCount(ms.current)}</span>
              <span className="ring__of">of {formatCount(ms.target)}</span>
            </Ring>
            <p className="done__ring-label">Next milestone: {ms.label}</p>
          </div>
        )}
        {summary.canMore && (
          <button type="button" className="more-button" data-testid="learn-more" onClick={onMore}>
            Learn 10 more
          </button>
        )}
      </div>
    </m.section>
  );
}
