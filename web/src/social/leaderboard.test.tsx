// @vitest-environment jsdom
// Component tests: join gating through the real UI, the join request, storage failure, the board, and the two-step
// deletion that must forget the local credentials only after the server confirmed.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LeaderboardSheetImpl } from './LeaderboardSheet';
import { credentials, newPendingRecord, STORAGE_KEY } from './credentials';
import { JoinStep } from './JoinStep';
import { jsonResponse, tinyDeck, progressWith, TODAY } from './testkit';
import { CONSENT_TEXT } from './JoinStep';

type Handler = (url: URL, init: RequestInit) => Response | Promise<Response> | undefined;

function installFetch(handler: Handler): ReturnType<typeof vi.fn> {
  const fn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), 'http://localhost');
    const res = await handler(url, init);
    if (res) return res;
    if (url.pathname === '/api/leaderboard') return jsonResponse(200, { entries: [], deckSize: 6, total: 0, me: null });
    if (url.pathname === '/api/sync') return jsonResponse(200, { rev: (JSON.parse(String(init.body)) as { rev: number }).rev, issues: [] });
    if (url.pathname === '/api/me' && (init.method ?? 'GET') === 'GET') return jsonResponse(200, { username: 'hue_hunter', visible: true });
    return jsonResponse(404, { error: 'not-found' });
  });
  globalThis.fetch = fn as unknown as typeof fetch;
  return fn;
}

const deck = tinyDeck(6);
const progress = progressWith(deck, { 0: { streak: 3, best: 3 }, 1: {} });
const join = (name: string): void => {
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: name } });
};

function joinJoined(): void {
  credentials.save({ ...newPendingRecord({ username: 'hue_hunter', deckId: deck.manifest.deckId }), pending: false, ackedOn: TODAY, rev: 2 });
}

