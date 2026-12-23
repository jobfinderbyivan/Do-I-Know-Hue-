/** Helpers for the deck-pipeline tests: the repository root and a memoized provisional build (it takes about a second). */
import { fileURLToPath } from 'node:url';
import { buildProvisionalDeck, type BuildResult } from '../build-deck';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));

let cached: BuildResult | undefined;
export function provisional(): BuildResult {
  cached ??= buildProvisionalDeck(ROOT);
  return cached;
}
