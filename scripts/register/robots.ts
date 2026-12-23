/**
 * robots.txt parsing and matching (RFC 9309 semantics, no dependency).
 *
 *  - Groups start with one or more `User-agent` lines. Our crawler is matched by its product token ("DoIKnowHueBot");
 *    the group with the longest matching agent wins, else the `*` group, else everything is allowed.
 *  - For a path, every Allow/Disallow pattern of the group that matches is considered; the LONGEST pattern wins, and
 *    Allow wins a tie. `*` matches any characters and a trailing `$` anchors the end. An empty Disallow allows everything.
 *  - `Crawl-delay` (seconds) is honoured by the fetcher (never below its own 1,000 ms minimum).
 *  - `Sitemap` lines are collected globally.
 */

export interface RobotsRule {
  type: 'allow' | 'disallow';
  pattern: string;
}
export interface RobotsGroup {
  agents: string[];
  rules: RobotsRule[];
  crawlDelaySeconds: number | null;
}
export interface Robots {
  groups: RobotsGroup[];
  sitemaps: string[];
}
export interface RobotsDecision {
  allowed: boolean;
  /** The rule that decided it (absent when nothing matched and the default "allowed" applied). */
  rule?: RobotsRule;
}

export function parseRobots(text: string): Robots {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;
  for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (line === '') continue;
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [], crawlDelaySeconds: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (field === 'sitemap') {
      if (value !== '') sitemaps.push(value);
    } else if (current && (field === 'allow' || field === 'disallow')) {
      current.rules.push({ type: field, pattern: value });
    } else if (current && field === 'crawl-delay') {
      const secs = Number(value);
      if (Number.isFinite(secs) && secs >= 0) current.crawlDelaySeconds = secs;
    }
  }
  return { groups, sitemaps };
}

/** The product token of a User-Agent string: "DoIKnowHueBot/0.1 (contact)" gives "doiknowhuebot". */
export function productToken(userAgent: string): string {
  return userAgent.split(/[\s/]/)[0]!.toLowerCase();
}

/** Merge the groups that apply to `token`: the longest matching agent, else '*'. Returns undefined when no group applies. */
export function groupFor(robots: Robots, token: string): RobotsGroup | undefined {
  let bestAgent = '';
  for (const g of robots.groups) {
    for (const a of g.agents) if (a !== '*' && a !== '' && token.includes(a) && a.length > bestAgent.length) bestAgent = a;
  }
  const wanted = bestAgent !== '' ? bestAgent : '*';
  const matching = robots.groups.filter((g) => g.agents.includes(wanted));
  if (matching.length === 0) return undefined;
  const delays = matching.map((g) => g.crawlDelaySeconds).filter((d): d is number => d !== null);
  return { agents: [wanted], rules: matching.flatMap((g) => g.rules), crawlDelaySeconds: delays.length ? Math.max(...delays) : null };
}

function patternToRegExp(pattern: string): RegExp {
  const anchored = pattern.endsWith('$');
  const body = (anchored ? pattern.slice(0, -1) : pattern).split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

/** Decide whether `pathAndQuery` (for example "/list/colors-by-name?page=2") may be fetched. */
export function isAllowed(robots: Robots, userAgent: string, pathAndQuery: string): RobotsDecision {
  if (pathAndQuery === '/robots.txt') return { allowed: true };
  const group = groupFor(robots, productToken(userAgent));
  if (!group) return { allowed: true };
  let best: RobotsRule | undefined;
  for (const rule of group.rules) {
    if (rule.pattern === '') continue; // "Disallow:" with no value allows everything; an empty Allow changes nothing
    if (!patternToRegExp(rule.pattern).test(pathAndQuery)) continue;
    if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.type === 'allow' && best.type === 'disallow')) best = rule;
  }
  return best ? { allowed: best.type === 'allow', rule: best } : { allowed: true };
}

/** Crawl-delay in milliseconds for our agent, or null when robots.txt sets none. */
export function crawlDelayMs(robots: Robots, userAgent: string): number | null {
  const g = groupFor(robots, productToken(userAgent));
  return g && g.crawlDelaySeconds !== null ? g.crawlDelaySeconds * 1000 : null;
}

/** The lines of the group that applies to us, for the probe report. */
export function describeGroup(robots: Robots, userAgent: string): string[] {
  const g = groupFor(robots, productToken(userAgent));
  if (!g) return [];
  return [`User-agent: ${g.agents[0]}`, ...g.rules.map((r) => `${r.type === 'allow' ? 'Allow' : 'Disallow'}: ${r.pattern}`), ...(g.crawlDelaySeconds !== null ? [`Crawl-delay: ${g.crawlDelaySeconds}`] : [])];
}
