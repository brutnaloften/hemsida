/**
 * robots.txt rules for this project's crawler (RFC 9309, plus Crawl-delay): the groups naming our
 * product token, else the `*` groups; the longest matching rule wins and Allow wins a tie.
 */

export interface RobotsRules {
  rules: { allow: boolean; pattern: string }[];
  /** Seconds between requests, when the file asks for it. */
  crawlDelay?: number;
}

export const NO_RULES: RobotsRules = { rules: [] };

const UNRESERVED = /^[A-Za-z0-9\-._~]$/;

/** One spelling for a path or pattern: non-ASCII escaped, unreserved escapes decoded. */
function normalise(path: string): string {
  return path
    .replace(/[^\x21-\x7e]+/g, (s) => encodeURIComponent(s))
    .replace(/%([0-9a-fA-F]{2})/g, (_, hex: string) => {
      const char = String.fromCharCode(Number.parseInt(hex, 16));
      return UNRESERVED.test(char) ? char : `%${hex.toUpperCase()}`;
    });
}

export function parseRobots(text: string, productToken: string): RobotsRules {
  interface Group extends RobotsRules {
    agents: string[];
  }
  const groups: Group[] = [];
  let current: Group | undefined;
  /** Consecutive user-agent lines share a group. */
  let readingAgents = false;
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === 'user-agent') {
      if (!readingAgents) {
        current = { agents: [], rules: [] };
        groups.push(current);
        readingAgents = true;
      }
      current!.agents.push(value.toLowerCase());
      continue;
    }
    if (field !== 'allow' && field !== 'disallow' && field !== 'crawl-delay') continue;
    readingAgents = false;
    if (!current) continue;
    if (field === 'crawl-delay') {
      const seconds = Number(value.replace(',', '.'));
      if (value !== '' && Number.isFinite(seconds) && seconds >= 0) current.crawlDelay = seconds;
    } else if (value !== '') {
      // An empty Disallow forbids nothing.
      current.rules.push({ allow: field === 'allow', pattern: normalise(value) });
    }
  }
  const token = productToken.toLowerCase();
  let matching = groups.filter((g) => g.agents.includes(token));
  if (matching.length === 0) matching = groups.filter((g) => g.agents.includes('*'));
  const delays = matching.flatMap((g) => (g.crawlDelay === undefined ? [] : [g.crawlDelay]));
  return {
    rules: matching.flatMap((g) => g.rules),
    ...(delays.length > 0 ? { crawlDelay: Math.max(...delays) } : {}),
  };
}

/** `*` matches anything and a final `$` anchors the end. No regex, so a hostile file cannot hang. */
function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split('*');
  const first = parts[0]!;
  if (!path.startsWith(first)) return false;
  let at = first.length;
  if (parts.length === 1) return !anchored || at === path.length;
  for (const part of parts.slice(1, -1)) {
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  const last = parts.at(-1)!;
  if (anchored) return path.length - last.length >= at && path.endsWith(last);
  return path.indexOf(last, at) >= 0;
}

/** Whether the rules allow the path of `url`, query string included. */
export function isAllowed(robots: RobotsRules, url: URL): boolean {
  const path = normalise(url.pathname + url.search);
  if (url.pathname === '/robots.txt') return true;
  let best: { allow: boolean; length: number } | undefined;
  for (const { allow, pattern } of robots.rules) {
    if (!matches(pattern, path)) continue;
    const length = pattern.length;
    if (!best || length > best.length || (length === best.length && allow)) {
      best = { allow, length };
    }
  }
  return best?.allow ?? true;
}
