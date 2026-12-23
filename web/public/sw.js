/*
 * Do I Know Hue: service worker (docs/DECISIONS.md section 10, "PWA"). Hand-written, no libraries.
 *
 *   hashed build assets  /assets/*           cache first (the file name carries a content hash, so it never changes)
 *   the deck             /deck.json          stale while revalidate (instant, and fresh on the next visit)
 *   the page             navigations         network first, falling back to the cached page (so updates arrive and
 *                                            the game still opens offline)
 *   the server           /api /verify /health  network only: this worker does not touch them
 *   everything else      same-origin GET     stale while revalidate (icons, manifest, grain)
 *
 * OFFLINE AFTER THE FIRST LOAD: on install the worker fetches the page, then every script, style and Latin font
 * the page and its lazy chunks refer to, and stores them. Each later online page load re-checks that list, so a
 * new deploy is cached completely before the player goes offline, and files of old deploys are removed.
 *
 * VERSIONED CACHES: bump VERSION to drop every cache at the next activation (the old ones are deleted below).
 */
const VERSION = 'v1';
const SHELL = `hue-shell-${VERSION}`;
const ASSETS = `hue-assets-${VERSION}`;
const DATA = `hue-data-${VERSION}`;
const CURRENT_CACHES = [SHELL, ASSETS, DATA];

const NETWORK_ONLY_PREFIXES = ['/api', '/verify', '/health'];
const STATIC_FILES = ['/manifest.webmanifest', '/favicon.svg', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png', '/grain.svg'];
const KEY_URL = '/__assets-key';
/**
 * Match without honouring the Vary header. A dev or preview server answers with 'Vary: Origin' and a CDN may add
 * 'Vary: Accept-Encoding'; the request the page makes later never carries exactly the headers of the request the
 * worker made while precaching, so a Vary-aware lookup would miss and the game would not open offline.
 */
const MATCH = { ignoreVary: true };
/** Wait this long for the network before showing the cached page (a slow connection should not block the game). */
const PAGE_NETWORK_TIMEOUT_MS = 3500;

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('hue-') && !CURRENT_CACHES.includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isNetworkOnly(url.pathname) || url.pathname === '/sw.js') return; // network only: not intercepted

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstPage(event, request));
  } else if (url.pathname === '/deck.json') {
    event.respondWith(staleWhileRevalidate(event, request, DATA));
  } else if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirst(request, ASSETS));
  } else {
    event.respondWith(staleWhileRevalidate(event, request, SHELL));
  }
});

function isNetworkOnly(pathname) {
  return NETWORK_ONLY_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + '/'));
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request, MATCH);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

async function staleWhileRevalidate(event, request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request, MATCH);
  const update = fetch(request)
    .then((response) => {
      if (response.ok) cache.put(request, response.clone());
      return response;
    })
    .catch(() => undefined);
  if (hit) {
    event.waitUntil(update);
    return hit;
  }
  const fresh = await update;
  return fresh || Response.error();
}

async function networkFirstPage(event, request) {
  const cache = await caches.open(SHELL);
  try {
    const response = await withTimeout(fetch(request), PAGE_NETWORK_TIMEOUT_MS);
    if (response.ok && response.headers.get('content-type')?.includes('text/html')) {
      cache.put('/', response.clone());
      event.waitUntil(response.clone().text().then(syncAssets).catch(() => undefined));
    }
    return response;
  } catch (error) {
    const cached = (await cache.match('/', MATCH)) || (await cache.match(request, MATCH));
    if (cached) return cached;
    throw error;
  }
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Every /assets/ path mentioned in a piece of HTML, JavaScript or CSS (hashed file names, so a plain scan works). */
function findAssets(text) {
  const found = new Set();
  for (const match of text.matchAll(/(?:^|[^\w.-])(?:\.?\/)?(assets\/[\w.-]+\.(?:js|css|woff2))/g)) {
    const path = '/' + match[1];
    // Only the Latin and Latin Extended fonts are stored up front (names have macrons and accents); others on demand.
    if (path.endsWith('.woff2') && !/latin/.test(path)) continue;
    found.add(path);
  }
  return [...found];
}

async function precache() {
  const shell = await caches.open(SHELL);
  const page = await fetch('/', { cache: 'reload' });
  if (!page.ok) throw new Error('page not available');
  await shell.put('/', page.clone());
  await syncAssets(await page.text());
  const data = await caches.open(DATA);
  await Promise.all([
    fetch('/deck.json', { cache: 'reload' }).then((r) => (r.ok ? data.put('/deck.json', r) : undefined)).catch(() => undefined),
    ...STATIC_FILES.map((f) => fetch(f, { cache: 'reload' }).then((r) => (r.ok ? shell.put(f, r) : undefined)).catch(() => undefined)),
  ]);
}

/** Caches every asset the page needs (following scripts and styles to their lazy chunks and fonts), drops the rest. */
async function syncAssets(html) {
  const cache = await caches.open(ASSETS);
  const wantedFromHtml = findAssets(html);
  const key = [...wantedFromHtml].sort().join(',');
  const previous = await cache.match(KEY_URL, MATCH);
  if (previous && (await previous.text()) === key) return; // same build as last time

  const wanted = new Set();
  const queue = [...wantedFromHtml];
  while (queue.length > 0 && wanted.size < 120) {
    const path = queue.shift();
    if (wanted.has(path)) continue;
    let response = await cache.match(path, MATCH);
    if (!response) {
      try {
        response = await fetch(path);
      } catch {
        continue;
      }
      if (!response.ok) continue;
      await cache.put(path, response.clone());
    }
    wanted.add(path);
    if (/\.(?:js|css)$/.test(path)) {
      for (const next of findAssets(await response.clone().text())) if (!wanted.has(next)) queue.push(next);
    }
  }
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname;
    if (path !== KEY_URL && !wanted.has(path)) await cache.delete(request);
  }
  await cache.put(KEY_URL, new Response(key));
}
