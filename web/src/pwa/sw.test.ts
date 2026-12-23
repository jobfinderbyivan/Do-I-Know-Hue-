import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

/**
 * Loads web/public/sw.js into a sandbox with a fake `caches`, `fetch` and `self`, and checks the routing rules of
 * docs/DECISIONS.md section 10: cache first for hashed assets, stale-while-revalidate for deck.json, network only for
 * /api, /verify and /health (the worker does not call respondWith for them).
 */
function load() {
  const source = readFileSync(resolve(process.cwd(), 'web/public/sw.js'), 'utf8');
  const listeners: Record<string, (event: unknown) => void> = {};
  const store = new Map<string, Map<string, Response>>();
  const fetched: string[] = [];
  const matchOptions: unknown[] = [];
  const cacheFor = (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    const m = store.get(name)!;
    return {
      match: async (req: string | { url: string }, options?: unknown) => {
        matchOptions.push(options);
        return m.get(typeof req === 'string' ? req : new URL(req.url).pathname)?.clone();
      },
      put: async (req: string | { url: string }, res: Response) => void m.set(typeof req === 'string' ? req : new URL(req.url).pathname, res),
      keys: async () => [...m.keys()].map((k) => ({ url: `https://hue.test${k}` })),
      delete: async (req: { url: string }) => m.delete(new URL(req.url).pathname),
    };
  };
  const sandbox = {
    self: {
      location: { origin: 'https://hue.test' },
      addEventListener: (type: string, fn: (event: unknown) => void) => void (listeners[type] = fn),
      skipWaiting: async () => undefined,
      clients: { claim: async () => undefined },
    },
    caches: { open: async (n: string) => cacheFor(n), keys: async () => [...store.keys()], delete: async (n: string) => store.delete(n) },
    fetch: async (req: string | { url: string }) => {
      const url = typeof req === 'string' ? req : req.url;
      fetched.push(new URL(url, 'https://hue.test').pathname);
      return new Response(`body of ${url}`, { status: 200, headers: { 'content-type': 'text/plain' } });
    },
    Response,
    URL,
    Set,
    Promise,
    console,
    setTimeout,
    clearTimeout,
  };
  runInNewContext(source, sandbox);
  return { listeners, store, fetched, sandbox, matchOptions };
}

function fetchEvent(path: string, mode: 'navigate' | 'cors' = 'cors', method = 'GET') {
  let responded: Promise<Response> | null = null;
  const waits: Promise<unknown>[] = [];
  const event = {
    request: { url: `https://hue.test${path}`, method, mode, headers: new Headers() },
    respondWith: (p: Promise<Response>) => void (responded = p),
    waitUntil: (p: Promise<unknown>) => void waits.push(p),
  };
  return { event, get responded() { return responded; }, waits };
}

