/**
 * The game screen: wires the session snapshot to the stage, the top bar, the done screen, the level-up
 * celebration and the sheets. All game rules live in GameSession; this file is the glue and the browser events
 * (keyboard 1 to 4, page hide, day rollover, theme color, lazy sheets).
 */
import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from 'react';
import { AnimatePresence, domAnimation, LazyMotion } from 'motion/react';
import type { Deck, Settings } from '@shared/index';
import { storageProblem } from '../data/persistence';
import { watchDayRollover } from '../game/day';
import { keyToIndex } from '../game/pills';
import { useReducedMotionPreference } from '../game/motion-pref';
import type { GameSession, Origin } from '../game/session';
import { BadgeStudio, LeaderboardSheet, useLeaderboardSync } from '../social';
import { CardLayer } from './CardLayer';
import { stageColors, type CssVars } from './colors';
import { DoneScreen } from './DoneScreen';
import { LevelUp } from './LevelUp';
import { TopBar } from './TopBar';

const loadStats = () => import('./StatsSheet');
const loadCredits = () => import('./CreditsSheet');
const StatsSheet = lazy(loadStats);
const CreditsSheet = lazy(loadCredits);

type SheetName = 'none' | 'stats' | 'leaderboard' | 'badge' | 'credits';

/** The calm near-black of the done screen, also used for the browser's theme color there. */
const DONE_HEX = '14121c';

export interface ShellProps {
  session: GameSession;
  deck: Deck;
}

