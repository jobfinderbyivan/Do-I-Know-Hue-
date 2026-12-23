import type { Deck, ISODate, Progress } from '@shared/index';

/** Props shared by LeaderboardSheet and BadgeStudio (the game shell passes exactly these). */
export interface SocialSheetProps {
  open: boolean;
  onClose: () => void;
  progress: Progress;
  deck: Deck;
  today: ISODate;
}
