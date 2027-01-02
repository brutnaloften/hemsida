import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { reachabilityTargets, renderReachability } from './reachability.ts';
import { isAllowed, NO_RULES, parseRobots } from './robots.ts';
import {
  defaultSourcesDir,
  loadSourceConfigs,
  placeKey,
  selectPlaces,
  sourceConfigSchema,
} from './source-config.ts';

const configs = loadSourceConfigs(defaultSourcesDir(resolve(import.meta.dirname, '../../..')));

describe('tools/local-sources', () => {
  it('has the 26 places of the goal', () => {
    expect(configs).toHaveLength(26);
    expect(configs.filter((c) => c.level === 'kommun')).toHaveLength(10);
  });

  it('lets a cron run take only the hand-checked places', () => {
    const { selected, skipped } = selectPlaces(configs, { mode: 'scheduled' });
    expect(selected.map(placeKey)).toEqual([
      'kommun/malmo',
      'kommun/orebro',
      'kommun/stockholm',
      'kommun/uppsala',
      'region/jonkopings-lan',
      'region/stockholm',
      'region/vastmanland',
    ]);
    expect(skipped).toHaveLength(19);
    expect(skipped).toContainEqual({ place: 'region/halland', reason: 'not hand-checked' });
  });

  it('lets a manual run name a place that is not hand-checked', () => {
    const names = ['region/halland'];
    expect(selectPlaces(configs, { mode: 'manual', names }).selected.map(placeKey)).toEqual(names);
  });

  it('lets a manual run take only the places it names', () => {
    const names = ['region/vasterbotten'];
    expect(selectPlaces(configs, { mode: 'manual', names }).selected.map(placeKey)).toEqual(names);
    expect(() => selectPlaces(configs, { mode: 'manual' })).toThrow(/name its places/);
    expect(() => selectPlaces(configs, { mode: 'scheduled', names: ['region/skane'] })).toThrow(
      /unknown place/,
    );
  });

  it('cannot list a never host as anything but never', () => {
    const base = configs[0]!;
    const host = { host: 'www.skane.se', schedule: 'allowed', reason: 'x', robotsRead: null };
    expect(sourceConfigSchema.safeParse({ ...base, hosts: [...base.hosts, host] }).success).toBe(
      false,
    );
  });
});

describe('parseRobots', () => {
  const allowed = (robots: string, path: string) =>
    isAllowed(parseRobots(robots, 'brutna-loften-tools'), new URL(path, 'https://a.example.se'));

  it('takes the longest match, Allow winning a tie', () => {
    const robots = 'User-agent: *\nDisallow: /api/\nAllow: /api/public/\n';
    expect(allowed(robots, '/api/x')).toBe(false);
    expect(allowed(robots, '/api/public/x')).toBe(true);
    expect(allowed('User-agent: *\nDisallow: /a\nAllow: /a', '/a')).toBe(true);
  });

  it('reads wildcards, anchors, queries, shared groups and lower case fields', () => {
    const robots = 'user-agent: x\nuser-agent: *\ndisallow: *.pdf?properties=\nDisallow: /a*/b$\n';
    expect(allowed(robots, '/f.pdf?properties=1')).toBe(false);
    expect(allowed(robots, '/f.pdf')).toBe(true);
    expect(allowed(robots, '/a1/b')).toBe(false);
    expect(allowed(robots, '/a1/b/c')).toBe(true);
    expect(allowed('User-agent: *\nDisallow: /möten', '/m%c3%b6ten/1')).toBe(false);
  });

  it('forbids nothing for an empty Disallow or a page that is not a robots file', () => {
    expect(allowed('User-agent: *\nDisallow:\n', '/x')).toBe(true);
    expect(parseRobots('<!doctype html><html></html>', 't')).toEqual(NO_RULES);
  });
});

describe('reachability', () => {
  it('asks each host once and renders a row per host', () => {
    const targets = reachabilityTargets(configs);
    const hosts = targets.map((t) => new URL(t.origin).host);
    expect(new Set(hosts).size).toBe(hosts.length);
    expect(hosts).toContain('meetingsplus.vll.se');
    const netpublicator = targets.find((t) => t.origin === 'https://docs.netpublicator.com')!;
    expect(netpublicator.places).toHaveLength(6);
    const table = renderReachability([
      {
        ...netpublicator,
        result: { url: '', outcome: 'stop', rules: NO_RULES, stop: 'robots-unavailable' },
      },
    ]);
    expect(table).toContain('| docs.netpublicator.com | no response | stop: robots-unavailable |');
  });
});
