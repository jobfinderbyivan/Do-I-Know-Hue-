/**
 * The stats sheet (docs/DECISIONS.md section 10, "Stats sheet (one tap)"): three rings (Daily, Weekly and Monthly
 * clear, as out1/out2/out3 over the deck size), day streak, accuracy, the next milestone, an honest estimate,
 * then rows for Leaderboard, Badge and Credits, and the Sound, Haptics and lightness-hint switches.
 * It is lazy-loaded (React.lazy) so it costs nothing until the player is about to open it.
 */
import { useMemo, useRef, type ReactElement } from 'react';
import {
  countsOut,
  deriveStats,
  formatCount,
  milestones,
  nextMilestone,
  type Deck,
  type ISODate,
  type Progress,
  type Settings,
} from '@shared/index';
import { estimateToLevel3, formatDuration, type Estimate } from '../game/estimate';
import type { SyncStatus } from '../social';
import { ChevronIcon } from './Icons';
import { Ring } from './Ring';
import { Sheet } from './Sheet';

export interface StatsSheetProps {
  open: boolean;
  onClose: () => void;
  progress: Progress;
  deck: Deck;
  today: ISODate;
  sync: SyncStatus;
  reduced: boolean;
  onOpenLeaderboard: () => void;
  onOpenBadge: () => void;
  onOpenCredits: () => void;
  onSetting: (patch: Partial<Settings>) => void;
}

const RING_COLORS = ['#ff9470', '#ffd36b', '#62e8cb'] as const;

interface StatsData {
  size: number;
  out: { out1: number; out2: number; out3: number };
  streak: number;
  accuracy: number;
  answers: number;
  introduced: number;
  milestone: ReturnType<typeof nextMilestone>;
  level3: { current: number; target: number; reached: boolean };
  estimate: Estimate;
}

function computeStats(progress: Progress, deck: Deck, today: ISODate): StatsData {
  const derived = deriveStats(progress, deck, today);
  const l3 = milestones(progress, deck).find((m) => m.id === 'level-3');
  return {
    size: deck.cards.length,
    out: countsOut(progress, deck),
    streak: derived.dayStreak,
    accuracy: derived.accuracy,
    answers: derived.answers,
    introduced: progress.introduced,
    milestone: nextMilestone(progress, deck),
    level3: { current: l3?.current ?? 0, target: l3?.target ?? deck.cards.length, reached: derived.levels.level3 },
    estimate: estimateToLevel3(progress, deck, today),
  };
}

function EstimatePanel({ e }: { e: Estimate }): ReactElement {
  let main: string;
  let sub: string;
  if (e.kind === 'done') {
    main = 'Level 3 reached';
    sub = 'Every color has been recalled correctly five times in a row.';
  } else if (e.kind === 'unknown') {
    main = 'More than 8 years';
    sub = 'At the pace used for this estimate the schedule would take longer than the estimate can look ahead.';
  } else {
    main = formatDuration(e.days);
    const pace = e.newPerDay >= 10 ? Math.round(e.newPerDay) : e.newPerDay.toFixed(1);
    sub =
      e.basis === 'recent'
        ? `Best case if you keep learning about ${pace} new colors a day (your pace over the last 14 days), play every day and answer every color correctly. Mistakes and missed days add time. It is not a promise.`
        : `Not enough history to measure your pace yet, so this assumes up to ${pace} new colors a day, playing every day and answering every color correctly. Real time is longer. It is not a promise.`;
  }
  return (
    <section className="panel" data-testid="estimate-panel" aria-label="Estimated days to finish">
      <p className="panel__eyebrow">
        Time to Level 3 <span className="chip">ESTIMATE</span>
      </p>
      <p className="panel__main" data-testid="estimate-value">
        {main}
      </p>
      <p className="panel__sub">{sub}</p>
    </section>
  );
}

function Switch({ label, sub, checked, onChange, testId }: { label: string; sub: string; checked: boolean; onChange: (v: boolean) => void; testId: string }): ReactElement {
  return (
    <button type="button" role="switch" aria-checked={checked} className="row" data-testid={testId} onClick={() => onChange(!checked)}>
      <span className="row__text">
        <span className="row__title">{label}</span>
        <span className="row__sub">{sub}</span>
      </span>
      <span className="switch" aria-hidden="true" />
    </button>
  );
}

