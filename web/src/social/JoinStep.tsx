/**
 * The one-time join step (docs/DECISIONS.md section 2): ONE screen with a username field (live availability), ONE
 * consent toggle and ONE button. The button stays disabled until the name is available AND consent is on.
 *
 * Honesty (section 7): the consent line says exactly what is shared and for how long. The consent timestamp and the
 * policy version are recorded in the credential store and sent with the join request.
 */
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactElement } from 'react';
import { deriveStats, formatCount, type Deck, type ISODate, type Progress } from '@shared/index';
import { api, describeApiError, humanWait } from './api';
import { credentials, newPendingRecord } from './credentials';
import { RELOAD_TEXT } from './messages';
import { syncController } from './syncController';
import { ApiError } from './types';
import { canJoin, createUsernameChecker, type CheckFn, type NameStatus, type UsernameChecker } from './usernameCheck';

export const CONSENT_TEXT =
  'Your username and these counts appear on the public leaderboard. The server also keeps your progress for every color (streaks, dates, misses) until you delete it from this sheet. No email, no password.';

/** Hook around the checker so the component stays small and the checker stays testable on its own. */
export function useUsernameCheck(check?: CheckFn): { status: NameStatus; checker: UsernameChecker } {
  const ref = useRef<UsernameChecker | null>(null);
  if (ref.current === null) ref.current = createUsernameChecker(check ?? ((n, s) => api.checkUsername(n, s)));
  const checker = ref.current;
  useEffect(() => () => checker.dispose(), [checker]);
  const status = useSyncExternalStore(checker.subscribe, checker.getState, checker.getState);
  return { status, checker };
}

