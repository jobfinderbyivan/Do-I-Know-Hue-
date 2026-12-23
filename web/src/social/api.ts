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
  type JoinResult,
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

// ---------------------------------------------------------------------------------------------------------
// RESPONSE PARSERS. One per endpoint, exported so server/src/contract.test.ts can run them on REAL server answers.
//
// Every parser takes an optional `problems` list. In the app it is omitted and a missing field falls back to a safe
// default (the UI never crashes on a surprise). The contract test passes an array and asserts that it stays EMPTY: any
// field this client reads that the server does not send, or sends with another type, is reported there, so the two
// sides cannot drift apart quietly (docs/DECISIONS.md section 9 is the written contract; the server is the truth).
// ---------------------------------------------------------------------------------------------------------

export type Problems = string[];

const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

function num(v: unknown, path: string, problems?: Problems, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  problems?.push(`${path}: expected a number, got ${typeOf(v)}`);
  return fallback;
}
function numOrNull(v: unknown, path: string, problems?: Problems): number | null {
  if (v === null) return null;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  problems?.push(`${path}: expected a number or null, got ${typeOf(v)}`);
  return null;
}
function strOf(v: unknown, path: string, problems?: Problems): string | null {
  if (typeof v === 'string') return v;
  problems?.push(`${path}: expected a string, got ${typeOf(v)}`);
  return null;
}
/** A string the server may leave out or send as null. A value of any other type is still a problem. */
function optStr(v: unknown, path: string, problems?: Problems): string | null {
  if (v === undefined || v === null) return null;
  return strOf(v, path, problems);
}
function bool(v: unknown, path: string, problems?: Problems, fallback = false): boolean {
  if (typeof v === 'boolean') return v;
  problems?.push(`${path}: expected a boolean, got ${typeOf(v)}`);
  return fallback;
}
function rec(v: unknown, path: string, problems?: Problems): Json | null {
  if (isRecord(v)) return v;
  problems?.push(`${path}: expected an object, got ${typeOf(v)}`);
  return null;
}

export function parseIssues(v: unknown, problems?: Problems, path = 'issues'): SyncIssue[] {
  if (!Array.isArray(v)) {
    if (v !== undefined) problems?.push(`${path}: expected an array, got ${typeOf(v)}`);
    return [];
  }
  const out: SyncIssue[] = [];
  for (const raw of v) {
    if (!isRecord(raw)) continue;
    // Server 422 issues are {code, message, cardId?}. A 400 lists {path, message} instead; those carry no code and are skipped.
    const code = typeof raw.code === 'string' ? raw.code : null;
    if (code === null) continue;
    const issue: SyncIssue = { code, message: typeof raw.message === 'string' ? raw.message : code };
    if (typeof raw.cardId === 'string') issue.cardId = raw.cardId;
    out.push(issue);
  }
  return out;
}

/**
 * The server's error body is `{ code, message, ...extra }` (server/src/app.ts setErrorHandler): `code` is a stable machine word
 * such as 'username-taken', 'deck-mismatch', 'implausible', 'rate-limited'; `issues` accompanies 'implausible' (422) and
 * 'bad-request' (400); `retryAfterSeconds` accompanies 'rate-limited'; `rev` and `activeDeckId` may accompany a 409.
 */
export function parseErrorBody(body: unknown): { code: string | null; message: string | null; issues: SyncIssue[]; retryAfterSeconds: number | null; rec: Json | null } {
  if (!isRecord(body)) return { code: null, message: null, issues: [], retryAfterSeconds: null, rec: null };
  const secs = body.retryAfterSeconds;
  return {
    code: typeof body.code === 'string' ? body.code : null,
    message: typeof body.message === 'string' ? body.message : null,
    issues: parseIssues(body.issues),
    retryAfterSeconds: typeof secs === 'number' && Number.isFinite(secs) && secs >= 0 ? secs : null,
    rec: body,
  };
}

