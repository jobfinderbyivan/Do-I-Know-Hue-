/** A static progress ring. The arc length is `stroke-dasharray` on a path of length 100, never animated. */
import type { ReactElement, ReactNode } from 'react';
import { formatCount } from '@shared/index';
import type { CssVars } from './colors';

export interface RingProps {
  /** 0 to 1 */
  fraction: number;
  size: number;
  stroke?: number;
  color?: string;
  children?: ReactNode;
  label?: string;
}

export function Ring({ fraction, size, stroke = 7, color, children, label }: RingProps): ReactElement {
  const f = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
  const r = 50 - stroke / 2;
  return (
    <div className="ring" style={{ '--ring-size': `${size}px`, ...(color ? { '--ring-color': color } : {}) } as CssVars} role="img" aria-label={label}>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle className="ring__track" cx="50" cy="50" r={r} strokeWidth={stroke} />
        {f > 0 && (
          <circle className="ring__value" cx="50" cy="50" r={r} strokeWidth={stroke} pathLength={100} strokeDasharray={`${(f * 100).toFixed(2)} 100`} />
        )}
      </svg>
      {children && <div className="ring__center">{children}</div>}
    </div>
  );
}

export function countLabel(n: number, of: number): string {
  return `${formatCount(n)} of ${formatCount(of)}`;
}
