/**
 * The deck pipeline proper: candidates in, ordered cards out. No file or network access here, so it is easy to test.
 *
 *   candidates -> priority sort -> (optional) greedy thinning -> Oklab/OKLCH -> nearest neighbour -> score S
 *              -> tiers -> 13 families -> introduction order
 *
 * The same code runs for the provisional deck (color-name-list "Best of", thinning on) and for the register deck
 * (every entry, thinning off by default: the user wants every entry; we only LOG how many thinning would have dropped).
 */

import { createHash } from 'node:crypto';
import type { Deck, DeckCard, DeckManifest } from '../../shared/types';
import { assignTiers, combineScore, documentFrequency, scoreComponents } from './difficulty';
import { FAMILIES, classifyFamily, familyIndex } from './families';
import { hexToOklab, normalizeHex, oklabToOklch } from './oklab';
import { introductionOrder } from './ordering';
import { compareCodePoints } from './text';
import { greedyThin, nearestNeighbourDistances, sortByPriority, type Prioritizable } from './thinning';
import { INTERLEAVE_MEMORY, INTERLEAVE_WINDOW } from './vocab';

export interface Candidate extends Prioritizable {
  /** '#rrggbb' or 'rrggbb', any letter case. */
  hex: string;
}

export interface BuildInput {
  /** Every name of the source (used only for word rarity: how many names contain each word). */
  corpusNames: readonly string[];
  candidates: readonly Candidate[];
  /** Greedy thinning distance in Oklab, or null to keep every candidate. */
  thinDelta: number | null;
  /** When thinning is off, also count how many cards thinning at this distance WOULD drop (for the log). */
  reportThinDelta?: number;
  window?: number;
  memory?: number;
}

export interface BuiltCard {
  name: string;
  /** Lowercase 'rrggbb'. */
  hex: string;
  tier: number;
  fam: number;
  /** Difficulty score S. */
  score: number;
}

export interface BuildOutput {
  /** Cards in introduction order. */
  cards: BuiltCard[];
  tierCuts: number[];
  tierSizes: number[];
  missingBasics: string[];
  thinning: { applied: boolean; delta: number | null; before: number; after: number; wouldDropAt?: { delta: number; count: number } };
}

function labOf(items: readonly Candidate[]): Float64Array {
  const lab = new Float64Array(items.length * 3);
  items.forEach((c, i) => {
    const { L, a, b } = hexToOklab(c.hex);
    lab[3 * i] = L;
    lab[3 * i + 1] = a;
    lab[3 * i + 2] = b;
  });
  return lab;
}

export function buildCards(input: BuildInput): BuildOutput {
  const window = input.window ?? INTERLEAVE_WINDOW;
  const memory = input.memory ?? INTERLEAVE_MEMORY;
  const sorted = sortByPriority(input.candidates);
  const sortedLab = labOf(sorted);

  let keptPositions: number[];
  let wouldDropAt: { delta: number; count: number } | undefined;
  if (input.thinDelta !== null) {
    keptPositions = greedyThin(sortedLab, input.thinDelta);
  } else {
    keptPositions = sorted.map((_, i) => i);
    if (input.reportThinDelta !== undefined) {
      wouldDropAt = { delta: input.reportThinDelta, count: sorted.length - greedyThin(sortedLab, input.reportThinDelta).length };
    }
  }
  const deck = keptPositions.map((i) => sorted[i]!);
  const lab = labOf(deck);
  const names = deck.map((c) => c.name);

  const nn = nearestNeighbourDistances(lab);
  const df = documentFrequency(input.corpusNames);
  const S = combineScore(scoreComponents(names, df, nn));
  const { tier, cuts } = assignTiers(names, S);
  const fam = deck.map((_, i) => familyIndex(classifyFamily(oklabToOklch({ L: lab[3 * i]!, a: lab[3 * i + 1]!, b: lab[3 * i + 2]! }))));
  const { order, missingBasics } = introductionOrder(names, S, tier, fam, window, memory);

  const cards = order.map<BuiltCard>((i) => ({ name: deck[i]!.name, hex: normalizeHex(deck[i]!.hex), tier: tier[i]!, fam: fam[i]!, score: S[i]! }));
  const tierSizes = [0, 1, 2, 3, 4, 5].map((t) => cards.filter((c) => c.tier === t).length);
  return {
    cards,
    tierCuts: cuts,
    tierSizes,
    missingBasics,
    thinning: { applied: input.thinDelta !== null, delta: input.thinDelta, before: sorted.length, after: deck.length, ...(wouldDropAt ? { wouldDropAt } : {}) },
  };
}

/**
 * Card ids: the lowercase hex, with '-2', '-3' suffixes when several cards share a hex (DECISIONS.md section 4).
 * Stable by construction: within a group of equal hex the cards are ordered by NAME (code point), not by their position
 * in the introduction order, so a card keeps its id when the ordering rules or other cards change.
 * Returns ids parallel to the input array.
 */
export function assignIds(cards: readonly { name: string; hex: string }[]): string[] {
  const groups = new Map<string, number[]>();
  cards.forEach((c, i) => {
    const key = normalizeHex(c.hex);
    const g = groups.get(key);
    if (g) g.push(i);
    else groups.set(key, [i]);
  });
  const ids = new Array<string>(cards.length);
  for (const [hex, members] of groups) {
    members.sort((i, j) => compareCodePoints(cards[i]!.name, cards[j]!.name) || i - j);
    members.forEach((cardIndex, k) => {
      ids[cardIndex] = k === 0 ? hex : `${hex}-${k + 1}`;
    });
  }
  return ids;
}

/** First 12 hex characters of the sha1 of the card ids joined by commas (DECISIONS.md section 4). */
export function computeDeckId(ids: readonly string[]): string {
  return createHash('sha1').update(ids.join(','), 'utf8').digest('hex').slice(0, 12);
}

export type ManifestPieces = Pick<DeckManifest, 'kind' | 'source' | 'attribution'>;

/** Turn built cards into the deck of DECISIONS.md section 4. */
export function makeDeck(cards: readonly BuiltCard[], pieces: ManifestPieces): Deck {
  const ids = assignIds(cards);
  const deckCards: DeckCard[] = cards.map((c, i) => ({ id: ids[i]!, name: c.name, hex: c.hex, tier: c.tier, fam: c.fam }));
  const manifest: DeckManifest = {
    schema: 1,
    deckId: computeDeckId(ids),
    size: deckCards.length,
    kind: pieces.kind,
    source: pieces.source,
    families: [...FAMILIES],
    attribution: pieces.attribution,
  };
  return { manifest, cards: deckCards };
}

/**
 * Serialize a deck as JSON: the manifest on one line, then one card per line (small diffs, valid JSON, UTF-8 kept
 * literally). Byte-identical for identical input: no timestamps, fixed key order.
 */
export function serializeDeck(deck: Deck): string {
  const lines = deck.cards.map((c) => JSON.stringify([c.id, c.name, c.hex, c.tier, c.fam]));
  return `{"manifest":${JSON.stringify(deck.manifest)},\n"cards":[\n${lines.join(',\n')}\n]}\n`;
}