export function parseEntry(v: unknown, problems?: Problems, path = 'entry'): LeaderboardEntry | null {
  if (!isRecord(v) || typeof v.username !== 'string') {
    problems?.push(`${path}: expected an object with a username, got ${typeOf(v)}`);
    return null;
  }
  return {
    rank: num(v.rank, `${path}.rank`, problems),
    username: v.username,
    out1: num(v.out1, `${path}.out1`, problems),
    out2: num(v.out2, `${path}.out2`, problems),
    out3: num(v.out3, `${path}.out3`, problems),
    level: num(v.level, `${path}.level`, problems),
    memorySpanDays: num(v.memorySpanDays, `${path}.memorySpanDays`, problems),
    dayStreak: num(v.dayStreak, `${path}.dayStreak`, problems),
    accuracy: num(v.accuracy, `${path}.accuracy`, problems),
  };
}

export function parseLeaderboard(json: unknown, problems?: Problems): LeaderboardPage {
  const o = rec(json, 'leaderboard', problems) ?? {};
  const rows = Array.isArray(o.entries) ? o.entries : (problems?.push(`entries: expected an array, got ${typeOf(o.entries)}`), []);
  const entries = rows.map((r, i) => parseEntry(r, problems, `entries[${i}]`)).filter((e): e is LeaderboardEntry => e !== null);
  const page: LeaderboardPage = {
    entries,
    deckSize: num(o.deckSize, 'deckSize', problems),
    total: num(o.total, 'total', problems, entries.length),
    me: null,
    meStatus: 'absent',
    meVisible: null,
  };
  if (o.me === undefined) return page; // no bearer, or a secret the server does not know
  const me = rec(o.me, 'me', problems);
  if (!me) return page;
  // The server answers `{ username, rank: null, visible, onBoard: false }` when it knows the caller but there is no row.
  if (me.onBoard === false || me.rank === null) {
    page.meStatus = 'unranked';
    page.meVisible = bool(me.visible, 'me.visible', problems, true);
    return page;
  }
  page.me = parseEntry(me, problems, 'me');
  page.meStatus = page.me ? 'ranked' : 'absent';
  return page;
}

export function parseAvailability(json: unknown, name: string, problems?: Problems): UsernameAvailability {
  const o = rec(json, 'availability', problems) ?? {};
  const available = bool(o.available, 'available', problems);
  return {
    available,
    normalized: strOf(o.normalized, 'normalized', problems) ?? name,
    reason: available ? null : strOf(o.reason, 'reason', problems),
    message: optStr(o.message, 'message', problems),
  };
}

export function parseJoin(json: unknown, problems?: Problems): JoinResult {
  const o = rec(json, 'join', problems) ?? {};
  return { username: strOf(o.username, 'username', problems) ?? '', deckId: optStr(o.deckId, 'deckId', problems) };
}

export function parseSync(json: unknown, problems?: Problems): SyncResponse {
  const o = rec(json, 'sync', problems) ?? {};
  const counts = rec(o.counts, 'counts', problems) ?? {};
  const levels = rec(o.levels, 'levels', problems) ?? {};
  return {
    rev: num(o.rev, 'rev', problems, -1),
    issues: parseIssues(o.issues, problems),
    counts: {
      out1: num(counts.out1, 'counts.out1', problems),
      out2: num(counts.out2, 'counts.out2', problems),
      out3: num(counts.out3, 'counts.out3', problems),
      introduced: num(counts.introduced, 'counts.introduced', problems),
      deckSize: num(counts.deckSize, 'counts.deckSize', problems),
    },
    level: num(levels.level, 'levels.level', problems),
    rank: numOrNull(o.rank, 'rank', problems),
    raw: o,
  };
}

export function parseMe(json: unknown, problems?: Problems): MeProfile {
  const o = rec(json, 'me', problems) ?? {};
  return { username: strOf(o.username, 'username', problems), visible: bool(o.visible, 'visible', problems, true) };
}

