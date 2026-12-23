/**
 * Typed client for the leaderboard API (docs/DECISIONS.md section 9). Same origin, no cookies, secret in
 * `Authorization: Bearer <secret>`.
 *
 * DESIGN
 *  - Every call has a timeout and every failure becomes an ApiError with a `kind`, so the UI never shows a raw
 *    "TypeError: Failed to fetch" and the sync loop can decide what is retryable.
 *  - No retries here at all. Retry policy (backoff, one full resend after a revision conflict) lives in the sync
 *    controller, so there is exactly one place that can create a request storm and it is tested.
 *  - `credentials: 'omit'`: the API is cookie-free by contract (section 9).
 *  - fetch is looked up at call time (`globalThis.fetch`) so tests and the dev sandbox can swap it.
 */
import {
  ApiError,
  type BadgeCertificate,
  type BoardId,
  type LeaderboardEntry,
  type LeaderboardPage,
  type MeProfile,
  type SyncBody,
  type SyncIssue,
  type SyncResponse,
  type UsernameAvailability,
} from './types';

export const DEFAULT_TIMEOUT_MS = 10_000;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ApiOptions {
  fetchImpl?: FetchLike;
  baseUrl?: string;
  timeoutMs?: number;
}

interface CallOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  secret?: string | null;
  body?: unknown;
  signal?: AbortSignal;
  keepalive?: boolean;
  timeoutMs?: number;
}

type Json = Record<string, unknown>;

