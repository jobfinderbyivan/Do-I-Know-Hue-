// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameSession } from '../game/session';
import { Shell } from './Shell';
import { realDeck, SpyStore } from '../test-support';

const DAY = '2026-03-10';

function stubMatchMedia(reduce: boolean): void {
  window.matchMedia = ((query: string) => ({
    matches: reduce && query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function mount(opts: { reduced?: boolean } = {}) {
  stubMatchMedia(opts.reduced ?? false);
  const { deck, quiz } = realDeck();
  const session = new GameSession({ deck, quiz, saved: null, store: new SpyStore(), getToday: () => DAY, reducedMotion: opts.reduced ?? false });
  const view = render(<Shell session={session} deck={deck} />);
  return { session, deck, view };
}

const phase = (): string | null => screen.getByTestId('stage').getAttribute('data-phase');
const live = (): string => screen.getByTestId('live-region').textContent ?? '';
const advance = (ms: number): void => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};
const pillFor = (index: number): HTMLElement => screen.getByTestId(`answer-${index + 1}`);

describe('Shell (the whole game screen, real session, fake timers)', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] }));
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('shows the first card at once: stage, hint, three pills, no extra buttons (zero taps to the first card)', () => {
    mount();
    expect(phase()).toBe('idle');
    expect(screen.getByTestId('hint').textContent).toBe('Tap the name of this color');
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('data-testid'))).toEqual(['answer-1', 'answer-2', 'answer-3', 'stats-button']);
    expect(screen.getByTestId('stats-button')).toBeTruthy();
    expect(screen.queryByText(/next|flip|confirm/i)).toBeNull();
  });

  it('correct tap: feedback-correct with an icon, a spoken "Correct", ripple and 12 particles; then auto-advance', () => {
    const { session } = mount();
    const q = session.getActiveQuestion()!;
    fireEvent.click(pillFor(q.correctIndex));
    expect(phase()).toBe('feedback-correct');
    expect(live()).toBe('Correct');
    expect(pillFor(q.correctIndex).getAttribute('data-state')).toBe('picked-correct');
    expect(pillFor(q.correctIndex).querySelector('svg[data-icon="check"]')).not.toBeNull();
    expect(screen.getByTestId('feedback-correct')).toBeTruthy();
    expect(screen.getAllByTestId('fx-particle')).toHaveLength(12);
    expect(screen.getAllByTestId('fx-ripple')).toHaveLength(1);
    advance(749);
    expect(phase()).toBe('feedback-correct');
    advance(1);
    expect(phase()).toBe('advancing');
    advance(450);
    expect(phase()).toBe('idle');
    expect(screen.queryByTestId('hint')).toBeNull(); // the hint is gone after the first answer
    expect(screen.getByTestId('stage').getAttribute('data-card-id')).not.toBe(q.cardId);
  });

  it('wrong tap: dashed cross pill, right pill revealed, big caption, spoken "Not quite. It is ..."; 1,600 ms hold', () => {
    const { session, deck } = mount();
    const q = session.getActiveQuestion()!;
    const wrong = (q.correctIndex + 1) % q.options.length;
    fireEvent.click(pillFor(wrong));
    const name = deck.cards[0]!.name;
    expect(phase()).toBe('feedback-wrong');
    expect(live()).toBe(`Not quite. It is ${name}`);
    expect(pillFor(wrong).getAttribute('data-state')).toBe('picked-wrong');
    expect(pillFor(wrong).querySelector('svg[data-icon="cross"]')).not.toBeNull();
    expect(pillFor(q.correctIndex).getAttribute('data-state')).toBe('reveal-correct');
    expect(pillFor(q.correctIndex).querySelector('svg[data-icon="check"]')).not.toBeNull();
    expect(within(screen.getByTestId('feedback-wrong')).getByText(name)).toBeTruthy();
    advance(1599);
    expect(phase()).toBe('feedback-wrong');
    advance(1);
    expect(phase()).toBe('advancing');
  });

  it('ignores taps and keys during feedback: exactly one answer per card', () => {
    const { session } = mount();
    const q = session.getActiveQuestion()!;
    fireEvent.click(pillFor(q.correctIndex));
    fireEvent.click(pillFor(0));
    fireEvent.click(pillFor(1));
    fireEvent.keyDown(window, { key: '2' });
    expect(session.getProgress().stats.answers).toBe(1);
  });

  it('keyboard 1 to 3 answers; a key beyond the option count does nothing', () => {
    const { session } = mount();
    fireEvent.keyDown(window, { key: '4' });
    expect(session.getProgress().stats.answers).toBe(0);
    fireEvent.keyDown(window, { key: '2' });
    expect(session.getProgress().stats.answers).toBe(1);
    expect(phase()).not.toBe('idle');
  });

  it('full motion draws the ripple and particles; reduced motion draws neither (and keeps the same hold times)', () => {
    const full = mount();
    fireEvent.click(pillFor(full.session.getActiveQuestion()!.correctIndex));
    expect(screen.getByTestId('app').getAttribute('data-motion')).toBe('full');
    expect(screen.queryAllByTestId('fx-particle').length).toBe(12);
    cleanup();

    const reduced = mount({ reduced: true });
    expect(screen.getByTestId('app').getAttribute('data-motion')).toBe('reduced');
    fireEvent.click(pillFor(reduced.session.getActiveQuestion()!.correctIndex));
    expect(screen.getByTestId('feedback-correct')).toBeTruthy();
    expect(screen.queryAllByTestId('fx-particle')).toHaveLength(0);
    expect(screen.queryAllByTestId('fx-ripple')).toHaveLength(0);
    expect(live()).toBe('Correct'); // feedback is still announced and drawn as an icon
    expect(pillFor(reduced.session.getActiveQuestion()!.correctIndex).querySelector('svg[data-icon="check"]')).not.toBeNull();
    advance(750);
    expect(phase()).toBe('advancing'); // hold unchanged
    advance(150);
    expect(phase()).toBe('idle'); // 150 ms cross-fade instead of the 450 ms reveal
  });

  it('the stats icon opens the lazy stats sheet (three rings, honest estimate label); Escape closes it; keys are ignored while it is open', async () => {
    vi.useRealTimers(); // waitFor and the lazy chunk need real timers
    const { session } = mount();
    fireEvent.click(screen.getByTestId('stats-button'));
    const sheet = await screen.findByTestId('stats-sheet', undefined, { timeout: 4000 });
    expect(within(sheet).getAllByTestId(/^ring-[123]$/)).toHaveLength(3);
    expect(within(sheet).getByText('Daily clear')).toBeTruthy();
    expect(within(sheet).getByText('Weekly clear')).toBeTruthy();
    expect(within(sheet).getByText('Monthly clear')).toBeTruthy();
    expect(within(sheet).getByText('ESTIMATE')).toBeTruthy();
    expect(within(sheet).getByTestId('estimate-panel').textContent).toMatch(/not a promise/i);
    fireEvent.keyDown(window, { key: '1' });
    expect(session.getProgress().stats.answers).toBe(0);
    fireEvent.click(within(sheet).getByTestId('toggle-sound'));
    expect(session.getProgress().settings.sound).toBe(true);
    expect(screen.getByTestId('stage').hasAttribute('inert')).toBe(true); // the game behind a sheet is inert
    fireEvent.keyDown(document, { key: 'Escape' });
    // The sheet then slides out (an exit animation); what matters here is that the game is live again.
    await waitFor(() => expect(screen.getByTestId('stage').hasAttribute('inert')).toBe(false), { timeout: 3000 });
  });

  it('never calls the deck "official" in the stats sheet or in Credits, and shows the attribution', async () => {
    vi.useRealTimers();
    mount();
    fireEvent.click(screen.getByTestId('stats-button'));
    const sheet = await screen.findByTestId('stats-sheet', undefined, { timeout: 4000 });
    expect(sheet.textContent ?? '').not.toMatch(/official/i);
    fireEvent.click(within(sheet).getByTestId('row-credits'));
    const credits = await screen.findByTestId('credits-sheet', undefined, { timeout: 4000 });
    expect(credits.textContent ?? '').not.toMatch(/official/i);
    expect(within(credits).getByTestId('credits-attribution').textContent).toMatch(/color-name-list/);
    expect(within(credits).getByTestId('credits-attribution').textContent).toMatch(/MIT License/);
    expect(within(credits).getByTestId('credits-notices').textContent).toMatch(/SIL OPEN FONT LICENSE/);
  });

  it('plays a whole day to the done screen, then Learn 10 more continues; the progress arc follows', () => {
    const { session } = mount();
    for (let i = 0; i < 30; i++) {
      fireEvent.click(pillFor(session.getActiveQuestion()!.correctIndex));
      advance(750 + 450);
    }
    expect(phase()).toBe('done');
    expect(screen.getByTestId('done-screen').textContent).toMatch(/Done for today/);
    expect(screen.getByTestId('progress-arc').getAttribute('aria-valuetext')).toBe('30 of 30 colors today');
    expect(live()).toMatch(/Done for today/);
    fireEvent.click(screen.getByTestId('learn-more'));
    expect(phase()).toBe('idle');
    expect(screen.getByTestId('progress-arc').getAttribute('aria-valuetext')).toBe('30 of 40 colors today');
  });
});
