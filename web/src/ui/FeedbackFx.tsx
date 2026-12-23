/**
 * The feedback layer on top of a card (docs/DECISIONS.md section 10).
 *  - Correct: a ring ripples from the tapped pill outward (scale 0 to 2.2, opacity .5 to 0, 700 ms) and 12 small
 *    particles in tints of the card's own hue rise and fade (600 ms). Reduced motion: neither is drawn, but the
 *    wrapper stays (it carries the `feedback-correct` test id).
 *  - Wrong: a large caption "It is <name>" fades in over the stage (WrongCaption, drawn inside the stimulus area
 *    so that on a wide screen it sits in the stimulus column).
 * Ripple and particles are CSS keyframes on transform and opacity, so the browser runs them off the main thread.
 */
import type { ReactElement } from 'react';
import { m } from 'motion/react';
import { rngFromString } from '@shared/index';
import type { Origin } from '../game/session';
import { tintOf, type CssVars } from './colors';

export interface Particle {
  dx: number;
  dy: number;
  size: number;
  delay: number;
  /** How far toward white or black the tint goes, 0 to 1. */
  tint: number;
  /** Particles alternate light and dark tints of the card color, so some are visible on any card from black to white. */
  toward: 'white' | 'black';
}

export const PARTICLE_COUNT = 12;

/** Seeded, so the same answer always bursts the same way (and tests can count them). */
export function makeParticles(seed: string, count: number = PARTICLE_COUNT): Particle[] {
  const rng = rngFromString(seed);
  const out: Particle[] = [];
  for (let i = 0; i < count; i++) {
    // A fan that opens upward: -90 degrees plus or minus about 100 degrees.
    const angle = -Math.PI / 2 + (rng() - 0.5) * 1.75 * Math.PI * 0.62;
    const dist = 80 + rng() * 120;
    out.push({
      dx: Math.round(Math.cos(angle) * dist),
      dy: Math.round(Math.sin(angle) * dist) - 24,
      size: 6 + Math.round(rng() * 7),
      delay: Math.round(rng() * 90),
      tint: i % 2 === 0 ? 0.45 + rng() * 0.35 : 0.3 + rng() * 0.3,
      toward: i % 2 === 0 ? 'white' : 'black',
    });
  }
  return out;
}

/** The large wrong-answer caption "It is <name>" (section 10). */
export function WrongCaption({ name, reduced }: { name: string; reduced: boolean }): ReactElement {
  return (
    <m.p
      className="caption"
      data-testid="feedback-wrong"
      data-motion-kind="wrong"
      aria-hidden="true"
      initial={{ opacity: 0, y: reduced ? 0 : 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduced ? 0.15 : 0.32, delay: reduced ? 0 : 0.18, ease: [0.2, 0.8, 0.2, 1] }}
    >
      <span className="caption__lead">It is</span>
      {name}
    </m.p>
  );
}

export interface FeedbackFxProps {
  hex: string;
  /** Centre of the tapped pill (null for a keyboard answer without a measurable pill). */
  origin: Origin | null;
  reduced: boolean;
  seed: string;
}

/** Ripple and particles for a correct answer. */
export function FeedbackFx({ hex, origin, reduced, seed }: FeedbackFxProps): ReactElement {
  const x = origin?.x ?? 0;
  const y = origin?.y ?? 0;
  const d = Math.round(Math.min(Math.max(origin?.w ?? 220, 160), 300) * 0.72);
  const particles = reduced || !origin ? [] : makeParticles(seed);
  return (
    <div className="fx" data-testid="feedback-correct" data-motion-kind="correct">
      {!reduced && origin && (
        <span className="fx__ripple" data-testid="fx-ripple" style={{ width: d, height: d, left: x - d / 2, top: y - d / 2 }} />
      )}
      {particles.map((p, i) => (
        <span
          key={i}
          className="fx__particle"
          data-testid="fx-particle"
          style={
            {
              left: x - p.size / 2,
              top: y - p.size / 2,
              width: p.size,
              height: p.size,
              background: tintOf(hex, p.tint, p.toward),
              animationDelay: `${p.delay}ms`,
              '--dx': `${p.dx}px`,
              '--dy': `${p.dy}px`,
            } as CssVars
          }
        />
      ))}
    </div>
  );
}
