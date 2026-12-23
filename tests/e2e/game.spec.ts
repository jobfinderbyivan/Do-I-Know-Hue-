/**
 * Integration tests of the game shell in a real browser against the real server (Fastify + PGlite) under its strict
 * Content-Security-Policy. Run with:   E2E_PORT=4173 npx playwright test --trace off tests/e2e/game.spec.ts
 *
 * What is measured here is the product's headline claim (docs/DECISIONS.md section 2): app open to first card costs 0
 * input events, one card costs exactly 1, card to card costs 0. An "input event" is counted by a capture-phase
 * listener on `document` for pointerdown, keydown, touchstart and click (trusted events only). One physical
 * interaction produces several of those (a touch tap is pointerdown + touchstart + click), so the headline number
 * is the count of gestures (pointerdown or keydown) and the raw counts are asserted as well.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { contrastRatio } from '../../shared/index';
import { HOLD_CORRECT_MS, HOLD_WRONG_MS } from '../../web/src/game/timing';
import {
  activate,
  answerByKey,
  answerByTap,
  armPhaseRecorder,
  BASICS,
  D1,
  dayAfter,
  deck,
  decodePng,
  gameUrl,
  getPhase,
  getProgress,
  getQuestion,
  getToday,
  freezeHolds,
  holdFrom,
  installHoldFreeze,
  installProbe,
  onScreen,
  openGame,
  openSeeded,
  parseRgb,
  pixelHex,
  playCards,
  press,
  readPhases,
  readStoredProgress,
  rgbOfHex,
  rgbToHex,
  seededProgress,
  tapAnswer,
  unmodifiedFraction,
  waitPhase,
  waitSettled,
} from './helpers-game';

function only(info: TestInfo, project: 'phone' | 'desktop'): void {
  test.skip(info.project.name !== project, `${project} project only`);
}

/** Waits until the debounced IndexedDB save has caught up with the in-memory answer count. */
async function waitSaved(page: Page): Promise<void> {
  const answers = (await getProgress(page)).stats.answers;
  await expect.poll(async () => (await readStoredProgress(page))?.stats.answers, { timeout: 5000 }).toBe(answers);
}

const lastCard = deck.cards[deck.cards.length - 1]!;

/** Where screenshots go (GAME_SHOTS_DIR overrides). */
const SHOTS = process.env.GAME_SHOTS_DIR ?? resolve(process.cwd(), 'test-results', 'game-shots');

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// =====================================================================================================================
// 1. THE METRIC
// =====================================================================================================================
test.describe('1. the metric: fewest user interactions', () => {
  test('app open to first card costs zero input events, and there is no menu, onboarding or dialog', async ({ page }) => {
    const probe = await installProbe(page);
    await openGame(page, { reset: true });
    await expect(page.getByTestId('card')).toBeVisible();
    await waitSettled(page);

    const counts = await probe.inputs();
    expect(counts).toMatchObject({ pointerdown: 0, keydown: 0, touchstart: 0, click: 0, untrusted: 0 });
    expect(await probe.gestures()).toBe(0);

    // The very first card ever: Red, three options, the answer pills are the only way forward besides the one stats icon.
    const q = (await getQuestion(page))!;
    expect(q.hex).toBe('ff0000');
    expect(q.options).toHaveLength(3);
    const names = await page.getByRole('button').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
    expect(names).toHaveLength(4);
    expect(names).toContain('Open stats');
    expect(await page.getByRole('dialog').count()).toBe(0);
    await expect(page.getByTestId('hint')).toHaveText('Tap the name of this color');
    probe.expectClean();
  });

  for (const mode of ['tap', 'keyboard'] as const) {
    test(`10 cards by ${mode}: exactly 10 input events, and the game advances by itself after each`, async ({ page }) => {
      const probe = await installProbe(page);
      await openGame(page, { reset: true, fast: true });
      expect(await probe.gestures()).toBe(0);

      for (let i = 0; i < 10; i++) {
        const before = await onScreen(page);
        expect(before.phase).toBe('idle');
        expect(before.hex).toBe(deck.cards[i]!.hex);
        const wrong = i === 2 || i === 6; // a wrong answer costs exactly one input event too
        const { q } = mode === 'tap' ? await answerByTap(page, wrong) : await answerByKey(page, wrong);
        expect(q.options, `card ${i + 1} has 3 options`).toHaveLength(3);

        // No further input: the phase leaves idle, then returns to idle on its own with the next color on screen.
        await page.waitForFunction(
          (prev) => window.__hue!.getPhase() === 'idle' && (document.querySelector('[data-testid="stage"]') as HTMLElement).dataset.hex !== prev,
          before.hex,
        );
        const after = await onScreen(page);
        expect(after.hex).not.toBe(before.hex);
        expect(after.hex).toBe(deck.cards[i + 1]!.hex);
        expect(after.paint, 'the card layer paints exactly the card color').toBe(rgbOfHex(after.hex));
        expect(await probe.gestures(), `after card ${i + 1}`).toBe(i + 1);
      }

      const c = await probe.inputs();
      const touch = await page.evaluate(() => navigator.maxTouchPoints > 0);
      if (mode === 'tap') {
        expect(c).toMatchObject({ pointerdown: 10, click: 10, touchstart: touch ? 10 : 0, keydown: 0, untrusted: 0 });
      } else {
        expect(c).toMatchObject({ keydown: 10, keyRepeats: 0, pointerdown: 0, click: 0, touchstart: 0, untrusted: 0 });
      }
      expect(await probe.gestures()).toBe(10);
      expect((await getProgress(page)).stats.answers).toBe(10);
      expect(await getPhase(page)).toBe('idle');
      probe.expectClean();
    });
  }

  test('at production hold times 10 taps play 10 cards; a correct hold is about 750 ms, a wrong hold about 1,600 ms', async ({ page }) => {
    test.setTimeout(120_000);
    expect([HOLD_CORRECT_MS, HOLD_WRONG_MS]).toEqual([750, 1600]);
    const probe = await installProbe(page);
    await openGame(page, { reset: true }); // no fast=1
    await armPhaseRecorder(page);
    const wrongAt = new Set([1, 4, 8]);

    for (let i = 0; i < 10; i++) {
      const before = await onScreen(page);
      await answerByTap(page, wrongAt.has(i));
      await page.waitForFunction(
        (prev) => window.__hue!.getPhase() === 'idle' && (document.querySelector('[data-testid="stage"]') as HTMLElement).dataset.hex !== prev,
        before.hex,
        { timeout: 10_000 },
      );
    }
    expect(await probe.gestures()).toBe(10);

    const stamps = await readPhases(page);
    // idle, then 10 x (feedback, advancing, idle)
    expect(stamps.map((s) => s.phase)).toEqual(['idle', ...Array.from({ length: 10 }, (_, i) => [wrongAt.has(i) ? 'feedback-wrong' : 'feedback-correct', 'advancing', 'idle']).flat()]);
    const holds = Array.from({ length: 10 }, (_, i) => holdFrom(stamps, 1 + 3 * i));
    for (const h of holds) {
      const target = h.kind === 'feedback-correct' ? 750 : 1600;
      expect(Math.abs(h.hold - target), `${h.kind} hold was ${Math.round(h.hold)} ms, expected ${target} +- 150`).toBeLessThan(150);
      expect(h.reveal, 'reveal (circular clip-path, 450 ms)').toBeGreaterThan(450 - 150);
      expect(h.reveal).toBeLessThan(450 + 150);
    }
    console.log('measured holds (ms):', holds.map((h) => `${h.kind === 'feedback-wrong' ? 'wrong' : 'right'} ${Math.round(h.hold)}`).join(', '));
    probe.expectClean();
  });
});

