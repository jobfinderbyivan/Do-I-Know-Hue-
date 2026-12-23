/**
 * Fake leaderboard server for the DEV-ONLY sandbox (web/social-sandbox.html). It replaces `globalThis.fetch` for
 * /api/* and /verify/* and passes every other request (deck.json, assets) to the real fetch. Nothing here ships:
 * the sandbox page is not part of the production build input.
 */

export interface FakeApiOptions {
  /** Milliseconds each fake call waits, so loading states are visible in screenshots. */
  latencyMs?: number;
  /** Names that are "taken". */
  taken?: string[];
  /** When false, POST /api/badge answers 403 (Level 3 not confirmed). */
  badgeEligible?: boolean;
  /** When true, every API call fails as if offline. */
  offline?: boolean;
  /** Answer the board with no rows. */
  emptyBoard?: boolean;
  /** Answer the board with a server error. */
  boardError?: boolean;
  /** How many players the fake board has (default 40; 12 fits one page without Load more). */
  rows?: number;
}

const NAMES = [
  'ColorWheel', 'hue_hunter', 'mint_choc', 'sunset_77', 'teal-ish', 'Magenta_Mia', 'olive_oil', 'PaleBlue', 'brick_house',
  'cyan_sky', 'LimeLight', 'ochre_joe', 'violet_vic', 'coral_kay', 'indigo_ink', 'sepia_sam', 'jade_jo', 'rose_gold', 'plum_pie',
  'amber_ali', 'slate_sue', 'navy_nick', 'peach_pat', 'sand_dune', 'moss_mo', 'wine_wes', 'sky_sal', 'ruby_ray', 'ink_ivy',
  'lilac_lee', 'fern_fay', 'amber_ann', 'copper_cy', 'ash_abe', 'iris_ida', 'khaki_kim', 'topaz_tom', 'onyx_ona', 'pearl_pia', 'umber_ugo',
];

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

export interface FakeApiHandle {
  registerUser(secret: string, username: string): void;
  restore(): void;
  calls: Array<{ method: string; path: string }>;
}

export function installFakeApi(opts: FakeApiOptions = {}): FakeApiHandle {
  const real = globalThis.fetch.bind(globalThis);
  const taken = new Set((opts.taken ?? ['anna', 'blue', 'crimson_fox']).map((n) => n.toLowerCase()));
  const users = new Map<string, { username: string; visible: boolean }>();
  const calls: Array<{ method: string; path: string }> = [];
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  const board = (kind: string): Array<{ rank: number; username: string; out1: number; out2: number; out3: number; level: number; memorySpanDays: number; dayStreak: number; accuracy: number }> => {
    const rows = NAMES.map((username, i) => {
      const out3 = Math.max(0, 4100 - i * 97 - (i % 3) * 11);
      const out2 = out3 + 240 + (i % 5) * 13;
      const out1 = Math.min(4447, out2 + 180 + (i % 7) * 9);
      return { username, out1, out2, out3, level: i === 0 ? 3 : i < 4 ? 2 : i < 14 ? 1 : 0, memorySpanDays: i === 0 ? 34 : i < 4 ? 16 : i < 10 ? 6 : 0, dayStreak: 40 - i, accuracy: 0.93 - i * 0.004 };
    });
    const key = kind === 'daily' ? 'out1' : kind === 'weekly' ? 'out2' : 'out3';
    rows.sort((a, b) => b[key] - a[key] || b.out2 - a.out2 || b.out1 - a.out1);
    return rows.map((r, i) => ({ rank: i + 1, ...r }));
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
    if (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/verify/')) return real(input, init);
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push({ method, path: url.pathname });
    await wait(opts.latencyMs ?? 250);
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (opts.offline) throw new TypeError('Failed to fetch');
    const auth = new Headers(init?.headers).get('authorization')?.replace(/^Bearer /, '') ?? null;
    const me = auth ? users.get(auth) : undefined;
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};

    switch (`${method} ${url.pathname}`) {
      case 'GET /api/username/available': {
        const name = url.searchParams.get('name') ?? '';
        const isTaken = taken.has(name.toLowerCase());
        return json(200, isTaken ? { available: false, normalized: name, reason: 'taken', message: 'That name is already taken.' } : { available: true, normalized: name });
      }
      case 'POST /api/join': {
        const name = String(body.username ?? '');
        if (taken.has(name.toLowerCase())) return json(409, { code: 'username-taken', message: 'That name is already taken.' });
        users.set(String(body.secret), { username: name, visible: true });
        taken.add(name.toLowerCase());
        return json(201, { username: name, visible: true, joinedAt: new Date().toISOString(), policyVersion: String(body.policyVersion ?? ''), deckId: String(body.deckId ?? '') });
      }
      case 'PUT /api/sync':
        if (!me) return json(401, { code: 'unauthorized', message: 'Missing or unknown secret.' });
        return json(200, { rev: body.rev, counts: { deckSize: 4447, introduced: 0, out1: 0, out2: 0, out3: 0, best1: 0, best3: 0, best5: 0, memorySpanDays: 0 }, levels: { level: 0, level1: false, level2: false, level3: false, monthProven: false, level1On: null, level2On: null, level3On: null }, issues: [], rank: 17, total: 40 });
      case 'GET /api/leaderboard': {
        if (opts.boardError) return json(500, { code: 'internal', message: 'Something went wrong on the server.' });
        const limit = Number(url.searchParams.get('limit') ?? 25);
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const all = opts.emptyBoard ? [] : board(url.searchParams.get('board') ?? 'overall').slice(0, opts.rows ?? 40);
        const youRank = Math.min(17, all.length + 1);
        const youRow = me ? { ...(all[Math.min(16, all.length - 1)] ?? all[0]), rank: youRank, username: me.username, level: 2, memorySpanDays: 16, dayStreak: 12, accuracy: 0.91 } : null;
        const meBody = !me ? {} : me.visible && !opts.emptyBoard ? { me: youRow } : { me: { username: me.username, rank: null, visible: me.visible, onBoard: false } };
        return json(200, { board: url.searchParams.get('board') ?? 'overall', deckId: 'sandbox', deckSize: 4447, total: all.length, limit, offset, entries: all.slice(offset, offset + limit), ...meBody });
      }
      case 'GET /api/me':
        return me ? json(200, { username: me.username, visible: me.visible }) : json(401, { code: 'unauthorized', message: 'Missing or unknown secret.' });
      case 'PATCH /api/me':
        if (!me) return json(401, { code: 'unauthorized', message: 'Missing or unknown secret.' });
        me.visible = body.visible === true;
        return json(200, { username: me.username, visible: me.visible });
      case 'DELETE /api/me':
        if (!me || !auth) return json(401, { code: 'unauthorized', message: 'Missing or unknown secret.' });
        users.delete(auth);
        return json(204, null);
      case 'POST /api/badge':
        if (!me) return json(401, { code: 'unauthorized', message: 'Missing or unknown secret.' });
        if (opts.badgeEligible === false) return json(403, { code: 'level-3-required', message: 'A certificate needs every color recalled correctly five times in a row (Level 3), as the server counts it.' });
        return json(201, { serial: 'HUE-7K3Q-M9XD', style: String(body.style ?? 'classic'), title: 'Certified Color Knower', displayName: me.username, issuedAt: new Date().toISOString(), verifyPath: '/verify/HUE-7K3Q-M9XD' });
      default:
        return json(404, { code: 'not-found', message: 'Not found.' });
    }
  }) as typeof fetch;

  return {
    registerUser: (secret, username) => users.set(secret, { username, visible: true }),
    restore: () => {
      globalThis.fetch = real;
    },
    calls,
  };
}