/** PATCH /api/me answers `{ username, visible }`. */
export const parseVisibility = parseMe;

export function parseBadge(json: unknown, problems?: Problems): BadgeCertificate {
  const o = rec(json, 'badge', problems) ?? {};
  return {
    serial: strOf(o.serial, 'serial', problems) ?? '',
    issuedAt: strOf(o.issuedAt, 'issuedAt', problems),
    displayName: strOf(o.displayName, 'displayName', problems),
    verifyPath: strOf(o.verifyPath, 'verifyPath', problems),
  };
}

function retryAfterMs(res: Response, bodySeconds: number | null): number | null {
  const raw = res.headers.get('retry-after');
  const secs = raw === null ? Number.NaN : Number(raw);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs, 3600) * 1000;
  return bodySeconds === null ? null : Math.min(bodySeconds, 3600) * 1000;
}

export interface SocialApi {
  checkUsername(name: string, signal?: AbortSignal): Promise<UsernameAvailability>;
  join(args: { username: string; secret: string; policyVersion: string; deckId: string }): Promise<JoinResult>;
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

    const e = parseErrorBody(json);
    const status = res.status;
    const extra = { status, code: e.code, issues: e.issues, body: e.rec, retryAfterMs: retryAfterMs(res, e.retryAfterSeconds) };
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
      return parseAvailability(json, name);
    },

    async join({ username, secret, policyVersion, deckId }) {
      const { json } = await call('/api/join', { method: 'POST', body: { username, secret, consent: true, policyVersion, deckId } });
      return parseJoin(json);
    },

    async sync(secret, body, opts = {}) {
      const { json } = await call('/api/sync', { method: 'PUT', secret, body, keepalive: opts.keepalive, signal: opts.signal, timeoutMs: 20_000 });
      if (!isRecord(json) || typeof json.rev !== 'number') throw new ApiError('bad-response', 'Unexpected answer to the sync.');
      return parseSync(json);
    },

    async leaderboard(board, { limit, offset, secret, signal }) {
      const q = `board=${board}&limit=${limit}&offset=${offset}`;
      const { json } = await call(`/api/leaderboard?${q}`, { secret, signal });
      if (!isRecord(json) || !Array.isArray(json.entries)) throw new ApiError('bad-response', 'Unexpected leaderboard answer.');
      return parseLeaderboard(json);
    },

    async getMe(secret, signal) {
      const { json } = await call('/api/me', { secret, signal });
      if (!isRecord(json)) throw new ApiError('bad-response', 'Unexpected profile answer.');
      return parseMe(json);
    },

    async setVisible(secret, visible) {
      const { json } = await call('/api/me', { method: 'PATCH', secret, body: { visible } });
      const me = parseVisibility(json);
      return { username: me.username, visible: isRecord(json) && typeof json.visible === 'boolean' ? me.visible : visible };
    },

    async deleteMe(secret) {
      await call('/api/me', { method: 'DELETE', secret });
    },

    async issueBadge(secret, args, signal) {
      const { json } = await call('/api/badge', { method: 'POST', secret, body: args, signal });
      if (!isRecord(json) || typeof json.serial !== 'string') throw new ApiError('bad-response', 'The certificate answer had no serial number.');
      return parseBadge(json);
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

/** "58 minutes", "45 seconds": a wait the player can read (never below one second, rounded up). */
export function humanWait(ms: number | null): string {
  if (ms === null) return 'a while';
  const secs = Math.max(1, Math.ceil(ms / 1000));
  if (secs < 90) return `${secs} second${secs === 1 ? '' : 's'}`;
  const mins = Math.ceil(secs / 60);
  if (mins < 90) return `${mins} minutes`;
  const hours = Math.ceil(mins / 60);
  return `${hours} hour${hours === 1 ? '' : 's'}`;
}
