/**
 * SYNTHETIC fixtures only. These tests prove the parser's LOGIC on hand-written pages shaped the way such sites usually are.
 * They do NOT prove that the parser matches the real register's HTML, which nobody has seen yet (docs/DATA_PIPELINE.md).
 */
import { describe, expect, it } from 'vitest';
import { analyzePage, classifyListPage, familyFromListUrl, findAdvertisedCounts, parseColorPage, parseIndexPage, parseRgbTriple, parseSitemap } from './parse';

const URL1 = 'https://example.test/color/crimson-boy';
const page = (head: string, body: string): string => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

describe('parseColorPage (synthetic fixtures)', () => {
  it('reads JSON-LD first: name, hex (case preserved), rgb and family, with high confidence', () => {
    const ld = JSON.stringify({ '@type': 'Thing', name: 'Crimson Boy', hex: '#B44933', rgb: 'rgb(180, 73, 51)', colorFamily: 'Red' });
    const p = parseColorPage(page(`<title>Crimson Boy | Reg</title><script type="application/ld+json">${ld}</script>`, '<h1>Crimson Boy</h1>'), URL1);
    expect(p).toMatchObject({ name: 'Crimson Boy', nameEvidence: 'json-ld', hex: '#B44933', hexEvidence: 'json-ld', rgb: { red: 180, green: 73, blue: 51 }, family: 'Red', confidence: 'high' });
  });

  it('reads headings and a labelled definition list when there is no JSON-LD, and collects other published attributes', () => {
    const p = parseColorPage(
      page('<title>Quiet Meadow | Reg</title>', '<h1>Quiet Meadow</h1><dl><dt>Hex</dt><dd>#3A5F0b</dd><dt>RGB</dt><dd>58, 95, 11</dd><dt>Family</dt><dd>Green</dd><dt>Registered</dt><dd>2019</dd><dt>CMYK</dt><dd>39, 0, 88, 63</dd></dl>'),
      URL1,
    );
    expect(p).toMatchObject({ name: 'Quiet Meadow', hex: '#3A5F0b', hexEvidence: 'label:hex', rgb: { red: 58, green: 95, blue: 11 }, rgbEvidence: 'label:rgb', family: 'Green', familyEvidence: 'label:family', confidence: 'high' });
    expect(p.extra).toEqual({ Registered: '2019', CMYK: '39, 0, 88, 63' });
  });

  it('accepts a hex label without the # sign and adds the # (the digits keep their case)', () => {
    const p = parseColorPage(page('', '<h1>Odd Label</h1><p>HEX CODE: FF8800</p>'), URL1);
    expect(p.hex).toBe('#FF8800');
  });

  it('falls back to meta tags and an inline swatch style, with medium confidence', () => {
    const p = parseColorPage(page('<meta property="og:title" content="Dusty Orchard - Reg">', '<div class="swatch" style="background-color:#aa11cc"></div>'), URL1);
    expect(p).toMatchObject({ name: 'Dusty Orchard', nameEvidence: 'meta:og:title', hex: '#aa11cc', confidence: 'medium' });
  });

  it('never invents a hex: a page without one gives null and low confidence', () => {
    const p = parseColorPage(page('<title>Nothing | Reg</title>', '<h1>Nothing Here</h1><p>No code is shown.</p>'), URL1);
    expect(p.hex).toBeNull();
    expect(p.rgb).toBeNull();
    expect(p.confidence).toBe('low');
  });

  it('flags several different unlabelled hex codes as ambiguous (low confidence) instead of guessing silently', () => {
    const p = parseColorPage(page('', '<h1>Busy Page</h1><p>#112233 and #445566 and #112233</p>'), URL1);
    expect(p.hex).toBe('#112233'); // most frequent
    expect(p.confidence).toBe('low');
    expect(p.warnings.join(' ')).toMatch(/several different hex codes/);
  });

  it('marks a disagreement between JSON-LD and the labelled hex as low confidence', () => {
    const ld = JSON.stringify({ name: 'X', hex: '#111111' });
    const p = parseColorPage(page(`<script type="application/ld+json">${ld}</script>`, '<h1>X</h1><dl><dt>Hex</dt><dd>#222222</dd></dl>'), URL1);
    expect(p.confidence).toBe('low');
    expect(p.warnings.join(' ')).toMatch(/disagree/);
  });

  it('reads rgb() and "R G B" notations and rejects values above 255', () => {
    expect(parseColorPage(page('', '<h1>A</h1><p>#010203 rgb(1, 2, 3)</p>'), URL1).rgb).toEqual({ red: 1, green: 2, blue: 3 });
    expect(parseColorPage(page('', '<h1>A</h1><p>#010203 R 9 G 8 B 7</p>'), URL1).rgb).toEqual({ red: 9, green: 8, blue: 7 });
    expect(parseColorPage(page('', '<h1>A</h1><p>#010203 RGB: 300, 2, 3</p>'), URL1).rgb).toBeNull();
    expect(parseRgbTriple('255 0 0')).toEqual({ red: 255, green: 0, blue: 0 });
    expect(parseRgbTriple('256 0 0')).toBeNull();
  });

  it('takes the family from a link to a family listing when no label exists', () => {
    const p = parseColorPage(page('', '<h1>A</h1><p>#010203</p><a href="/list/colors-by-colors/blue">Blue</a>'), URL1);
    expect(p).toMatchObject({ family: 'Blue', familyEvidence: 'link:family-listing' });
  });

  it('preserves the name exactly: case, accents, entities and punctuation', () => {
    const p = parseColorPage(page('<title>x</title>', '<h1>Cr&egrave;me d&rsquo;Orchid &amp; Co. (No. 5)</h1><p>#abcdef</p>'), URL1);
    expect(p.name).toBe('Crème d’Orchid & Co. (No. 5)');
  });

  it('warns when the h1 does not appear in the page title (it may be the site title)', () => {
    const p = parseColorPage(page('<title>Quiet Meadow | Reg</title>', '<h1>Synthetic Register</h1><p>#abcdef</p>'), URL1);
    expect(p.warnings.join(' ')).toMatch(/may be the site title/);
  });

  it('ignores invalid JSON-LD blocks and malformed markup without throwing', () => {
    expect(() => parseColorPage(page('<script type="application/ld+json">{oops</script>', '<h1>A<p>#abcdef</h1>'), URL1)).not.toThrow();
  });
});