// =====================================================================================================================
// 2. FEEDBACK
// =====================================================================================================================
test.describe('2. feedback', () => {
  test('correct answer: feedback-correct, a visible check icon, an aria-live message, ripple and 12 particles', async ({ page }) => {
    const probe = await installProbe(page);
    await openGame(page, { reset: true });
    await waitSettled(page);
    const { q } = await answerByTap(page);
    const n = q.correctIndex + 1;

    await expect(page.getByTestId('feedback-correct')).toBeVisible();
    expect(await getPhase(page)).toBe('feedback-correct');
    const picked = page.getByTestId(`answer-${n}`);
    await expect(picked).toHaveAttribute('data-state', 'picked-correct');
    const check = picked.locator('svg[data-icon="check"]');
    await expect(check).toBeVisible();
    // The check is drawn on with a stroke (280 ms): once drawn its dash offset is 0.
    await expect.poll(() => check.locator('path').evaluate((p) => getComputedStyle(p).strokeDashoffset)).toBe('0px');
    await expect(page.getByTestId('fx-ripple')).toHaveCount(1);
    await expect(page.getByTestId('fx-particle')).toHaveCount(12);
    // The other pills dim to about 25 % opacity.
    for (let k = 1; k <= q.options.length; k++) {
      if (k === n) continue;
      await expect(page.getByTestId(`answer-${k}`)).toHaveAttribute('data-state', 'dim');
      await expect.poll(() => page.getByTestId(`answer-${k}`).evaluate((e) => Number(getComputedStyle(e).opacity))).toBeLessThan(0.3);
    }
    // The polite live region says it too (never colour alone).
    const live = page.getByTestId('live-region');
    await expect(live).toHaveAttribute('role', 'status');
    await expect(live).toHaveAttribute('aria-live', 'polite');
    await expect(live).toHaveText('Correct');
    // No wrong-answer caption on a right answer.
    await expect(page.getByTestId('feedback-wrong')).toHaveCount(0);
    probe.expectClean();
  });

  test('wrong answer: feedback-wrong, cross icon, the correct pill highlighted, the correct name large, aria-live message', async ({ page }) => {
    const probe = await installProbe(page);
    await openGame(page, { reset: true });
    await waitSettled(page);
    const { q } = await answerByTap(page, true);
    const right = q.correctIndex + 1;
    const wrongN = (q.correctIndex + 1) % q.options.length + 1;
    const correctName = q.options[q.correctIndex]!.name;
    const vp = page.viewportSize()!;

    expect(await getPhase(page)).toBe('feedback-wrong');
    const caption = page.getByTestId('feedback-wrong');
    await expect(caption).toBeVisible();
    await expect(caption).toHaveText(new RegExp(`It is\\s*${correctName}`, 'i'));
    // Large: at least 30 px display type, fully inside the viewport.
    await expect.poll(() => caption.evaluate((e) => parseFloat(getComputedStyle(e).fontSize))).toBeGreaterThanOrEqual(30);
    await expect.poll(async () => {
      const b = (await caption.boundingBox())!;
      return b.x >= 0 && b.x + b.width <= vp.width && b.y >= 0 && b.y + b.height < vp.height;
    }).toBe(true);

    const pickedWrong = page.getByTestId(`answer-${wrongN}`);
    await expect(pickedWrong).toHaveAttribute('data-state', 'picked-wrong');
    await expect(pickedWrong.locator('svg[data-icon="cross"]')).toBeVisible();
    // Never colour alone: a dashed outline and a strike-through on the wrong pick.
    const style = await pickedWrong.evaluate((e) => ({ border: getComputedStyle(e).borderTopStyle, deco: getComputedStyle(e.querySelector('.pill__label')!).textDecorationLine }));
    expect(style).toEqual({ border: 'dashed', deco: 'line-through' });

    const correctPill = page.getByTestId(`answer-${right}`);
    await expect(correctPill).toHaveAttribute('data-state', 'reveal-correct');
    await expect(correctPill.locator('svg[data-icon="check"]')).toBeVisible();
    await expect(correctPill).toHaveAttribute('data-correct-pill', 'true');
    await expect.poll(() => correctPill.evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).a)).toBeCloseTo(1.03, 1);
    // A pulsing 2 px outline.
    expect(await correctPill.locator('.pill__ring').evaluate((e) => ({ w: getComputedStyle(e).borderTopWidth, anim: getComputedStyle(e).animationName }))).toEqual({ w: '2px', anim: 'pulse-ring' });

    await expect(page.getByTestId('live-region')).toHaveText(`Not quite. It is ${correctName}`);
    // No ripple or particles on a wrong answer.
    await expect(page.getByTestId('fx-ripple')).toHaveCount(0);
    probe.expectClean();
  });

  test('extra taps and key presses during feedback and the reveal are ignored: still one answer per card', async ({ page }) => {
    const probe = await installProbe(page);
    await openGame(page, { reset: true }); // production timing leaves a 750 ms window to hammer on
    await waitSettled(page);
    const touch = await page.evaluate(() => navigator.maxTouchPoints > 0);
    const centre = async (k: number) => {
      const b = (await page.getByTestId(`answer-${k}`).boundingBox())!;
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    const raw = async (p: { x: number; y: number }) => (touch ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y));
    const first = await centre(1);
    const second = await centre(2);
    const third = await centre(3);
    const q = (await getQuestion(page))!;
    const kind = q.correctIndex === 0 ? 'feedback-correct' : 'feedback-wrong';
    await armPhaseRecorder(page);

    await raw(first);
    await raw(second);
    await raw(first);
    await raw(third);
    await page.keyboard.press('2');
    await page.keyboard.press('2');
    expect(await getPhase(page)).toBe(kind);
    const answersDuring = (await getProgress(page)).stats.answers;
    expect(answersDuring).toBe(1);
    // The first tap decided the picture: later taps neither flip it nor restart the hold.
    await expect(page.getByTestId('answer-1')).toHaveAttribute('data-state', q.correctIndex === 0 ? 'picked-correct' : 'picked-wrong');

    // After the card advances by itself, the stray input must not have answered the NEXT card.
    await waitPhase(page, 'idle');
    await page.waitForTimeout(250);
    const stamps = await readPhases(page);
    expect(stamps.map((s) => s.phase), 'exactly one feedback, one reveal').toEqual(['idle', kind, 'advancing', 'idle']);
    const hold = kind === 'feedback-correct' ? 750 : 1600;
    expect(stamps[3]!.t - stamps[1]!.t, 'the hold was not extended by the extra taps').toBeLessThan(hold + 450 + 200);
    const progress = await getProgress(page);
    expect(progress.stats.answers).toBe(1);
    expect(Object.keys(progress.cards)).toHaveLength(1);
    const next = (await getQuestion(page))!;
    expect(progress.cards[next.cardId]).toBeUndefined();
    // The user made 4 taps and 2 key presses; the game recorded 1 answer.
    expect(await probe.gestures()).toBe(6);
    probe.expectClean();
  });

  test('a wrong card is never offered again the same day, even after a reload; it is due tomorrow', async ({ page }) => {
    const probe = await installProbe(page);
    await openGame(page, { reset: true, fast: true });
    await activate(page);
    const first = await playCards(page, { max: 1, wrongAt: [0] });
    expect(first[0]).toMatchObject({ name: 'Red', wrong: true });
    await waitSaved(page);

    await page.reload();
    await waitPhase(page, 'idle');
    const afterReload = await getProgress(page);
    expect(afterReload.cards['ff0000']).toMatchObject({ streak: 0, best: 0, due: dayAfter(D1, 1), last: D1, wrong: 1 });
    expect((await getQuestion(page))!.cardId).not.toBe('ff0000');
    expect((await onScreen(page)).hex).toBe('0000ff'); // Blue is next

    await activate(page);
    const rest = await playCards(page);
    const ids = rest.map((c) => c.id);
    expect(ids).not.toContain('ff0000');
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(29); // 30 new cards a day in total: the reload did not recompute the quota
    expect((await getProgress(page)).introduced).toBe(30);
    probe.expectClean();
  });

  test('an answer survives closing the tab soon after the tap: a reload 150 ms later keeps it', async ({ page }) => {
    const probe = await installProbe(page);
    await openGame(page, { reset: true });
    const { q } = await answerByKey(page, true);
    // 150 ms is about as fast as a person can tap and then reload or close the tab. An IndexedDB write started in
    // `pagehide` is not guaranteed to commit, so the save must already have happened (the old 400 ms debounce lost it).
    await page.waitForTimeout(150);
    await page.reload();
    await waitPhase(page, 'idle');
    const p = await getProgress(page);
    expect(p.stats.answers).toBe(1);
    expect(p.cards[q.cardId]).toMatchObject({ streak: 0, wrong: 1, due: dayAfter(D1, 1) });
    probe.expectClean();
  });

  test('reduced motion: no shake, ripple or particles; hold times unchanged; control run with motion shows them', async ({ page }, info) => {
    test.setTimeout(90_000);
    const probe = await installProbe(page);
    // Samples the x position of the wrong pill every frame for 900 ms after the answer.
    const sampleShake = () =>
      page.evaluate(
        () =>
          new Promise<number[]>((resolveSample) => {
            const xs: number[] = [];
            const t0 = performance.now();
            const tick = (): void => {
              const el = document.querySelector('[data-state="picked-wrong"]');
              if (el) xs.push(el.getBoundingClientRect().x);
              if (performance.now() - t0 < 900) requestAnimationFrame(tick);
              else resolveSample(xs);
            };
            requestAnimationFrame(tick);
          }),
      );

    const run = async (reduce: boolean) => {
      await page.emulateMedia({ reducedMotion: reduce ? 'reduce' : 'no-preference' });
      await openGame(page, { reset: true });
      await expect(page.getByTestId('app')).toHaveAttribute('data-motion', reduce ? 'reduced' : 'full');
      await waitSettled(page);
      await armPhaseRecorder(page);
      await answerByKey(page); // card 1 correct
      await expect(page.getByTestId('feedback-correct')).toBeVisible();
      const ripple = await page.getByTestId('fx-ripple').count();
      const particles = await page.getByTestId('fx-particle').count();
      const drawn = await page.locator('[data-state="picked-correct"] .pill__icon path').first().evaluate((p) => getComputedStyle(p).animationName);
      await waitPhase(page, 'idle');
      await waitSettled(page);
      const sampler = sampleShake();
      await answerByKey(page, true); // card 2 wrong
      const xs = await sampler;
      await waitPhase(page, 'idle');
      const stamps = await readPhases(page);
      const holds = [holdFrom(stamps, 1), holdFrom(stamps, 4)];
      return { ripple, particles, drawn, range: Math.max(...xs) - Math.min(...xs), samples: xs.length, holds };
    };

    const reduced = await run(true);
    expect(reduced.ripple).toBe(0);
    expect(reduced.particles).toBe(0);
    expect(reduced.drawn).toBe('none');
    expect(reduced.samples).toBeGreaterThan(10);
    expect(reduced.range, 'the wrong pill does not shake').toBeLessThan(0.5);
    // Hold times are unchanged; the reveal becomes a 150 ms cross-fade.
    expect(reduced.holds[0]!.kind).toBe('feedback-correct');
    expect(Math.abs(reduced.holds[0]!.hold - 750)).toBeLessThan(150);
    expect(reduced.holds[1]!.kind).toBe('feedback-wrong');
    expect(Math.abs(reduced.holds[1]!.hold - 1600)).toBeLessThan(150);
    expect(Math.abs(reduced.holds[0]!.reveal - 150)).toBeLessThan(100);

    const full = await run(false);
    expect(full.ripple).toBe(1);
    expect(full.particles).toBe(12);
    expect(full.drawn).toBe('draw');
    expect(full.range, 'the wrong pill shakes by about 10 px').toBeGreaterThan(8);
    expect(Math.abs(full.holds[0]!.reveal - 450)).toBeLessThan(150);
    void info;
    probe.expectClean();
  });
});

