import { isAllowed } from './robots.ts';
import type { RobotsResult } from './fetch.ts';
import { placeKey, type SourceConfig } from './source-config.ts';

export interface ReachabilityTarget {
  origin: string;
  places: string[];
  /** The configured start URLs on this origin. */
  starts: string[];
}

/** One target per host that may be requested, in the order the configs name them. */
export function reachabilityTargets(configs: readonly SourceConfig[]): ReachabilityTarget[] {
  const targets = new Map<string, ReachabilityTarget>();
  for (const config of configs) {
    for (const host of config.hosts) {
      if (host.schedule === 'never') continue;
      const starts = config.start.filter((s) => new URL(s).host === host.host);
      const origin = starts[0] ? new URL(starts[0]).origin : `https://${host.host}`;
      let target = targets.get(origin);
      if (!target) {
        target = { origin, places: [], starts: [] };
        targets.set(origin, target);
      }
      target.places.push(placeKey(config));
      target.starts.push(...starts);
    }
  }
  return [...targets.values()];
}

/** A markdown table: host, status, what the file means for us. */
export function renderReachability(
  rows: readonly (ReachabilityTarget & { result: RobotsResult })[],
): string {
  const lines = ['| Host | Status | Result | Places |', '| --- | --- | --- | --- |'];
  for (const { origin, places, starts, result } of rows) {
    const notes: string[] = [];
    if (result.outcome === 'stop') notes.push(`stop: ${result.stop}`);
    else notes.push(result.outcome === 'rules' ? 'rules' : 'no rules');
    const delay = result.rules.crawlDelay;
    if (delay) notes.push(`Crawl-delay ${delay}`);
    if (starts.some((s) => !isAllowed(result.rules, new URL(s))))
      notes.push('start URL disallowed');
    if (result.error) notes.push(result.error.replace(/\|/g, '/').replace(/\s+/g, ' '));
    lines.push(
      `| ${new URL(origin).host} | ${result.status ?? 'no response'} | ${notes.join(', ')} | ${places.join(', ')} |`,
    );
  }
  return `${lines.join('\n')}\n`;
}
