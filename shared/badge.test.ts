import { describe, expect, it } from 'vitest';
import { loadReferenceDeck, makeTinyDeck } from './__fixtures__/reference-deck';
import {
  BADGE_STYLES,
  buildBadgeData,
  formatCount,
  TITLE_CERTIFIED,
  TITLE_IN_PROGRESS,
  TITLE_OFFICIAL,
  TITLE_SELF_REPORTED,
} from './badge';
import { addDays } from './dates';
import { applyAnswer, createProgress } from './progress';
import { newCardState } from './scheduler';
import type { Deck, Progress } from './types';

function reachLevel3(deck: Deck, extraOffsets: number[] = []): Progress {
  let p = createProgress(deck, '2026-01-01');
  for (const off of [0, 2, 6, 14, 30, ...extraOffsets]) for (const c of deck.cards) p = applyAnswer(p, c.id, true, addDays('2026-01-01', off), deck);
  return p;
}

const text = (b: ReturnType<typeof buildBadgeData>) => [b.title, b.altTitle ?? '', b.headline, b.subline, b.deckName, b.displayName].join(' | ');

describe('BADGE_STYLES', () => {
  it('has the six styles with names and taglines', () => {
    expect(BADGE_STYLES.map((s) => s.id)).toEqual(['classic', 'neon', 'regal', 'playful', 'minimal', 'retro']);
    for (const s of BADGE_STYLES) {
      expect(s.name.length).toBeGreaterThan(0);
      expect(s.tagline.length).toBeGreaterThan(0);
    }
  });
});

describe('buildBadgeData on a finished deck', () => {
  const deck = makeTinyDeck(3);
  const p = reachLevel3(deck);

  it('a verified player gets "Certified Color Knower", a serial and the honest numbers', () => {
    const b = buildBadgeData(p, deck, { displayName: 'Anna', verified: true, serial: 'HUE-0001' });
    expect(b).toMatchObject({
      title: TITLE_CERTIFIED,
      verified: true,
      selfReported: false,
      eligible: true,
      coloursMemorized: 3,
      deckSize: 3,
      memorySpanDays: 16,
      monthProven: false,
      earnedOn: '2026-01-31',
      serial: 'HUE-0001',
      altTitle: null,
      displayName: 'Anna',
    });
    expect(b.headline).toBe('All 3 colors recalled five times in a row');
    expect(b.subline).toBe('Memory span: 16 days \u00b7 Earned 2026-01-31 \u00b7 No. HUE-0001');
  });

  it('a local-only badge says self-reported, never certified, and has no serial', () => {
    const b = buildBadgeData(p, deck, { displayName: 'Anna', verified: false, serial: 'HUE-0001' });
    expect(b.title).toBe(TITLE_SELF_REPORTED);
    expect(b.selfReported).toBe(true);
    expect(b.serial).toBeNull();
    expect(text(b)).not.toMatch(/certified/i);
  });

  it('never says "official" unless the deck is official', () => {
    expect(text(buildBadgeData(p, deck, { displayName: 'Anna', verified: true }))).not.toMatch(/official/i);
    const sneaky = buildBadgeData(p, deck, { displayName: 'Anna', verified: true, deckName: 'Official Color Register, 6,000 colors' });
    expect(text(sneaky)).not.toMatch(/official/i);
    expect(sneaky.deckName).toBe('Color Register, 6,000 colors');
    const real = buildBadgeData(p, deck, { displayName: 'Anna', verified: true, deckIsOfficial: true, deckName: 'Official Color Register' });
    expect(real.altTitle).toBe(TITLE_OFFICIAL);
    expect(real.deckName).toBe('Official Color Register');
    expect(buildBadgeData(p, deck, { displayName: 'Anna', verified: false, deckIsOfficial: true }).altTitle).toBeNull(); // unverified: no alternate title
  });

  it('Month-Proven appears only when the memory span reaches 30 days', () => {
    const long = reachLevel3(deck, [62]);
    const b = buildBadgeData(long, deck, { displayName: 'Anna', verified: true });
    expect(b.memorySpanDays).toBe(32);
    expect(b.monthProven).toBe(true);
    expect(b.subline).toContain('Month-Proven');
    expect(buildBadgeData(p, deck, { displayName: 'Anna', verified: true }).subline).not.toContain('Month-Proven');
  });

  it('never claims "no cards for a month"', () => {
    expect(text(buildBadgeData(reachLevel3(deck, [62]), deck, { displayName: 'A', verified: true }))).not.toMatch(/no cards|nothing due|never again/i);
  });

  it('cleans the display name and falls back when empty', () => {
    expect(buildBadgeData(p, deck, { displayName: '  Anna   Lee  ', verified: true }).displayName).toBe('Anna Lee');
    expect(buildBadgeData(p, deck, { displayName: '   ', verified: true }).displayName).toBe('A Color Knower');
    expect(buildBadgeData(p, deck, { displayName: 'x'.repeat(100), verified: true }).displayName).toHaveLength(40);
  });

  it('does not mutate its inputs', () => {
    const before = JSON.stringify(p);
    buildBadgeData(p, deck, { displayName: 'Anna', verified: true });
    expect(JSON.stringify(p)).toBe(before);
  });
});

describe('buildBadgeData before the game is beaten', () => {
  const deck = loadReferenceDeck();

  it('is not eligible, says "in progress", shows how many colors are done, and never "certified"', () => {
    let p = createProgress(deck, '2026-01-01');
    const cards = { ...p.cards };
    for (const c of deck.cards.slice(0, 1200)) cards[c.id] = { ...newCardState(), best: 5, streak: 5 };
    p = { ...p, cards, introduced: 1200 };
    const b = buildBadgeData(p, deck, { displayName: 'Anna', verified: true, serial: 'S1' });
    expect(b.eligible).toBe(false);
    expect(b.title).toBe(TITLE_IN_PROGRESS);
    expect(b.coloursMemorized).toBe(1200);
    expect(b.earnedOn).toBeNull();
    expect(b.headline).toBe('1,200 of 4,447 colors recalled five times in a row');
    expect(b.subline).toContain('Not yet earned');
    expect(text(b)).not.toMatch(/certified/i);
  });

  it('reads the deck size from the deck (no hard-coded count) and names the deck honestly', () => {
    const b = buildBadgeData(createProgress(deck, '2026-01-01'), deck, { displayName: 'Anna', verified: false });
    expect(b.deckSize).toBe(4447);
    expect(b.deckName).toBe('Provisional deck, 4,447 colors');
    const other = makeTinyDeck(12345);
    expect(buildBadgeData(createProgress(other, '2026-01-01'), other, { displayName: 'Anna', verified: false }).deckName).toBe('Provisional deck, 12,345 colors');
  });
});

describe('formatCount', () => {
  it('adds thousands separators the same way everywhere', () => {
    expect([0, 7, 999, 1000, 4447, 1234567].map(formatCount)).toEqual(['0', '7', '999', '1,000', '4,447', '1,234,567']);
  });
});
