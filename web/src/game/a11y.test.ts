import { describe, expect, it } from 'vitest';
import { doneMessage, feedbackMessage, levelMessage, LEVEL_COPY } from './a11y';

describe('live region messages (docs/DECISIONS.md section 10)', () => {
  it('correct answer says "Correct"', () => {
    expect(feedbackMessage(true, 'Teal')).toBe('Correct');
  });
  it('wrong answer names the right color', () => {
    expect(feedbackMessage(false, 'Ā̄kau Blue')).toBe('Not quite. It is Ā̄kau Blue');
  });
  it('done message counts what returns tomorrow', () => {
    expect(doneMessage(0)).toMatch(/Done for today/);
    expect(doneMessage(1)).toBe('Done for today. 1 color returns tomorrow.');
    expect(doneMessage(12)).toBe('Done for today. 12 colors return tomorrow.');
  });
  it('level messages use the names of section 5, and never call the deck official', () => {
    expect(levelMessage(1)).toBe('Level 1 reached: Daily Clear.');
    expect(LEVEL_COPY[2].name).toBe('Weekly Clear');
    expect(LEVEL_COPY[3].name).toBe('Color Knower'); // 'Certified' belongs to the server-verified badge only
    for (const l of [1, 2, 3] as const) expect(LEVEL_COPY[l].line.toLowerCase()).not.toContain('official');
  });
});