export default function StatsSheet(props: StatsSheetProps): ReactElement {
  const { open, onClose, progress, deck, today, sync, reduced, onOpenLeaderboard, onOpenBadge, onOpenCredits, onSetting } = props;
  // Compute only while open, and keep the last numbers on screen while the sheet slides out.
  const fresh = useMemo(() => (open ? computeStats(progress, deck, today) : null), [open, progress, deck, today]);
  const last = useRef<StatsData | null>(null);
  if (fresh) last.current = fresh;
  const d = last.current;

  return (
    <Sheet open={open} onClose={onClose} title="Your colors" testId="stats-sheet" reduced={reduced} wide>
      {d && (
        <>
          <div className="col">
            <div className="rings" data-testid="rings">
              {(
                [
                  ['Daily clear', d.out.out1, 'right at least once'],
                  ['Weekly clear', d.out.out2, 'right 3 times in a row'],
                  ['Monthly clear', d.out.out3, 'right 5 times in a row'],
                ] as const
              ).map(([name, n, hint], i) => (
                <div className="ring-tile" key={name} data-testid={`ring-${i + 1}`}>
                  <Ring fraction={n / d.size} size={84} stroke={8} color={RING_COLORS[i]} label={`${name}: ${n} of ${d.size} colors`}>
                    <span className="ring__number">{formatCount(n)}</span>
                  </Ring>
                  <p className="ring-tile__name">{name}</p>
                  <p className="ring-tile__hint">
                    of {formatCount(d.size)}
                    <br />
                    {hint}
                  </p>
                </div>
              ))}
            </div>

            <div className="facts">
              <div className="fact">
                <p className="fact__value" data-testid="stat-streak">
                  {d.streak}
                </p>
                <p className="fact__label">day streak</p>
              </div>
              <div className="fact">
                <p className="fact__value" data-testid="stat-accuracy">
                  {d.answers > 0 ? `${Math.round(d.accuracy * 100)}%` : '–'}
                </p>
                <p className="fact__label">accuracy</p>
              </div>
              <div className="fact">
                <p className="fact__value" data-testid="stat-introduced">
                  {formatCount(d.introduced)}
                </p>
                <p className="fact__label">colors met</p>
              </div>
            </div>

            <section className="panel" data-testid="milestone-panel" aria-label="Next milestone">
              <p className="panel__eyebrow">Next milestone</p>
              {d.milestone ? (
                <div className="milestone">
                  <Ring fraction={d.milestone.current / Math.max(1, d.milestone.target)} size={72} stroke={9} label={`${d.milestone.label}: ${d.milestone.current} of ${d.milestone.target}`}>
                    <span className="ring__number" style={{ fontSize: 17 }}>
                      {formatCount(d.milestone.current)}
                    </span>
                  </Ring>
                  <div>
                    <p className="panel__main" style={{ fontSize: 20 }}>
                      {d.milestone.label}
                    </p>
                    <p className="panel__sub">
                      {formatCount(d.milestone.remaining)} to go, out of {formatCount(d.milestone.target)}
                    </p>
                  </div>
                </div>
              ) : (
                <p className="panel__main">Every milestone reached</p>
              )}
            </section>

            <EstimatePanel e={d.estimate} />
          </div>

          <div className="col">
            <div className="rows">
              <button type="button" className="row" data-testid="row-leaderboard" onClick={onOpenLeaderboard}>
                <span className="row__text">
                  <span className="row__title">Leaderboard</span>
                  <span className="row__sub">{sync.joined && sync.username ? `Joined as ${sync.username}` : 'Optional. Join with a username to compare.'}</span>
                </span>
                <ChevronIcon />
              </button>
              <button type="button" className="row" data-testid="row-badge" onClick={onOpenBadge}>
                <span className="row__text">
                  <span className="row__title">Badge</span>
                  <span className="row__sub">
                    {d.level3.reached
                      ? 'Level 3 reached. Choose a style and export.'
                      : `Unlocks at Level 3. ${formatCount(d.level3.current)} of ${formatCount(d.level3.target)} colors recalled five times in a row.`}
                  </span>
                </span>
                <ChevronIcon />
              </button>
              <button type="button" className="row" data-testid="row-credits" onClick={onOpenCredits}>
                <span className="row__text">
                  <span className="row__title">Credits</span>
                  <span className="row__sub">Color names, fonts and licences</span>
                </span>
                <ChevronIcon />
              </button>
            </div>

            <div className="rows">
              <Switch label="Sound" sub="Two soft tones for right and wrong" checked={progress.settings.sound} onChange={(v) => onSetting({ sound: v })} testId="toggle-sound" />
              <Switch label="Haptics" sub="A short buzz on supported phones" checked={progress.settings.haptics} onChange={(v) => onSetting({ haptics: v })} testId="toggle-haptics" />
              <Switch label="Lightness hint" sub="Shows how light or dark each color is" checked={progress.settings.hint} onChange={(v) => onSetting({ hint: v })} testId="toggle-hint" />
            </div>

            <p className="note">
              A color-naming game cannot be made fully equal for every kind of color vision. Right and wrong are always shown with an icon, a shape and a spoken message, never by color alone. The lightness hint adds a plain word for each color.
            </p>
            <p className="note">
              {deck.manifest.kind === 'provisional' ? 'Provisional deck' : 'Deck'} of {formatCount(d.size)} colors, from a community-curated list.
            </p>
          </div>
        </>
      )}
    </Sheet>
  );
}
