// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FeedbackFx, makeParticles, PARTICLE_COUNT } from './FeedbackFx';
import { calmGradient } from './DoneScreen';
import { revealRadius } from './CardLayer';
import { lightnessWord, stageColors } from './colors';
import { makeConfetti } from './LevelUp';
import { contrastRatio } from '@shared/index';
import { realDeck } from '../test-support';

afterEach(cleanup);

describe('feedback effects', () => {
  it('12 seeded particles, the same every time for the same seed', () => {
    expect(PARTICLE_COUNT).toBe(12);
    const a = makeParticles('card:fx');
    expect(a).toHaveLength(12);
    expect(makeParticles('card:fx')).toEqual(a);
    expect(makeParticles('other:fx')).not.toEqual(a);
    expect(a.every((p) => p.dy < 0)).toBe(true); // they rise
  });

  it('full motion: ripple and particles; reduced motion: only the wrapper', () => {
    const origin = { x: 100, y: 200, w: 300, h: 56 };
    const { unmount } = render(<FeedbackFx hex="ff0000" origin={origin} reduced={false} seed="s" />);
    expect(screen.getByTestId('feedback-correct')).toBeTruthy();
    expect(screen.getAllByTestId('fx-particle')).toHaveLength(12);
    expect(screen.getAllByTestId('fx-ripple')).toHaveLength(1);
    unmount();
    render(<FeedbackFx hex="ff0000" origin={origin} reduced={true} seed="s" />);
    expect(screen.getByTestId('feedback-correct')).toBeTruthy();
    expect(screen.queryAllByTestId('fx-particle')).toHaveLength(0);
    expect(screen.queryAllByTestId('fx-ripple')).toHaveLength(0);
  });
});

describe('stage colors', () => {
  it('text on the stage has at least 4.5:1 contrast on every basic color and on 200 deck colors', () => {
    const { deck } = realDeck();
    const sample = [...deck.cards.slice(0, 11), ...deck.cards.filter((_, i) => i % 22 === 0)];
    for (const c of sample) {
      const s = stageColors(c.hex);
      expect(contrastRatio(s.bg, s.fg), `${c.name} ${c.hex}`).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('lightness words span the range', () => {
    expect(lightnessWord('000000')).toBe('Very dark');
    expect(lightnessWord('ffffff')).toBe('Very light');
    expect(lightnessWord('808080')).toBe('Medium');
  });
});

describe('reveal and celebration helpers', () => {
  it('revealRadius reaches the farthest corner', () => {
    expect(revealRadius(0, 0, 300, 400)).toBeGreaterThanOrEqual(500);
    expect(revealRadius(150, 400, 300, 400)).toBeGreaterThanOrEqual(Math.hypot(150, 400));
  });
  it('confetti is colored from the deck and seeded', () => {
    const { deck } = realDeck();
    const pieces = makeConfetti(deck, 'level-1-1');
    expect(pieces).toHaveLength(44);
    const hexes = new Set(deck.cards.map((c) => `#${c.hex}`));
    expect(pieces.every((p) => hexes.has(p.c))).toBe(true);
    expect(makeConfetti(deck, 'level-1-1')).toEqual(pieces);
  });
  it('calm gradient uses the given colors and falls back for none', () => {
    expect(calmGradient(['ff0000', '00ff00', '0000ff'])).toMatch(/#ff0000/);
    expect(calmGradient([])).toMatch(/radial-gradient/);
  });
});
