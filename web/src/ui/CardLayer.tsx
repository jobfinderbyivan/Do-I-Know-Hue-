/**
 * One card = one full-viewport layer: the true color, the soft lightening and grain (CSS), the first-run hint,
 * the lightness hint, the wrong-answer caption, the frosted pills and the feedback layer.
 *
 * The next card is a second layer stacked on top whose clip-path grows from the tapped pill (circular reveal,
 * 450 ms, cubic-bezier(.2,.8,.2,1)); when it finishes, the old layer unmounts and the new one stays mounted (same
 * React key), so nothing flickers. Under prefers-reduced-motion the reveal is a 150 ms cross-fade instead.
 */
import { useLayoutEffect, useMemo, useRef, type ReactElement } from 'react';
import { AnimatePresence, animate, m } from 'motion/react';
import type { Question } from '@shared/index';
import type { Phase } from '../game/machine';
import { pillsFor, pillState } from '../game/pills';
import type { Origin } from '../game/session';
import { REDUCED_FADE_MS, REVEAL_EASE } from '../game/timing';
import { AnswerPill } from './AnswerPill';
import { lightnessWord, stageVars, type CssVars } from './colors';
import { FeedbackFx, WrongCaption } from './FeedbackFx';

export type LayerRole = 'current' | 'incoming';

export interface CardLayerProps {
  question: Question;
  role: LayerRole;
  phase: Phase;
  picked: number | null;
  correctIndex: number | null;
  /** The reveal's origin (incoming layer) and the ripple's origin (current layer). */
  origin: Origin | null;
  reduced: boolean;
  revealMs: number;
  showHint: boolean;
  lightnessHint: boolean;
  /** True when this card can take an answer right now (current layer, not done). */
  interactive: boolean;
  onAnswer: (index: number, origin: Origin) => void;
}

/** Radius that reaches the farthest corner from (x, y), so the circle ends up covering the whole viewport. */
export function revealRadius(x: number, y: number, width: number, height: number): number {
  const dx = Math.max(x, width - x);
  const dy = Math.max(y, height - y);
  return Math.ceil(Math.hypot(dx, dy)) + 2;
}

const clipAt = (r: number, o: Origin): string => `circle(${r}px at ${Math.round(o.x)}px ${Math.round(o.y)}px)`;

export function CardLayer(props: CardLayerProps): ReactElement {
  const { question, role, phase, picked, correctIndex, origin, reduced, revealMs, showHint, lightnessHint, interactive, onAnswer } = props;
  const ref = useRef<HTMLDivElement>(null);
  const vars = useMemo(() => stageVars(question.hex), [question.hex]);
  const pills = useMemo(() => pillsFor(question), [question]);
  const incoming = role === 'incoming';
  const correctName = question.options[question.correctIndex]?.name ?? '';

  // The reveal. useLayoutEffect so the first frame already has the clip applied (no flash of the full card).
  useLayoutEffect(() => {
    if (!incoming) return;
    const el = ref.current;
    if (!el) return;
    if (reduced || !origin) {
      const fade = animate(el, { opacity: [0, 1] }, { duration: (reduced ? REDUCED_FADE_MS : revealMs) / 1000, ease: 'easeOut' });
      return () => fade.stop();
    }
    const r = revealRadius(origin.x, origin.y, window.innerWidth, window.innerHeight);
    const reveal = animate(el, { clipPath: [clipAt(0, origin), clipAt(r, origin)] }, { duration: revealMs / 1000, ease: REVEAL_EASE });
    return () => reveal.stop();
    // The reveal runs once, when this layer mounts as the incoming card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The stage "breathes" on a correct answer: scale 1, 1.03, 1 with a spring (stiffness 260, damping 18).
  const breathe = role === 'current' && phase === 'feedback-correct' && !reduced;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!breathe || !el) return;
    const spring = { type: 'spring', stiffness: 260, damping: 18 } as const;
    // The way back is critically damped (2 * sqrt(260) = 32.2) so the card never shrinks below the viewport edge.
    const settle = { type: 'spring', stiffness: 260, damping: 33 } as const;
    const up = animate(el, { scale: 1.03 }, spring);
    let down: ReturnType<typeof animate> | null = null;
    const timer = setTimeout(() => {
      down = animate(el, { scale: 1 }, settle);
    }, 170);
    return () => {
      clearTimeout(timer);
      up.stop();
      down?.stop();
      el.style.transform = '';
    };
  }, [breathe]);

  const style: CssVars = { ...vars };
  if (incoming) {
    if (reduced || !origin) style.opacity = 0;
    else style.clipPath = clipAt(0, origin);
  }

  return (
    <div
      ref={ref}
      className={`layer layer--${role}`}
      style={style}
      data-testid={interactive ? 'card' : undefined}
      data-card-id={question.cardId}
      data-hex={question.hex}
      aria-hidden={interactive ? undefined : true}
    >
      <div className="layer__body">
        <div className="stimulus">
          <AnimatePresence>
            {showHint && interactive && phase === 'idle' && (
              <m.p
                key="hint"
                className="hint"
                data-testid="hint"
                exit={{ opacity: 0, transition: { duration: 0.15 } }}
              >
                Tap the name of this color
              </m.p>
            )}
          </AnimatePresence>
          {role === 'current' && phase === 'feedback-wrong' && <WrongCaption name={correctName} reduced={reduced} />}
        </div>
        {lightnessHint && interactive && (
          <p className="lightness" data-testid="lightness-hint">
            {lightnessWord(question.hex)}
          </p>
        )}
        <ol className="pills" aria-label="Color names">
          {pills.map((pill) => (
            <AnswerPill
              key={pill.id}
              pill={pill}
              state={interactive || role === 'current' ? pillState(phase, pill.index, picked, correctIndex) : 'idle'}
              interactive={interactive}
              reduced={reduced}
              baseDelay={incoming ? 0.06 : 0.02}
              wrongFeedback={phase === 'feedback-wrong' || (picked !== null && picked !== correctIndex)}
              onAnswer={onAnswer}
            />
          ))}
        </ol>
      </div>
      {role === 'current' && phase === 'feedback-correct' && (
        <FeedbackFx hex={question.hex} origin={origin} reduced={reduced} seed={`${question.cardId}:fx`} />
      )}
    </div>
  );
}