describe('parseIndexPage (synthetic fixtures)', () => {
  const LIST = 'https://example.test/list/colors-by-name';

  it('finds entry links with their names, and takes a swatch hex only when the container holds exactly one entry', () => {
    const html = page(
      '',
      `<ul>
        <li><a href="/color/quiet-meadow"><span style="background:#3a5f0b"></span> Quiet Meadow</a></li>
        <li><a href="/color/bold-ember">Bold Ember</a></li>
        <li><a href="/color/calm-willow" data-hex="#112233">Calm Willow</a></li>
      </ul>
      <div><a href="/color/x1">X1</a><span style="background:#999999"></span><a href="/color/x2">X2</a></div>`,
    );
    const r = parseIndexPage(html, LIST);
    const by = Object.fromEntries(r.entries.map((e) => [e.name, e]));
    expect(r.entries).toHaveLength(5);
    expect(by['Quiet Meadow']).toMatchObject({ url: 'https://example.test/color/quiet-meadow', hex: '#3a5f0b' });
    expect(by['Bold Ember']!.hex).toBeNull();
    expect(by['Calm Willow']!.hex).toBe('#112233');
    expect(by.X1!.hex).toBeNull(); // two anchors share the container: the swatch is ambiguous, so no hex is claimed
  });

  it('finds pagination and listing links, skips assets, mail links and other sites', () => {
    const html = page(
      '<link rel="next" href="/list/colors-by-name?page=3">',
      `<a href="/list/colors-by-name?page=2" rel="next">Next</a><a href="/list/colors-by-name?page=1">1</a><a href="/list/colors-by-colors/red">Red</a>
       <a href="/style.css">css</a><a href="mailto:a@b.c">mail</a><a href="https://other.test/list/x">other</a><a href="/about">About</a><a href="/color/a-b">A B</a>`,
    );
    const r = parseIndexPage(html, LIST);
    expect(r.listLinks).toEqual(['https://example.test/list/colors-by-colors/red', 'https://example.test/list/colors-by-name?page=1', 'https://example.test/list/colors-by-name?page=2', 'https://example.test/list/colors-by-name?page=3']);
    expect(r.nextLinks).toEqual(['https://example.test/list/colors-by-name?page=2', 'https://example.test/list/colors-by-name?page=3']);
  });

  it('assigns the family named by a family-listing URL to its entries', () => {
    const r = parseIndexPage(page('', '<a href="/color/a-b">A B</a>'), 'https://example.test/list/colors-by-colors/blue?page=2');
    expect(r.kind).toBe('family');
    expect(r.familyHint).toBe('blue');
    expect(r.entries[0]!.family).toBe('blue');
  });

  it('reads a JSON-LD ItemList', () => {
    const ld = JSON.stringify({ '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', position: 1, item: { name: 'Only One', url: '/color/only-one' } }] });
    const r = parseIndexPage(page(`<script type="application/ld+json">${ld}</script>`, ''), LIST);
    expect(r.entries).toEqual([{ url: 'https://example.test/color/only-one', name: 'Only One', hex: null, family: null, evidence: 'json-ld:ItemList' }]);
  });

  it('warns when nothing recognisable is on the page', () => {
    expect(parseIndexPage(page('', '<p>nothing</p>'), LIST).warnings.join(' ')).toMatch(/no color entries/);
  });

  it('classifies listing URLs and extracts the family from them', () => {
    expect(classifyListPage('https://e.test/list/colors-by-name?page=2')).toBe('alphabetical');
    expect(classifyListPage('https://e.test/list/colors-by-colors/red')).toBe('family');
    expect(classifyListPage('https://e.test/list/')).toBe('other');
    expect(familyFromListUrl('https://e.test/list/colors-by-colors/Dark%20Red')).toBe('Dark Red');
    expect(familyFromListUrl('https://e.test/list/colors-by-colors')).toBeNull();
    expect(familyFromListUrl('https://e.test/list/x?family=teal')).toBe('teal');
  });
});

