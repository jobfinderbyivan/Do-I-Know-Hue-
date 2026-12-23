/**
 * Bottom sheet used by the leaderboard and the badge studio (docs/DECISIONS.md section 10 and the accessibility
 * rules): a modal dialog with a labelled title, a focus trap, Escape to close, and focus returned to whatever opened it.
 *
 * Shortcuts: keydown events inside the sheet stop propagating, so typing digits in the username field can never
 * reach the game shell's 1 to 4 answer shortcuts (section 2 says the keys 1 to 4 answer a card).
 *
 * Styling uses CSS custom properties from the game shell (tokens.css) with fallbacks, so the sheet also works alone.
 */
import { useEffect, useId, useRef, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './social.css';

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  /** Extra class on the dialog element. */
  className?: string;
  /** Optional controls shown in the header, left of the close button. */
  actions?: ReactNode;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Sheet({ open, onClose, title, children, className, actions }: SheetProps): ReactElement | null {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  // The latest onClose lives in a ref so a parent that passes a new function on every render does not re-run the focus
  // effect below (which would pull focus out of the username field on each keystroke).
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return undefined;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus({ preventScroll: true });
    const onDocKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    document.addEventListener('keydown', onDocKey);
    return () => {
      document.removeEventListener('keydown', onDocKey);
      opener?.focus?.({ preventScroll: true });
    };
  }, [open]);

  if (!open) return null;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    e.stopPropagation(); // keep typed digits away from the game shell's shortcuts
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const root = dialogRef.current;
    if (!root) return;
    // (No offsetParent test: it is null for everything in jsdom, and nothing in these sheets is display:none.)
    const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.closest('[hidden], [inert]') === null);
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) {
      e.preventDefault();
      root.focus();
      return;
    }
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === root)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <div className="hue-sheet-root" data-hue-sheet="">
      <div className="hue-sheet-backdrop" onClick={onClose} aria-hidden="true" />
      <div
        ref={dialogRef}
        className={`hue-sheet${className ? ` ${className}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div className="hue-sheet-grab" aria-hidden="true" />
        <header className="hue-sheet-head">
          <h2 id={titleId} className="hue-sheet-title">
            {title}
          </h2>
          <div className="hue-head-actions">
            {actions}
            <button type="button" className="hue-icon-btn" aria-label="Close" onClick={onClose}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </header>
        <div className="hue-spectrum-bar" aria-hidden="true" />
        {children}
      </div>
    </div>,
    document.body,
  );
}
