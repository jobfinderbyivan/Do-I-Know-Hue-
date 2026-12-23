/**
 * The leaderboard sheet: join step when not joined, the board when joined, and a "My entry" view to hide or delete
 * (docs/DECISIONS.md sections 2, 7, 9 and 10).
 *
 * DELETION (section 7: "Deletion must actually delete"): DELETE /api/me first; the local credentials are forgotten
 * only after the server said it is gone (204), or said it never knew this secret (401 or 404). A network failure
 * keeps the credentials, so the player can try again; we never pretend.
 */
import { useEffect, useState, type ReactElement } from 'react';
import { api, describeApiError } from './api';
import { BoardView } from './BoardView';
import { credentials } from './credentials';
import { JoinStep } from './JoinStep';
import { Sheet } from './Sheet';
import { ApiError } from './types';
import { useSocialRecord, useSyncDetail } from './useLeaderboardSync';
import type { SocialSheetProps } from './sheetProps';

type Notice = { tone: 'good' | 'warn' | 'bad'; text: string };

export const DELETE_WARNING =
  'This permanently deletes your username, your counts, your sync history and any badge certificates from the leaderboard server. Progress on this device is not touched, and you can join again later.';

function ManageView({ onBack, onDeleted }: { onBack: () => void; onDeleted: () => void }): ReactElement | null {
  const record = useSocialRecord();
  const [visible, setVisible] = useState(record?.visible ?? true);
  const [busy, setBusy] = useState<'visible' | 'delete' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const secret = record?.secret ?? null;

  // The server is the source of truth for visibility (it may have been changed from another device).
  useEffect(() => {
    if (!secret) return undefined;
    const ctl = new AbortController();
    api.getMe(secret, ctl.signal).then(
      (me) => setVisible(me.visible),
      () => undefined, // keep the local copy; the toggle below will surface a real error
    );
    return () => ctl.abort();
  }, [secret]);

  if (!record) return null;

  async function toggleVisible(): Promise<void> {
    if (!secret) return;
    setBusy('visible');
    setError(null);
    try {
      const me = await api.setVisible(secret, !visible);
      setVisible(me.visible);
      credentials.update({ visible: me.visible });
    } catch (e) {
      setError(describeApiError(e));
    } finally {
      setBusy(null);
    }
  }

  async function deleteAll(): Promise<void> {
    if (!secret) return;
    setBusy('delete');
    setError(null);
    try {
      await api.deleteMe(secret);
    } catch (e) {
      // 401 or 404 mean the server no longer has this player: there is nothing left to delete, so forgetting is correct.
      if (!(e instanceof ApiError && (e.kind === 'unauthorized' || e.kind === 'not-found'))) {
        setError(`${describeApiError(e)} Your data was NOT deleted yet. Try again.`);
        setBusy(null);
        return;
      }
    }
    credentials.clear(); // only after the server confirmed
    setBusy(null);
    onDeleted();
  }

  return (
    <div className="hue-sheet-body hue-manage">
      <button type="button" className="hue-link-btn" onClick={onBack}>
        {'\u2190'} Back to the board
      </button>

      <h3>Your leaderboard name</h3>
      <p className="hue-who-line">{record.username}</p>
      <p>Joined with consent on {record.consentAt.slice(0, 10)} (policy version {record.policyVersion}).</p>

      <h3>Visibility</h3>
      <p>
        {visible
          ? 'You appear on the public boards.'
          : 'You are hidden: your row is not shown to anyone. Your data stays on the server until you delete it.'}
      </p>
      <button type="button" className="hue-btn" data-variant="ghost" data-wide="" disabled={busy !== null} onClick={() => void toggleVisible()}>
        {busy === 'visible' ? 'Saving\u2026' : visible ? 'Hide me from the board' : 'Show me again'}
      </button>

      <h3>Delete</h3>
      <p>{DELETE_WARNING}</p>
      {confirming ? (
        <div className="hue-confirm" role="group" aria-label="Confirm deletion">
          <strong>Delete everything from the server?</strong>
          <div className="hue-confirm-row">
            <button type="button" className="hue-btn" data-variant="ghost" data-size="small" disabled={busy !== null} onClick={() => setConfirming(false)}>
              Keep my data
            </button>
            <button type="button" className="hue-btn" data-variant="danger" data-size="small" disabled={busy !== null} onClick={() => void deleteAll()}>
              {busy === 'delete' ? 'Deleting\u2026' : 'Yes, delete everything'}
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="hue-btn" data-variant="ghost" data-wide="" disabled={busy !== null} onClick={() => setConfirming(true)}>
          Delete my data
        </button>
      )}

      {error ? (
        <div className="hue-banner" data-tone="bad" role="alert" style={{ marginTop: 14 }}>
          {error}
        </div>
      ) : null}
    </div>
  );
}

export function LeaderboardSheetImpl({ open, onClose, progress, deck, today }: SocialSheetProps): ReactElement | null {
  const record = useSocialRecord();
  const detail = useSyncDetail();
  const [view, setView] = useState<'board' | 'manage'>('board');
  const [notice, setNotice] = useState<Notice | null>(null);
  const joined = record !== null && !record.pending;

  useEffect(() => {
    if (open) setView('board');
  }, [open]);

  const title = joined && view === 'manage' ? 'My entry' : 'Leaderboard';
  const actions =
    joined && view === 'board' ? (
      <button type="button" className="hue-link-btn" onClick={() => setView('manage')}>
        My entry
      </button>
    ) : null;

  // The controller explains an automatic sign-out (401) in its lastError; show it on the join step.
  const joinNotice: Notice | null = notice ?? (detail.lastError && !joined ? { tone: 'warn', text: detail.lastError } : null);

  return (
    <Sheet open={open} onClose={onClose} title={title} actions={actions} className={joined && view === 'board' ? 'hue-sheet--tall' : undefined}>
      {!joined || !record ? (
        <JoinStep deck={deck} progress={progress} today={today} notice={joinNotice} />
      ) : view === 'manage' ? (
        <ManageView
          onBack={() => setView('board')}
          onDeleted={() => {
            setNotice({ tone: 'good', text: 'Your leaderboard data was deleted from the server. Your progress on this device is untouched.' });
            setView('board');
          }}
        />
      ) : (
        <>
          {detail.lastError ? (
            <div className="hue-banner" data-tone="warn" role="status" style={{ margin: '4px 20px 0' }}>
              {detail.lastError}
            </div>
          ) : null}
          <BoardView username={record.username} secret={record.secret} visible={record.visible} deck={deck} progress={progress} today={today} />
        </>
      )}
    </Sheet>
  );
}
