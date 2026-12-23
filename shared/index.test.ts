import { describe, expect, it } from 'vitest';
import * as shared from './index';

describe('shared/index.ts', () => {
  it('exports the public API of every module', () => {
    const names = [
      // dates, rng, deck
      'todayLocal', 'addDays', 'daysBetween', 'isISODate', 'mulberry32', 'rngFromString', 'pick', 'shuffle', 'int', 'deckFromFile', 'deckIndex',
      // scheduler, stages, progress, session
      'intervalDays', 'answer', 'isDue', 'queueOf', 'LAPSE_DROP', 'queueCounts', 'countsOut', 'latchLevels', 'memorySpanDays', 'monthProven', 'milestones', 'nextMilestone',
      'createProgress', 'applyAnswer', 'deriveStats', 'checkDeck', 'rebaseProgress', 'buildSession', 'beginDay', 'remainingToday', 'isDoneToday',
      // colors, quiz, server, identity, badge
      'hexToOklab', 'oklabDistance', 'relativeLuminance', 'contrastRatio', 'bestTextColor', 'overlayTint', 'buildQuizIndex', 'makeQuestion', 'checkQuestion',
      'validateSnapshot', 'normalizeUsername', 'validateUsername', 'BADGE_STYLES', 'buildBadgeData',
    ];
    for (const n of names) expect((shared as Record<string, unknown>)[n], n).toBeDefined();
  });
});