function StatusIcon({ kind }: { kind: NameStatus['kind'] }): ReactElement | null {
  if (kind === 'checking') {
    return (
      <svg className="hue-spin" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
        <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
        <path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === 'available') {
    return (
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
        <circle cx="12" cy="12" r="10" fill="currentColor" fillOpacity="0.18" />
        <path d="M7 12.5l3.2 3.2L17 8.8" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === 'empty') return null;
  // A cross shape, not only a red color: the state never relies on color alone (section 10, accessibility).
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <circle cx="12" cy="12" r="10" fill="currentColor" fillOpacity="0.18" />
      <path d="M8.5 8.5l7 7M15.5 8.5l-7 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

export function nameStatusText(s: NameStatus): string {
  switch (s.kind) {
    case 'empty':
      return '3 to 20 letters, digits, underscore or hyphen.';
    case 'checking':
      return 'Checking availability\u2026';
    case 'available':
      return `${s.name} is available.`;
    case 'taken':
    case 'reserved':
    case 'invalid':
    case 'error':
      return s.message;
  }
}

export interface JoinStepProps {
  deck: Deck;
  progress: Progress;
  today: ISODate;
  /** A message to show above the form, for example after a deletion. */
  notice: { tone: 'good' | 'warn' | 'bad'; text: string } | null;
  /** Injected for tests; defaults to the live API. */
  check?: CheckFn;
}

export function JoinStep({ deck, progress, today, notice, check }: JoinStepProps): ReactElement {
  const { status, checker } = useUsernameCheck(check);
  const [value, setValue] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();
  const statusId = useId();
  const hintId = useId();
  const stats = deriveStats(progress, deck, today);
  const enabled = canJoin(status, consent, busy);

  async function submit(): Promise<void> {
    if (!canJoin(status, consent, busy) || status.kind !== 'available') return;
    const name = status.name;
    setBusy(true);
    setError(null);
    // Save the secret BEFORE contacting the server, and read it back: a browser that cannot keep the key must not
    // create an account whose key would be lost (credentials.ts).
    // After a failed try whose answer never arrived (network drop, timeout, 5xx) the server may still have stored the player.
    // The record is kept, and pressing the button again for the SAME name repeats the join with the SAME secret; the
    // server answers that as the same player (server/src/routes/users.ts), so no account is orphaned behind a lost answer.
    const earlier = credentials.get();
    const reuse = earlier !== null && earlier.pending && earlier.username === name && earlier.deckId === deck.manifest.deckId ? earlier : null;
    const pending = reuse ?? newPendingRecord({ username: name, deckId: deck.manifest.deckId });
    if (!reuse && !credentials.save(pending)) {
      setError('This browser will not let the app save its sign-in key, so joining is not possible here. Check that storage is allowed for this site.');
      setBusy(false);
      return;
    }
    try {
      await api.join({ username: name, secret: pending.secret, policyVersion: pending.policyVersion, deckId: pending.deckId });
      syncController.update(progress, deck, today);
      credentials.update({ pending: false }); // from here on the player counts as joined
      void syncController.syncNow({ full: true }); // the first sync is a full snapshot, then the board loads
    } catch (e) {
      const unsure = e instanceof ApiError && (e.kind === 'offline' || e.kind === 'timeout' || e.kind === 'server' || e.kind === 'bad-response');
      if (!unsure) credentials.clear();
      if (unsure) {
        setError(`${describeApiError(e)} The first try may or may not have reached the leaderboard. Press the button again: it is safe to repeat.`);
      } else if (e instanceof ApiError && e.kind === 'conflict' && e.code === 'deck-mismatch') {
        setError(RELOAD_TEXT);
      } else if (e instanceof ApiError && e.kind === 'conflict' && e.code === 'secret-in-use') {
        setError('The sign-in key made on this device was refused. Nothing was saved. Please press the button again.');
      } else if (e instanceof ApiError && e.kind === 'conflict') {
        checker.markTaken(name); // 409 'username-taken'
      } else if (e instanceof ApiError && e.kind === 'invalid') {
        setError(e.message || 'The leaderboard did not accept that name.');
      } else if (e instanceof ApiError && e.kind === 'rate-limited') {
        setError(`Too many join attempts from this connection. Please try again in ${humanWait(e.retryAfterMs)}. Nothing was saved.`);
      } else {
        setError(`${describeApiError(e)} Nothing was saved.`);
      }
    } finally {
      setBusy(false);
    }
  }

  const dataState = status.kind === 'available' ? 'available' : ['taken', 'reserved', 'invalid', 'error'].includes(status.kind) ? 'bad' : undefined;

  return (
    <form
      className="hue-sheet-body"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {notice ? (
        <div className="hue-banner" data-tone={notice.tone} role={notice.tone === 'bad' ? 'alert' : 'status'}>
          {notice.text}
        </div>
      ) : null}
      <p className="hue-lead">Pick a public username to see how your colors rank. You only do this once.</p>

      <label className="hue-field-label" htmlFor={inputId}>
        Username
      </label>
      <input
        id={inputId}
        className="hue-input"
        type="text"
        inputMode="text"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        maxLength={40}
        placeholder="for example hue_hunter"
        value={value}
        data-state={dataState}
        aria-describedby={statusId}
        aria-invalid={dataState === 'bad' ? true : undefined}
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
          checker.setInput(e.target.value);
        }}
      />
      <div id={statusId} className="hue-name-status" data-kind={status.kind} aria-live="polite">
        <StatusIcon kind={status.kind} />
        <span>{nameStatusText(status)}</span>
      </div>

      <section className="hue-share-card" aria-label="What would be shown">
        <h3>What the board would show today</h3>
        <div className="hue-share-nums">
          <div>
            <b>{formatCount(stats.out3)}</b>
            <span>5 in a row</span>
          </div>
          <div>
            <b>{formatCount(stats.out2)}</b>
            <span>3 in a row</span>
          </div>
          <div>
            <b>{formatCount(stats.out1)}</b>
            <span>1 right</span>
          </div>
        </div>
      </section>

      <button type="button" role="switch" aria-checked={consent} className="hue-consent" onClick={() => setConsent((c) => !c)}>
        <p>{CONSENT_TEXT}</p>
        <span className="hue-switch" aria-hidden="true" />
      </button>

      {error ? (
        <div className="hue-banner" data-tone="bad" role="alert">
          {error}
        </div>
      ) : null}

      <button type="submit" className="hue-btn" data-wide="" disabled={!enabled} aria-describedby={enabled ? undefined : hintId}>
        {busy ? 'Joining\u2026' : 'Join the leaderboard'}
      </button>
      {enabled ? null : (
        <p className="hue-hint" id={hintId}>
          Choose an available username and switch on the toggle to continue.
        </p>
      )}
      <p className="hue-fineprint">
        You can hide yourself or delete everything at any time from this sheet, as long as this browser keeps its data. If you clear it or switch phones, this device can no longer delete the account. Your colors and progress also stay on this device either way.
      </p>
    </form>
  );
}
