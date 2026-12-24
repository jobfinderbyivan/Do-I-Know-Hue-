/**
 * The Fastify application factory (docs/DECISIONS.md section 9). `buildApp()` opens no port, so tests drive it with
 * `app.inject()`; src/index.ts is the only place that listens.
 *
 * One service answers both the JSON API and the built front end (dist/web), with a single-page-app fallback for
 * client-side routes. Security: strict Content-Security-Policy, 1 MiB body limit, per-route rate limits that keep
 * client addresses in memory only, and log redaction of the Authorization header.
 */

import fastifyHelmet from '@fastify/helmet';
import fastifyRateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { existsSync } from 'node:fs';
import { basename, relative, sep } from 'node:path';
import type { Deck } from '@shared';
import { type AppContext, DEFAULT_RATE_LIMITS, type RateLimitSettings, clientKey, userRateKey } from './context';
import type { Db } from './db/types';
import { toServerDeck } from './deck';
import { HttpError } from './errors';
import { registerBadgeRoutes } from './routes/badge';
import { registerLeaderboardRoutes } from './routes/leaderboard';
import { registerSyncRoutes } from './routes/sync';
import { registerUserRoutes } from './routes/users';

const REQUEST_TIMEOUT_MS = 30_000;
const HOUR_MS = 3_600_000;
/** Whole-service ceiling for new players per hour (see AppContext.joinGate). Generous for a hobby leaderboard. */
export const GLOBAL_JOINS_PER_HOUR = 300;
/** Per-address ceiling for sync and certificate requests, whatever bearer they carry. A real player syncs a few times a minute at most. */
export const ADDRESS_WRITES_PER_MINUTE = 120;
const ADDRESS_GUARD_MAX_KEYS = 20_000;

/** Section 9: "body size limit 1 MiB". A full snapshot of a 4,447-card deck is about 300 KB. */
export const BODY_LIMIT_BYTES = 1024 * 1024;

export interface AppLogger {
  level?: string;
  /** Where log lines go (tests pass a collecting stream); defaults to standard output. */
  stream?: { write(chunk: string): void };
}

export interface BuildAppOptions {
  db: Db;
  deck: Deck;
  /** Built front end. Null or a missing directory: no static files (API-only, for example next to the Vite dev server). */
  staticDir?: string | null;
  now?: () => Date;
  signingKey: string | Uint8Array;
  logger?: AppLogger | boolean;
  /** `false` switches the limiter off (most tests). Partial settings override the section 9 defaults. */
  rateLimit?: false | Partial<RateLimitSettings>;
  /** Passed to Fastify's trustProxy. Default true (behind Railway's proxy). Client addresses never reach the database. */
  trustProxy?: boolean | number;
  publicUrl?: string | undefined;
}

/** Headers worth showing when debugging; the Authorization value is redacted by the logger configuration. */
const LOGGED_HEADERS = ['authorization', 'content-type', 'content-length', 'user-agent'] as const;

const API_PREFIXES = ['/api/', '/verify/', '/health'];

function cacheControlFor(relPath: string): string {
  const file = basename(relPath);
  if (relPath.startsWith('assets/')) return 'public, max-age=31536000, immutable'; // content-hashed file names
  if (file === 'index.html' || file === 'sw.js') return 'no-cache'; // must revalidate: they point at the current build
  if (file === 'deck.json') return 'public, max-age=300'; // short cache; the ETag makes revalidation cheap
  return 'public, max-age=3600';
}

/** Fastify's typings take a hop count as a function: trust the first n proxies in front of the server. */
function trustProxySetting(v: boolean | number): boolean | ((address: string, hop: number) => boolean) {
  return typeof v === 'number' ? (_address, hop) => hop < v : v;
}