// =====================================================================================================================
// 3. SCHEDULING ON THE REAL UI
// =====================================================================================================================
test.describe('3. scheduling on the real UI', () => {
  test('day 1 to day 4: wrong returns next day, correct after 2 days, second correct after 4 more; basics come first', async ({ page }, info) => {
    only(info, 'phone');
    test.setTimeout(120_000);
    const probe = await installProbe(page);
    const D = (n: number) => dayAfter(D1, n);

    // ---- day 1 ---------------------------------------------------------------------------------------------------
    await openGame(page, { reset: true, fast: true, today: D(0) });
    await activate(page);
    expect(await getToday(page)).toBe(D(0));
    const wrongAt = [1, 4, 7, 10, 13, 16, 19, 22, 25, 28]; // ten wrong answers (Blue is one of them)
    const day1 = await playCards(page, { wrongAt });
    expect(day1.map((c) => c.name).slice(0, 11)).toEqual([...BASICS]);
    expect(day1).toHaveLength(30); // newToday = clamp(150 - 0 due, 5, 30)
    day1.forEach((c, i) => {
      expect(c.options, `card ${i + 1} option count (3 for the first 15 introduced cards, then 4)`).toBe(i < 15 ? 3 : 4);
      expect(c.stageId, 'the card on screen is the card being asked').toBe(c.id);
      expect(c.paint, `card ${i + 1} (${c.name}) is painted in its true color`).toBe(rgbOfHex(c.hex));
    });
    expect(day1.map((c) => c.id)).toEqual(deck.cards.slice(0, 30).map((c) => c.id));
    const A = day1.filter((c) => !c.wrong).map((c) => c.id);
    const W = day1.filter((c) => c.wrong).map((c) => c.id);
    expect(W).toHaveLength(10);
    expect(A).toHaveLength(20);
    await expect(page.getByTestId('done-screen')).toBeVisible();
    let p = await getProgress(page);
    for (const id of A) expect(p.cards[id], id).toMatchObject({ streak: 1, best: 1, first: D(0), last: D(0), due: D(2), wrong: 0 });
    for (const id of W) expect(p.cards[id], id).toMatchObject({ streak: 0, best: 0, first: D(0), last: D(0), due: D(1), wrong: 1 });
    await waitSaved(page);

    // ---- day 2: the wrong ones return, nothing else ---------------------------------------------------------------
    await page.goto(gameUrl({ today: D(1), fast: true }));
    await waitPhase(page, 'idle');
    expect(await getToday(page)).toBe(D(1));
    expect(W, 'the first card of day 2 is a card answered wrongly on day 1').toContain((await onScreen(page)).id);
    await activate(page);
    const day2 = await playCards(page, { untilAnswered: W });
    const day2ids = day2.map((c) => c.id);
    for (const id of W) expect(day2ids).toContain(id);
    for (const id of A) expect(day2ids, 'a correct card does not return on day 2').not.toContain(id);
    const day2new = day2ids.filter((id) => !W.includes(id));
    expect(day2new).toEqual(deck.cards.slice(30, 30 + day2new.length).map((c) => c.id)); // new cards continue in deck order
    expect(day2new.length).toBeGreaterThan(0);
    p = await getProgress(page);
    for (const id of W) expect(p.cards[id], id).toMatchObject({ streak: 1, best: 1, last: D(1), due: D(3), wrong: 1 });
    for (const id of day2new) expect(p.cards[id], id).toMatchObject({ streak: 1, first: D(1), due: D(3) });
    expect(p.newToday).toMatchObject({ date: D(1), quota: 30 });
    await waitSaved(page);

    // ---- day 3: the day-1 correct cards return (2-day interval); answering them correctly again sets 4 days --------
    await page.goto(gameUrl({ today: D(2), fast: true }));
    await waitPhase(page, 'idle');
    expect(A).toContain((await onScreen(page)).id);
    await activate(page);
    const day3 = await playCards(page, { untilAnswered: A });
    const day3ids = day3.map((c) => c.id);
    for (const id of [...W, ...day2new]) expect(day3ids, 'not due until day 4').not.toContain(id);
    p = await getProgress(page);
    for (const id of A) expect(p.cards[id], id).toMatchObject({ streak: 2, best: 2, last: D(2), due: D(6), longestGap: 2 });
    const day3new = day3ids.filter((id) => !A.includes(id));
    await waitSaved(page);

    // ---- day 4: the day-2 cards come back; a second correct answer sets the next return 4 days later ----------------
    await page.goto(gameUrl({ today: D(3), fast: true }));
    await waitPhase(page, 'idle');
    const due4 = [...W, ...day2new];
    expect(due4).toContain((await onScreen(page)).id);
    await activate(page);
    const day4 = await playCards(page, { untilAnswered: due4 });
    const day4ids = day4.map((c) => c.id);
    for (const id of [...A, ...day3new]) expect(day4ids, 'A is due on day 7, day-3 new cards on day 5').not.toContain(id);
    p = await getProgress(page);
    for (const id of due4) expect(p.cards[id], id).toMatchObject({ streak: 2, best: 2, last: D(3), due: D(7) });
    probe.expectClean();
  });

  test('the game day rolls over at 04:00 local time (03:59:59 is still yesterday)', async ({ page, browser }, info) => {
    only(info, 'phone');
    test.setTimeout(60_000);
    const context = await browser.newContext({ timezoneId: 'America/New_York', viewport: { width: 390, height: 844 } });
    const p = await context.newPage();
    const probe = await installProbe(p);
    await p.clock.setFixedTime(new Date('2030-01-02T03:59:59-05:00'));
    await p.goto('/?reset=1&rng=1&fast=1');
    await waitPhase(p, 'idle');
    expect(await getToday(p)).toBe('2030-01-01');
    await p.clock.setFixedTime(new Date('2030-01-02T04:00:00-05:00'));
    await p.goto('/?rng=1&fast=1');
    await waitPhase(p, 'idle');
    expect(await getToday(p)).toBe('2030-01-02');
    await p.clock.setFixedTime(new Date('2030-01-02T23:59:59-05:00'));
    await p.goto('/?rng=1&fast=1');
    await waitPhase(p, 'idle');
    expect(await getToday(p)).toBe('2030-01-02');
    await p.clock.setFixedTime(new Date('2030-01-03T00:30:00-05:00'));
    await p.goto('/?rng=1&fast=1');
    await waitPhase(p, 'idle');
    expect(await getToday(p), 'midnight is not the rollover').toBe('2030-01-02');
    probe.expectClean();
    await context.close();
  });

  test('a tab left open crosses 04:00: the day changes by itself within a minute, the quota is recomputed', async ({ browser }, info) => {
    only(info, 'phone');
    test.setTimeout(60_000);
    const context = await browser.newContext({ timezoneId: 'America/New_York', viewport: { width: 390, height: 844 } });
    const p = await context.newPage();
    const probe = await installProbe(p);
    await p.clock.install({ time: new Date('2030-01-02T03:59:30-05:00') });
    await p.goto('/?reset=1&rng=1&fast=1');
    await p.clock.resume();
    await waitPhase(p, 'idle');
    expect(await getToday(p)).toBe('2030-01-01');
    await activate(p);
    await playCards(p, { max: 1 });
    await waitPhase(p, 'idle');
    expect((await getProgress(p)).cards['ff0000']).toMatchObject({ last: '2030-01-01', due: '2030-01-03' });

    await p.clock.fastForward(90_000); // 04:01:00: the once-a-minute check fires
    await expect.poll(() => getToday(p)).toBe('2030-01-02');
    const progress = await getProgress(p);
    expect(progress.newToday.date).toBe('2030-01-02');
    // Red was answered correctly yesterday and is not due today (2-day interval); the plan carries on with new cards.
    expect((await onScreen(p)).id).not.toBe('ff0000');
    expect(progress.cards['ff0000']!.due).toBe('2030-01-03');
    probe.expectClean();
    await context.close();
  });
});

