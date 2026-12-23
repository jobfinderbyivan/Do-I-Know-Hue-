/**
 * Types for the leaderboard client. The wire shapes follow docs/DECISIONS.md section 9 (endpoint table). Anything the
 * section does not pin down (the exact error body, the join response) is read defensively in api.ts.
 */
import type { ISODate } from '@shared/index';

export type BoardId = 'overall' | 'daily' | 'weekly' | 'monthly';
export const BOARD_IDS: readonly BoardId[] = ['overall', 'weekly', 'monthly', 'daily'];

/** One leaderboard row (section 9: `{rank, username, out1, out2, out3, level, memorySpanDays, dayStreak, accuracy}`). */
export interface LeaderboardEntry {
  rank: number;
  username: string;
  out1: number;
  out2: number;
  out3: number;
  level: number;
  memorySpanDays: number;
  dayStreak: number;
  /** Fraction in [0, 1]. */
  accuracy: number;
}

export interface LeaderboardPage {
  entries: LeaderboardEntry[];
  deckSize: number;
  total: number;
  /** The caller's own row, only when a valid bearer secret was sent and the server has one. */
  me: LeaderboardEntry | null;
}

export interface UsernameAvailability {
  available: boolean;
  normalized: string;
  /** Machine or human reason when not available, for example 'taken' or 'reserved'. */
  reason: string | null;
}

/** Per-card wire tuple: [streak, best, first, last, due, longestGap, wrong] (section 9). */
export type CardTuple = [number, number, ISODate | null, ISODate | null, ISODate | null, number, number];

export interface SyncBody {
  deckId: string;
  rev: number;
  today: ISODate;
  startedOn: ISODate;
  full: boolean;
  cards: Record<string, CardTuple>;
  stats: { answers: number; correct: number; dayStreak: number; longestDayStreak: number };
}

export interface SyncIssue {
  code: string;
  message: string;
  cardId?: string;
}

export interface SyncResponse {
  rev: number;
  issues: SyncIssue[];
  /** Everything else the server returned (counts, levels, rank), kept untyped on purpose: the client never trusts it for state. */
  raw: Record<string, unknown>;
}

export interface BadgeCertificate {
  serial: string;
  signature: string | null;
  issuedAt: string | null;
}

export interface MeProfile {
  username: string | null;
  visible: boolean;
}

export type ApiErrorKind =
  | 'offline' // fetch itself failed (no network, DNS, CORS)
  | 'timeout'
  | 'aborted'
  | 'unauthorized' // 401: the secret was rejected
  | 'forbidden' // 403 (for the badge: Level 3 not confirmed)
  | 'not-found'
  | 'conflict' // 409: name taken (join) or revision conflict (sync)
  | 'invalid' // 400 / 422
  | 'rate-limited' // 429
  | 'server' // 5xx
  | 'bad-response'; // 2xx with a body we cannot read

/** Every failure of the API client is one of these, so callers can branch on `kind` and never parse messages. */
export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number | null;
  /** Machine code from the server body when it sent one. */
  readonly code: string | null;
  readonly issues: SyncIssue[];
  readonly retryAfterMs: number | null;
  /** The body the server sent, kept for rev numbers on a 409. */
  readonly body: Record<string, unknown> | null;

  constructor(
    kind: ApiErrorKind,
    message: string,
    extra: { status?: number | null; code?: string | null; issues?: SyncIssue[]; retryAfterMs?: number | null; body?: Record<string, unknown> | null } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = extra.status ?? null;
    this.code = extra.code ?? null;
    this.issues = extra.issues ?? [];
    this.retryAfterMs = extra.retryAfterMs ?? null;
    this.body = extra.body ?? null;
  }

  /** True for failures that a later retry can fix without anyone doing anything (network, timeout, rate limit, 5xx). */
  get transient(): boolean {
    return this.kind === 'offline' || this.kind === 'timeout' || this.kind === 'rate-limited' || this.kind === 'server';
  }
}

export interface SyncStatusDetail {
  joined: boolean;
  username: string | null;
  lastError: string | null;
  syncing: boolean;
  /** Epoch milliseconds of the last acknowledged sync in this page session, or null. */
  lastSyncAt: number | null;
}