describe('advertised counts (heuristic)', () => {
  it('finds "N registered colors", "1-25 of N" and "total: N", ignores "13 color families" and tiny numbers', () => {
    const c = findAdvertisedCounts('Browse 6,838 registered colors. Showing 1-25 of 6,838. Total: 6838. 13 color families. 5 colors.').map((x) => x.value);
    expect(c).toContain(6838);
    expect(c.filter((v) => v === 6838).length).toBeGreaterThanOrEqual(2);
    expect(c).not.toContain(13);
    expect(c).not.toContain(5);
  });
});

describe('sitemap and probe analysis', () => {
  it('splits a sitemap into URLs and child sitemaps', () => {
    const r = parseSitemap('<urlset><url><loc>https://e.test/color/a?x=1&amp;y=2</loc></url></urlset><sitemapindex><sitemap><loc>https://e.test/s2.xml</loc></sitemap></sitemapindex>');
    expect(r).toEqual({ urls: ['https://e.test/color/a?x=1&y=2'], sitemaps: ['https://e.test/s2.xml'] });
  });

  it('reports title, terms and API links, JSON-LD types, endpoints in scripts, pagination hints and counts', () => {
    const html = page(
      '<title>Home</title><meta name="description" content="All colors"><link rel="canonical" href="https://example.test/"><script type="application/ld+json">{"@type":"WebSite","name":"x"}</script>',
      `<p>6,838 registered colors</p><a href="/terms">Terms of use</a><a href="/license">License</a><a href="/developers/api">API</a><a href="/data/all.json">Download JSON</a><a href="/list/x?page=2">2</a>
       <script>fetch("/api/colors?limit=100")</script>`,
    );
    const a = analyzePage(html, 'https://example.test/');
    expect(a.title).toBe('Home');
    expect(a.metaDescription).toBe('All colors');
    expect(a.jsonLd).toEqual({ count: 1, types: ['WebSite'] });
    expect(a.interestingLinks.map((l) => l.category).sort()).toEqual(['api', 'export', 'license', 'terms']);
    expect(a.dataEndpoints).toEqual(expect.arrayContaining(['https://example.test/data/all.json', 'https://example.test/api/colors?limit=100']));
    expect(a.paginationHints.length).toBeGreaterThan(0);
    expect(a.advertisedCounts.map((c) => c.value)).toContain(6838);
  });
});