// =====================================================================================================================
// 4. CSP
// =====================================================================================================================
test.describe('4. strict Content-Security-Policy', () => {
  test('the page itself has no inline style or script; manifest, icons, service worker and deck are served', async ({ request }) => {
    const res = await request.get('/');
    const csp = res.headers()['content-security-policy'] ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("style-src 'self';");
    expect(csp).not.toContain('unsafe-inline');
    const html = await res.text();
    expect(html).not.toMatch(/<style[\s>]/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/i);
    expect(html).toMatch(/viewport-fit=cover/);

    const manifestRes = await request.get('/manifest.webmanifest');
    expect(manifestRes.status()).toBe(200);
    const manifest = (await manifestRes.json()) as { icons: Array<{ src: string }> };
    for (const icon of manifest.icons) expect((await request.get(icon.src)).status(), icon.src).toBe(200);
    for (const url of ['/sw.js', '/favicon.svg', '/apple-touch-icon.png', '/grain.svg', '/deck.json']) expect((await request.get(url)).status(), url).toBe(200);
    const served = (await (await request.get('/deck.json')).json()) as { manifest: { deckId: string; size: number } };
    expect(served.manifest).toMatchObject({ deckId: deck.manifest.deckId, size: deck.cards.length });
    expect((await request.get('/sw.js')).headers()['content-type']).toMatch(/javascript/);
  });

  test('every screen (first card, both feedbacks, stats, credits, leaderboard, badge, level-up, done) has zero CSP violations and zero errors', async ({ page }) => {
    test.setTimeout(120_000);
    const probe = await installProbe(page);
    const responses: Array<{ url: string; status: number }> = [];
    page.on('response', (r) => responses.push({ url: r.url(), status: r.status() }));
    const step = (name: string): void => {
      expect(probe.csp, `CSP violations at: ${name}`).toEqual([]);
      expect(probe.errors, `console or page errors at: ${name}`).toEqual([]);
    };

    // --- first card: fonts, grain, no violation ---
    await openGame(page, { reset: true });
    await waitSettled(page);
    step('first card');
    const fonts = await page.evaluate(async () => {
      await document.fonts.load('500 22px "Fraunces Variable"');
      await document.fonts.load('500 16px "Inter Variable"');
      return {
        loaded: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family),
        pillFamily: getComputedStyle(document.querySelector('.pill__label')!).fontFamily,
      };
    });
    expect(fonts.loaded).toEqual(expect.arrayContaining(['Fraunces Variable', 'Inter Variable']));
    expect(fonts.pillFamily).toContain('Fraunces Variable');
    expect(responses.find((r) => r.url.endsWith('.woff2') && r.status === 200), 'a self-hosted font file was fetched').toBeTruthy();
    expect(responses.find((r) => r.url.endsWith('/grain.svg'))?.status, 'the grain tile was fetched from the same origin').toBe(200);
    expect(responses.filter((r) => !r.url.startsWith('http://127.0.0.1'))).toEqual([]); // nothing left the machine

    // --- both feedbacks ---
    await answerByKey(page);
    await expect(page.getByTestId('feedback-correct')).toBeVisible();
    step('feedback correct');
    await waitPhase(page, 'idle');
    await answerByKey(page, true);
    await expect(page.getByTestId('feedback-wrong')).toBeVisible();
    step('feedback wrong');
    await waitPhase(page, 'idle');

    // --- stats, credits, leaderboard (with a live availability call to the real server), badge ---
    await press(page, page.getByTestId('stats-button'));
    await expect(page.getByRole('dialog', { name: 'Your colors' })).toBeVisible();
    await expect(page.getByTestId('ring-1')).toBeVisible();
    step('stats sheet');
    await press(page, page.getByTestId('toggle-sound')); // turns on the WebAudio path used by the next answers
    await expect(page.getByTestId('toggle-sound')).toHaveAttribute('aria-checked', 'true');

    await press(page, page.getByTestId('row-credits'));
    await expect(page.getByRole('dialog', { name: 'Credits' })).toBeVisible();
    await expect(page.getByTestId('credits-attribution')).toContainText('MIT');
    step('credits');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Your colors' })).toBeVisible();

    await press(page, page.getByTestId('row-leaderboard'));
    const lb = page.getByRole('dialog', { name: 'Leaderboard' });
    await expect(lb).toBeVisible();
    const availability = page.waitForResponse((r) => r.url().includes('/api/username/available'));
    await lb.getByRole('textbox', { name: 'Username' }).fill('csp_probe_user');
    expect((await availability).status()).toBe(200);
    step('leaderboard sheet (join step, live availability check)');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Your colors' })).toBeVisible();

    await press(page, page.getByTestId('row-badge'));
    await expect(page.getByRole('dialog', { name: 'Your badge' })).toBeVisible();
    await page.waitForTimeout(600); // fonts and canvas previews of the badge studio
    step('badge studio');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // sound is on now: the next answers run the WebAudio and haptics code paths
    await answerByKey(page);
    await waitPhase(page, 'idle');
    step('answer with sound on');

    // --- level-up and done screen ---
    await openSeeded(page, seededProgress([lastCard.id]), { fast: true });
    await answerByKey(page);
    await expect(page.getByTestId('level-up')).toBeVisible();
    step('level-up');
    await expect(page.getByTestId('done-screen')).toBeVisible();
    step('done screen');
    await expect(page.getByTestId('level-up')).toBeHidden({ timeout: 5000 });
    probe.expectClean();
  });
});

