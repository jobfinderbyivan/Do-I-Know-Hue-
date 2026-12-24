import type { FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import type { Db } from './db/types';
import type { ServerDeck } from './deck';
import { bearerSecret } from './auth';

/** Per-route limits from docs/DECISIONS.md section 9. `windowMs` is the length of the counting window. */
export interface RateLimitRule {
  max: number;
  windowMs: number;
}
export interface RateLimitSettings {
  /** 5 per hour per client address. */
  join: RateLimitRule;
  /** 30 per minute per client address. */
  username: RateLimitRule;
  /** 30 per minute per user (keyed by a digest of the bearer secret, in memory only). */
  sync: RateLimitRule;
  /** 60 per minute per client address. */
  leaderboard: RateLimitRule;
  /** Not in section 9: profile, hide and delete, 60 per minute. */
  me: RateLimitRule;
  /** Not in section 9: certificates, 10 per hour per user. */
  badge: RateLimitRule;
  /** Not in section 9: certificate checks, 60 per minute per client address. */
  verify: RateLimitRule;
}

export const DEFAULT_RATE_LIMITS: RateLimitSettings = {
  join: { max: 5, windowMs: 3_600_000 },
  username: { max: 30, windowMs: 60_000 },
  sync: { max: 30, windowMs: 60_000 },
  leaderboard: { max: 60, windowMs: 60_000 },
  me: { max: 60, windowMs: 60_000 },
  badge: { max: 10, windowMs: 3_600_000 },
  verify: { max: 60, windowMs: 60_000 },
};

export interface AppContext {
  db: Db;
  deck: ServerDeck;
  now: () => Date;
  signingKey: string | Uint8Array;
  publicUrl: string | undefined;
  /**
   * A service-wide ceiling on joins per hour, a safety net for the per-address limit: Railway's proxy header behavior is
   * unverified, so a forged or missing client address must degrade to this ceiling instead of to unlimited sign-ups.
   * Returns 0 when a join may go ahead, otherwise the seconds to wait. Always 0 when rate limiting is off.
   */
  joinGate: () => number;
  /** Route options carrying the rate limit named `name` (empty when rate limiting is switched off). */
  limit: (name: keyof RateLimitSettings, perUser?: boolean) => { config?: { rateLimit: Record<string, unknown> } };
}

/** The server's calendar date in UTC. A player's own date differs from it by at most one day (shared/validate.ts). */
export function serverToday(ctx: Pick<AppContext, 'now'>): string {
  return ctx.now().toISOString().slice(0, 10);
}

/**
 * Rate-limit key for per-user limits: a digest of the bearer secret, so the secret itself never sits in the limiter's
 * memory. It lives in memory only and is never written to the database. A request without a usable bearer falls back
 * to the client address.
 */
export function userRateKey(req: FastifyRequest): string {
  const secret = bearerSecret(req);
  return secret ? `u:${createHash('sha256').update(secret).digest('hex').slice(0, 32)}` : `ip:${clientKey(req.ip)}`;
}

/**
 * The rate-limit bucket of a client address. An IPv6 customer normally owns a whole /64 block (2^64 addresses), so keying
 * on the full address would let one person dodge the limit by rotating addresses; IPv6 is therefore counted per /64.
 * IPv4, and IPv4 written inside IPv6, are counted per address. Memory only: this value is never stored.
 */
export function clientKey(ip: string): string {
  const bare = ip.split('%')[0] ?? ip; // drop a zone id such as fe80::1%eth0
  if (!bare.includes(':') || bare.includes('.')) return bare;
  const [head = '', tail = ''] = bare.split('::');
  const h = head === '' ? [] : head.split(':');
  const t = tail === '' ? [] : bare.includes('::') ? tail.split(':') : [];
  const groups = bare.includes('::') ? [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return `${groups.slice(0, 4).map((g) => g.padStart(4, '0').toLowerCase()).join(':')}::/64`;
}