describe('join step', () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    credentials.clear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    globalThis.fetch = realFetch;
    credentials.clear();
  });

  it('the Join button is disabled until the name is available AND the consent toggle is on', async () => {
    installFetch((url) => (url.pathname === '/api/username/available' ? jsonResponse(200, { available: true, normalized: url.searchParams.get('name') }) : undefined));
    render(<JoinStep deck={deck} progress={progress} today={TODAY} notice={null} />);
    const button = screen.getByRole('button', { name: /join the leaderboard/i }) as HTMLButtonElement;
    const toggle = screen.getByRole('switch');
    expect(button.disabled).toBe(true);

    fireEvent.click(toggle); // consent without a name
    expect(button.disabled).toBe(true);
    fireEvent.click(toggle); // consent off again

    join('hue_hunter'); // a name that is still being checked
    expect(button.disabled).toBe(true);
    await waitFor(() => expect(screen.getByText(/hue_hunter is available/i)).toBeTruthy(), { timeout: 3000 });
    expect(button.disabled).toBe(true); // name ok, consent still off

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(button.disabled).toBe(false);

    fireEvent.click(toggle); // consent withdrawn again
    expect(button.disabled).toBe(true);
  });

  it('shows the reason for a taken, a reserved and an invalid name, and keeps the button off', async () => {
    installFetch((url) => (url.pathname === '/api/username/available' ? jsonResponse(200, { available: false, normalized: 'anna', reason: 'taken' }) : undefined));
    render(<JoinStep deck={deck} progress={progress} today={TODAY} notice={null} />);
    fireEvent.click(screen.getByRole('switch'));
    const button = screen.getByRole('button', { name: /join the leaderboard/i }) as HTMLButtonElement;
    join('ab');
    expect(screen.getByText(/at least 3 characters/i)).toBeTruthy();
    join('admin');
    expect(screen.getByText(/reserved/i)).toBeTruthy();
    join('anna');
    await waitFor(() => expect(screen.getByText(/already taken/i)).toBeTruthy(), { timeout: 3000 });
    expect(button.disabled).toBe(true);
  });

  it('shows the one-line consent text and what would be shared', () => {
    installFetch(() => undefined);
    render(<JoinStep deck={deck} progress={progress} today={TODAY} notice={null} />);
    expect(screen.getByText(CONSENT_TEXT)).toBeTruthy(); // the exact wording lives in one place: JoinStep.tsx
    expect(CONSENT_TEXT).toMatch(/progress for every color/); // the server also keeps per-color progress, and the consent says so
    expect(screen.getByText(/what the board would show today/i)).toBeTruthy();
  });

  it('joining: stores the secret first, sends consent, then does a FULL sync; the player is joined', async () => {
    const fetch = installFetch((url) => {
      if (url.pathname === '/api/username/available') return jsonResponse(200, { available: true, normalized: url.searchParams.get('name') });
      if (url.pathname === '/api/join') return jsonResponse(201, { username: 'hue_hunter' });
      return undefined;
    });
    render(<JoinStep deck={deck} progress={progress} today={TODAY} notice={null} />);
    join('hue_hunter');
    await waitFor(() => expect(screen.getByText(/is available/i)).toBeTruthy(), { timeout: 3000 });
    fireEvent.click(screen.getByRole('switch'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /join the leaderboard/i }));
    });
    await waitFor(() => expect(credentials.joined()).not.toBeNull());
    const joinCall = fetch.mock.calls.find((c) => String(c[0]).includes('/api/join'));
    const joinBody = JSON.parse(String((joinCall?.[1] as RequestInit).body));
    expect(joinBody).toMatchObject({ username: 'hue_hunter', consent: true, deckId: deck.manifest.deckId });
    expect(joinBody.secret).toBe(credentials.joined()?.secret);
    expect(credentials.joined()?.consentAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    await waitFor(() => expect(fetch.mock.calls.some((c) => String(c[0]).includes('/api/sync'))).toBe(true));
    const syncCall = fetch.mock.calls.find((c) => String(c[0]).includes('/api/sync'));
    expect(JSON.parse(String((syncCall?.[1] as RequestInit).body))).toMatchObject({ full: true });
  });

  it('a join whose answer never arrived is repeated with the SAME secret (the server may have stored the player), and then succeeds', async () => {
    let tries = 0;
    const secrets: string[] = [];
    installFetch((url, init) => {
      if (url.pathname === '/api/username/available') return jsonResponse(200, { available: true, normalized: 'hue_hunter' });
      if (url.pathname === '/api/join') {
        secrets.push((JSON.parse(String(init.body)) as { secret: string }).secret);
        tries += 1;
        if (tries === 1) throw new TypeError('Failed to fetch'); // the request may have arrived; the answer did not
        return jsonResponse(200, { username: 'hue_hunter', visible: true });
      }
      return undefined;
    });
    render(<JoinStep deck={deck} progress={progress} today={TODAY} notice={null} />);
    join('hue_hunter');
    await waitFor(() => expect(screen.getByText(/is available/i)).toBeTruthy(), { timeout: 3000 });
    fireEvent.click(screen.getByRole('switch'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /join the leaderboard/i }));
    });
    await waitFor(() => expect(screen.getByText(/may or may not have reached the leaderboard/i)).toBeTruthy());
    expect(credentials.joined(), 'not joined yet').toBeNull();
    expect(credentials.get()?.pending, 'the secret is kept for the repeat').toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /join the leaderboard/i }));
    });
    await waitFor(() => expect(credentials.joined()).not.toBeNull());
    expect(secrets).toHaveLength(2);
    expect(secrets[1]).toBe(secrets[0]);
  });

  it('a 409 on join shows the name as taken and leaves NO credentials behind', async () => {
    installFetch((url) => {
      if (url.pathname === '/api/username/available') return jsonResponse(200, { available: true, normalized: 'hue_hunter' });
      if (url.pathname === '/api/join') return jsonResponse(409, { code: 'username-taken', message: 'That name is already taken.' });
      return undefined;
    });
    render(<JoinStep deck={deck} progress={progress} today={TODAY} notice={null} />);
    join('hue_hunter');
    await waitFor(() => expect(screen.getByText(/is available/i)).toBeTruthy(), { timeout: 3000 });
    fireEvent.click(screen.getByRole('switch'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /join the leaderboard/i }));
    });
    await waitFor(() => expect(screen.getByText(/already taken/i)).toBeTruthy());
    expect(credentials.get()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('when storage refuses the secret, NOTHING is sent to the server and the player is told', async () => {
    const fetch = installFetch((url) => (url.pathname === '/api/username/available' ? jsonResponse(200, { available: true, normalized: 'hue_hunter' }) : undefined));
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    render(<JoinStep deck={deck} progress={progress} today={TODAY} notice={null} />);
    join('hue_hunter');
    await waitFor(() => expect(screen.getByText(/is available/i)).toBeTruthy(), { timeout: 3000 });
    fireEvent.click(screen.getByRole('switch'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /join the leaderboard/i }));
    });
    expect(screen.getByRole('alert').textContent).toMatch(/will not let the app save/i);
    expect(fetch.mock.calls.some((c) => String(c[0]).includes('/api/join'))).toBe(false);
    expect(credentials.joined()).toBeNull();
    setItem.mockRestore();
  });
});