// =====================================================================================================================
// 5. KEYBOARD IN SHEETS
// =====================================================================================================================
test.describe('5. keyboard inside sheets', () => {
  test('digits typed with a sheet open never answer a card; Escape closes sheets; focus returns to the stats icon', async ({ page }) => {
    const probe = await installProbe(page);
    await openGame(page, { reset: true, fast: true });
    await waitSettled(page);
    const answers = async () => (await getProgress(page)).stats.answers;
    const q = (await getQuestion(page))!;
    const stage = page.getByTestId('stage');

    // stats sheet
    await press(page, page.getByTestId('stats-button'));
    const stats = page.getByRole('dialog', { name: 'Your colors' });
    await expect(stats).toBeVisible();
    await expect(page.getByTestId('stats-sheet-close'), 'focus moves into the dialog').toBeFocused();
    await expect(stage).toHaveJSProperty('inert', true);
    for (const k of ['1', '2', '3']) await page.keyboard.press(k);
    expect(await answers(), 'digits in the stats sheet').toBe(0);
    expect(await getPhase(page)).toBe('idle');

    // leaderboard sheet: the username field takes the digits as text
    await press(page, page.getByTestId('row-leaderboard'));
    const lb = page.getByRole('dialog', { name: 'Leaderboard' });
    await expect(lb).toBeVisible();
    await expect(stats).toBeHidden();
    for (const k of ['1', '2', '3']) await page.keyboard.press(k); // focus is on the dialog itself first
    expect(await answers(), 'digits with focus on the leaderboard dialog').toBe(0);
    const field = lb.getByRole('textbox', { name: 'Username' });
    await field.focus();
    await page.keyboard.press('1');
    await page.keyboard.press('2');
    await page.keyboard.press('3');
    await expect(field).toHaveValue('123');
    expect(await answers(), 'digits typed into the username field').toBe(0);
    expect(await getPhase(page)).toBe('idle');

    // Escape in the field closes the leaderboard and returns to the stats sheet; Escape again closes everything
    await page.keyboard.press('Escape');
    await expect(lb).toBeHidden();
    await expect(stats).toBeVisible();
    await expect(page.getByTestId('stats-sheet-close'), 'focus is inside the stats dialog again').toBeFocused();
    await page.keyboard.press('Escape');
    await expect(stats).toBeHidden();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('stats-button'), 'focus goes back to the icon that opened the sheet').toBeFocused();
    await expect(stage).toHaveJSProperty('inert', false);

    // the keyboard answers again, and nothing typed earlier leaked into the game
    expect(await answers()).toBe(0);
    await page.keyboard.press(String(q.correctIndex + 1));
    expect(await answers()).toBe(1);
    expect((await getProgress(page)).cards[q.cardId]).toMatchObject({ streak: 1 });
    probe.expectClean();
  });

  test('Escape from the credits sheet goes back to stats; the close button then closes everything and returns focus to the icon', async ({ page }) => {
    await installProbe(page);
    await openGame(page, { reset: true, fast: true });
    await waitSettled(page);
    await press(page, page.getByTestId('stats-button'));
    await press(page, page.getByTestId('row-credits'));
    await expect(page.getByRole('dialog', { name: 'Credits' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Credits' })).toBeHidden();
    await expect(page.getByRole('dialog', { name: 'Your colors' })).toBeVisible();
    await press(page, page.getByTestId('stats-sheet-close'));
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('stats-button')).toBeFocused();
    // the keyboard is live again
    await page.keyboard.press('1');
    expect((await getProgress(page)).stats.answers).toBe(1);
  });
});

// =====================================================================================================================
// 6. DONE SCREEN AND LEVELS
// =====================================================================================================================
test.describe('6. done screen and levels', () => {
  test('a first session ends by itself; Learn 10 more adds exactly 10 new cards and stops at the daily ceiling of 60', async ({ page }, info) => {
    only(info, 'phone');
    test.setTimeout(90_000);
    const probe = await installProbe(page);
    await openGame(page, { reset: true, fast: true });
    await activate(page);

    const first = await playCards(page, { wrongAt: [2, 5, 8, 11, 14, 17, 20] });
    expect(first).toHaveLength(30);
    expect(await getPhase(page)).toBe('done');
    const done = page.getByTestId('done-screen');
    await expect(done).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Done for today' })).toBeVisible();
    await expect(page.getByTestId('done-tomorrow')).toHaveText('7 colors return tomorrow.');
    await expect(page.getByTestId('live-region')).toHaveText('Done for today. 7 colors return tomorrow.');
    const milestone = page.getByTestId('done-milestone');
    await expect(milestone).toContainText('Next milestone: The 11 basic colors learned');
    await expect(milestone.getByRole('img')).toHaveAccessibleName('The 11 basic colors learned: 0 of 11');
    await expect(page.getByTestId('learn-more')).toHaveText('Learn 10 more');

    // The quota survives a reload on the same day: still done, nothing new to play.
    await waitSaved(page);
    await page.reload();
    await waitPhase(page, 'done');
    await expect(page.getByTestId('done-tomorrow')).toHaveText('7 colors return tomorrow.');

    let tomorrow = 7;
    for (const introduced of [40, 50, 60]) {
      await press(page, page.getByTestId('learn-more')); // one tap
      await waitPhase(page, 'idle');
      expect((await getProgress(page)).newToday.quota).toBe(introduced);
      await activate(page);
      const wrongAt = introduced === 40 ? [3, 7] : [];
      const batch = await playCards(page, { wrongAt });
      expect(batch, `batch to ${introduced}`).toHaveLength(10);
      expect(batch.map((c) => c.id)).toEqual(deck.cards.slice(introduced - 10, introduced).map((c) => c.id));
      expect(batch.every((c) => c.options === 4)).toBe(true);
      tomorrow += wrongAt.length;
      expect((await getProgress(page)).introduced).toBe(introduced);
      await expect(done).toBeVisible();
      await expect(page.getByTestId('done-tomorrow')).toHaveText(`${tomorrow} colors return tomorrow.`);
    }
    // the ceiling: no button any more, 60 new cards in total
    await expect(page.getByTestId('learn-more')).toHaveCount(0);
    const p = await getProgress(page);
    expect(p.introduced).toBe(60);
    expect(p.newToday).toMatchObject({ quota: 60 });
    // three presses of the button were the only real pointer input of the whole 60-card day
    const c = await probe.inputs();
    expect(c.pointerdown).toBe(3);
    expect(c.click).toBe(3);

    await waitSaved(page);
    await page.reload();
    await waitPhase(page, 'done');
    await expect(page.getByTestId('learn-more')).toHaveCount(0);
    expect((await getProgress(page)).introduced).toBe(60);
    probe.expectClean();
  });

  test('level-up: the answer that completes Level 1 shows the celebration, which dismisses itself without any tap', async ({ page }) => {
    const probe = await installProbe(page);
    await openSeeded(page, seededProgress([lastCard.id]), { fast: true });
    const q = (await getQuestion(page))!;
    expect(q.cardId).toBe(lastCard.id);
    expect(q.options).toHaveLength(4);
    expect((await getProgress(page)).levelsReached).toEqual({});
    await expect(page.getByTestId('level-up')).toHaveCount(0);

    await answerByKey(page); // the one and only input of this test
    const levelUp = page.getByTestId('level-up');
    await expect(levelUp).toBeVisible();
    const shownAt = Date.now();
    await expect(levelUp).toHaveAttribute('data-level', '1');
    await expect(levelUp).toHaveAccessibleName('Level 1 reached: Daily Clear');
    await expect(levelUp).toContainText('Daily Clear');
    await expect(levelUp.locator('.confetti')).toHaveCount(44);
    // (the Done screen follows on this very card, so the one polite message says both)
    await expect(page.getByTestId('live-region')).toHaveText('Level 1 reached: Daily Clear. Done for today. Fresh colors wait for you tomorrow.');
    expect(await levelUp.evaluate((e) => getComputedStyle(e).pointerEvents), 'the celebration never takes a tap').toBe('none');
    expect((await getProgress(page)).levelsReached.level1).toBe(D1);

    await page.waitForTimeout(1000);
    await expect(levelUp, 'still on screen after 1 s').toBeVisible();
    await expect(levelUp).toBeHidden({ timeout: 4000 });
    const shownFor = Date.now() - shownAt;
    expect(shownFor, `the celebration lasted ${shownFor} ms (2.5 s plus a fade)`).toBeGreaterThan(2000);
    expect(shownFor).toBeLessThan(3800);
    // nothing asked for input: the answer was the only gesture
    expect(await probe.gestures()).toBe(1);
    // the session is over and the Done screen is there
    await expect(page.getByTestId('done-screen')).toBeVisible();
    // the celebration does not repeat after a reload
    await waitSaved(page);
    await page.reload();
    await waitPhase(page, 'done');
    await expect(page.getByTestId('level-up')).toHaveCount(0);
    probe.expectClean();
  });
});

// =====================================================================================================================
// PWA: the service worker under the CSP, and offline play
// =====================================================================================================================
test.describe('PWA', () => {
  test('the service worker installs under the CSP and the game opens and plays offline', async ({ page, context }, info) => {
    only(info, 'phone');
    test.setTimeout(60_000);
    const probe = await installProbe(page);
    await openGame(page, { reset: true, fast: true });
    const sw = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      return { scope: reg.scope, state: (reg.active ?? reg.waiting ?? reg.installing)?.state };
    });
    expect(sw.scope).toMatch(/\/$/);
    expect(['activating', 'activated']).toContain(sw.state);
    const cached = await page.evaluate(async () => {
      const out: Record<string, string[]> = {};
      for (const k of await caches.keys()) out[k] = (await (await caches.open(k)).keys()).map((r) => new URL(r.url).pathname);
      return out;
    });
    expect(Object.keys(cached).sort()).toEqual(['hue-assets-v1', 'hue-data-v1', 'hue-shell-v1']);
    expect(cached['hue-data-v1']).toContain('/deck.json');
    expect(cached['hue-shell-v1']).toEqual(expect.arrayContaining(['/', '/manifest.webmanifest', '/grain.svg']));
    expect(cached['hue-assets-v1']!.filter((p) => p.endsWith('.js')).length).toBeGreaterThanOrEqual(2);
    expect(cached['hue-assets-v1']!.some((p) => p.endsWith('.woff2'))).toBe(true);
    probe.expectClean();

    await context.setOffline(true);
    try {
      await page.goto(gameUrl({ today: D1, fast: true }));
      await waitPhase(page, 'idle');
      await expect(page.getByTestId('card')).toBeVisible();
      expect((await getQuestion(page))!.cardId).toBe('ff0000');
      await page.keyboard.press('1');
      await waitPhase(page, 'idle');
      expect((await getProgress(page)).stats.answers).toBe(1);
    } finally {
      await context.setOffline(false);
    }
  });
});

