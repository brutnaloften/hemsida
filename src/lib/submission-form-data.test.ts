import { describe, expect, it } from 'vitest';
import {
  currentTermId as pipelineCurrentTerm,
  sourceTermId as pipelineSourceTerm,
} from '../../tools/lib/submission/sources.ts';
import { currentTermId, promiseFormData, sourceTermId } from './submission-form-data';

const terms: { id: string; roles: Record<string, string>; agreements: string[] }[] = [
  { id: '2018-2022', roles: { S: 'government', M: 'opposition' }, agreements: ['januariavtalet'] },
  {
    id: '2022-2026',
    roles: { M: 'government', SD: 'support', S: 'opposition' },
    agreements: ['tidoavtalet'],
  },
];

const sources = [
  {
    id: 'tidoavtalet',
    title: 'Tidöavtalet',
    kind: 'government_agreement',
    date: '2022-10-14',
    parties: ['M', 'SD'],
  },
  {
    id: 'januariavtalet',
    title: 'Januariavtalet',
    kind: 'government_agreement',
    date: '2019-01-11',
    parties: ['S'],
  },
  {
    id: 'valmanifest-2022-s',
    title: 'S valmanifest 2022',
    kind: 'manifesto',
    date: '2022-08-20',
    parties: ['S'],
  },
  {
    id: 'valmanifest-2022-m',
    title: 'M valmanifest 2022',
    kind: 'manifesto',
    date: '2022-08-01',
    parties: ['M'],
  },
  {
    id: 'valmanifest-2018-m',
    title: 'M valmanifest 2018',
    kind: 'manifesto',
    date: '2018-08-01',
    parties: ['M'],
  },
];

describe('current term and source term', () => {
  it('agrees with the pipeline', () => {
    const ids = terms.map((t) => t.id);
    for (const date of [
      '2017-01-01',
      '2018-09-01',
      '2022-08-31',
      '2022-09-01',
      '2026-12-25',
      '2030-01-01',
    ]) {
      expect(currentTermId(ids, new Date(date)), date).toBe(
        pipelineCurrentTerm(ids, new Date(date)),
      );
    }
    for (const s of sources) {
      expect(sourceTermId(s, terms), s.id).toBe(
        pipelineSourceTerm(s as Parameters<typeof pipelineSourceTerm>[0], terms),
      );
    }
  });
});

describe('promiseFormData', () => {
  it('offers the parties and sources of the current term, agreements first', () => {
    const data = promiseFormData(terms, sources, new Date('2024-05-01'))!;
    expect(data.term).toBe('2022-2026');
    expect(data.parties.map((p) => p.value)).toEqual(['M', 'S', 'SD']);
    expect(data.sources.map((s) => s.value)).toEqual([
      'tidoavtalet',
      'valmanifest-2022-m',
      'valmanifest-2022-s',
    ]);
    expect(data.sources[0]).toEqual({
      value: 'tidoavtalet',
      label: 'Tidöavtalet',
      parties: ['M', 'SD'],
    });
  });

  it('returns undefined without terms', () => {
    expect(promiseFormData([], sources, new Date())).toBeUndefined();
  });
});