describe('service worker routing', () => {
  it('does not intercept /api, /verify, /health (network only) or non-GET requests', () => {
    const { listeners } = load();
    for (const path of ['/api/leaderboard', '/api/join', '/verify/HUE-1234-5678', '/health']) {
      const f = fetchEvent(path);
      listeners.fetch!(f.event);
      expect(f.responded, path).toBeNull();
    }
    const post = fetchEvent('/deck.json', 'cors', 'POST');
    listeners.fetch!(post.event);
    expect(post.responded).toBeNull();
  });

  it('hashed assets are cache first: the second request never touches the network', async () => {
    const { listeners, fetched } = load();
    const a = fetchEvent('/assets/index-abc123.js');
    listeners.fetch!(a.event);
    await a.responded;
    expect(fetched.filter((p) => p === '/assets/index-abc123.js')).toHaveLength(1);
    const b = fetchEvent('/assets/index-abc123.js');
    listeners.fetch!(b.event);
    const res = await b.responded!;
    expect(await res.text()).toContain('/assets/index-abc123.js');
    expect(fetched.filter((p) => p === '/assets/index-abc123.js')).toHaveLength(1);
  });

  it('looks up the cache with ignoreVary (a server that sends Vary: Origin must not break offline play)', async () => {
    const { listeners, matchOptions } = load();
    const a = fetchEvent('/assets/index-abc123.js');
    listeners.fetch!(a.event);
    await a.responded;
    expect(matchOptions.length).toBeGreaterThan(0);
    expect(matchOptions.every((o) => (o as { ignoreVary?: boolean } | undefined)?.ignoreVary === true)).toBe(true);
  });

  it('deck.json is stale while revalidate: answered from the cache, refreshed in the background', async () => {
    const { listeners, fetched } = load();
    const first = fetchEvent('/deck.json');
    listeners.fetch!(first.event);
    await first.responded;
    const second = fetchEvent('/deck.json');
    listeners.fetch!(second.event);
    const res = await second.responded!;
    expect(res.ok).toBe(true);
    await Promise.all(second.waits);
    expect(fetched.filter((p) => p === '/deck.json').length).toBeGreaterThanOrEqual(2);
  });

  it('activation deletes old versioned caches and keeps the current ones', async () => {
    const { listeners, store } = load();
    store.set('hue-shell-v0', new Map());
    store.set('hue-shell-v1', new Map());
    store.set('someone-elses-cache', new Map());
    let done: Promise<unknown> = Promise.resolve();
    listeners.activate!({ waitUntil: (p: Promise<unknown>) => void (done = p) });
    await done;
    expect(store.has('hue-shell-v0')).toBe(false);
    expect(store.has('hue-shell-v1')).toBe(true);
    expect(store.has('someone-elses-cache')).toBe(true);
  });

  it('install caches the page, then the scripts, styles and Latin fonts it refers to (including lazy chunks)', async () => {
    // A smarter fetch that knows a page, a script that mentions a lazy chunk, and a stylesheet with fonts.
    const source = readFileSync(resolve(process.cwd(), 'web/public/sw.js'), 'utf8');
    const l2: Record<string, (event: unknown) => void> = {};
    const st = new Map<string, Map<string, Response>>();
    const bodies: Record<string, string> = {
      '/': '<script src="/assets/index-aaa.js"></script><link rel="stylesheet" href="/assets/index-bbb.css">',
      '/assets/index-aaa.js': 'm.f=["assets/StatsSheet-ccc.js"]',
      '/assets/index-bbb.css': 'src:url(/assets/inter-latin-wght-normal-ddd.woff2);src:url(/assets/inter-cyrillic-wght-normal-eee.woff2)',
      '/assets/StatsSheet-ccc.js': 'export{}',
      '/assets/inter-latin-wght-normal-ddd.woff2': 'font',
      '/assets/inter-cyrillic-wght-normal-eee.woff2': 'font',
    };
    const cache = (name: string) => {
      if (!st.has(name)) st.set(name, new Map());
      const m = st.get(name)!;
      return {
        match: async (r: string | { url: string }) => m.get(typeof r === 'string' ? r : new URL(r.url).pathname)?.clone(),
        put: async (r: string | { url: string }, res: Response) => void m.set(typeof r === 'string' ? r : new URL(r.url).pathname, res),
        keys: async () => [...m.keys()].map((k) => ({ url: `https://hue.test${k}` })),
        delete: async (r: { url: string }) => m.delete(new URL(r.url).pathname),
      };
    };
    runInNewContext(source, {
      self: { location: { origin: 'https://hue.test' }, addEventListener: (t: string, f: (e: unknown) => void) => void (l2[t] = f), skipWaiting: async () => undefined, clients: { claim: async () => undefined } },
      caches: { open: async (n: string) => cache(n), keys: async () => [...st.keys()], delete: async (n: string) => st.delete(n) },
      fetch: async (r: string | { url: string }) => {
        const path = new URL(typeof r === 'string' ? r : r.url, 'https://hue.test').pathname;
        return path in bodies ? new Response(bodies[path], { status: 200 }) : new Response('nope', { status: 404 });
      },
      Response, URL, Set, Promise, console, setTimeout, clearTimeout,
    });
    let done: Promise<unknown> = Promise.resolve();
    l2.install!({ waitUntil: (p: Promise<unknown>) => void (done = p) });
    await done;
    const assets = [...(st.get('hue-assets-v1')?.keys() ?? [])];
    expect(assets).toContain('/assets/index-aaa.js');
    expect(assets).toContain('/assets/index-bbb.css');
    expect(assets).toContain('/assets/StatsSheet-ccc.js'); // lazy chunk found inside the entry script
    expect(assets).toContain('/assets/inter-latin-wght-normal-ddd.woff2');
    expect(assets).not.toContain('/assets/inter-cyrillic-wght-normal-eee.woff2'); // non-Latin fonts are cached on demand
    expect(st.get('hue-shell-v1')?.has('/')).toBe(true);
  });
});
