import { describe, expect, it } from 'vitest';
import { annotations, renderSummary, type RunReport } from './run-summary.ts';

const place = (name: string, over: Partial<RunReport['places'][number]> = {}) => ({
  place: name,
  requests: 5,
  seconds: 12,
  downloadedBytes: 0,
  written: [],
  bytesWritten: 0,
  unchanged: 0,
  notRechecked: 0,
  noMinutes: [],
  failures: [],
  warnings: [],
  counts: { meetings: 0, items: 0, decisionsNotRead: 0, votes: 0 },
  ...over,
});

const report: RunReport = {
  term: '2026-2030',
  mode: 'scheduled',
  places: [
    place('kommun/malmo', { written: ['new.json', 'old.json'] }),
    place('kommun/stockholm'),
    place('region/gotland', { leftOut: 'unknown party' }),
    place('region/vastmanland', {
      stopped: { reason: 'status', status: 403, url: 'https://example.se/list' },
    }),
  ],
  skipped: [{ place: 'region/vasterbotten', reason: 'ask-first: example.se' }],
  errors: [{ place: 'region/halland', error: 'a | b\nc' }],
};

describe('renderSummary', () => {
  const summary = renderSummary(report, new Set(['new.json']));

  it('has one line per place with its result, requests and time', () => {
    expect(summary).toContain('| kommun/malmo | 1 new meeting, 1 updated meeting | 5 | 12 s |');
    expect(summary).toContain('| kommun/stockholm | nothing new | 5 | 12 s |');
    expect(summary).toContain('| region/gotland | **left out**: unknown party | 5 | 12 s |');
    expect(summary).toContain('| region/vastmanland | **stopped** (status 403) | 5 | 12 s |');
    expect(summary).toContain(
      '| region/vasterbotten | skipped (policy): ask-first: example.se | 0 | - |',
    );
    expect(summary).toContain('| region/halland | **failed**: a \\| b c | - | - |');
    expect(summary).toContain('- region/vastmanland: stopped at https://example.se/list');
  });
});

describe('annotations', () => {
  it('warns about a stopped, a left out and a failed place, and no other', () => {
    const lines = annotations(report);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^::warning title=Left out%3A region\/gotland::unknown party; /);
    expect(lines[1]).toMatch(/^::warning title=Stopped%3A region\/vastmanland::status 403 at /);
    expect(lines[2]).toBe('::warning title=Failed%3A region/halland::a | b%0Ac');
  });
});
