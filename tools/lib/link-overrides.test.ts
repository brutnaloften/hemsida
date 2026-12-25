import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { JudgedPair } from './apply-links.ts';
import {
  documentDateOverridesSchema,
  linkLabelOverridesSchema,
  relevanceOverridesSchema,
  withDocumentDates,
  withEvidenceDates,
  withLabelOverrides,
} from './link-overrides.ts';

const root = resolve(import.meta.dirname, '../..');

describe('withDocumentDates', () => {
  it('replaces the date of an overridden document only', () => {
    const docs = new Map([
      ['S1', { dok_id: 'S1', datum: '2022-01-01' }],
      ['S2', { dok_id: 'S2', datum: '2021-05-04' }],
    ]);
    const out = withDocumentDates(docs, [{ dok_id: 'S1', date: '2021-06-14', source: 'x' }]);
    expect(out.get('S1')?.datum).toBe('2021-06-14');
    expect(out.get('S2')?.datum).toBe('2021-05-04');
    expect(docs.get('S1')?.datum).toBe('2022-01-01');
  });

  it('rejects a duplicate dok_id', () => {
    const row = { dok_id: 'S1', date: '2021-06-14', source: 'x' };
    expect(() => documentDateOverridesSchema.parse([row, row])).toThrow();
  });
});

describe('withEvidenceDates', () => {
  const ev = (dok_id: string, date: string) => ({
    kind: 'sou' as const,
    dok_id,
    designation: dok_id,
    title: 't',
    date,
    url: 'https://data.riksdagen.se/dokument/x.html',
    relevance: 'partial' as const,
    note: null,
  });
  it('corrects and re-sorts the dates, or returns the same array when nothing changes', () => {
    const evidence = [ev('A', '2021-09-01'), ev('S', '2022-01-01')];
    const out = withEvidenceDates(evidence, [{ dok_id: 'S', date: '2021-06-14', source: 'x' }]);
    expect(
      out.map((e) => `${(e as { dok_id: string }).dok_id}:${(e as { date: string }).date}`),
    ).toEqual(['S:2021-06-14', 'A:2021-09-01']);
    expect(withEvidenceDates(out, [{ dok_id: 'S', date: '2021-06-14', source: 'x' }])).toBe(out);
  });
});

describe('withLabelOverrides', () => {
  const p = (document_id: string, label: JudgedPair['label']): JudgedPair => ({
    promise_id: 'a',
    document_id,
    label,
    stage: 'definitive',
    confidence: 'medium',
    proposed: true,
  });
  const o = { promise_id: 'a', stage: 'definitive' as const, reason: 'r', date: '2026-12-23' };

  it('replaces the judged pair for the document and keeps the others', () => {
    const out = withLabelOverrides(new Map([['a', [p('D1', 'match'), p('D2', 'partial')]]]), [
      { ...o, dok_id: 'D1', label: 'contradicts' },
    ]);
    expect(out.get('a')?.map((x) => `${x.document_id}:${x.label}:${x.confidence}`)).toEqual([
      'D2:partial:medium',
      'D1:contradicts:high',
    ]);
  });

  it('adds a pair the judge never saw', () => {
    const out = withLabelOverrides(new Map(), [{ ...o, dok_id: 'D9', label: 'contradicts' }]);
    expect(out.get('a')?.[0]).toMatchObject({ document_id: 'D9', proposed: true });
  });
});

describe('committed override files', () => {
  it('parse', () => {
    documentDateOverridesSchema.parse(
      JSON.parse(readFileSync(resolve(root, 'tools/document-date-overrides.json'), 'utf8')),
    );
    linkLabelOverridesSchema.parse(
      JSON.parse(readFileSync(resolve(root, 'tools/link-label-overrides.json'), 'utf8')),
    );
  });
});

describe('committed evidence dates', () => {
  // An added or changed override must be reapplied to the data in the same PR; `apply-links`
  // applies overrides to what it writes, so tool output passes (hemsida-v7er).
  it('match tools/document-date-overrides.json', () => {
    const overrides = documentDateOverridesSchema.parse(
      JSON.parse(readFileSync(resolve(root, 'tools/document-date-overrides.json'), 'utf8')),
    );
    const data = resolve(root, 'src/data');
    const stale = readdirSync(data).flatMap((term) => {
      const dir = resolve(data, term, 'promises');
      if (!existsSync(dir)) return [];
      return readdirSync(dir)
        .filter((file) => file.endsWith('.json'))
        .filter((file) => {
          const { evidence } = JSON.parse(readFileSync(resolve(dir, file), 'utf8'));
          return withEvidenceDates(evidence, overrides) !== evidence;
        })
        .map((file) => `${term}/${file}`);
    });
    expect(stale).toEqual([]);
  });
});

describe('tools/relevance-overrides.json', () => {
  it('parses and names existing promises', () => {
    const overrides = relevanceOverridesSchema.parse(
      JSON.parse(readFileSync(resolve(root, 'tools/relevance-overrides.json'), 'utf-8')),
    );
    for (const key of Object.keys(overrides)) {
      const id = key.split('::')[0];
      expect(
        readdirSync(resolve(root, 'src/data')).some((term) =>
          existsSync(resolve(root, 'src/data', term, 'promises', `${id}.json`)),
        ),
        key,
      ).toBe(true);
    }
  });

  // A hand edit of a committed entry that leaves its override behind would be undone by the next rerun.
  it('agrees with every committed evidence entry it names', () => {
    const overrides = relevanceOverridesSchema.parse(
      JSON.parse(readFileSync(resolve(root, 'tools/relevance-overrides.json'), 'utf-8')),
    );
    const promises = new Map<string, { dok_id?: string; relevance?: string; note?: string }[]>();
    for (const term of readdirSync(resolve(root, 'src/data'))) {
      const dir = resolve(root, 'src/data', term, 'promises');
      if (!existsSync(dir)) continue;
      for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
        const { id, evidence } = JSON.parse(readFileSync(resolve(dir, file), 'utf-8'));
        promises.set(id, evidence ?? []);
      }
    }
    const differing = Object.entries(overrides).filter(([key, o]) => {
      const [id, dokId] = key.split('::') as [string, string];
      const entry = promises.get(id)?.find((e) => e.dok_id === dokId);
      return entry && (entry.relevance !== o.relevance || (entry.note ?? null) !== o.note);
    });
    expect(differing.map(([key]) => key)).toEqual([]);
  });
});
