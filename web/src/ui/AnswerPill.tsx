/**
 * One frosted-glass answer pill (docs/DECISIONS.md sections 3 and 10). Its picture during feedback follows from
 * `pillState`; motion animates only transform and opacity (the solid fill and the pulsing outline are opacity
 * layers, the check and cross are 26 px SVG strokes).
 */
import type { ReactElement } from 'react';
import { m, type Variants } from 'motion/react';
import type { PillModel, PillState } from '../game/pills';
import { PILL_STAGGER_S, REVEAL_EASE } from '../game/timing';
import type { Origin } from '../game/session';
import { FeedbackIcon } from './Icons';

interface PillCustom {
  index: number;
  reduced: boolean;
  /** Extra delay so a card that arrives during the reveal slides in as the circle passes. */
  baseDelay: number;
  wrongFeedback: boolean;
}

/** 3 swings of 10 px in 320 ms (section 10). */
const SHAKE_X = [0, -10, 10, -10, 10, -10, 10, 0];

const variants: Variants = {
  enter: (c: PillCustom) => ({ opacity: 0, y: c.reduced ? 0 : 18 }),
  idle: (c: PillCustom) => ({
    opacity: 1,
    y: 0,
    x: 0,
    scale: 1,
    transition: { delay: c.reduced ? 0 : c.baseDelay + c.index * PILL_STAGGER_S, duration: c.reduced ? 0.15 : 0.38, ease: REVEAL_EASE },
  }),
  'picked-correct': { opacity: 1, y: 0, x: 0, scale: 1, transition: { duration: 0.16 } },
  'picked-wrong': (c: PillCustom) =>
    c.reduced
      ? { opacity: 0.62, y: 0, x: 0, scale: 1, transition: { duration: 0.15 } }
      : { opacity: 0.62, y: 0, scale: 1, x: SHAKE_X, transition: { x: { duration: 0.32, ease: 'linear' }, opacity: { duration: 0.2 } } },
  'reveal-correct': (c: PillCustom) => ({ opacity: 1, y: 0, x: 0, scale: c.reduced ? 1 : 1.03, transition: { duration: 0.26, ease: REVEAL_EASE } }),
  dim: (c: PillCustom) => ({
    opacity: c.wrongFeedback ? 0.3 : 0.25,
    y: c.reduced || c.wrongFeedback ? 0 : 8,
    x: 0,
    scale: 1,
    transition: { duration: 0.26, ease: REVEAL_EASE },
  }),
};

export interface AnswerPillProps {
  pill: PillModel;
  state: PillState;
  /** Only the card the player can answer has test ids and takes taps. */
  interactive: boolean;
  reduced: boolean;
  baseDelay: number;
  wrongFeedback: boolean;
  onAnswer: (index: number, origin: Origin) => void;
}

export function AnswerPill({ pill, state, interactive, reduced, baseDelay, wrongFeedback, onAnswer }: AnswerPillProps): ReactElement {
  const custom: PillCustom = { index: pill.index, reduced, baseDelay, wrongFeedback };
  return (
    <li>
      <m.button
        type="button"
        className="pill"
        data-state={state}
        data-name={pill.name}
        aria-label={pill.name}
        data-testid={interactive ? `answer-${pill.index + 1}` : undefined}
        data-correct-pill={state === 'picked-correct' || state === 'reveal-correct' ? 'true' : undefined}
        aria-keyshortcuts={interactive ? pill.hotkey : undefined}
        tabIndex={interactive ? 0 : -1}
        custom={custom}
        variants={variants}
        initial="enter"
        animate={state}
        whileTap={interactive && state === 'idle' ? { scale: 0.975 } : undefined}
        onClick={(event) => {
          if (!interactive) return;
          const r = event.currentTarget.getBoundingClientRect();
          onAnswer(pill.index, { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height });
        }}
      >
        {/*
          The solid fill carries its own inverted copy of the label (drawn by CSS from data-name, so the name is in the
          page text only once) and the check, so the text swap fades together with the fill (opacity only).
        */}
        <span className="pill__fill" aria-hidden="true" data-name={pill.name}>
          {state === 'picked-correct' && <FeedbackIcon kind="check" />}
        </span>
        <span className="pill__ring" aria-hidden="true" />
        <span className="pill__key" aria-hidden="true" data-key={pill.hotkey} />
        {state === 'reveal-correct' && <FeedbackIcon kind="check" />}
        {state === 'picked-wrong' && <FeedbackIcon kind="cross" />}
        <span className="pill__label">{pill.name}</span>
      </m.button>
    </li>
  );
}