export function Shell({ session, deck }: ShellProps): ReactElement {
  const snap = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const reduced = useReducedMotionPreference();
  const cannotSave = useSyncExternalStore(storageProblem.subscribe, storageProblem.get);
  const [sheet, setSheet] = useState<SheetName>('none');
  const [statsMounted, setStatsMounted] = useState(false);
  const [creditsMounted, setCreditsMounted] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const statsButton = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<SheetName>('none');
  sheetRef.current = sheet;

  const sync = useLeaderboardSync(snap.progress, deck, snap.today);

  useEffect(() => session.setReducedMotion(reduced), [session, reduced]);

  // Day rollover at 04:00 local time: when the page becomes visible and once a minute (section 5).
  useEffect(() => watchDayRollover(() => session.checkDay()), [session]);

  // Save at once when the page is hidden: a phone may kill a background tab without warning (section 7).
  useEffect(() => {
    const flush = (): void => void session.flush();
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [session]);

  // Keyboard 1 to 4 answers (section 2). Ignored while a sheet is open or while typing in a field.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (sheetRef.current !== 'none') return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      const current = session.getSnapshot();
      if (current.phase !== 'idle' || !current.question) return;
      const index = keyToIndex(event.key, current.question.options.length);
      if (index === null) return;
      event.preventDefault();
      const rect = stageRef.current?.querySelector<HTMLElement>(`[data-testid="answer-${index + 1}"]`)?.getBoundingClientRect();
      session.answer(index, rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, w: rect.width, h: rect.height } : null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [session]);

  // Warm the lazy chunks once the first card is on screen, so the first tap on the icon opens at once.
  useEffect(() => {
    const idle = (window as unknown as { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback;
    const run = (): void => {
      void loadStats();
    };
    const id = idle ? idle(run) : window.setTimeout(run, 1200);
    return () => {
      if (!idle) clearTimeout(id);
    };
  }, []);

  const active = snap.phase === 'advancing' ? snap.incoming : snap.phase === 'done' ? null : snap.question;
  const activeHex = snap.phase === 'done' ? DONE_HEX : (active?.hex ?? snap.question?.hex ?? DONE_HEX);

  // The browser chrome follows the card color (task item 1).
  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', `#${activeHex}`);
  }, [activeHex]);

  const onAnswer = useCallback((index: number, origin: Origin) => void session.answer(index, origin), [session]);
  const onMore = useCallback(() => void session.learnMore(), [session]);
  const onSetting = useCallback((patch: Partial<Settings>) => session.setSettings(patch), [session]);

  const openStats = (): void => {
    setStatsMounted(true);
    setSheet('stats');
  };
  const openCredits = (): void => {
    setCreditsMounted(true);
    setSheet('credits');
  };
  const backToStats = useCallback(() => setSheet('stats'), []);
  const closeAll = useCallback(() => setSheet('none'), []);

  // Hand focus back to the one icon that opened the stats sheet. This must run AFTER the render that removes `inert`
  // from the top bar: calling focus() inside the close handler hits an element that is still inert, does nothing, and
  // focus falls to <body> (found by tests/e2e/game.spec.ts, "Escape closes sheets and focus returns").
  const previousSheet = useRef<SheetName>('none');
  useEffect(() => {
    if (previousSheet.current !== 'none' && sheet === 'none') statsButton.current?.focus({ preventScroll: true });
    previousSheet.current = sheet;
  }, [sheet]);

  const colors = stageColors(activeHex);
  const appVars: CssVars = { '--app-fg': snap.phase === 'done' ? '#f5f2fa' : colors.fg, '--card': `#${activeHex}` };
  const modalOpen = sheet !== 'none';

  return (
    <LazyMotion features={domAnimation} strict>
      <div className="app" data-testid="app" data-phase={snap.phase} data-motion={reduced ? 'reduced' : 'full'} style={appVars}>
        <div
          ref={stageRef}
          className="stage"
          data-testid="stage"
          data-phase={snap.phase}
          data-card-id={active?.cardId ?? ''}
          data-hex={active?.hex ?? ''}
          inert={modalOpen}
        >
          {snap.question && (
            <CardLayer
              key={snap.question.cardId}
              question={snap.question}
              role="current"
              phase={snap.phase}
              picked={snap.picked}
              correctIndex={snap.correctIndex}
              origin={snap.origin}
              reduced={reduced}
              revealMs={snap.timing.revealMs}
              showHint={snap.showHint}
              lightnessHint={snap.progress.settings.hint}
              interactive={snap.phase !== 'done'}
              onAnswer={onAnswer}
            />
          )}
          {snap.phase === 'advancing' && snap.incoming && (
            <CardLayer
              key={snap.incoming.cardId}
              question={snap.incoming}
              role="incoming"
              phase="idle"
              picked={null}
              correctIndex={null}
              origin={snap.origin}
              reduced={reduced}
              revealMs={snap.timing.revealMs}
              showHint={false}
              lightnessHint={false}
              interactive={false}
              onAnswer={onAnswer}
            />
          )}
        </div>

        <AnimatePresence>{snap.phase === 'done' && snap.summary && <DoneScreen key="done" summary={snap.summary} reduced={reduced} onMore={onMore} />}</AnimatePresence>

        <div inert={modalOpen}>
          <TopBar done={snap.day.done} total={snap.day.total} onStats={openStats} statsRef={statsButton} />
        </div>
        {cannotSave ? (
          <p className="storage-note" role="status" data-testid="storage-note">
            Progress is not being saved in this browser. Allow site storage or leave private browsing to keep it.
          </p>
        ) : null}

        <AnimatePresence>{snap.celebration && <LevelUp key={snap.celebration.key} celebration={snap.celebration} deck={deck} reduced={reduced} />}</AnimatePresence>

        {/* Polite live region: "Correct", "Not quite. It is ...", done and level messages. A new key re-announces the same text. */}
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="live-region">
          <span key={snap.announcement.key}>{snap.announcement.text}</span>
        </div>

        {statsMounted && (
          <Suspense fallback={null}>
            <StatsSheet
              open={sheet === 'stats'}
              onClose={closeAll}
              progress={snap.progress}
              deck={deck}
              today={snap.today}
              sync={sync}
              reduced={reduced}
              onOpenLeaderboard={() => setSheet('leaderboard')}
              onOpenBadge={() => setSheet('badge')}
              onOpenCredits={openCredits}
              onSetting={onSetting}
            />
          </Suspense>
        )}
        {creditsMounted && (
          <Suspense fallback={null}>
            <CreditsSheet open={sheet === 'credits'} onClose={backToStats} deck={deck} reduced={reduced} />
          </Suspense>
        )}
        <LeaderboardSheet open={sheet === 'leaderboard'} onClose={backToStats} progress={snap.progress} deck={deck} today={snap.today} />
        <BadgeStudio open={sheet === 'badge'} onClose={backToStats} progress={snap.progress} deck={deck} today={snap.today} />
      </div>
    </LazyMotion>
  );
}
