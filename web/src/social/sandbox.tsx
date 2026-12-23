/**
 * DEV-ONLY sandbox for the social features: renders the sheets with fake progress and a fake fetch so they can be
 * screenshotted and clicked through without the game shell or the server. Served by
 *   npx vite --config web/vite.config.ts --port 5174     at   /social-sandbox.html
 * It is NOT a production build input (web/vite.config.ts only builds index.html), and nothing imports this file.
 *
 * Query parameters:  view = join | board | manage | studio | studio-locked | badges
 *                    lat  = fake latency in ms (default 250)      mode = ver | self (badges view)
 *                    empty=1, error=1, offline=1, notEligible=1, rows=12   (fake server behaviours)
 *                    stage = a hex color for the game stage behind the sheet
 */
import '@fontsource-variable/fraunces/wght.css';
import '@fontsource-variable/inter/wght.css';
import { StrictMode, useState, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { buildBadgeData, createProgress, deckFromFile, type CardState, type Deck, type DeckFile, type Progress } from '@shared/index';
import { BADGE_STYLES } from '@shared/index';
import { deckSwatches, renderBadgeSvg, SQUARE, WIDE } from '../badge/render';
import { credentials, generateSecret, POLICY_VERSION } from './credentials';
import { installFakeApi } from './fakeApi';
import { BadgeStudio, LeaderboardSheet, useLeaderboardSync } from './index';

const TODAY = '2026-12-23';

function fakeProgress(deck: Deck, kind: 'fresh' | 'partial' | 'earned'): Progress {
  const p = createProgress(deck, '2026-01-02');
  const cards: Record<string, CardState> = {};
  const mk = (streak: number, gap: number, wrong: number): CardState => ({ streak, best: Math.max(streak, 5), first: '2026-01-02', last: '2026-12-22', due: '2026-12-30', longestGap: gap, wrong });
  deck.cards.forEach((c, i) => {
    if (kind === 'earned') cards[c.id] = mk(5, 16, i % 9 === 0 ? 1 : 0);
    else if (kind === 'partial') {
      if (i < 2250) cards[c.id] = { ...mk(5, 16, 0), best: 5 };
      else if (i < 3100) cards[c.id] = { streak: 3, best: 3, first: '2026-02-01', last: '2026-12-22', due: '2026-12-30', longestGap: 6, wrong: 1 };
      else if (i < 3500) cards[c.id] = { streak: 1, best: 1, first: '2026-11-01', last: '2026-12-22', due: '2026-12-24', longestGap: 0, wrong: 0 };
    } else if (i < 40) cards[c.id] = { streak: i < 12 ? 3 : 1, best: i < 12 ? 3 : 1, first: '2026-12-10', last: '2026-12-22', due: '2026-12-24', longestGap: i < 12 ? 6 : 0, wrong: 0 };
  });
  p.cards = cards;
  p.introduced = Object.keys(cards).length;
  p.stats = { answers: 5200, correct: 4750, dayStreak: 12, longestDayStreak: 31, lastPlayedOn: '2026-12-22' };
  if (kind === 'earned') p.levelsReached = { level1: '2026-02-20', level2: '2026-06-01', level3: '2026-12-20' };
  return p;
}

function BadgesView({ deck, progress, mode }: { deck: Deck; progress: Progress; mode: string }): ReactElement {
  const swatches = deckSwatches(deck);
  const verified = mode === 'ver';
  const data = buildBadgeData(progress, deck, { displayName: 'Ada Lovelace', verified, serial: verified ? 'HUE-7K3Q-M9XD' : null });
  const verifyUrl = verified ? `${location.origin}/verify/HUE-7K3Q-M9XD` : null;
  return (
    <div className="sb-badges">
      {BADGE_STYLES.map((s) => (
        <section key={s.id}>
          <h2>
            {s.name} <small>({verified ? 'verified' : 'self-reported'})</small>
          </h2>
          <div className="sb-sq" dangerouslySetInnerHTML={{ __html: renderBadgeSvg(s.id, data, { ...SQUARE, swatches, verifyUrl }) }} />
          <div className="sb-wide" dangerouslySetInnerHTML={{ __html: renderBadgeSvg(s.id, data, { ...WIDE, swatches, verifyUrl }) }} />
        </section>
      ))}
    </div>
  );
}

function Sandbox({ deck, view, mode, stage }: { deck: Deck; view: string; mode: string; stage: string }): ReactElement {
  const [open, setOpen] = useState(true);
  const kind = view === 'studio' || view === 'badges' ? 'earned' : view === 'studio-locked' || view === 'board' || view === 'manage' ? 'partial' : 'fresh';
  const progress = fakeProgress(deck, kind);
  const sync = useLeaderboardSync(progress, deck, TODAY);
  const isStudio = view === 'studio' || view === 'studio-locked';
  return (
    <div className="sb-stage" style={{ background: stage }}>
      {view === 'badges' ? <BadgesView deck={deck} progress={progress} mode={mode} /> : null}
      <button type="button" className="sb-reopen" onClick={() => setOpen(true)} data-testid="reopen">
        Open the sheet again
      </button>
      <span className="sb-status" data-testid="sync-status">{JSON.stringify(sync)}</span>
      {isStudio ? (
        <BadgeStudio open={open} onClose={() => setOpen(false)} progress={progress} deck={deck} today={TODAY} />
      ) : view === 'badges' ? null : (
        <LeaderboardSheet open={open} onClose={() => setOpen(false)} progress={progress} deck={deck} today={TODAY} />
      )}
    </div>
  );
}

async function boot(): Promise<void> {
  const q = new URLSearchParams(location.search);
  const view = q.get('view') ?? 'join';
  const real = globalThis.fetch.bind(globalThis);
  const deck = deckFromFile((await (await real('/deck.json')).json()) as DeckFile);
  const fake = installFakeApi({
    latencyMs: Number(q.get('lat') ?? 250),
    emptyBoard: q.get('empty') === '1',
    boardError: q.get('error') === '1',
    offline: q.get('offline') === '1',
    badgeEligible: q.get('notEligible') !== '1',
    rows: q.get('rows') ? Number(q.get('rows')) : undefined,
  });
  const needsJoined = ['board', 'manage', 'studio', 'studio-locked'].includes(view) && q.get('anon') !== '1';
  if (needsJoined) {
    const secret = generateSecret();
    fake.registerUser(secret, 'ada_l');
    credentials.save({ v: 1, username: 'ada_l', secret, consentAt: '2026-12-01T09:30:00.000Z', policyVersion: POLICY_VERSION, deckId: deck.manifest.deckId, rev: 3, ackedOn: TODAY, visible: true, pending: false });
  } else {
    credentials.clear();
  }
  const root = document.getElementById('root');
  if (!root) return;
  if (view === 'manage') {
    // The manage view opens from the board's "My entry" button; the page script clicks it for screenshots.
  }
  createRoot(root).render(
    <StrictMode>
      <Sandbox deck={deck} view={view} mode={q.get('mode') ?? 'ver'} stage={q.get('stage') ?? '#c9553a'} />
    </StrictMode>,
  );
}

void boot();
