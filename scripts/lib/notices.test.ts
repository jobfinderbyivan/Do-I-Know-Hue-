import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ROOT, provisional } from './test-support';

const notices = readFileSync(`${ROOT}THIRD_PARTY_NOTICES.md`, 'utf8');
const licenseOf = (pkg: string): string => readFileSync(`${ROOT}node_modules/@fontsource-variable/${pkg}/LICENSE`, 'utf8').replace(/\s+$/, '');

describe('THIRD_PARTY_NOTICES.md', () => {
  it('contains the color-name-list attribution exactly as the deck manifest ships it, and the pinned commit', () => {
    const { manifest } = provisional().deck;
    expect(notices).toContain(manifest.attribution);
    expect(notices).toContain(manifest.source.commit);
  });

  it('quotes the MIT licence file that is vendored with the data, verbatim', () => {
    const mit = readFileSync(`${ROOT}data/source/color-name-list/LICENSE`, 'utf8').trim();
    expect(notices).toContain(mit);
  });

  it('quotes the SIL Open Font License files of the Fraunces and Inter packages, verbatim', () => {
    for (const pkg of ['fraunces', 'inter']) {
      expect(notices, pkg).toContain(licenseOf(pkg));
      expect(notices).toContain(`@fontsource-variable/${pkg}`);
    }
  });

  it('says that no register data is included and that its reuse terms must be verified first', () => {
    expect(notices).toMatch(/No data from the color register/);
    expect(notices).toMatch(/terms must be read first/);
  });
});
