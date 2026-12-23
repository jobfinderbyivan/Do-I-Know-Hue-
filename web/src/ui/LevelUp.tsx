/**
 * Level-up celebration (docs/DECISIONS.md section 10): a short full-screen moment, confetti in the deck's own
 * colors, 2.5 s, dismisses itself, never asks for a tap (pointer-events: none). Reduced motion: the card fades in
 * and out and no confetti falls.
 */
import { useMemo, type ReactElement } from 'react';
import { m } from 'motion/react';
import { rngFromString, type Deck } from '@shared/index';
import { LEVEL_COPY } from '../game/a11y';
import type { Celebration } from '../game/session';
import type { CssVars } from './colors';

export const CONFETTI_COUNT = 44;

export interface ConfettiPiece {
  /** Fill color: a card color of the deck. */
  c: string;
  /** Horizontal travel, in vw (negative: left). */
  x: number;
  /** Start position along the width, in percent. */
  left: number;
  w: number;
  h: number;
  /** Rise height in vh (negative: up) and fall distance in vh. */
  up: number;
  fall: number;
  d: number;
  t: number;
  r: number;
}

/** Pieces colored from random cards of the deck (seeded by the celebration key, so tests are stable). */
export function makeConfetti(deck: Deck, seed: string, count: number = CONFETTI_COUNT): ConfettiPiece[] {
  const rng = rngFromString(seed);
  const out: ConfettiPiece[] = [];
  for (let i = 0; i < count; i++) {
    const card = deck.cards[Math.floor(rng() * deck.cards.length)];
    out.push({
      c: `#${card?.hex ?? 'ffffff'}`,
      left: 50 + Math.round((rng() - 0.5) * 16),
      x: Math.round((rng() - 0.5) * 92),
      up: -Math.round(14 + rng() * 30),
      fall: Math.round(38 + rng() * 40),
      w: 6 + Math.round(rng() * 7),
      h: 10 + Math.round(rng() * 10),
      d: Math.round(rng() * 260),
      t: 1900 + Math.round(rng() * 500),
      r: Math.round((rng() - 0.5) * 900),
    });
  }
  return out;
}

export interface LevelUpProps {
  celebration: Celebration;
  deck: Deck;
  reduced: boolean;
}

export function LevelUp({ celebration, deck, reduced }: LevelUpProps): ReactElement {
  const copy = LEVEL_COPY[celebration.level];
  const pieces = useMemo(() => (reduced ? [] : makeConfetti(deck, `level-${celebration.level}-${celebration.key}`)), [deck, celebration, reduced]);
  return (
    <m.div
      className="celebrate"
      data-testid="level-up"
      data-level={celebration.level}
      role="img"
      aria-label={`Level ${celebration.level} reached: ${copy.name}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reduced ? 0.15 : 0.4, ease: 'easeOut' }}
    >
      {pieces.map((p, i) => (
        <span
          key={i}
          className="confetti"
          style={{ left: `${p.left}%`, '--c': p.c, '--x': `${p.x}vw`, '--up': `${p.up}vh`, '--fall': `${p.fall}vh`, '--w': `${p.w}px`, '--h': `${p.h}px`, '--d': `${p.d}ms`, '--t': `${p.t}ms`, '--r': `${p.r}deg` } as CssVars}
        />
      ))}
      <m.div
        className="celebrate__card"
        initial={{ opacity: 0, y: reduced ? 0 : 18, scale: reduced ? 1 : 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: 'spring', stiffness: 260, damping: 22, delay: reduced ? 0 : 0.1 }}
      >
        <p className="celebrate__eyebrow">Level {celebration.level}</p>
        <h2 className="celebrate__title">{copy.name}</h2>
        <p className="celebrate__line">{copy.line}</p>
      </m.div>
    </m.div>
  );
}
