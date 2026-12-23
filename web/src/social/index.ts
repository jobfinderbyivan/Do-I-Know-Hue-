/**
 * Public surface of the social features (leaderboard and badge). OWNED by the web-social builder: it replaces the
 * placeholder bodies below. The game shell (owned by the web-game builder) imports ONLY these three names, so both
 * can be built in parallel. Keep these signatures stable.
 */
import type { ReactElement } from 'react';
import type { Deck, ISODate, Progress } from '@shared/index';

export interface SocialSheetProps {
  open: boolean;
  onClose: () => void;
  progress: Progress;
  deck: Deck;
  today: ISODate;
}

/** Leaderboard sheet. Shows the one-time join step (username and consent) only when the user is not joined yet. */
export function LeaderboardSheet(_props: SocialSheetProps): ReactElement | null {
  return null; // placeholder until the web-social builder implements it
}

/** Badge studio: swipeable six-style carousel, locked preview before Level 3, PNG export after. */
export function BadgeStudio(_props: SocialSheetProps): ReactElement | null {
  return null; // placeholder until the web-social builder implements it
}

export interface SyncStatus {
  joined: boolean;
  username: string | null;
  lastError: string | null;
}

/** Background sync of progress to the leaderboard server. Does nothing unless the user has joined (explicit consent). */
export function useLeaderboardSync(_progress: Progress, _deck: Deck, _today: ISODate): SyncStatus {
  return { joined: false, username: null, lastError: null }; // placeholder until the web-social builder implements it
}
