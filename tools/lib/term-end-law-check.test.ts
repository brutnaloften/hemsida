import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { promiseSchema } from './schema.ts';
import type { PromiseRecord } from './schema.ts';
import { deliveringPairs, judgedPairLabels, lawCheckBlocks } from './term-end-law-check.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function outDirWithRuns(
  runs: Record<
    string,
    { model?: string; template_version?: string; judge_kind?: string; results: object[] }
  >,
): string {
  const out = mkdtempSync(join(tmpdir(), 'law-check-'));
  dirs.push(out);
  for (const [name, run] of Object.entries(runs)) {
    const dir = join(out, 'sfs-judge-runs', name);
    mkdirSync(dir, { recursive: true });
    const { judge_kind, ...results } = run;
    writeFileSync(join(dir, 'results.json'), JSON.stringify(results));
    if (judge_kind) writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ judge_kind }));
  }
  return out;
}

function promise(id: string, evidence: unknown[] = []): PromiseRecord {
  return promiseSchema.parse({
    id,
    term: '2022-2026',
    title: 't',
    description: 'd',
    source: { id: 'tidoavtalet' },
    parties: ['M'],
    roles: { M: 'government' },
    type: 'legislative',
    area: 'Ekonomi och skatter',
    keywords: [],
    verdict: {
      value: 'in_progress',
      assessedBy: 'ai',
      reasoning: 'r',
      date: '2026-01-01',
      history: [],
    },
    evidence: [
      {
        kind: 'prop',
        dok_id: 'P1',
        designation: 'Prop. 2023/24:1x',
        date: '2024-01-01',
        title: 'T',
        url: 'https://data.riksdagen.se/x',
        relevance: 'partial',
        note: 'n',
      },
      ...evidence,
    ],
  });
}

describe('judgedPairLabels', () => {
  it('lets a full-model run beat a Haiku screen and a newer template beat an older one', () => {
    const out = outDirWithRuns({
      screen: {
        model: 'claude-haiku-5-5',
        template_version: 'v4',
        results: [{ id: 'a::sfs-2025-1', label: 'partial' }],
      },
      sonnet: {
        model: 'claude-sonnet-5-5',
        template_version: 'v4',
        results: [
          { id: 'a::sfs-2025-1', label: 'none' },
          { id: 'b::sfs-2025-2', label: 'full' },
        ],
      },
      recheck: {
        model: 'claude-sonnet-5-5',
        template_version: 'mixed',
        results: [{ id: 'b::sfs-2025-2', label: 'none', template_version: 'v5' }],
      },
      onlyScreen: {
        model: 'claude-haiku-5-5',
        template_version: 'v4',
        results: [{ id: 'c::sfs-2025-3', label: 'weaker' }],
      },
      fake: {
        judge_kind: 'fake',
        model: 'fake',
        results: [{ id: 'd::sfs-2025-4', label: 'full' }],
      },
    });
    const labels = judgedPairLabels(out);
    expect(labels.get('a::sfs-2025-1')).toEqual(['none']);
    expect(labels.get('b::sfs-2025-2')).toEqual(['none']);
    expect(labels.get('c::sfs-2025-3')).toEqual(['weaker']);
    expect(labels.has('d::sfs-2025-4')).toBe(false);
  });
});

describe('deliveringPairs', () => {
  const laws = {
    'sfs-2025-225': { sfs: '2025:225', title: 'Lag om spårbyte' },
    'sfs-2021-9': { sfs: '2021:9', title: 'Äldre lag' },
  };
  const sfsEntry = {
    kind: 'sfs',
    dok_id: 'sfs-2025-225',
    designation: 'SFS 2025:225',
    date: '2025-04-01',
    title: 'T',
    url: 'https://svenskforfattningssamling.se/doc/2025225.html',
    relevance: 'partial',
    note: 'n',
  };

  it('lists a non-none judgement of a promise to be expired that is not sfs evidence yet', () => {
    const promises = [promise('a'), promise('b', [sfsEntry]), promise('c')];
    const labels = new Map([
      ['a::sfs-2025-225', ['partial']],
      ['b::sfs-2025-225', ['weaker']],
      ['c::sfs-2025-225', ['none']],
      ['a::sfs-2021-9', ['full']],
    ]);
    const got = deliveringPairs({
      promises,
      expiring: new Set(['a', 'b', 'c']),
      labels,
      laws,
      startYear: 2022,
    });
    // b already carries the law (applied); c is none; the 2021 law predates the term.
    expect(got).toEqual([
      { promise_id: 'a', sfs_key: 'sfs-2025-225', title: 'Lag om spårbyte', label: 'partial' },
    ]);
    expect(lawCheckBlocks({ lawsWithoutText: [], unjudged: [], delivering: got })).toBe(true);
  });

  it('lets an override win both ways and skips promises that are not expiring', () => {
    const promises = [promise('a'), promise('c'), promise('x')];
    const labels = new Map([
      ['a::sfs-2025-225', ['full']],
      ['x::sfs-2025-225', ['full']],
    ]);
    const got = deliveringPairs({
      promises,
      expiring: new Set(['a', 'c']),
      labels,
      overrides: { 'a::sfs-2025-225': { label: 'none' }, 'c::sfs-2025-225': { label: 'partial' } },
      laws,
      startYear: 2022,
    });
    expect(got.map((d) => `${d.promise_id}:${d.label}`)).toEqual(['c:partial']);
  });
});