// =====================================================================================================================
// 8. STATIC ACCESSIBILITY PASS (no new dependencies: the browser's own accessibility tree and the shared contrast maths)
// =====================================================================================================================

/** Lines of an ariaSnapshot that are a control, image or dialog WITHOUT a quoted accessible name. */
function unnamed(snapshot: string): string[] {
  return snapshot.split('\n').filter((l) => /^\s*- (button|link|checkbox|switch|textbox|combobox|radio|slider|tab|img|progressbar|dialog)(?: \[[^\]]*\])*:?\s*$/.test(l));
}

async function expectTrap(page: Page, dialog: ReturnType<Page['getByRole']>, presses: number): Promise<void> {
  const inside = () => dialog.evaluate((d) => d.contains(document.activeElement));
  for (let i = 0; i < presses; i++) {
    await page.keyboard.press('Tab');
    expect(await inside(), `Tab press ${i + 1} stays inside the dialog`).toBe(true);
  }
  for (let i = 0; i < presses; i++) {
    await page.keyboard.press('Shift+Tab');
    expect(await inside(), `Shift+Tab press ${i + 1} stays inside the dialog`).toBe(true);
  }
}

test.describe('8. accessibility', () => {
  test('every control has an accessible name, sheets are labelled modal dialogs with a focus trap, the live region exists', async ({ page }, info) => {
    only(info, 'phone');
    test.setTimeout(90_000);
    const probe = await installProbe(page);
    await openGame(page, { reset: true, fast: true });
    await waitSettled(page);

    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    expect(await page.locator('meta[name="viewport"]').getAttribute('content')).toContain('viewport-fit=cover');
    await expect(page.locator('[role="status"][aria-live="polite"]')).toHaveCount(1);
    await expect(page.getByRole('progressbar', { name: "Today's colors" })).toBeVisible();
    const tree = await page.locator('body').ariaSnapshot();
    expect(unnamed(tree), tree).toEqual([]);
    for (let k = 1; k <= 3; k++) await expect(page.getByTestId(`answer-${k}`)).toHaveAttribute('aria-keyshortcuts', String(k));
    // The stage is not the page's only content: a banner holds the icon and the arc.
    await expect(page.getByRole('banner')).toBeVisible();

    const sheets: Array<{ open: () => Promise<void>; name: string }> = [
      { name: 'Your colors', open: () => press(page, page.getByTestId('stats-button')) },
      { name: 'Credits', open: () => press(page, page.getByTestId('row-credits')) },
      { name: 'Leaderboard', open: () => press(page, page.getByTestId('row-leaderboard')) },
      { name: 'Your badge', open: () => press(page, page.getByTestId('row-badge')) },
    ];
    for (const sheet of sheets) {
      await sheet.open();
      const dialog = page.getByRole('dialog', { name: sheet.name });
      await expect(dialog, sheet.name).toBeVisible();
      await expect(dialog).toHaveAttribute('aria-modal', 'true');
      const labelText = await dialog.evaluate((d) => document.getElementById(d.getAttribute('aria-labelledby') ?? '')?.textContent ?? '');
      expect(labelText.trim(), `${sheet.name}: aria-labelledby points at a visible title`).toBe(sheet.name);
      await page.waitForTimeout(450); // the slide-in
      const snap = await dialog.ariaSnapshot();
      expect(unnamed(snap), `${sheet.name}\n${snap}`).toEqual([]);
      expect(await dialog.evaluate((d) => d.contains(document.activeElement)), `${sheet.name}: focus is moved into the dialog`).toBe(true);
      await expectTrap(page, dialog, 14);
      if (sheet.name === 'Your colors') {
        for (const id of ['toggle-sound', 'toggle-haptics', 'toggle-hint']) await expect(page.getByTestId(id)).toHaveAttribute('aria-checked', /true|false/);
      }
      if (sheet.name !== 'Your colors') {
        await page.keyboard.press('Escape'); // back to the stats sheet for the next row
        await expect(page.getByRole('dialog', { name: 'Your colors' })).toBeVisible();
      }
    }
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('stats-button'), 'focus is restored to the opener').toBeFocused();

    // Feedback and screens are announced and named too.
    await answerByKey(page, true);
    await expect(page.getByTestId('live-region')).toContainText('Not quite. It is');
    await waitPhase(page, 'idle');
    const tree2 = await page.locator('body').ariaSnapshot();
    expect(unnamed(tree2), tree2).toEqual([]);

    await openSeeded(page, seededProgress([lastCard.id]), { fast: true });
    await expect(page.getByTestId('card')).toBeVisible();
    await answerByKey(page);
    await expect(page.getByTestId('level-up')).toBeVisible();
    await expect(page.getByTestId('level-up')).toHaveAccessibleName('Level 1 reached: Daily Clear');
    await expect(page.getByTestId('done-screen')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Done for today' })).toBeVisible();
    const doneTree = await page.locator('body').ariaSnapshot();
    expect(unnamed(doneTree), doneTree).toEqual([]);
    probe.expectClean();
  });

  test('safe-area padding exists in the shipped CSS (bottom pills, top bar, sheets)', async ({ page }, info) => {
    only(info, 'phone');
    await installProbe(page);
    await openGame(page, { reset: true, fast: true });
    const css = await page.evaluate(() =>
      [...document.styleSheets].flatMap((s) => [...s.cssRules].map((r) => r.cssText)).join('\n'),
    );
    expect(css).toMatch(/\.pills[^{]*\{[^}]*safe-area-inset-bottom/);
    expect(css).toMatch(/\.layer__body[^{]*\{[^}]*safe-area-inset-top/);
    expect(css).toMatch(/\.topbar[^{]*\{[^}]*safe-area-inset-top/);
    expect(css).toMatch(/safe-area-inset-left/);
  });

  test('contrast on all 11 basic colors, measured on the rendered pixels with the shared contrastRatio', async ({ page }, info) => {
    only(info, 'phone');
    test.setTimeout(90_000);
    await installProbe(page);
    await openGame(page, { reset: true, fast: true });
    await activate(page);
    const rows: string[] = [];
    for (let i = 0; i < 11; i++) {
      await waitSettled(page);
      await page.waitForTimeout(i === 0 ? 1200 : 0); // the first-run hint fades in
      const png = decodePng(await page.screenshot({ scale: 'css' }));
      const geo = await page.evaluate(() => {
        const rect = (el: Element) => {
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        };
        const hint = document.querySelector('[data-testid="hint"]');
        const stats = document.querySelector('[data-testid="stats-button"]')!;
        return {
          hex: (document.querySelector('[data-testid="stage"]') as HTMLElement).dataset.hex!,
          vw: innerWidth,
          vh: innerHeight,
          pills: [...document.querySelectorAll('[data-testid^="answer-"]')].map((el) => ({
            ...rect(el),
            name: (el as HTMLElement).dataset.name!,
            color: getComputedStyle(el.querySelector('.pill__label')!).color,
          })),
          hint: hint ? { ...rect(hint), color: getComputedStyle(hint).color } : null,
          stats: { ...rect(stats), color: getComputedStyle(stats).color },
        };
      });
      const card = deck.cards[i]!;
      // The stimulus is the unmodified color in the middle of the screen (the top has a soft 13 % lightening, by design).
      const centre = pixelHex(png, geo.vw / 2, geo.vh * 0.4);
      const dist = Math.max(...[1, 3, 5].map((o) => Math.abs(parseInt(centre.slice(o, o + 2), 16) - parseInt(card.hex.slice(o - 1, o + 1), 16))));
      expect(dist, `${card.name}: stage pixel ${centre} vs deck color #${card.hex}`).toBeLessThanOrEqual(3);

      let worst = Infinity;
      for (const pill of geo.pills) {
        const bg = pixelHex(png, pill.x + 70, pill.y + pill.h / 2);
        const ratio = contrastRatio(rgbToHex(parseRgb(pill.color)), bg);
        worst = Math.min(worst, ratio);
        expect(ratio, `${card.name} card, pill "${pill.name}": label ${pill.color} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
      const statsBg = pixelHex(png, geo.stats.x + 3, geo.stats.y + geo.stats.h / 2);
      const statsRatio = contrastRatio(rgbToHex(parseRgb(geo.stats.color)), statsBg);
      expect(statsRatio, `${card.name} card, stats icon ${geo.stats.color} on ${statsBg}`).toBeGreaterThanOrEqual(3);
      let hintRatio = NaN;
      if (geo.hint) {
        const hintBg = pixelHex(png, geo.hint.x - 6, geo.hint.y + geo.hint.h / 2);
        hintRatio = contrastRatio(rgbToHex(parseRgb(geo.hint.color)), hintBg);
        expect(hintRatio, `hint ${geo.hint.color} on ${hintBg}`).toBeGreaterThanOrEqual(4.5);
      }
      rows.push(`${card.name.padEnd(7)} #${card.hex}  pill label min ${worst.toFixed(2)}:1  stats icon ${statsRatio.toFixed(2)}:1${geo.hint ? `  hint ${hintRatio.toFixed(2)}:1` : ''}`);
      await playCards(page, { max: 1 });
    }
    console.log(`contrast on the 11 basics (rendered pixels, WCAG ratio from shared/oklab.ts):\n${rows.join('\n')}`);
  });

  test('tap targets: answer pills at least 56 px tall and 12 px apart for 3 and 4 options, stats icon at least 44 px, all inside the viewport', async ({ page }) => {
    await installProbe(page);
    const measure = async () => {
      await waitSettled(page);
      const vp = page.viewportSize()!;
      const boxes = await page.locator('[data-testid^="answer-"]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as { x: number; y: number; width: number; height: number }));
      const icon = (await page.getByTestId('stats-button').boundingBox())!;
      boxes.forEach((b, i) => {
        expect(b.height, `pill ${i + 1} height`).toBeGreaterThanOrEqual(56);
        expect(b.width, `pill ${i + 1} width`).toBeGreaterThanOrEqual(280);
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width).toBeLessThanOrEqual(vp.width);
        expect(b.y + b.height).toBeLessThanOrEqual(vp.height);
        if (i > 0) expect(b.y - (boxes[i - 1]!.y + boxes[i - 1]!.height), `gap above pill ${i + 1}`).toBeGreaterThanOrEqual(11.5);
      });
      expect(icon.width).toBeGreaterThanOrEqual(44);
      expect(icon.height).toBeGreaterThanOrEqual(44);
      return boxes.length;
    };
    await openGame(page, { reset: true, fast: true });
    expect(await measure()).toBe(3);
    await openSeeded(page, seededProgress([deck.cards[40]!.id]), { fast: true });
    expect(await measure()).toBe(4);
  });

  test('the stimulus stays the unmodified color across at least 55 % of the screen, with 3 and with 4 options', async ({ page }, info) => {
    only(info, 'phone');
    test.setTimeout(120_000);
    await installProbe(page);
    const sizes = [
      { width: 390, height: 844 },
      { width: 412, height: 915 },
      { width: 820, height: 1180 },
      { width: 1440, height: 900 },
      { width: 844, height: 390 },
    ];
    const report: string[] = [];
    for (const size of sizes) {
      await page.setViewportSize(size);
      const cells: string[] = [];
      let sawFour = false;
      for (const i of [0, 5, 8, 20, 40]) {
        await openSeeded(page, seededProgress([deck.cards[i]!.id]), { fast: true });
        await waitSettled(page);
        await page.waitForTimeout(1250); // the hint has faded in; nothing is moving
        const pills = await page.locator('[data-testid^="answer-"]').count();
        sawFour ||= pills === 4;
        const share = unmodifiedFraction(decodePng(await page.screenshot({ scale: 'css' })), deck.cards[i]!.hex);
        cells.push(`${deck.cards[i]!.name}(${pills}) ${(100 * share).toFixed(0)}%`);
        expect(share, `${size.width}x${size.height}, ${deck.cards[i]!.name} with ${pills} options: share of the screen in the true card color`).toBeGreaterThanOrEqual(0.55);
      }
      expect(sawFour, 'a 4-option card was measured').toBe(true);
      report.push(`${size.width}x${size.height}: ${cells.join(', ')}`);
    }
    console.log(`unmodified stimulus color (within 10/255 per channel, the grain moves a channel by up to 8):\n${report.join('\n')}`);
  });

  test('the done screen fits or scrolls on small and landscape phones, and Learn 10 more stays one tap away', async ({ page }, info) => {
    only(info, 'phone');
    test.setTimeout(120_000);
    const probe = await installProbe(page);
    for (const size of [
      { width: 320, height: 568, fits: false },
      { width: 375, height: 667, fits: true },
      { width: 390, height: 844, fits: true },
      { width: 844, height: 390, fits: true },
    ]) {
      await page.setViewportSize(size);
      await openGame(page, { reset: true, fast: true });
      await activate(page);
      await playCards(page, { wrongAt: [2, 5] });
      const done = page.getByTestId('done-screen');
      await expect(done).toBeVisible();
      await page.waitForTimeout(900); // the fade-in
      const where = `${size.width}x${size.height}`;
      const parts = ['.done__title', '.done__lead', '.done__milestone', '[data-testid="learn-more"]'];
      const rects = await page.evaluate((sels) => sels.map((s) => document.querySelector(s)!.getBoundingClientRect().toJSON() as Box), parts);
      const button = page.getByTestId('learn-more');
      if (size.fits) {
        for (const [i, r] of rects.entries()) {
          expect(r.y, `${where} ${parts[i]} top`).toBeGreaterThanOrEqual(0);
          expect(r.y + r.height, `${where} ${parts[i]} is inside the viewport without scrolling`).toBeLessThanOrEqual(size.height);
          expect(r.x + r.width, `${where} ${parts[i]}`).toBeLessThanOrEqual(size.width);
        }
      }
      for (let a = 0; a < rects.length; a++) for (let b = a + 1; b < rects.length; b++) expect(overlaps(rects[a]!, rects[b]!), `${where}: ${parts[a]} overlaps ${parts[b]}`).toBe(false);
      await button.scrollIntoViewIfNeeded();
      await press(page, button);
      await waitPhase(page, 'idle');
      expect((await getProgress(page)).newToday.quota, where).toBe(40);
    }
    probe.expectClean();
  });

  test('the longest color names wrap inside their pill and the wrong-answer caption fits, at 320, 390 and 820 px wide', async ({ page }, info) => {
    only(info, 'phone');
    test.setTimeout(120_000);
    await installProbe(page);
    await installHoldFreeze(page, [HOLD_CORRECT_MS, HOLD_WRONG_MS]);
    const longest = [...deck.cards].sort((a, b) => b.name.length - a.name.length).slice(0, 4);
    expect(longest[0]!.name.length).toBeGreaterThanOrEqual(26);
    const sizes = [
      { width: 320, height: 568, maxLines: 3 },
      { width: 390, height: 844, maxLines: 2 },
      { width: 820, height: 1180, maxLines: 2 },
    ];
    for (const size of sizes) {
      await page.setViewportSize({ width: size.width, height: size.height });
      for (const card of longest) {
        await openSeeded(page, seededProgress([card.id])); // production timing, holds can be frozen
        await waitSettled(page);
        expect((await getQuestion(page))!.cardId).toBe(card.id);
        const read = () =>
          page.evaluate(() => {
            const vw = innerWidth;
            const vh = innerHeight;
            const pills = [...document.querySelectorAll('[data-testid^="answer-"]')].map((el) => {
              const r = el.getBoundingClientRect();
              const label = el.querySelector('.pill__label')!;
              const l = label.getBoundingClientRect();
              const lh = parseFloat(getComputedStyle(label).lineHeight);
              return {
                name: (el as HTMLElement).dataset.name!,
                r: { x: r.x, y: r.y, w: r.width, h: r.height },
                lines: Math.round(l.height / lh),
                labelInside: l.left >= r.left - 0.5 && l.right <= r.right + 0.5 && l.top >= r.top - 0.5 && l.bottom <= r.bottom + 0.5,
              };
            });
            return { vw, vh, pills, pageScroll: document.documentElement.scrollWidth - vw };
          });
        const idle = await read();
        expect(idle.pageScroll).toBeLessThanOrEqual(0);
        idle.pills.forEach((p, i) => {
          const where = `${size.width}px, "${p.name}" (${p.lines} lines)`;
          expect(p.lines, where).toBeLessThanOrEqual(size.maxLines);
          expect(p.labelInside, `${where}: text inside its pill`).toBe(true);
          expect(p.r.h, where).toBeGreaterThanOrEqual(56);
          expect(p.r.x + p.r.w, where).toBeLessThanOrEqual(idle.vw);
          expect(p.r.y + p.r.h, where).toBeLessThanOrEqual(idle.vh);
          if (i > 0) expect(p.r.y - (idle.pills[i - 1]!.r.y + idle.pills[i - 1]!.r.h), `${where}: gap`).toBeGreaterThanOrEqual(11.5);
        });

        if (size.width <= 390 && card === longest[0]) mkdirSync(SHOTS, { recursive: true }), await page.screenshot({ path: resolve(SHOTS, `longname-${size.width}-idle.png`), scale: 'css' });

        // wrong answer with the long name as the correct one: the caption must fit above the pills and below the top bar
        await freezeHolds(page);
        const q = (await getQuestion(page))!;
        await page.keyboard.press(String(((q.correctIndex + 1) % q.options.length) + 1));
        const caption = page.getByTestId('feedback-wrong');
        await expect(caption).toBeVisible();
        await page.waitForTimeout(650);
        if (size.width <= 390 && card === longest[0]) await page.screenshot({ path: resolve(SHOTS, `longname-${size.width}-wrong.png`), scale: 'css' });
        const c = (await caption.boundingBox())!;
        const firstPill = (await page.getByTestId('answer-1').boundingBox())!;
        const where = `${size.width}px caption "${card.name}"`;
        expect(c.x, where).toBeGreaterThanOrEqual(0);
        expect(c.x + c.width, where).toBeLessThanOrEqual(size.width);
        expect(c.y, `${where}: below the top bar`).toBeGreaterThanOrEqual(60);
        expect(c.y + c.height, `${where}: above the pills`).toBeLessThanOrEqual(firstPill.y);
        const after = await read();
        after.pills.forEach((p) => expect(p.labelInside, `${where}: pill text inside during feedback`).toBe(true));
      }
    }
  });
});

// =====================================================================================================================
// 7. VISUAL QA: screenshots to look at, plus the geometry checks that do not need eyes
// =====================================================================================================================


const VIEWPORTS = [
  { label: 'phone-390x844', width: 390, height: 844, touch: true },
  { label: 'tablet-820x1180', width: 820, height: 1180, touch: true },
  { label: 'desktop-1440x900', width: 1440, height: 900, touch: false },
  { label: 'landscape-844x390', width: 844, height: 390, touch: true },
] as const;

test.describe('7. visual QA', () => {
  test('screenshots of the first card, both feedbacks, level-up, done screen and stats sheet at 4 viewports, with geometry checks', async ({ browser }, info) => {
    only(info, 'desktop');
    test.setTimeout(240_000);
    mkdirSync(SHOTS, { recursive: true });
    for (const vp of VIEWPORTS) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, hasTouch: vp.touch, isMobile: vp.touch });
      const page = await ctx.newPage();
      const probe = await installProbe(page);
      await installHoldFreeze(page, [HOLD_CORRECT_MS, HOLD_WRONG_MS]);
      const shot = (name: string) => page.screenshot({ path: resolve(SHOTS, `${vp.label}-${name}.png`), scale: 'css' });
      const boxes = async () => {
        const pills = await page.locator('[data-testid^="answer-"]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as Box));
        const top = (await page.locator('.topbar').boundingBox())!;
        return { pills, top };
      };

      // first card
      await openGame(page, { reset: true });
      await waitSettled(page);
      await page.waitForTimeout(1200);
      await shot('1-first-card');
      const first = await boxes();
      const hint = (await page.getByTestId('hint').boundingBox())!;
      first.pills.forEach((p) => expect(overlaps(hint, p), `${vp.label}: hint overlaps a pill`).toBe(false));
      expect(hint.y).toBeGreaterThanOrEqual(first.top.y + 40);

      // mid-feedback, correct (about 350 ms in: ripple and particles in flight, check drawn)
      await freezeHolds(page);
      await answerByKey(page);
      await expect(page.getByTestId('feedback-correct')).toBeVisible();
      await page.waitForTimeout(350);
      await shot('2-feedback-correct');

      // mid-feedback, wrong (frozen: the caption has settled)
      await openGame(page, { reset: true });
      await waitSettled(page);
      await freezeHolds(page);
      await answerByKey(page, true);
      await expect(page.getByTestId('feedback-wrong')).toBeVisible();
      await page.waitForTimeout(900);
      await shot('3-feedback-wrong');
      const wrong = await boxes();
      const caption = (await page.getByTestId('feedback-wrong').boundingBox())!;
      wrong.pills.forEach((p) => expect(overlaps(caption, p), `${vp.label}: caption overlaps a pill`).toBe(false));
      expect(overlaps(caption, wrong.top) && caption.y < wrong.top.y + wrong.top.height - 0.5, `${vp.label}: caption under the top bar`).toBe(false);
      expect(caption.x).toBeGreaterThanOrEqual(0);
      expect(caption.x + caption.width).toBeLessThanOrEqual(vp.width);
      expect(caption.y + caption.height).toBeLessThanOrEqual(vp.height);
      for (const p of wrong.pills) {
        expect(p.y + p.height, `${vp.label}: pills inside the viewport`).toBeLessThanOrEqual(vp.height);
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.x + p.width).toBeLessThanOrEqual(vp.width);
      }

      // stats sheet
      await openGame(page, { reset: true, fast: true });
      await waitSettled(page);
      await press(page, page.getByTestId('stats-button'));
      await expect(page.getByRole('dialog', { name: 'Your colors' })).toBeVisible();
      await page.waitForTimeout(700);
      await shot('4-stats-sheet');
      const sheet = (await page.getByRole('dialog', { name: 'Your colors' }).boundingBox())!;
      expect(sheet.x + sheet.width, `${vp.label}: stats sheet inside the viewport`).toBeLessThanOrEqual(vp.width + 0.5);
      expect(sheet.y).toBeGreaterThanOrEqual(0);
      expect(await page.getByRole('dialog', { name: 'Your colors' }).evaluate((d) => d.scrollWidth - d.clientWidth), `${vp.label}: stats sheet has no sideways scroll`).toBeLessThanOrEqual(1);

      // level-up, then the done screen
      await openSeeded(page, seededProgress([lastCard.id]), { fast: true });
      await answerByKey(page);
      await expect(page.getByTestId('level-up')).toBeVisible();
      await page.waitForTimeout(900);
      await shot('5-level-up');
      await expect(page.getByTestId('level-up')).toBeHidden({ timeout: 5000 });
      await page.waitForTimeout(900);
      await shot('6-done');

      // the done screen of a real first day: returns-tomorrow count, milestone ring, Learn 10 more
      await openGame(page, { reset: true, fast: true });
      await activate(page);
      await playCards(page, { wrongAt: [2, 5, 8, 11, 14, 17, 20] });
      await expect(page.getByTestId('learn-more')).toBeVisible();
      await page.waitForTimeout(900);
      await shot('7-done-first-day');
      probe.expectClean();
      await ctx.close();
    }
  });

  test('the 11 basic colors in mid-feedback, correct and wrong, at 390x844 (contact sheets)', async ({ browser }, info) => {
    only(info, 'desktop');
    test.setTimeout(240_000);
    mkdirSync(SHOTS, { recursive: true });
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    const probe = await installProbe(page);
    await installHoldFreeze(page, [HOLD_CORRECT_MS, HOLD_WRONG_MS]);
    const files: Record<'correct' | 'wrong', string[]> = { correct: [], wrong: [] };
    for (const mode of ['correct', 'wrong'] as const) {
      for (let i = 0; i < 11; i++) {
        const card = deck.cards[i]!;
        await openSeeded(page, seededProgress([card.id])); // production timing: the answer is held by the freeze
        await waitSettled(page);
        await freezeHolds(page);
        await answerByKey(page, mode === 'wrong');
        await expect(page.getByTestId(mode === 'correct' ? 'feedback-correct' : 'feedback-wrong')).toBeVisible();
        await page.waitForTimeout(mode === 'correct' ? 330 : 800);
        const file = resolve(SHOTS, `basics-${mode}-${String(i + 1).padStart(2, '0')}-${card.name.toLowerCase()}.png`);
        await page.screenshot({ path: file, scale: 'css' });
        files[mode].push(file);
      }
    }
    probe.expectClean();
    await ctx.close();
    for (const mode of ['correct', 'wrong'] as const) {
      try {
        execFileSync('montage', [...files[mode], '-tile', '6x2', '-geometry', '260x563+4+4', '-background', '#222', resolve(SHOTS, `basics-${mode}-sheet.png`)]);
      } catch {
        // ImageMagick is a convenience for looking at the images; the individual files are already saved
      }
    }
  });
});
