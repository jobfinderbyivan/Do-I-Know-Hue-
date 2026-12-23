/**
 * A SYNTHETIC register website for tests. It exists to exercise the extractor's LOGIC (politeness, abort rules, parsing,
 * merging, validation, the register deck build). It is NOT a model of the real site, whose HTML nobody has seen yet, so a
 * passing test here does NOT show that the parser matches the real register. Every name below is made up.
 */

export interface SyntheticColor {
  name: string;
  hex: string;
  family: string;
}

export const SYNTHETIC_FAMILIES = ['Red', 'Orange', 'Yellow', 'Green', 'Teal', 'Blue', 'Purple', 'Magenta', 'Pink', 'Brown', 'White', 'Grey', 'Black'];
const ADJ = ['Quiet', 'Brave', 'Calm', 'Bold', 'Soft', 'Wild', 'Dusty', 'Bright'];
const NOUN = ['Meadow', 'Harbor', 'Ember', 'Glacier', 'Orchard', 'Lantern', 'Canyon', 'Willow'];

/** Deterministic, unique, made-up colors. Odd entries have an UPPERCASE hex so letter case preservation is testable. */
export function syntheticColors(n: number): SyntheticColor[] {
  return Array.from({ length: n }, (_, i) => {
    const suffix = i >= 64 ? ` ${Math.floor(i / 64) + 1}` : '';
    const raw = (((i + 1) * 2654435761) >>> 0).toString(16).padStart(8, '0').slice(-6);
    return { name: `${ADJ[i % 8]} ${NOUN[Math.floor(i / 8) % 8]}${suffix}`, hex: `#${i % 2 === 1 ? raw.toUpperCase() : raw}`, family: SYNTHETIC_FAMILIES[i % SYNTHETIC_FAMILIES.length]! };
  });
}

export const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export interface RouteResponse {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
}
export type Route = RouteResponse | ((hit: number) => RouteResponse);

export interface SiteOptions {
  /** Show swatches with hex in the alphabetical index (otherwise only names, so entry pages are needed). */
  hexInIndex?: boolean;
  /** Entries per listing page. */
  pageSize?: number;
  /** Omit the family listing pages. */
  noFamilyListing?: boolean;
  /** Entry pages for these names answer 404. */
  missingEntries?: string[];
  /** Write JSON-LD on entry pages (otherwise labelled definition lists). */
  jsonLd?: boolean;
  robots?: string;
  advertisedText?: string;
}

export class SyntheticSite {
  readonly routes = new Map<string, Route>();
  readonly hits = new Map<string, number>();
  readonly requests: { url: string; userAgent: string | null }[] = [];
  readonly origin: string;

  constructor(readonly colors: SyntheticColor[], readonly opts: SiteOptions = {}, origin = 'https://example.test') {
    this.origin = origin;
    this.build();
  }

