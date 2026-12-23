/**
 * Attribution text for the deck manifest (shown on the in-app Credits screen) and its builders.
 * Provisional text: docs/research/data-and-ordering.md section 9.2, with the licence text read from the vendored LICENSE file
 * so the legal text is never retyped.
 */

import { wrapText } from './text';

export interface ColorNameListProvenance {
  name: string;
  url: string;
  commit: string;
  commit_date: string;
  license: string;
  copyright: string;
}

export interface ChangesMade {
  /** The source was cut down to its curated "Best of" subset. */
  bestOfOnly?: boolean;
  /** Number of names removed by the hygiene drop list. */
  removed: number;
  /** Near-identical colors were thinned. */
  thinned: boolean;
}

/** The "Changes made" paragraph. Derived from what the build really did, so it cannot drift from the code. */
export function changesParagraph(c: ChangesMade): string {
  const parts: string[] = [];
  if (c.bestOfOnly) parts.push('only the "Best of" subset is used');
  if (c.removed > 0) parts.push(`${c.removed} ${c.removed === 1 ? 'name was' : 'names were'} removed`);
  if (c.thinned) parts.push('near-identical colors were thinned');
  parts.push('difficulty tiers and color families were added');
  return wrapText(`Changes made for this app: ${parts.join('; ')}. The names and hex values themselves are unchanged.`, 78);
}

/** Attribution for the provisional deck. `licenseText` is the full text of the vendored LICENSE file. */
export function provisionalAttribution(prov: ColorNameListProvenance, licenseText: string, changes: ChangesMade): string {
  return [
    `Color names: "${prov.name}" (${prov.url}),`,
    `commit ${prov.commit}, by David Aerne (meodai)`,
    'and many contributors. Used under the MIT License.',
    '',
    licenseText.trim(),
    '',
    changesParagraph(changes),
  ].join('\n');
}

export const UNVERIFIED_LICENSE = 'UNVERIFIED: see report';

/** Attribution for a register deck whose reuse terms have not been confirmed. Replace it once they are. */
export function unverifiedRegisterAttribution(baseUrl: string, retrievedAt: string, changes: ChangesMade): string {
  return [
    `Color names and hex values: the color register at ${baseUrl}, retrieved ${retrievedAt} by DoIKnowHueBot/0.1.`,
    'Terms of reuse: NOT VERIFIED (see data/register/ORCN_Extraction_Report.md). Replace this notice with the',
    "register's required attribution before release.",
    '',
    changesParagraph(changes),
  ].join('\n');
}
