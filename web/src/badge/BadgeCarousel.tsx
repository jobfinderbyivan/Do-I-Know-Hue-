/**
 * The style carousel (docs/DECISIONS.md section 2: "swipe the live-preview carousel to choose; swiping is not a tap").
 * Pure CSS scroll-snap does the swiping; the style closest to the centre of the strip IS the choice, so nothing needs
 * tapping. Left and right arrow keys move one style, and two arrow buttons help mouse users (they are extras, not
 * required). Every slide is the real live preview of that style with the player's real numbers.
 */
import { useCallback, useEffect, useRef, type KeyboardEvent, type ReactElement } from 'react';
import { BADGE_STYLES } from '@shared/index';
import { BADGE_PERSONALITY } from './render';
import './badge.css';

export interface CarouselSlide {
  id: string;
  svg: string;
}

export interface BadgeCarouselProps {
  slides: CarouselSlide[];
  index: number;
  onIndexChange: (i: number) => void;
}

function prefersReducedMotion(): boolean {
  try {
    return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}

export function BadgeCarousel({ slides, index, onIndexChange }: BadgeCarouselProps): ReactElement {
  const strip = useRef<HTMLDivElement>(null);
  const raf = useRef(0);
  const programmatic = useRef(false);

  const centerOf = (el: HTMLElement, i: number): number => {
    const child = el.children[i] as HTMLElement | undefined;
    return child ? child.offsetLeft + child.offsetWidth / 2 - el.clientWidth / 2 : 0;
  };

  const goTo = useCallback(
    (i: number, smooth = true) => {
      const el = strip.current;
      const clamped = Math.max(0, Math.min(slides.length - 1, i));
      onIndexChange(clamped);
      if (!el) return;
      programmatic.current = true;
      const left = centerOf(el, clamped);
      if (typeof el.scrollTo === 'function') el.scrollTo({ left, behavior: smooth && !prefersReducedMotion() ? 'smooth' : 'auto' });
      else el.scrollLeft = left;
      window.setTimeout(() => {
        programmatic.current = false;
      }, 450);
    },
    [slides.length, onIndexChange],
  );

  // Start centered on the current choice (first mount only; later changes come from scrolling).
  useEffect(() => {
    const el = strip.current;
    if (el) el.scrollLeft = centerOf(el, index);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onScroll = (): void => {
    if (programmatic.current) return;
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      const el = strip.current;
      if (!el) return;
      const mid = el.scrollLeft + el.clientWidth / 2;
      let best = 0;
      let bestDist = Infinity;
      Array.from(el.children).forEach((c, i) => {
        const child = c as HTMLElement;
        const d = Math.abs(child.offsetLeft + child.offsetWidth / 2 - mid);
        if (d < bestDist) {
          bestDist = d;
          best = i;
        }
      });
      if (best !== index) onIndexChange(best);
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      goTo(index + 1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      goTo(index - 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      goTo(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      goTo(slides.length - 1);
    }
  };

  const current = BADGE_STYLES[index];

  return (
    <section className="hue-carousel-wrap" aria-label="Badge styles">
      <div className="hue-carousel-stage">
        <button type="button" className="hue-arrow" data-dir="prev" aria-label="Previous style" disabled={index <= 0} onClick={() => goTo(index - 1)}>
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <div
          ref={strip}
          className="hue-carousel"
          role="group"
          aria-roledescription="carousel"
          aria-label="Badge styles. Swipe, or use the left and right arrow keys."
          tabIndex={0}
          onScroll={onScroll}
          onKeyDown={onKeyDown}
        >
          {slides.map((s, i) => (
            <div
              key={s.id}
              className="hue-slide"
              role="group"
              aria-roledescription="slide"
              aria-label={`${i + 1} of ${slides.length}: ${BADGE_STYLES[i]?.name ?? s.id}`}
              aria-current={i === index ? 'true' : undefined}
              data-active={i === index ? 'true' : undefined}
              // The SVG is produced by our own pure renderer, with every text escaped (toolkit.esc).
              dangerouslySetInnerHTML={{ __html: s.svg }}
            />
          ))}
        </div>
        <button type="button" className="hue-arrow" data-dir="next" aria-label="Next style" disabled={index >= slides.length - 1} onClick={() => goTo(index + 1)}>
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            <path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      <div className="hue-dots" aria-hidden="true">
        {slides.map((s, i) => (
          <i key={s.id} data-on={i === index ? 'true' : undefined} />
        ))}
      </div>
      <p className="hue-style-caption" aria-live="polite">
        <b>{current?.name}</b>
        <span>{current ? BADGE_PERSONALITY[current.id] : ''}</span>
      </p>
    </section>
  );
}
