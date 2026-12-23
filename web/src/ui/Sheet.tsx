/**
 * Sheet primitive for the stats and credits sheets: a dialog that slides up (transform and opacity only),
 * closes on Escape, on the backdrop and on the close button, keeps focus inside while open and gives it back to
 * the element that opened it. Text sizes and the 44 px close target follow WCAG 2.2 AA.
 */
import { useEffect, useId, useRef, type ReactElement, type ReactNode } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { CloseIcon } from './Icons';

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  testId: string;
  children: ReactNode;
  reduced: boolean;
  /** Two columns on wide screens (the stats sheet). */
  wide?: boolean;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';

export function Sheet({ open, onClose, title, testId, children, reduced, wide = false }: SheetProps): ReactElement {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    const focusTimer = setTimeout(() => panel.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus({ preventScroll: true }), 30);
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !panel.current) return;
      const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (items.length === 0) return;
      const first = items[0] as HTMLElement;
      const last = items[items.length - 1] as HTMLElement;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener('keydown', onKey, true);
      if (opener.current instanceof HTMLElement && document.contains(opener.current)) opener.current.focus({ preventScroll: true });
    };
  }, [open, onClose]);

  const d = reduced ? 0.15 : 0.34;
  return (
    <AnimatePresence>
      {open && (
        <>
          <m.div key="backdrop" className="sheet-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: d }} onClick={onClose} />
          <div key="wrap" className="sheet-wrap">
            <m.div
              ref={panel}
              className={wide ? 'sheet sheet--wide' : 'sheet'}
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
              data-testid={testId}
              initial={reduced ? { opacity: 0 } : { y: '100%' }}
              animate={reduced ? { opacity: 1 } : { y: 0 }}
              exit={reduced ? { opacity: 0 } : { y: '100%' }}
              transition={{ duration: d, ease: [0.2, 0.8, 0.2, 1] }}
            >
              <div className="sheet__header">
                <h2 className="sheet__title" id={titleId}>
                  {title}
                </h2>
                <button type="button" className="sheet__close" aria-label={`Close ${title}`} data-testid={`${testId}-close`} data-autofocus onClick={onClose}>
                  <CloseIcon />
                </button>
              </div>
              <div className="sheet__body">{children}</div>
            </m.div>
          </div>
        </>
      )}
    </AnimatePresence>
  );
}
