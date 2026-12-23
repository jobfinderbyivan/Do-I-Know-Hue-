import { describe, expect, it } from 'vitest';
import { applyHygieneDrops, heuristicDropHit, loadHygieneFile, wordlistHits } from './hygiene';
import { readColorNameList } from './sources';
import { ROOT } from './test-support';

describe('word-list heuristic', () => {
  it('matches whole tokens only (no Scunthorpe problem)', () => {
    expect(wordlistHits('Cockatoo')).toEqual({});
    expect(wordlistHits('Naked Noodle').sexual_or_vulgar).toEqual(['naked']);
    expect(wordlistHits('Nipple').sexual_or_vulgar).toEqual(['nipple']);
  });
  it('ignores accents and flags review-only categories without marking them for drop', () => {
    expect(wordlistHits('Blood Orange')).toEqual({ violence_death: ['blood'] });
    expect(heuristicDropHit('Blood Orange')).toBe(false);
    expect(wordlistHits('Apple Cherry').brand_review).toEqual(['apple']);
  });
});

describe('hygiene-drops.json', () => {
  const file = loadHygieneFile(`${ROOT}data/source/hygiene-drops.json`);
  const best = readColorNameList(ROOT).rows.filter((r) => r.good);

  it('lists exactly the two names the research dropped', () => {
    expect(file.drop.map((d) => d.name).sort()).toEqual(['Naked Noodle', 'Nipple']);
  });

  it('equals what the heuristic finds in the Best of set once the reviewed false positive is excluded', () => {
    const keep = new Set(file.reviewedAndKept.map((k) => k.name));
    const flagged = best.filter((r) => heuristicDropHit(r.name) && !keep.has(r.name)).map((r) => r.name).sort();
    expect(flagged).toEqual(file.drop.map((d) => d.name).sort());
    expect(best.some((r) => r.name === 'Van Dyke Brown' && heuristicDropHit(r.name))).toBe(true); // the false positive exists and is exempted
  });

  it('removes only listed names, matched case-insensitively, and reports names it could not find', () => {
    const recs = [{ name: 'Nipple' }, { name: 'nipple ' }, { name: 'Red' }];
    const r = applyHygieneDrops(recs, [{ name: 'NIPPLE', reason: '' }, { name: 'Missing One', reason: '' }]);
    expect(r.kept).toEqual([{ name: 'Red' }]);
    expect(r.dropped).toHaveLength(2);
    expect(r.unmatched).toEqual(['Missing One']);
  });
});