  private page(title: string, body: string, head = ''): string {
    return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head><body><header><a href="/">Synthetic Register</a></header>${body}</body></html>`;
  }

  private build(): void {
    const { colors, opts } = this;
    const size = opts.pageSize ?? 25;
    this.routes.set('/robots.txt', { headers: { 'content-type': 'text/plain' }, body: opts.robots ?? `User-agent: *\nDisallow: /admin/\nSitemap: ${this.origin}/sitemap.xml\n` });
    this.routes.set('/', { body: this.page('Synthetic Register', `<h1>Synthetic Register</h1><p>${opts.advertisedText ?? `Browse all ${colors.length} registered colors.`}</p><a href="/list/">Lists</a> <a href="/color/">Search</a> <a href="/terms">Terms of use</a>`) });
    this.routes.set('/terms', { body: this.page('Terms of use', '<h1>Terms of use</h1><p>This synthetic site is licensed under CC BY 4.0. Automated access must respect robots.txt and may not exceed one request per second.</p>') });
    this.routes.set('/list/', { body: this.page('Lists', '<h1>Lists</h1><a href="/list/colors-by-name">Colors by name</a> <a href="/list/colors-by-colors">Colors by family</a>') });
    this.routes.set('/color/', { body: this.page('Search', '<h1>Search colors</h1><a href="/list/colors-by-name">All colors</a>') });
    this.routes.set('/sitemap.xml', { headers: { 'content-type': 'application/xml' }, body: `<?xml version="1.0"?><urlset>${colors.map((c) => `<url><loc>${this.origin}/color/${slug(c.name)}</loc></url>`).join('')}</urlset>` });

    const listPages = (path: string, items: SyntheticColor[], heading: string, showHex: boolean): void => {
      const pages = Math.max(1, Math.ceil(items.length / size));
      for (let p = 1; p <= pages; p += 1) {
        const chunk = items.slice((p - 1) * size, p * size);
        const lis = chunk.map((c) => `<li><a href="/color/${slug(c.name)}">${showHex ? `<span class="swatch" style="background:${c.hex}"></span> ` : ''}${c.name}</a></li>`).join('');
        const next = p < pages ? `<a rel="next" href="${path}?page=${p + 1}">Next</a>` : '';
        const key = p === 1 ? path : `${path}?page=${p}`;
        const body = this.page(`${heading} page ${p}`, `<h1>${heading}</h1><p>Showing ${chunk.length} of ${items.length} colors.</p><ul>${lis}</ul>${next}`);
        this.routes.set(key, { body });
        if (p === 1) this.routes.set(`${path}?page=1`, { body });
      }
    };
    listPages('/list/colors-by-name', [...colors].sort((a, b) => a.name.localeCompare(b.name)), 'Colors by name', opts.hexInIndex ?? false);
    if (!opts.noFamilyListing) {
      const families = [...new Set(colors.map((c) => c.family))];
      this.routes.set('/list/colors-by-colors', { body: this.page('Colors by family', `<h1>Colors by family</h1>${families.map((f) => `<a href="/list/colors-by-colors/${f.toLowerCase()}">${f}</a>`).join(' ')}`) });
      for (const f of families) listPages(`/list/colors-by-colors/${f.toLowerCase()}`, colors.filter((c) => c.family === f), `${f} colors`, false);
    }
    const missing = new Set(opts.missingEntries ?? []);
    colors.forEach((c, i) => {
      if (missing.has(c.name)) return;
      const rgb = [1, 3, 5].map((k) => parseInt(c.hex.slice(k, k + 2), 16));
      const ld = (opts.jsonLd ?? i % 2 === 0)
        ? `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'Thing', name: c.name, hex: c.hex, colorFamily: c.family })}</script>`
        : '';
      const body = `<h1>${c.name}</h1><dl><dt>Hex</dt><dd>${c.hex}</dd><dt>RGB</dt><dd>${rgb.join(', ')}</dd><dt>Family</dt><dd>${c.family}</dd><dt>Registered</dt><dd>${2000 + (i % 20)}</dd></dl><a href="/list/colors-by-colors/${c.family.toLowerCase()}">${c.family}</a>`;
      this.routes.set(`/color/${slug(c.name)}`, { body: this.page(`${c.name} | Synthetic Register`, body, ld) });
    });
  }

  /** `fetch` replacement that serves the site from memory and records every request. */
  get fetch(): typeof fetch {
    return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      const headers = new Headers(init?.headers);
      this.requests.push({ url: url.toString(), userAgent: headers.get('user-agent') });
      const key = url.pathname + url.search;
      const hit = (this.hits.get(key) ?? 0) + 1;
      this.hits.set(key, hit);
      const route = this.routes.get(key) ?? this.routes.get(url.pathname === '/color' ? '/color/' : '\u0000');
      const r = typeof route === 'function' ? route(hit) : route;
      if (!r) return new Response('<html><body><h1>Not found</h1></body></html>', { status: 404, headers: { 'content-type': 'text/html' } });
      return new Response(r.body ?? '', { status: r.status ?? 200, headers: { 'content-type': 'text/html; charset=utf-8', ...(r.headers ?? {}) } });
    }) as typeof fetch;
  }
}

/** A fake clock: `sleep` advances it, every request advances it by `latencyMs`. */
export function fakeClock(startMs = 1_800_000_000_000): { now: () => number; sleep: (ms: number) => Promise<void>; sleeps: number[]; advance: (ms: number) => void } {
  let t = startMs;
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms;
    },
    sleeps,
    advance: (ms: number) => {
      t += ms;
    },
  };
}
