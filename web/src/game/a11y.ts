/**
 * Screen-reader messages for the polite live region (docs/DECISIONS.md section 10, "Never rely on color alone").
 * Feedback is also drawn as an icon, a shape change and motion; these strings are the spoken twin.
 */

export function feedbackMessage(correct: boolean, correctName: string): string {
  return correct ? 'Correct' : `Not quite. It is ${correctName}`;
}

export function doneMessage(tomorrow: number): string {
  if (tomorrow <= 0) return 'Done for today. Fresh colors wait for you tomorrow.';
  return `Done for today. ${tomorrow} ${tomorrow === 1 ? 'color returns' : 'colors return'} tomorrow.`;
}

export function levelMessage(level: 1 | 2 | 3): string {
  return `Level ${level} reached: ${LEVEL_COPY[level].name}.`;
}

/** Wording for the levels, exactly as docs/DECISIONS.md section 5 names them. */
export const LEVEL_COPY: Record<1 | 2 | 3, { name: string; line: string }> = {
  1: { name: 'Daily Clear', line: 'Every color answered correctly at least once.' },
  2: { name: 'Weekly Clear', line: 'Every color recalled correctly three times in a row.' },
  3: { name: 'Certified Color Knower', line: 'Every color recalled correctly five times in a row.' },
};

