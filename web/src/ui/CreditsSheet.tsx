/**
 * Credits: the deck's attribution text (from deck.json, MIT licence), the font notices and the full third-party
 * notices file. The notices are imported as raw text from THIRD_PARTY_NOTICES.md so there is one source of truth;
 * this sheet is its own lazy chunk, so that text is only downloaded when someone opens Credits.
 * Wording rule: the deck is never called "official" (docs/DECISIONS.md section 4).
 */
import type { ReactElement } from 'react';
import type { Deck } from '@shared/index';
import notices from '../../../THIRD_PARTY_NOTICES.md?raw';
import { Sheet } from './Sheet';

export interface CreditsSheetProps {
  open: boolean;
  onClose: () => void;
  deck: Deck;
  reduced: boolean;
}

export default function CreditsSheet({ open, onClose, deck, reduced }: CreditsSheetProps): ReactElement {
  const source = deck.manifest.source;
  return (
    <Sheet open={open} onClose={onClose} title="Credits" testId="credits-sheet" reduced={reduced}>
      <div className="credits">
        <section>
          <h3>Color names</h3>
          <p>
            The color names come from the community-curated list "{source.name}" ({source.license} License). This is a provisional deck, not a registry or an
            authority on color names.
          </p>
          <pre data-testid="credits-attribution">{deck.manifest.attribution}</pre>
        </section>
        <section>
          <h3>Fonts</h3>
          <p>
            Fraunces (display) and Inter (interface), both under the SIL Open Font License 1.1, served from this app with no request to any other site.
            Copyright 2020 The Fraunces Project Authors; copyright 2016 The Inter Project Authors.
          </p>
        </section>
        <details>
          <summary>Full licence notices</summary>
          <pre data-testid="credits-notices">{notices}</pre>
        </details>
      </div>
    </Sheet>
  );
}
