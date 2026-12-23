import { describe, expect, it } from 'vitest';
import { crawlDelayMs, groupFor, isAllowed, parseRobots, productToken } from './robots';

const UA = 'DoIKnowHueBot/0.1 (+me@example.org)';

describe('robots.txt', () => {
  it('derives the product token from the User-Agent', () => {
    expect(productToken(UA)).toBe('doiknowhuebot');
  });

  it('allows everything when there is no matching group or no file', () => {
    expect(isAllowed(parseRobots(''), UA, '/anything').allowed).toBe(true);
    expect(isAllowed(parseRobots('User-agent: othercrawler\nDisallow: /'), UA, '/x').allowed).toBe(true);
  });

  it('applies the * group, and a specific group for us overrides it completely', () => {
    const txt = 'User-agent: *\nDisallow: /\n\nUser-agent: DoIKnowHueBot\nDisallow: /private/\n';
    expect(isAllowed(parseRobots(txt), UA, '/color/red').allowed).toBe(true);
    expect(isAllowed(parseRobots(txt), UA, '/private/x').allowed).toBe(false);
    expect(isAllowed(parseRobots('User-agent: *\nDisallow: /\n'), UA, '/color/red').allowed).toBe(false);
  });

  it('uses the longest matching pattern, and Allow wins a tie', () => {
    const r = parseRobots('User-agent: *\nDisallow: /color/\nAllow: /color/public\nDisallow: /tie\nAllow: /tie\n');
    expect(isAllowed(r, UA, '/color/secret').allowed).toBe(false);
    expect(isAllowed(r, UA, '/color/public-1').allowed).toBe(true);
    expect(isAllowed(r, UA, '/tie').allowed).toBe(true);
  });

  it('supports * wildcards and the $ end anchor, and includes the query string', () => {
    const r = parseRobots('User-agent: *\nDisallow: /*.json$\nDisallow: /search?*q=\n');
    expect(isAllowed(r, UA, '/data/all.json').allowed).toBe(false);
    expect(isAllowed(r, UA, '/data/all.json5').allowed).toBe(true);
    expect(isAllowed(r, UA, '/search?page=2&q=red').allowed).toBe(false);
    expect(isAllowed(r, UA, '/search?page=2').allowed).toBe(true);
  });

  it('treats an empty Disallow as "allow everything" and never blocks /robots.txt itself', () => {
    expect(isAllowed(parseRobots('User-agent: *\nDisallow:\n'), UA, '/x').allowed).toBe(true);
    expect(isAllowed(parseRobots('User-agent: *\nDisallow: /\n'), UA, '/robots.txt').allowed).toBe(true);
  });

  it('reads Crawl-delay for our group, Sitemap lines, comments, CRLF and several agents per group', () => {
    const r = parseRobots('# hi\r\nUser-agent: a\r\nUser-agent: *\r\nCrawl-delay: 5 # seconds\r\nDisallow: /x\r\nSitemap: https://e.test/s.xml\r\n');
    expect(crawlDelayMs(r, UA)).toBe(5000);
    expect(r.sitemaps).toEqual(['https://e.test/s.xml']);
    expect(groupFor(r, 'doiknowhuebot')?.rules).toHaveLength(1);
    expect(crawlDelayMs(parseRobots('User-agent: *\nDisallow: /x'), UA)).toBeNull();
  });
});
