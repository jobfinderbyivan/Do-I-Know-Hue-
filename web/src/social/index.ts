/**
 * Public surface of the social features (leaderboard and badge). OWNED by the web-social builder.
 * The game shell (owned by the web-game builder) imports ONLY these three names, so both can be built in parallel:
 *
 *   LeaderboardSheet     bottom sheet: one-time join step, then the board; hide and delete controls
 *   BadgeStudio          bottom sheet: locked preview before Level 3, six-style carousel and PNG export after
 *   useLeaderboardSync   background sync of progress; does nothing until the player has joined
 *
 * BUNDLE SIZE (docs/DECISIONS.md section 10, initial JavaScript at most 180 KB gzip): the two sheets are loaded with
 * React.lazy the first time they are opened, so the badge renderers, the QR code library and the sheet styles never
 * touch the first paint. Only the small sync engine and credential store are in the main chunk.
 */
import { createElement, lazy, Suspense, type ReactElement } from 'react';
import type { SocialSheetProps } from './sheetProps';

export type { SocialSheetProps } from './sheetProps';
export type { SyncStatus } from './useLeaderboardSync';
export { useLeaderboardSync } from './useLeaderboardSync';

const LazyLeaderboard = lazy(() => import('./LeaderboardSheet').then((m) => ({ default: m.LeaderboardSheetImpl })));
const LazyBadgeStudio = lazy(() => import('../badge/BadgeStudio').then((m) => ({ default: m.BadgeStudioImpl })));

/** Leaderboard sheet. Shows the one-time join step (username and consent) only when the user is not joined yet. */
export function LeaderboardSheet(props: SocialSheetProps): ReactElement | null {
  if (!props.open) return null;
  return createElement(Suspense, { fallback: null }, createElement(LazyLeaderboard, props));
}

/** Badge studio: swipeable six-style carousel, locked preview before Level 3, PNG export after. */
export function BadgeStudio(props: SocialSheetProps): ReactElement | null {
  if (!props.open) return null;
  return createElement(Suspense, { fallback: null }, createElement(LazyBadgeStudio, props));
}
