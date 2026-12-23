import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assignIds, buildCards, computeDeckId, makeDeck, serializeDeck } from './deck';
import { buildProvisionalDeck } from '../build-deck';
import { ROOT, provisional } from './test-support';

describe('card ids', () => {
  it('is the lowercase hex, with -2, -3 suffixes for repeated hex values, ordered by name not by position', () => {
    const cards = [
      { name: 'Zulu', hex: 'FF0000' },
      { name: 'Alpha', hex: '#ff0000' },
      { name: 'Mid', hex: 'ff0000' },
      { name: 'Solo', hex: '00ff00' },
    ];
    expect(assignIds(cards)).toEqual(['ff0000-3', 'ff0000', 'ff0000-2', '00ff00']);
  });

  it('is stable when the introduction order changes (same name and hex give the same id)', () => {
    const base = [
      { name: 'B', hex: 'aaaaaa' }, { name: 'A', hex: 'aaaaaa' }, { name: 'C', hex: 'bbbbbb' }, { name: 'D', hex: 'aaaaaa' },
    ];
    const idOf = (cards: typeof base): Map<string, string> => {
      const ids = assignIds(cards);
      return new Map(cards.map((c, i) => [c.name, ids[i]!]));
    };
    const a = idOf(base);
    const b = idOf([...base].reverse());
    expect([...a]).toEqual(expect.arrayContaining([...b]));
    expect(a.size).toBe(4);
  });

  it('gives unique ids to every card of the provisional deck, equal to the hex (no collisions after thinning)', () => {
    const { deck } = provisional();
    expect(new Set(deck.cards.map((c) => c.id)).size).toBe(deck.cards.length);
    expect(deck.cards.every((c) => c.id === c.hex && /^[0-9a-f]{6}$/.test(c.hex))).toBe(true);
  });
});

describe('manifest', () => {
  const { deck } = provisional();

  it('has the fields of DECISIONS.md section 4', () => {
    const m = deck.manifest;
    expect(m.schema).toBe(1);
    expect(m.kind).toBe('provisional');
    expect(m.size).toBe(deck.cards.length);
    expect(m.size).toBe(4447);
    expect(m.families).toEqual(['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'magenta', 'pink', 'brown', 'white', 'grey', 'black']);
    expect(Object.keys(m.source).sort()).toEqual(['commit', 'license', 'name', 'retrievedAt', 'url']);
    expect(m.source).toMatchObject({ name: 'color-name-list', license: 'MIT', commit: 'f889f531210c04a62d2bc5394315ab203ee960c2', url: 'https://github.com/meodai/color-names' });
  });

  it('computes deckId as the first 12 hex characters of the sha1 of the ids joined by commas', () => {
    const ids = deck.cards.map((c) => c.id);
    const expected = createHash('sha1').update(ids.join(','), 'utf8').digest('hex').slice(0, 12);
    expect(deck.manifest.deckId).toBe(expected);
    expect(computeDeckId(['a', 'b'])).toBe(createHash('sha1').update('a,b').digest('hex').slice(0, 12));
  });

  it('changes deckId when the card set changes, and keeps it when nothing changes', () => {
    expect(computeDeckId(['a', 'b'])).not.toBe(computeDeckId(['a', 'c']));
    expect(computeDeckId(['a', 'b'])).toBe(computeDeckId(['a', 'b']));
  });

  it('carries the MIT attribution text with the "Changes made" paragraph', () => {
    const t = deck.manifest.attribution;
    expect(t).toContain('Used under the MIT License.');
    expect(t).toContain('Copyright (c) 2017 David Aerne');
    expect(t).toContain('Changes made for this app: only the "Best of" subset is used; 2 names were');
  });

  it('uses the attribution text of the research report section 9.2, character for character', () => {
    const report = readFileSync(`${ROOT}docs/research/data-and-ordering.md`, 'utf8');
    const block = /### 9\.2[\s\S]*?```\n([\s\S]*?)\n```/.exec(report)?.[1];
    expect(block).toBeDefined();
    expect(deck.manifest.attribution).toBe(block);
  });
});

describe('serialization and determinism', () => {
  it('writes valid JSON that round-trips to the same deck, one card per line', () => {
    const { deck, json } = provisional();
    const parsed = JSON.parse(json) as { manifest: unknown; cards: unknown[][] };
    expect(parsed.manifest).toEqual(deck.manifest);
    expect(parsed.cards).toHaveLength(deck.cards.length);
    expect(parsed.cards[0]).toEqual(['ff0000', 'Red', 'ff0000', 0, 0]);
    expect(json.split('\n').length).toBe(deck.cards.length + 4);
    expect(serializeDeck(deck)).toBe(json);
  });

  it('keeps non-ASCII names literally (UTF-8), not as \\u escapes', () => {
    const { json } = provisional();
    expect(json).toMatch(/[é]/);
    expect(json).not.toMatch(/\\u00e9/);
  });

  it('is byte-identical on two independent builds (sha256 equal)', () => {
    const a = buildProvisionalDeck(ROOT);
    const b = buildProvisionalDeck(ROOT);
    expect(a.sha256).toBe(b.sha256);
    expect(a.json).toBe(b.json);
  });

  it('does not depend on the order of the input candidates', () => {
    const cands = [
      { name: 'Red', hex: '#ff0000', good: true }, { name: 'Blue', hex: '#0000ff', good: true }, { name: 'Sea Foam', hex: '#71eeb8', good: true },
      { name: 'Crimson Boy', hex: '#b44933', good: true }, { name: 'Kale', hex: '#648251', good: true }, { name: 'Abyssal', hex: '#404c57', good: true },
    ];
    const corpus = cands.map((c) => c.name);
    const a = buildCards({ corpusNames: corpus, candidates: cands, thinDelta: 0.005 });
    const b = buildCards({ corpusNames: corpus, candidates: [...cands].reverse(), thinDelta: 0.005 });
    expect(a.cards).toEqual(b.cards);
  });

  it('keeps a committed web/public/deck.json in sync with the pipeline (skipped when absent or built from another source)', () => {
    const path = `${ROOT}web/public/deck.json`;
    if (!existsSync(path)) return;
    const onDisk = readFileSync(path, 'utf8');
    if ((JSON.parse(onDisk) as { manifest: { kind: string } }).manifest.kind !== 'provisional') return;
    expect(onDisk).toBe(provisional().json);
  });
});

describe('makeDeck', () => {
  it('numbers the manifest from the cards it is given', () => {
    const deck = makeDeck(
      [{ name: 'Red', hex: 'ff0000', tier: 0, fam: 0, score: 0 }, { name: 'Other Red', hex: 'ff0000', tier: 2, fam: 0, score: 0.5 }],
      { kind: 'register', source: { name: 'x', url: '', license: 'UNVERIFIED: see report', commit: '', retrievedAt: '' }, attribution: 'a' },
    );
    expect(deck.manifest.size).toBe(2);
    expect(deck.cards.map((c) => c.id)).toEqual(['ff0000-2', 'ff0000']); // "Other Red" sorts before "Red"
  });
});
