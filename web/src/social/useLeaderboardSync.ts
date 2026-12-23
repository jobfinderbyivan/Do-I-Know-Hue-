/**
 * React bindings for the sync controller and the credential store.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Deck, ISODate, Progress } from '@shared/index';
import { credentials, type SocialRecord } from './credentials';
import { syncController } from './syncController';
import type { SyncStatusDetail } from './types';

export interface SyncStatus {
  joined: boolean;
  username: string | null;
  lastError: string | null;
}

/** The player's join record (null when not joined), re-rendering when it changes in this or another tab. */
export function useSocialRecord(): SocialRecord | null {
  return useSyncExternalStore(credentials.subscribe, credentials.getSnapshot, () => null);
}

/** The controller's detailed status (adds `syncing` and `lastSyncAt`). */
export function useSyncDetail(): SyncStatusDetail {
  return useSyncExternalStore(syncController.subscribe, syncController.getStatus, syncController.getStatus);
}

/**
 * Background sync of progress to the leaderboard. Does nothing unless the player has joined (explicit consent): the
 * controller checks the credential store before every request, not just once.
 */
export function useLeaderboardSync(progress: Progress, deck: Deck, today: ISODate): SyncStatus {
  useEffect(() => syncController.attach(), []);
  useEffect(() => {
    syncController.update(progress, deck, today);
  }, [progress, deck, today]);
  const detail = useSyncDetail();
  return useMemo(
    () => ({ joined: detail.joined, username: detail.username, lastError: detail.lastError }),
    [detail.joined, detail.username, detail.lastError],
  );
}