function isRecord(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

function parseIssues(v: unknown): SyncIssue[] {
  if (!Array.isArray(v)) return [];
  const out: SyncIssue[] = [];
  for (const raw of v) {
    if (!isRecord(raw)) continue;
    const code = str(raw.code);
    if (code === null) continue;
    const issue: SyncIssue = { code, message: str(raw.message) ?? code };
    const cardId = str(raw.cardId);
    if (cardId !== null) issue.cardId = cardId;
    out.push(issue);
  }
  return out;
}

/** Reads `{code}`, `{error:'code'}` or `{error:{code,message}}` and `{message}`; the exact shape is the server's choice. */
function readErrorBody(body: unknown): { code: string | null; message: string | null; issues: SyncIssue[]; rec: Json | null } {
  if (!isRecord(body)) return { code: null, message: null, issues: [], rec: null };
  const err = body.error;
  const code = str(body.code) ?? (typeof err === 'string' ? err : isRecord(err) ? str(err.code) : null) ?? str(body.reason);
  const message = str(body.message) ?? (isRecord(err) ? str(err.message) : null);
  return { code, message, issues: parseIssues(body.issues), rec: body };
}

function parseEntry(v: unknown): LeaderboardEntry | null {
  if (!isRecord(v) || typeof v.username !== 'string') return null;
  return {
    rank: num(v.rank),
    username: v.username,
    out1: num(v.out1),
    out2: num(v.out2),
    out3: num(v.out3),
    level: num(v.level),
    memorySpanDays: num(v.memorySpanDays),
    dayStreak: num(v.dayStreak),
    accuracy: num(v.accuracy),
  };
}

function retryAfterMs(res: Response): number | null {
  const raw = res.headers.get('retry-after');
  if (raw === null) return null;
  const secs = Number(raw);
  return Number.isFinite(secs) && secs >= 0 ? Math.min(secs, 3600) * 1000 : null;
}

export interface SocialApi {
  checkUsername(name: string, signal?: AbortSignal): Promise<UsernameAvailability>;
  join(args: { username: string; secret: string; policyVersion: string; deckId: string }): Promise<{ username: string | null }>;
  sync(secret: string, body: SyncBody, opts?: { keepalive?: boolean; signal?: AbortSignal }): Promise<SyncResponse>;
  leaderboard(board: BoardId, args: { limit: number; offset: number; secret?: string | null; signal?: AbortSignal }): Promise<LeaderboardPage>;
  getMe(secret: string, signal?: AbortSignal): Promise<MeProfile>;
  setVisible(secret: string, visible: boolean): Promise<MeProfile>;
  deleteMe(secret: string): Promise<void>;
  issueBadge(secret: string, args: { style: string; displayName?: string }, signal?: AbortSignal): Promise<BadgeCertificate>;
}

export function createApi(options: ApiOptions = {}): SocialApi {
  const base = options.baseUrl ?? '';
  const defaultTimeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch: FetchLike = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  async function call(path: string, o: CallOptions = {}): Promise<{ status: number; json: unknown }> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, o.timeoutMs ?? defaultTimeout);
    const onExternalAbort = (): void => controller.abort();
    if (o.signal) {
      if (o.signal.aborted) controller.abort();
      else o.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (o.secret) headers.Authorization = `Bearer ${o.secret}`;
    const init: RequestInit = { method: o.method ?? 'GET', headers, credentials: 'omit', signal: controller.signal };
    if (o.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(o.body);
    }
    if (o.keepalive) init.keepalive = true;

    let res: Response;
    try {
      res = await doFetch(base + path, init);
    } catch (e) {
      if (timedOut) throw new ApiError('timeout', 'The leaderboard did not answer in time.');
      if (controller.signal.aborted || (e instanceof DOMException && e.name === 'AbortError')) throw new ApiError('aborted', 'Request cancelled.');
      throw new ApiError('offline', 'Could not reach the leaderboard. Check your connection.');
    } finally {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onExternalAbort);
    }

    let json: unknown = null;
    if (res.status !== 204) {
      try {
        const text = await res.text();
        json = text.length > 0 ? JSON.parse(text) : null;
      } catch {
        json = undefined; // unreadable body; fine for errors, fatal for success below
      }
    }

    if (res.ok) {
      if (json === undefined) throw new ApiError('bad-response', 'The leaderboard sent an unreadable answer.', { status: res.status });
      return { status: res.status, json };
    }

    const e = readErrorBody(json);
    const status = res.status;
    const extra = { status, code: e.code, issues: e.issues, body: e.rec, retryAfterMs: retryAfterMs(res) };
    if (status === 401) throw new ApiError('unauthorized', e.message ?? 'The leaderboard did not accept this device.', extra);
    if (status === 403) throw new ApiError('forbidden', e.message ?? 'Not allowed.', extra);
    if (status === 404) throw new ApiError('not-found', e.message ?? 'Not found.', extra);
    if (status === 409) throw new ApiError('conflict', e.message ?? 'Conflict.', extra);
    if (status === 429) throw new ApiError('rate-limited', e.message ?? 'Too many requests. Try again in a moment.', extra);
    if (status === 400 || status === 422 || status === 413) throw new ApiError('invalid', e.message ?? 'The leaderboard rejected the request.', extra);
    throw new ApiError('server', e.message ?? 'The leaderboard had a problem. Try again later.', extra);
  }

  return {
    async checkUsername(name, signal) {
      const { json } = await call(`/api/username/available?name=${encodeURIComponent(name)}`, { signal, timeoutMs: 6000 });
      if (!isRecord(json) || typeof json.available !== 'boolean') throw new ApiError('bad-response', 'Unexpected answer to the name check.');
      return { available: json.available, normalized: str(json.normalized) ?? name, reason: str(json.reason) };
    },

    async join({ username, secret, policyVersion, deckId }) {
      const { json } = await call('/api/join', { method: 'POST', body: { username, secret, consent: true, policyVersion, deckId } });
      return { username: isRecord(json) ? (str(json.username) ?? null) : null };
    },

    async sync(secret, body, opts = {}) {
      const { json } = await call('/api/sync', { method: 'PUT', secret, body, keepalive: opts.keepalive, signal: opts.signal, timeoutMs: 20_000 });
      if (!isRecord(json) || typeof json.rev !== 'number') throw new ApiError('bad-response', 'Unexpected answer to the sync.');
      return { rev: json.rev, issues: parseIssues(json.issues), raw: json };
    },

    async leaderboard(board, { limit, offset, secret, signal }) {
      const q = `board=${board}&limit=${limit}&offset=${offset}`;
      const { json } = await call(`/api/leaderboard?${q}`, { secret, signal });
      if (!isRecord(json) || !Array.isArray(json.entries)) throw new ApiError('bad-response', 'Unexpected leaderboard answer.');
      const entries = json.entries.map(parseEntry).filter((e): e is LeaderboardEntry => e !== null);
      return { entries, deckSize: num(json.deckSize), total: num(json.total, entries.length), me: parseEntry(json.me) };
    },

    async getMe(secret, signal) {
      const { json } = await call('/api/me', { secret, signal });
      if (!isRecord(json)) throw new ApiError('bad-response', 'Unexpected profile answer.');
      return { username: str(json.username), visible: json.visible !== false };
    },

    async setVisible(secret, visible) {
      const { json } = await call('/api/me', { method: 'PATCH', secret, body: { visible } });
      return { username: isRecord(json) ? str(json.username) : null, visible: isRecord(json) && typeof json.visible === 'boolean' ? json.visible : visible };
    },

    async deleteMe(secret) {
      await call('/api/me', { method: 'DELETE', secret });
    },

    async issueBadge(secret, args, signal) {
      const { json } = await call('/api/badge', { method: 'POST', secret, body: args, signal });
      if (!isRecord(json) || typeof json.serial !== 'string') throw new ApiError('bad-response', 'The certificate answer had no serial number.');
      return { serial: json.serial, signature: str(json.signature), issuedAt: str(json.issuedAt) };
    },
  };
}

/** The app-wide client. Tests and the sandbox replace `globalThis.fetch` or build their own with createApi. */
export const api: SocialApi = createApi();

/** Plain-English text for an error, safe to show a player. */
export function describeApiError(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  return 'Something went wrong. Please try again.';
}
