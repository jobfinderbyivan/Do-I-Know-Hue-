/**
 * Helpers for tests/e2e/social.spec.ts (leaderboard, sync and badge, tested in a real browser against the real server).
 *
 * WHY AN IN-PROCESS SERVER NEXT TO THE HARNESS ONE. playwright.config.ts starts the real server on E2E_PORT, but a test
 * can neither peek into its in-memory PGlite database nor read its stdout (webServer stdout is not piped). So the spec
 * ALSO starts the same application factory (server/src/app.ts buildApp, the exact code and the exact Content-Security-
 * Policy) inside the test process, on a free port, serving the web build the harness produced (dist/e2e-<port>/web).
 * That gives the tests a database handle for a test-only SQL peek, a log stream, and the rate limit on or off, without
 * adding any production endpoint. One test still drives the harness server itself (the bundled entry point), and one
 * spawns the bundled entry point as a child process to read its real stdout and stderr.
 */
import type { Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import {
  addDays,
  applyAnswer,
  beginDay,
  buildSession,
  createProgress,
  deckFromFile,
  deriveStats,
  mulberry32,
  rngFromString,
  todayLocal,
  type Deck,
  type DeckFile,
  type ISODate,
  type Progress,
} from '../../shared/index';
import { buildApp } from '../../server/src/app';
import type { RateLimitSettings } from '../../server/src/context';
import { createPgliteDb, migrate } from '../../server/src/db';
import type { Db } from '../../server/src/db/types';
import { buildSyncBody } from '../../web/src/social/delta';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const E2E_PORT = Number(process.env.E2E_PORT ?? 4173);
export const WEB_DIR = join(ROOT, `dist/e2e-${E2E_PORT}/web`);
export const SERVER_BUNDLE = join(ROOT, `dist/e2e-${E2E_PORT}/server/index.js`);
export const SHOTS_DIR = process.env.SOCIAL_SHOTS_DIR ?? '/tmp/claude-0/-home-user-Do-I-Know-Hue-/54ef9718-7050-545c-b740-d24c5fecaf81/scratchpad/social-shots';
const CACHE_DIR = join(ROOT, 'node_modules/.cache/hue-e2e-social');

export const SIGNING_KEY = 'e2e-social-signing-key-0123456789abcdef0123456789abcdef';

// ---------------------------------------------------------------------------------------------------------
// The deck and honest simulated histories (the shared logic, run in Node)
// ---------------------------------------------------------------------------------------------------------

let deckCache: Deck | null = null;
/** The shipped deck, read from the web build the harness made (the same file the server and the browser use). */
export function loadDeck(): Deck {
  if (!deckCache) deckCache = deckFromFile(JSON.parse(readFileSync(join(existsSync(join(WEB_DIR, 'deck.json')) ? WEB_DIR : join(ROOT, 'web/public'), 'deck.json'), 'utf8')) as DeckFile);
  return deckCache;
}

export interface SimOptions {
  /** First simulated day. The history ends on `end`. Never earlier than 2026-01-01 (the validator's floor). */
  start: ISODate;
  end: ISODate;
  /** Probability of a correct answer (1 = perfect play). */
  recall?: number;
  seed?: number;
}

/** Plays the real scheduler day by day, exactly as the game does (beginDay, buildSession, applyAnswer on the real deck). */
export function simulateHistory(deck: Deck, o: SimOptions): Progress {
  if (o.start < '2026-01-01') throw new RangeError(`start ${o.start} is before 2026-01-01`);
  const recall = o.recall ?? 1;
  const rnd = mulberry32(o.seed ?? 1);
  let progress = createProgress(deck, o.start);
  for (let day = o.start; day <= o.end; day = addDays(day, 1)) {
    progress = beginDay(progress, deck, day);
    for (const id of buildSession(progress, deck, day, rngFromString(`${deck.manifest.deckId}:${day}`)).ids) {
      progress = applyAnswer(progress, id, recall >= 1 || rnd() < recall, day, deck);
    }
  }
  return progress;
}

function cached(key: string, make: () => Progress): Progress {
  const file = join(CACHE_DIR, `${key}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as Progress;
  const p = make();
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify(p));
  return p;
}

/** Perfect play needs 242 days to reach Level 3 on the shipped deck (measured); 8 spare days make Level 3 a week old. */
export const LEVEL3_DAYS = 250;

/**
 * An honest perfect-play history whose LAST simulated day is todayLocal() of the real clock and which has Level 3
 * latched. Cached on disk by deck and date (the simulation takes about 25 s).
 */
export function level3History(deck: Deck = loadDeck()): { progress: Progress; today: ISODate } {
  const today = todayLocal();
  const start = addDays(today, -(LEVEL3_DAYS - 1));
  const progress = cached(`level3-${deck.manifest.deckId}-${today}`, () => simulateHistory(deck, { start, end: today, recall: 1 }));
  if (progress.levelsReached.level3 === undefined) throw new Error(`The simulated history did not reach Level 3 (start ${start})`);
  return { progress, today };
}

/** A plausible partial history that ends today: `days` days of play with the given recall. */
export function partialHistory(days: number, recall: number, seed: number, deck: Deck = loadDeck()): Progress {
  const today = todayLocal();
  return cached(`part-${deck.manifest.deckId}-${today}-${days}-${recall}-${seed}`, () =>
    simulateHistory(deck, { start: addDays(today, -(days - 1)), end: today, recall, seed }),
  );
}

// ---------------------------------------------------------------------------------------------------------
// The in-process server
// ---------------------------------------------------------------------------------------------------------

export interface SocialServer {
  url: string;
  app: FastifyInstance;
  db: Db;
  deck: Deck;
  /** Every log line the server wrote (JSON text). */
  logs: string[];
  /** Deletes every user (and, by cascade, every row about them). */
  reset(): Promise<void>;
  close(): Promise<void>;
}

export interface StartOptions {
  /** Default false: the limiter is off. Pass `{}` for the production defaults. */
  rateLimit?: false | Partial<RateLimitSettings>;
  logLevel?: string;
  /** The web build to serve; default is the e2e build the harness made. */
  staticDir?: string;
}

/** A PRODUCTION build of the web app (no test hooks, with the service worker), made once per run into this port's dist folder. */
export const PROD_WEB_DIR = join(ROOT, `dist/e2e-${E2E_PORT}/prod-web`);
export function buildProductionWeb(): string {
  if (!existsSync(join(PROD_WEB_DIR, 'index.html'))) {
    execFileSync('npx', ['vite', 'build', '--config', 'web/vite.config.ts', '--outDir', `../dist/e2e-${E2E_PORT}/prod-web`, '--emptyOutDir'], { cwd: ROOT, stdio: 'pipe', timeout: 240_000 });
  }
  return PROD_WEB_DIR;
}

export async function startSocialServer(o: StartOptions = {}): Promise<SocialServer> {
  const deck = loadDeck();
  const db = await createPgliteDb();
  await migrate(db, join(ROOT, 'server/migrations'));
  const logs: string[] = [];
  const app = await buildApp({
    db,
    deck,
    staticDir: o.staticDir ?? WEB_DIR,
    signingKey: SIGNING_KEY,
    rateLimit: o.rateLimit ?? false,
    logger: { level: o.logLevel ?? 'debug', stream: { write: (chunk: string) => void logs.push(chunk) } },
    trustProxy: true,
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    app,
    db,
    deck,
    logs,
    reset: async () => {
      await db.exec('truncate users cascade');
      logs.length = 0;
    },
    close: async () => {
      await app.close();
      await db.close().catch(() => undefined);
    },
  };
}

/** A free TCP port on 127.0.0.1 (for the child-process server; the port is released again at once). */
export function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => res(port));
    });
  });
}

export interface ChildServer {
  url: string;
  pid: number | undefined;
  output: string[];
  stop(): Promise<void>;
}

/** Runs the BUNDLED entry point (dist/e2e-<port>/server/index.js, what Railway would run) and captures stdout and stderr. */
export async function spawnBundledServer(logLevel = 'debug'): Promise<ChildServer> {
  const port = await freePort();
  const output: string[] = [];
  const child: ChildProcess = spawn('node', [SERVER_BUNDLE], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', STATIC_DIR: WEB_DIR, PGLITE_DIR: 'memory', NODE_ENV: 'development', LOG_LEVEL: logLevel },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (d: Buffer) => output.push(d.toString()));
  child.stderr?.on('data', (d: Buffer) => output.push(d.toString()));
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`the bundled server exited early:\n${output.join('')}`);
    try {
      if ((await fetch(`${url}/health`)).ok) break;
    } catch {
      /* not listening yet */
    }
    if (Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error(`the bundled server did not become healthy:\n${output.join('')}`);
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return {
    url,
    pid: child.pid,
    output,
    stop: () =>
      new Promise<void>((done) => {
        if (child.exitCode !== null) return done();
        child.once('exit', () => done());
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 8000).unref();
      }),
  };
}

// ---------------------------------------------------------------------------------------------------------
// Talking to the API from Node (to create players the way a device would)
// ---------------------------------------------------------------------------------------------------------

export const newSecret = (): string => randomBytes(32).toString('base64url');
export const POLICY = '2026-12-23';

export interface ApiPlayer {
  name: string;
  secret: string;
}

export async function apiJoin(s: Pick<SocialServer, 'url' | 'deck'>, name: string, secret = newSecret()): Promise<ApiPlayer> {
  const res = await fetch(`${s.url}/api/join`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: name, secret, consent: true, policyVersion: POLICY, deckId: s.deck.manifest.deckId }),
  });
  if (res.status !== 201) throw new Error(`join ${name}: HTTP ${res.status} ${await res.text()}`);
  return { name, secret };
}

/** Sends a progress as one full snapshot, with the client's own body builder. Returns the HTTP status and body. */
export async function apiSyncFull(s: Pick<SocialServer, 'url' | 'deck'>, secret: string, progress: Progress, today: ISODate = todayLocal(), rev = 1): Promise<{ status: number; body: Record<string, unknown> }> {
  const { body } = buildSyncBody({ progress, deck: s.deck, today, rev, full: true, baseline: null, sinceDate: null });
  const res = await fetch(`${s.url}/api/sync`, { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

// ---------------------------------------------------------------------------------------------------------
// Database peek (test-only; goes through the app's own database handle)
// ---------------------------------------------------------------------------------------------------------

export async function tableCounts(db: Db): Promise<Record<string, number>> {
  const { rows: tables } = await db.query<{ table_name: string }>(`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`);
  const out: Record<string, number> = {};
  for (const { table_name } of tables) out[table_name] = (await db.query<{ n: number }>(`select count(*)::int as n from "${table_name}"`)).rows[0]?.n ?? 0;
  return out;
}

/** Every row of every table as one JSON string, plus the column names: used to search for client addresses. */
export async function dumpEverything(db: Db): Promise<{ text: string; columns: string[] }> {
  const { rows: cols } = await db.query<{ table_name: string; column_name: string }>(`select table_name, column_name from information_schema.columns where table_schema = 'public' order by 1, ordinal_position`);
  const tables = [...new Set(cols.map((c) => c.table_name))];
  let text = '';
  for (const t of tables) text += JSON.stringify((await db.query(`select * from "${t}"`)).rows);
  return { text, columns: cols.map((c) => `${c.table_name}.${c.column_name}`) };
}

export interface UserSnapshot {
  user: { id: string; username: string; consent_at: Date | null; policy_version: string; visible: boolean; secret_hash_len: number } | undefined;
  stats: Record<string, unknown> | undefined;
  progress: { rev: number; deck_id: string; cards: Record<string, unknown[]>; stats: Record<string, unknown> } | undefined;
  badges: Array<Record<string, unknown>>;
}

export async function peekUser(db: Db, username: string): Promise<UserSnapshot> {
  const u = (await db.query<{ id: string; username: string; consent_at: Date | null; policy_version: string; visible: boolean; secret_hash_len: number }>(
    `select id::text as id, username, consent_at, policy_version, visible, octet_length(secret_hash)::int as secret_hash_len from users where username_key = $1`,
    [username.toLowerCase()],
  )).rows[0];
  if (!u) return { user: undefined, stats: undefined, progress: undefined, badges: [] };
  const stats = (await db.query<Record<string, unknown>>(`select * from stats where user_id = $1::uuid`, [u.id])).rows[0];
  const progress = (await db.query<{ rev: number; deck_id: string; cards: Record<string, unknown[]>; stats: Record<string, unknown> }>(`select rev, deck_id, cards, stats from progress where user_id = $1::uuid`, [u.id])).rows[0];
  const badges = (await db.query<Record<string, unknown>>(`select * from badges where user_id = $1::uuid order by issued_at`, [u.id])).rows;
  return { user: u, stats, progress, badges };
}

/** Rows that mention a user id, over every table (deletion must leave none). */
export async function rowsForUserId(db: Db, id: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of ['users', 'progress', 'stats', 'badges']) {
    const col = t === 'users' ? 'id' : 'user_id';
    out[t] = (await db.query<{ n: number }>(`select count(*)::int as n from ${t} where ${col} = $1::uuid`, [id])).rows[0]?.n ?? 0;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// Browser: guard (CSP violations, console errors), IndexedDB seeding, game and sheet drivers
// ---------------------------------------------------------------------------------------------------------

export interface Guard {
  /** `securitypolicyviolation` events, as text. */
  csp: string[];
  /** console.error messages (with the URL for failed resource loads). */
  consoleErrors: string[];
  pageErrors: string[];
  /** Every API request the page made: `METHOD path status`. */
  requests: string[];
  /**
   * Allow console errors that are the browser's own report of an HTTP status the test provoked on purpose
   * ("Failed to load resource: the server responded with a status of 401"). CSP events and page errors are never allowed.
   */
  expectHttpErrors(...statuses: number[]): void;
  /** Allow console errors matching a pattern (for example the browser's report of a request made while offline). */
  allowConsole(...patterns: RegExp[]): void;
  /** The assertion every flow ends with. */
  problems(): string[];
}

export async function installGuard(page: Page): Promise<Guard> {
  const guard: Guard = {
    csp: [],
    consoleErrors: [],
    pageErrors: [],
    requests: [],
    expectHttpErrors(...statuses) {
      for (const s of statuses) allowed.add(s);
    },
    allowConsole(...patterns) {
      allowedPatterns.push(...patterns);
    },
    problems() {
      const out: string[] = [];
      for (const c of guard.csp) out.push(`CSP violation: ${c}`);
      for (const e of guard.pageErrors) out.push(`page error: ${e}`);
      for (const e of guard.consoleErrors) {
        const m = /status of (\d{3})/.exec(e);
        if (m && allowed.has(Number(m[1]))) continue;
        if (allowedPatterns.some((re) => re.test(e))) continue;
        out.push(`console error: ${e}`);
      }
      return out;
    },
  };
  const allowed = new Set<number>();
  const allowedPatterns: RegExp[] = [];
  await page.exposeFunction('__hueCsp', (text: string) => void guard.csp.push(text));
  await page.addInitScript(() => {
    const report = (e: SecurityPolicyViolationEvent): void => {
      const w = window as unknown as { __hueCsp?: (t: string) => void };
      w.__hueCsp?.(`${e.violatedDirective} blocked ${e.blockedURI || '(inline)'} in ${e.sourceFile || 'document'}:${e.lineNumber} sample=${(e.sample || '').slice(0, 60)}`);
    };
    document.addEventListener('securitypolicyviolation', report, true);
  });
  page.on('console', (m) => {
    if (m.type() === 'error') guard.consoleErrors.push(`${m.text()} (${m.location().url})`);
  });
  page.on('pageerror', (e) => guard.pageErrors.push(String(e)));
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/verify/')) guard.requests.push(`${r.request().method()} ${u.pathname} ${r.status()}`);
  });
  return guard;
}

/** Writes a progress into the app's IndexedDB (idb-keyval layout: database 'keyval-store', store 'keyval', key 'hue.progress.v1'). */
export async function seedProgress(page: Page, base: string, progress: Progress): Promise<void> {
  await page.goto(`${base}/health`); // same origin as the app, so the same IndexedDB; no app code runs on this page
  await page.evaluate(
    (p) =>
      new Promise<void>((resolveIt, reject) => {
        const open = indexedDB.open('keyval-store');
        open.onupgradeneeded = () => open.result.createObjectStore('keyval');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('keyval', 'readwrite');
          tx.objectStore('keyval').put(p, 'hue.progress.v1');
          tx.oncomplete = () => {
            db.close();
            resolveIt();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    progress,
  );
}

/** Opens the game. `reset` starts from an empty progress (the e2e build's ?reset=1); without it the seeded progress is kept. */
export async function openGame(page: Page, base: string, o: { reset?: boolean; extra?: string } = {}): Promise<void> {
  await page.goto(`${base}/?fast=1${o.reset === false ? '' : '&reset=1'}${o.extra ?? ''}`);
  await page.waitForFunction(() => Boolean((window as unknown as { __hue?: unknown }).__hue));
}

type HueWindow = { __hue: { getProgress(): Progress; getQuestion(): { cardId: string; correctIndex: number; options: unknown[] } | null; getPhase(): string; getToday(): string } };

export async function getProgress(page: Page): Promise<Progress> {
  return page.evaluate(() => (window as unknown as HueWindow).__hue.getProgress());
}

/** Answers `n` cards (correctly by default) through the real buttons, waiting for each card to be ready. */
export async function answerCards(page: Page, n: number, mode: 'correct' | 'wrong' = 'correct'): Promise<void> {
  for (let i = 0; i < n; i++) {
    await page.waitForFunction(() => {
      const h = (window as unknown as HueWindow).__hue;
      return h.getPhase() === 'idle' && h.getQuestion() !== null;
    });
    const before = (await getProgress(page)).stats.answers;
    const pick = await page.evaluate((m) => {
      const q = (window as unknown as HueWindow).__hue.getQuestion();
      if (!q) return 0;
      return m === 'correct' ? q.correctIndex : (q.correctIndex + 1) % q.options.length;
    }, mode);
    await page.getByTestId(`answer-${pick + 1}`).click();
    await page.waitForFunction((b) => (window as unknown as HueWindow).__hue.getProgress().stats.answers > b, before);
  }
}

/** The "page is going away" signal the sync engine flushes on (sync controller: pagehide). */
export async function firePageHide(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
}

/**
 * True when something else (for example the "Done for today" screen) sits on top of the stats icon, so a pointer
 * cannot reach it. openStats clicks the icon with a real pointer, so a cover fails the test instead of hiding it.
 */
export async function statsIconIsCovered(page: Page): Promise<boolean> {
  return page.getByTestId('stats-button').evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return !(hit === el || el.contains(hit));
  });
}

export async function openStats(page: Page): Promise<void> {
  await page.getByTestId('stats-button').click({ timeout: 3000 });
  await page.getByTestId('stats-sheet').waitFor({ state: 'visible' });
}

export async function openLeaderboard(page: Page): Promise<void> {
  await openStats(page);
  await page.getByTestId('row-leaderboard').click();
  await page.getByRole('dialog', { name: 'Leaderboard' }).waitFor({ state: 'visible' });
}

export async function openBadgeStudio(page: Page): Promise<void> {
  await openStats(page);
  await page.getByTestId('row-badge').click();
  await page.getByRole('dialog', { name: 'Your badge' }).waitFor({ state: 'visible' });
}

/** The one-screen join: type a name, wait for "available", switch consent on, press the button, wait for the board. */
export async function joinThroughUi(page: Page, name: string): Promise<void> {
  const dlg = page.getByRole('dialog', { name: 'Leaderboard' });
  await dlg.getByLabel('Username').fill(name);
  await dlg.locator('.hue-name-status[data-kind="available"]').waitFor();
  await dlg.getByRole('switch').click();
  await dlg.getByRole('button', { name: 'Join the leaderboard' }).click();
  await dlg.getByRole('tablist', { name: 'Leaderboard' }).waitFor();
}

export function socialRecord(page: Page): Promise<{ username: string; secret: string; rev: number; pending: boolean; consentAt: string; policyVersion: string } | null> {
  return page.evaluate(() => {
    const raw = localStorage.getItem('hue.social.v1');
    return raw ? JSON.parse(raw) : null;
  });
}

// ---------------------------------------------------------------------------------------------------------
// PNG helpers
// ---------------------------------------------------------------------------------------------------------

/** Width and height from the PNG header (signature, then the IHDR chunk). Throws when the bytes are not a PNG. */
export function pngSize(buf: Buffer): { width: number; height: number } {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(sig) || buf.toString('ascii', 12, 16) !== 'IHDR') throw new Error('not a PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

export interface PngStats {
  width: number;
  height: number;
  distinctColors: number;
  /** Share of pixels that differ from the most common color (0 for a flat image). */
  nonDominantShare: number;
}

/** Decodes a PNG in the browser (an about:blank page: no policy there) and counts distinct colors. */
export async function analysePng(page: Page, png: Buffer): Promise<PngStats> {
  const helper = await page.context().newPage();
  try {
    await helper.goto('about:blank');
    return await helper.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext('2d');
      if (!ctx) throw new Error('no canvas');
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      const counts = new Map<number, number>();
      for (let i = 0; i < d.length; i += 4) {
        const key = ((d[i] as number) << 24) | ((d[i + 1] as number) << 16) | ((d[i + 2] as number) << 8) | (d[i + 3] as number);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const top = Math.max(...counts.values());
      return { width: c.width, height: c.height, distinctColors: counts.size, nonDominantShare: 1 - top / (d.length / 4) };
    }, png.toString('base64'));
  } finally {
    await helper.close();
  }
}

/** Records the SVG text every badge export hands to the canvas (a data:image/svg+xml URL set on an Image). */
export async function recordRasterisedSvgs(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const w = window as unknown as { __svgs: string[] };
    w.__svgs = [];
    const desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    if (!desc?.set) return;
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      configurable: true,
      enumerable: desc.enumerable ?? true,
      get: desc.get,
      set(v: string) {
        if (typeof v === 'string' && v.startsWith('data:image/svg+xml')) {
          try {
            w.__svgs.push(decodeURIComponent(v.slice(v.indexOf(',') + 1)));
          } catch {
            /* ignore */
          }
        }
        desc.set?.call(this, v);
      },
    });
  });
  return () => page.evaluate(() => (window as unknown as { __svgs: string[] }).__svgs);
}

/** Visible text of an SVG string (what a person would read on the badge): the content of every <text>. */
export function svgTexts(svg: string): string[] {
  return [...svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map((m) => (m[1] ?? '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').trim()).filter((t) => t.length > 0);
}

/** What the board would show for a player with this progress, from the client's own derivation. */
export function expectedCounts(progress: Progress, deck: Deck, today: ISODate): { out1: number; out2: number; out3: number; answers: number; correct: number } {
  const s = deriveStats(progress, deck, today);
  return { out1: s.out1, out2: s.out2, out3: s.out3, answers: progress.stats.answers, correct: progress.stats.correct };
}

/** Records the body of every PUT /api/sync the page sends (parsed), in order. */
export function captureSyncRequests(page: Page): Array<{ full: boolean; rev: number; cardIds: string[]; stats: Record<string, number>; today: string }> {
  const out: Array<{ full: boolean; rev: number; cardIds: string[]; stats: Record<string, number>; today: string }> = [];
  page.on('request', (r) => {
    if (r.method() !== 'PUT' || !r.url().endsWith('/api/sync')) return;
    const b = JSON.parse(r.postData() ?? '{}') as { full: boolean; rev: number; cards: Record<string, unknown>; stats: Record<string, number>; today: string };
    out.push({ full: b.full, rev: b.rev, cardIds: Object.keys(b.cards), stats: b.stats, today: b.today });
  });
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// Visual QA: a believable board
// ---------------------------------------------------------------------------------------------------------

/** [name, days played, recall, seed]: plausible histories from the shared simulation, shortest to longest. */
export const BOARD_PLAYERS: ReadonlyArray<readonly [string, number, number, number]> = [
  ['ColorWheel', 150, 0.97, 21],
  ['hue_hunter', 120, 0.95, 22],
  ['mint_choc', 100, 0.93, 23],
  ['sunset_77', 85, 0.92, 24],
  ['teal-ish', 71, 0.94, 25],
  ['Magenta_Mia', 58, 0.9, 26],
  ['olive_oil', 46, 0.91, 27],
  ['PaleBlue', 37, 0.88, 28],
  ['brick_house', 29, 0.9, 29],
  ['cyan_sky', 22, 0.86, 30],
  ['LimeLight', 16, 0.9, 31],
  ['ochre_joe', 11, 0.85, 32],
  ['violet_vic', 7, 0.8, 33],
  ['coral_kay', 4, 0.9, 34],
];

/** Creates the board players through the real API (join, then one full sync each) plus one Level 3 player. Returns their names. */
export async function populateBoard(s: SocialServer): Promise<string[]> {
  const names: string[] = [];
  for (const [name, days, recall, seed] of BOARD_PLAYERS) {
    const p = await apiJoin(s, name);
    const res = await apiSyncFull(s, p.secret, partialHistory(days, recall, seed, s.deck));
    if (res.status !== 200) throw new Error(`sync for ${name}: ${res.status} ${JSON.stringify(res.body).slice(0, 300)}`);
    names.push(name);
  }
  const sage = await apiJoin(s, 'Spectrum_Sage');
  const res = await apiSyncFull(s, sage.secret, level3History(s.deck).progress);
  if (res.status !== 200) throw new Error(`sync for Spectrum_Sage: ${res.status}`);
  names.push('Spectrum_Sage');
  return names;
}