function loggerOptions(logger: AppLogger | boolean | undefined) {
  if (!logger) return false as const;
  const base = logger === true ? {} : logger;
  return {
    level: base.level ?? 'info',
    ...(base.stream ? { stream: base.stream } : {}),
    // The Authorization header carries the device secret: never log it (section 9).
    redact: { paths: ['req.headers.authorization', 'headers.authorization', '*.authorization', 'authorization'], censor: '[Redacted]' },
    serializers: {
      // Deliberately no remote address, no headers and no query string: client addresses stay out of logs as well as the database.
      req: (req: FastifyRequest) => ({ method: req.method, url: req.url.split('?')[0] }),
      res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
    },
  };
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const deck = toServerDeck(opts.deck);
  const limits: RateLimitSettings | null = opts.rateLimit === false ? null : { ...DEFAULT_RATE_LIMITS, ...opts.rateLimit };

  const app = Fastify({
    logger: loggerOptions(opts.logger),
    trustProxy: trustProxySetting(opts.trustProxy ?? true),
    bodyLimit: BODY_LIMIT_BYTES,
    // A slow-drip body must not hold a connection open forever (Fastify's default is no limit at all).
    requestTimeout: REQUEST_TIMEOUT_MS,
  });

  let joinWindowStart = 0;
  let joinsInWindow = 0;

  const ctx: AppContext = {
    db: opts.db,
    deck,
    now: opts.now ?? (() => new Date()),
    signingKey: opts.signingKey,
    publicUrl: opts.publicUrl,
    joinGate: () => {
      if (!limits) return 0;
      const now = Date.now();
      if (now - joinWindowStart >= HOUR_MS) {
        joinWindowStart = now;
        joinsInWindow = 0;
      }
      if (joinsInWindow >= GLOBAL_JOINS_PER_HOUR) return Math.max(1, Math.ceil((joinWindowStart + HOUR_MS - now) / 1000));
      joinsInWindow += 1;
      return 0;
    },
    limit: (name, perUser = false) =>
      limits
        ? {
            config: {
              rateLimit: {
                max: limits[name].max,
                timeWindow: limits[name].windowMs,
                keyGenerator: perUser ? userRateKey : (req: FastifyRequest) => clientKey(req.ip),
              },
            },
          }
        : {},
  };

  // --- security headers: strict Content-Security-Policy (section 9) -----------------------------------------------
  await app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"], // no inline script, no eval
        'style-src': ["'self'"],
        'img-src': ["'self'", 'data:', 'blob:'], // data: and blob: for the badge export (canvas to PNG)
        'font-src': ["'self'"], // self-hosted variable fonts
        'connect-src': ["'self'"],
        'worker-src': ["'self'"], // the service worker
        'manifest-src': ["'self'"],
        'object-src': ["'none'"],
        'base-uri': ["'self'"],
        'form-action': ["'self'"],
        'frame-ancestors': ["'none'"],
      },
    },
  });

  if (limits) {
    await app.register(fastifyRateLimit, {
      global: false,
      errorResponseBuilder: (_req, context) => ({
        statusCode: 429,
        code: 'rate-limited',
        message: `Too many requests. Try again in ${Math.max(1, Math.ceil(context.ttl / 1000))} seconds.`,
        retryAfterSeconds: Math.max(1, Math.ceil(context.ttl / 1000)),
      }),
    });
  }

  // --- per-address guard in front of the write routes ---------------------------------------------------------------
  // The per-player limiters key on the bearer value, so requests with made-up bearers would each get a fresh bucket
  // (and a 1 MiB body parsed before the secret is even looked up). This runs BEFORE body parsing and ignores the bearer.
  if (limits) {
    const hits = new Map<string, { n: number; resetAt: number }>();
    app.addHook('onRequest', async (req, reply) => {
      if (!req.url.startsWith('/api/sync') && !req.url.startsWith('/api/badge')) return;
      const now = Date.now();
      const key = clientKey(req.ip);
      let entry = hits.get(key);
      if (!entry || entry.resetAt <= now) {
        if (hits.size >= ADDRESS_GUARD_MAX_KEYS) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
        if (hits.size >= ADDRESS_GUARD_MAX_KEYS) hits.clear(); // under a flood of addresses: forget rather than grow without bound
        entry = { n: 0, resetAt: now + 60_000 };
        hits.set(key, entry);
      }
      entry.n += 1;
      if (entry.n > ADDRESS_WRITES_PER_MINUTE) {
        const wait = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
        return reply.code(429).header('retry-after', String(wait)).send({ code: 'rate-limited', message: `Too many requests. Try again in ${wait} seconds.`, retryAfterSeconds: wait });
      }
    });
  }

  // --- hooks ------------------------------------------------------------------------------------------------------
  app.addHook('onRequest', async (req) => {
    // Debug-level only; the logger redacts the authorization value (tests assert it never appears).
    if (req.log.level === 'debug' || req.log.level === 'trace') {
      const headers: Record<string, unknown> = {};
      for (const h of LOGGED_HEADERS) if (req.headers[h] !== undefined) headers[h] = req.headers[h];
      req.log.debug({ headers }, 'request headers');
    }
  });
  app.addHook('onSend', async (req, reply) => {
    // Player data must never be cached by a browser or a shared proxy.
    if (API_PREFIXES.some((p) => req.url.startsWith(p)) && !reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
  });

  // --- errors -----------------------------------------------------------------------------------------------------
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.status).send({ code: err.code, message: err.message, ...err.extra });
    }
    const e = err as { statusCode?: number; code?: string; message?: string; retryAfterSeconds?: number };
    const status = typeof e.statusCode === 'number' ? e.statusCode : 500;
    if (status === 429) {
      return reply.status(429).send({ code: 'rate-limited', message: e.message ?? 'Too many requests.', retryAfterSeconds: e.retryAfterSeconds });
    }
    if (status >= 400 && status < 500) {
      const code = e.code === 'FST_ERR_CTP_BODY_TOO_LARGE' ? 'too-large' : status === 415 ? 'unsupported-media-type' : 'bad-request';
      return reply.status(status).send({ code, message: status === 413 ? 'The request body is too large (limit 1 MiB).' : 'The request could not be read.' });
    }
    // Log a sanitised summary: database errors can carry the query parameters, which must not reach the logs.
    req.log.error({ errorCode: e.code, errorMessage: e.message }, 'request failed');
    return reply.status(500).send({ code: 'internal', message: 'Something went wrong on the server.' });
  });

  // --- routes -----------------------------------------------------------------------------------------------------
  app.get('/health', async (_req, reply) => {
    // 200 only when the database answers (the Railway healthcheck waits for it before switching traffic).
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        ctx.db.query('select 1'),
        new Promise((_, reject) => (timer = setTimeout(() => reject(new Error('database timeout')), 3000))),
      ]);
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    } finally {
      clearTimeout(timer);
    }
  });
  registerUserRoutes(app, ctx);
  registerSyncRoutes(app, ctx);
  registerLeaderboardRoutes(app, ctx);
  registerBadgeRoutes(app, ctx);

  // --- static front end with single-page-app fallback -------------------------------------------------------------
  const staticDir = opts.staticDir ?? null;
  const hasStatic = staticDir !== null && existsSync(staticDir);
  if (hasStatic) {
    await app.register(fastifyStatic, {
      root: staticDir,
      index: ['index.html'], // GET / serves the app shell
      cacheControl: false, // set per file below
      setHeaders: (res, path) => {
        const rel = relative(staticDir, path).split(sep).join('/');
        res.header('cache-control', cacheControlFor(rel));
      },
    });
  } else {
    app.log.warn('No static directory: serving the API only.');
  }

  app.setNotFoundHandler(async (req, reply) => {
    const path = req.url.split('?')[0] ?? '/';
    const isApi = API_PREFIXES.some((p) => path.startsWith(p)) || path === '/health';
    // A missing file (has an extension) must stay a 404: answering index.html for a stale /assets/x.js hides the problem.
    const looksLikeFile = /\.[a-z0-9]{1,8}$/i.test(path);
    if (hasStatic && (req.method === 'GET' || req.method === 'HEAD') && !isApi && !looksLikeFile) {
      return reply.header('cache-control', 'no-cache').type('text/html; charset=utf-8').sendFile('index.html');
    }
    return reply.status(404).send({ code: 'not-found', message: 'Not found.' });
  });

  return app;
}