describe('leaderboard sheet (joined)', () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    credentials.clear();
    joinJoined();
  });
  afterEach(() => {
    cleanup();
    globalThis.fetch = realFetch;
    credentials.clear();
  });

  const entry = (rank: number, username: string) => ({ rank, username, out1: 40 - rank, out2: 30 - rank, out3: 20 - rank, level: 1, memorySpanDays: 4, dayStreak: 2, accuracy: 0.9 });

  it('is a labelled modal dialog with the four tabs, rows, a pinned You row and the honest footnote', async () => {
    installFetch((url) =>
      url.pathname === '/api/leaderboard'
        ? jsonResponse(200, { entries: [entry(1, 'ada'), entry(2, 'bob')], deckSize: 6, total: 2, me: entry(2, 'hue_hunter') })
        : undefined,
    );
    render(<LeaderboardSheetImpl open onClose={() => undefined} progress={progress} deck={deck} today={TODAY} />);
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(within(dialog).getByRole('heading', { name: 'Leaderboard' })).toBeTruthy();
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Overall', 'Weekly', 'Monthly', 'Daily']);
    expect(screen.getByRole('tab', { name: 'Overall' }).getAttribute('aria-selected')).toBe('true');
    await waitFor(() => expect(screen.getByText('ada')).toBeTruthy());
    expect(screen.getByLabelText('Your row').textContent).toContain('hue_hunter');
    expect(screen.getByText(/plausibility-checked, not tamper-proof/i)).toBeTruthy();
  });

  it("the real server's `me` for a player WITHOUT a row ({ rank: null, visible, onBoard: false }) is not drawn as a row of zeros: the You row shows the device's own counts and says why", async () => {
    installFetch((url) =>
      url.pathname === '/api/leaderboard'
        ? jsonResponse(200, { entries: [entry(1, 'ada')], deckSize: 6, total: 1, me: { username: 'hue_hunter', rank: null, visible: false, onBoard: false } })
        : undefined,
    );
    render(<LeaderboardSheetImpl open onClose={() => undefined} progress={progress} deck={deck} today={TODAY} />);
    await waitFor(() => expect(screen.getByText('ada')).toBeTruthy());
    const you = screen.getByLabelText('Your row');
    expect(you.textContent).toContain('Hidden from the board');
    expect(you.textContent).not.toMatch(/Not ranked yet/);
    // the device's own numbers (one card at streak 3), not the zeros an empty server row would give
    expect(within(you).getByRole('group').getAttribute('aria-label')).toBe('0 colors at 5 in a row, 1 at 3, 2 at 1');
    expect(you.querySelector('.hue-rank')?.textContent).toBe('\u2013');
  });

  it("a board that answers without `me` for a secret the server does not know makes the device ask /api/me; its 401 means 'not joined any more'", async () => {
    const fetch = installFetch((url) => {
      if (url.pathname === '/api/leaderboard') return jsonResponse(200, { entries: [entry(1, 'ada')], deckSize: 6, total: 1 });
      if (url.pathname === '/api/me') return jsonResponse(401, { code: 'unauthorized', message: 'Missing or unknown secret.' });
      return undefined;
    });
    render(<LeaderboardSheetImpl open onClose={() => undefined} progress={progress} deck={deck} today={TODAY} />);
    await waitFor(() => expect(credentials.joined()).toBeNull());
    expect(fetch.mock.calls.some((c) => String(c[0]).includes('/api/me'))).toBe(true);
    await waitFor(() => expect(screen.getByRole('button', { name: /join the leaderboard/i })).toBeTruthy());
  });

  it('shows loading, then an empty state', async () => {
    installFetch(() => undefined);
    render(<LeaderboardSheetImpl open onClose={() => undefined} progress={progress} deck={deck} today={TODAY} />);
    expect(screen.getByLabelText('Loading the board')).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/nobody is on this board yet/i)).toBeTruthy());
  });

  it('shows an error state with a working Try again', async () => {
    let fail = true;
    installFetch((url) => (url.pathname === '/api/leaderboard' ? (fail ? jsonResponse(500, { error: 'boom' }) : jsonResponse(200, { entries: [entry(1, 'ada')], deckSize: 6, total: 1, me: null })) : undefined));
    render(<LeaderboardSheetImpl open onClose={() => undefined} progress={progress} deck={deck} today={TODAY} />);
    await waitFor(() => expect(screen.getByText(/the board did not load/i)).toBeTruthy());
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    await waitFor(() => expect(screen.getByText('ada')).toBeTruthy());
  });

  it('Load more appends the next page', async () => {
    const fetch = installFetch((url) => {
      if (url.pathname !== '/api/leaderboard') return undefined;
      const offset = Number(url.searchParams.get('offset'));
      const rows = offset === 0 ? [entry(1, 'ada'), entry(2, 'bob')] : [entry(3, 'cyd')];
      return jsonResponse(200, { entries: rows, deckSize: 6, total: 3, me: null });
    });
    render(<LeaderboardSheetImpl open onClose={() => undefined} progress={progress} deck={deck} today={TODAY} />);
    await waitFor(() => expect(screen.getByText('bob')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /load more/i }));
    await waitFor(() => expect(screen.getByText('cyd')).toBeTruthy());
    expect(screen.getByText('ada')).toBeTruthy();
    expect(fetch.mock.calls.some((c) => String(c[0]).includes('offset=2'))).toBe(true);
    expect(screen.queryByRole('button', { name: /load more/i })).toBeNull();
  });

  it('Escape closes the sheet and focus is trapped inside it', async () => {
    installFetch(() => undefined);
    const onClose = vi.fn();
    render(<LeaderboardSheetImpl open onClose={onClose} progress={progress} deck={deck} today={TODAY} />);
    const dialog = screen.getByRole('dialog');
    await waitFor(() => expect(screen.getByText(/nobody is on this board yet/i)).toBeTruthy());
    const buttons = dialog.querySelectorAll<HTMLElement>('button:not([disabled]), [tabindex="0"]');
    const last = buttons[buttons.length - 1] as HTMLElement;
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' }); // from the last control: wraps to the first
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('typing digits in the sheet does not reach the game shell shortcuts (keydown stops at the sheet)', () => {
    installFetch(() => undefined);
    const shell = vi.fn();
    window.addEventListener('keydown', shell);
    render(<LeaderboardSheetImpl open onClose={() => undefined} progress={progress} deck={deck} today={TODAY} />);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: '2' });
    window.removeEventListener('keydown', shell);
    expect(shell).not.toHaveBeenCalled();
  });

  it('Hide me from the board PATCHes visible=false and the button flips to Show me again', async () => {
    const fetch = installFetch((url, init) => (url.pathname === '/api/me' && init.method === 'PATCH' ? jsonResponse(200, { username: 'hue_hunter', visible: JSON.parse(String(init.body)).visible }) : undefined));
    render(<LeaderboardSheetImpl open onClose={() => undefined} progress={progress} deck={deck} today={TODAY} />);
    fireEvent.click(screen.getByRole('button', { name: /my entry/i }));
    fireEvent.click(await screen.findByRole('button', { name: /hide me from the board/i }));
    await screen.findByRole('button', { name: /show me again/i });
    const patch = fetch.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PATCH');
    expect(JSON.parse(String((patch?.[1] as RequestInit).body))).toEqual({ visible: false });
    expect(credentials.joined()?.visible).toBe(false);
  });

  it('DELETE needs two steps; the credentials are forgotten only after the server confirmed (204)', async () => {
    const fetch = installFetch((url, init) => (url.pathname === '/api/me' && init.method === 'DELETE' ? jsonResponse(204, null) : undefined));
    render(<LeaderboardSheetImpl open onClose={() => undefined} progress={progress} deck={deck} today={TODAY} />);
    fireEvent.click(screen.getByRole('button', { name: /my entry/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^delete my data$/i }));
    // Step one only asked: nothing was deleted yet.
    expect(fetch.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'DELETE')).toBe(false);
    expect(credentials.joined()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /keep my data/i })); // changing one's mind is possible
    expect(screen.getByRole('button', { name: /^delete my data$/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^delete my data$/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /yes, delete everything/i }));
    });
    await waitFor(() => expect(credentials.joined()).toBeNull());
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    const del = fetch.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'DELETE');
    expect((del?.[1] as RequestInit & { headers: Record<string, string> }).headers.Authorization).toMatch(/^Bearer /);
    // Back on the join step with a confirmation message.
    expect(await screen.findByText(/leaderboard data was deleted/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /join the leaderboard/i })).toBeTruthy();
  });

  it('if the server cannot be reached the data is NOT forgotten and the player is told it was not deleted', async () => {
    installFetch((url, init) => {
      if (url.pathname === '/api/me' && init.method === 'DELETE') throw new TypeError('Failed to fetch');
      return undefined;
    });
    render(<LeaderboardSheetImpl open onClose={() => undefined} progress={progress} deck={deck} today={TODAY} />);
    fireEvent.click(screen.getByRole('button', { name: /my entry/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^delete my data$/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /yes, delete everything/i }));
    });
    expect((await screen.findByRole('alert')).textContent).toMatch(/NOT deleted/);
    expect(credentials.joined()).not.toBeNull();
  });

  it('a 401 from the server on delete means it is already gone: the credentials are forgotten', async () => {
    installFetch((url, init) => (url.pathname === '/api/me' && init.method === 'DELETE' ? jsonResponse(401, { error: 'unauthorized' }) : undefined));
    render(<LeaderboardSheetImpl open onClose={() => undefined} progress={progress} deck={deck} today={TODAY} />);
    fireEvent.click(screen.getByRole('button', { name: /my entry/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^delete my data$/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /yes, delete everything/i }));
    });
    await waitFor(() => expect(credentials.joined()).toBeNull());
  });

});
