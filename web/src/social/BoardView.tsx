/**
 * The board: four tabs (Overall default, Weekly, Monthly, Daily), rows, a pinned "You" row, "Load more" pagination,
 * and honest loading, empty and error states (docs/DECISIONS.md sections 9 and 10).
 */
import { Fragment, useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { deriveStats, formatCount, type Deck, type ISODate, type Progress } from '@shared/index';
import { api, describeApiError } from './api';
import { credentials } from './credentials';
import { ApiError, BOARD_IDS, type BoardId, type LeaderboardEntry, type MeStatus } from './types';
import { useSyncDetail } from './useLeaderboardSync';

export const PAGE_SIZE = 25;

const TAB_LABEL: Record<BoardId, string> = { overall: 'Overall', weekly: 'Weekly', monthly: 'Monthly', daily: 'Daily' };

// What each board ranks by. INFERENCE from section 5 (the counts are "cards out of the daily, weekly and monthly
// queue" = streak 1+, 3+, 5+); the server decides the actual order. The caption says "ranked by", so it must match.
const CAPTION: Record<BoardId, string> = {
  overall: 'Deepest first: most colors recalled 5 in a row, then 3, then 1.',
  weekly: 'Ranked by colors recalled correctly 3 or more times in a row.',
  monthly: 'Ranked by colors recalled correctly 5 or more times in a row.',
  daily: 'Ranked by colors recalled correctly at least once.',
};

interface BoardData {
  status: 'loading' | 'ready' | 'error';
  entries: LeaderboardEntry[];
  total: number;
  deckSize: number;
  me: LeaderboardEntry | null;
  /** What the server said about the caller (see MeStatus in types.ts) and, for 'unranked', whether they are visible. */
  meStatus: MeStatus;
  meVisible: boolean | null;
  error: string | null;
  loadingMore: boolean;
}
const EMPTY: BoardData = { status: 'loading', entries: [], total: 0, deckSize: 0, me: null, meStatus: 'absent', meVisible: null, error: null, loadingMore: false };

function LevelPill({ level }: { level: number }): ReactElement | null {
  if (level <= 0) return null;
  return (
    <span className="hue-level" data-level={Math.min(3, level)}>
      <span aria-hidden="true">L{level}</span>
      <span className="hue-sr">Level {level}</span>
    </span>
  );
}

/** Lets a long name wrap after an underscore or hyphen (an invisible <wbr>) instead of in the middle of a word. */
function breakable(name: string): ReactElement[] {
  return name.split(/(?<=[_-])/).map((part, i) => (
    <Fragment key={i}>
      {i > 0 ? <wbr /> : null}
      {part}
    </Fragment>
  ));
}

function Row({ entry, me, extraMeta }: { entry: LeaderboardEntry; me?: boolean; extraMeta?: string }): ReactElement {
  const podium = entry.rank >= 1 && entry.rank <= 3 ? entry.rank : undefined;
  const span = entry.memorySpanDays > 0 ? `${entry.memorySpanDays} d span` : null;
  return (
    <li
      className="hue-row"
      data-me={me ? 'true' : undefined}
      title={`${entry.username}: ${Math.round(entry.accuracy * 100)}% accuracy, ${entry.dayStreak} day streak`}
    >
      <span className="hue-rank" data-podium={podium}>
        {entry.rank > 0 ? entry.rank : '\u2013'}
      </span>
      <span className="hue-who">
        <span className="hue-name">
          <span className="hue-name-text">{breakable(entry.username)}</span>
          {me ? <span className="hue-you-tag">You</span> : null}
        </span>
        <span className="hue-meta">
          <LevelPill level={entry.level} />
          {span ? <span title="Memory span: the shortest proven recall gap across every color">{span}</span> : null}
          {extraMeta ? <span>{extraMeta}</span> : null}
        </span>
      </span>
      <span className="hue-counts" role="group" aria-label={`${entry.out3} colors at 5 in a row, ${entry.out2} at 3, ${entry.out1} at 1`}>
        <b>{formatCount(entry.out3)}</b>
        <span>{formatCount(entry.out2)}</span>
        <span>{formatCount(entry.out1)}</span>
      </span>
    </li>
  );
}

export interface BoardViewProps {
  username: string;
  secret: string;
  visible: boolean;
  deck: Deck;
  progress: Progress;
  today: ISODate;
}

export function BoardView({ username, secret, visible, deck, progress, today }: BoardViewProps): ReactElement {
  const [board, setBoard] = useState<BoardId>('overall');
  const [data, setData] = useState<BoardData>(EMPTY);
  const [reload, setReload] = useState(0);
  const detail = useSyncDetail();
  const token = useRef(0);
  const loadedBoard = useRef<BoardId | null>(null);
  const tabRefs = useRef<Partial<Record<BoardId, HTMLButtonElement | null>>>({});

  // (Re)load page one whenever the tab changes, the player retries, or a sync finished (so "You" updates).
  useEffect(() => {
    const mine = ++token.current;
    const ctl = new AbortController();
    if (loadedBoard.current !== board) {
      loadedBoard.current = board;
      setData({ ...EMPTY }); // another board: show the loading state, never the previous board's rows
    } else {
      setData((d) => (d.entries.length > 0 ? d : { ...EMPTY })); // a refresh keeps the rows on screen
    }
    api.leaderboard(board, { limit: PAGE_SIZE, offset: 0, secret, signal: ctl.signal }).then(
      (page) => {
        if (mine !== token.current) return;
        setData({ status: 'ready', entries: page.entries, total: page.total, deckSize: page.deckSize, me: page.me, meStatus: page.meStatus, meVisible: page.meVisible, error: null, loadingMore: false });
        if (page.meStatus === 'absent') {
          // The board answers 200 even for a secret it does not know (it just leaves `me` out). Ask the profile endpoint,
          // which answers 401 for an unknown secret: then this device is not joined any more (data deleted elsewhere).
          api.getMe(secret, ctl.signal).catch((e: unknown) => {
            if (e instanceof ApiError && e.kind === 'unauthorized') credentials.clear();
          });
        }
      },
      (e: unknown) => {
        if (mine !== token.current || (e instanceof ApiError && e.kind === 'aborted')) return;
        if (e instanceof ApiError && e.kind === 'unauthorized') {
          credentials.clear(); // the server does not know this secret any more: not joined (see syncController)
          return;
        }
        setData((d) => ({ ...d, status: 'error', error: describeApiError(e), loadingMore: false }));
      },
    );
    return () => ctl.abort();
  }, [board, secret, reload, detail.lastSyncAt]);

  const loadMore = useCallback(() => {
    const mine = token.current;
    const offset = data.entries.length;
    setData((d) => ({ ...d, loadingMore: true, error: null }));
    api.leaderboard(board, { limit: PAGE_SIZE, offset, secret }).then(
      (page) => {
        if (mine !== token.current) return;
        setData((d) => {
          const seen = new Set(d.entries.map((e) => e.rank));
          return { ...d, entries: [...d.entries, ...page.entries.filter((e) => !seen.has(e.rank))], total: page.total, loadingMore: false };
        });
      },
      (e: unknown) => {
        if (mine !== token.current) return;
        setData((d) => ({ ...d, loadingMore: false, error: describeApiError(e) }));
      },
    );
  }, [board, data.entries.length, secret]);

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>): void => {
    const i = BOARD_IDS.indexOf(board);
    let next = i;
    if (e.key === 'ArrowRight') next = (i + 1) % BOARD_IDS.length;
    else if (e.key === 'ArrowLeft') next = (i + BOARD_IDS.length - 1) % BOARD_IDS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = BOARD_IDS.length - 1;
    else return;
    e.preventDefault();
    const id = BOARD_IDS[next];
    if (id) {
      setBoard(id);
      tabRefs.current[id]?.focus();
    }
  };

  const local = deriveStats(progress, deck, today);
  const deckSize = data.deckSize || deck.cards.length;
  const youEntry: LeaderboardEntry = data.me ?? {
    rank: 0,
    username,
    out1: local.out1,
    out2: local.out2,
    out3: local.out3,
    level: local.level,
    memorySpanDays: local.memorySpanDays,
    dayStreak: local.dayStreak,
    accuracy: local.accuracy,
  };
  const hidden = data.meStatus === 'unranked' ? data.meVisible === false : !visible;
  const youNote = data.me ? undefined : hidden ? 'Hidden from the board' : detail.syncing ? 'Syncing\u2026' : 'Not ranked yet';

  return (
    <div className="hue-board-wrap">
      <div className="hue-tabs" role="tablist" aria-label="Leaderboard">
        {BOARD_IDS.map((id) => (
          <button
            key={id}
            ref={(el) => {
              tabRefs.current[id] = el;
            }}
            type="button"
            role="tab"
            id={`hue-tab-${id}`}
            aria-selected={board === id}
            aria-controls="hue-board-panel"
            tabIndex={board === id ? 0 : -1}
            className="hue-tab"
            onClick={() => setBoard(id)}
            onKeyDown={onTabKey}
          >
            {TAB_LABEL[id]}
          </button>
        ))}
      </div>
      <p className="hue-board-caption">{CAPTION[board]}</p>

      <div className="hue-board-scroll" id="hue-board-panel" role="tabpanel" aria-labelledby={`hue-tab-${board}`} tabIndex={0}>
        <div className="hue-board-head" aria-hidden="true">
          <span>#</span>
          <span>Player</span>
          <span className="hue-cols">
            <span>5{'\u00d7'}</span>
            <span>3{'\u00d7'}</span>
            <span>1{'\u00d7'}</span>
          </span>
        </div>

        {data.status === 'loading' ? (
          <div aria-busy="true" aria-label="Loading the board">
            {Array.from({ length: 7 }, (_, i) => (
              <div className="hue-skeleton" key={i}>
                <i style={{ width: 28 }} />
                <i style={{ width: `${40 + ((i * 17) % 30)}%` }} />
              </div>
            ))}
          </div>
        ) : null}

        {data.status === 'error' && data.entries.length === 0 ? (
          <div className="hue-state" role="alert">
            <b>The board did not load</b>
            {data.error}
            <div className="hue-board-actions">
              <button type="button" className="hue-btn" data-size="small" onClick={() => setReload((n) => n + 1)}>
                Try again
              </button>
            </div>
          </div>
        ) : null}

        {data.status === 'ready' && data.entries.length === 0 ? (
          <div className="hue-state">
            <b>Nobody is on this board yet</b>
            Play a few cards. Your counts appear here after the next sync, about 20 seconds after you answer.
          </div>
        ) : null}

        {data.entries.length > 0 ? (
          <ol className="hue-list" aria-label={`${TAB_LABEL[board]} leaderboard`}>
            {data.entries.map((e) => (
              <Row key={`${e.rank}-${e.username}`} entry={e} me={e.username === username} />
            ))}
          </ol>
        ) : null}

        {data.entries.length > 0 && data.entries.length < data.total ? (
          <div className="hue-board-actions">
            <button type="button" className="hue-btn" data-variant="ghost" data-size="small" disabled={data.loadingMore} onClick={loadMore}>
              {data.loadingMore ? 'Loading\u2026' : 'Load more'}
            </button>
          </div>
        ) : null}
        {data.status === 'ready' && data.error ? (
          <p className="hue-hint" role="alert">
            {data.error}
          </p>
        ) : null}
      </div>

      <div className="hue-pin" aria-label="Your row">
        <ol className="hue-list">
          <Row entry={youEntry} me extraMeta={youNote} />
        </ol>
      </div>
      <p className="hue-footnote">
        Counts are plausibility-checked, not tamper-proof. Boards show the current deck of {formatCount(deckSize)} colors only.
      </p>
    </div>
  );
}
