import { describe, expect, it } from 'vitest';
import { loadData, cardMaterial, passages } from './material.ts';
import {
  checkRequest,
  deterministicFailures,
  parseCheck,
  sentences,
  writeRequest,
} from './prompt.ts';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../..');
const data = loadData(root);
const material = cardMaterial(data, 'val2026-l-tillat-fri-hyressattning-i-nyproduktion');
const docs = new Map(material.agreements.map((a) => [a, `Text ur ${a} om hyror.`]));
const draft = (text: string) => ({ conclusion: true, headline: 'L når en bit på vägen', text });

describe('card material', () => {
  it('holds the promise, the earlier ones, linked agreement points and every term between', () => {
    expect(material.record).toContain(
      '### Tillåt fri hyressättning i nyproduktion (term 2026-2030',
    );
    expect(material.record).toContain('### Fri hyressättning i nybyggda hus (term 2018-2022');
    expect(material.record).toContain('### Fri hyressättning vid nybyggnation (term 2018-2022');
    expect(material.record).toContain('### Term 2022-2026');
    expect(material.agreements).toEqual([
      'januariavtalet',
      'tidoavtalet',
      'samarbetsregeringen-2026',
    ]);
  });

  it('gives writer and checker the passages a search of the whole agreement finds', () => {
    expect(passages('Ett. Om hyror. Tre. Fyra. Fem.', ['hyror', 'skola'], 100)).toBe(
      'Hits in the whole document: hyror: 1, skola: 0\n[...] Ett. Om hyror. Tre.',
    );
    expect(passages('Om hyror. Ja.', ['hyror'], 5)).toContain('[more hits not shown]');
    const search = ['presumtionshyra'];
    const write = writeRequest(material, docs, search, 'm').prompt;
    const check = checkRequest(material, docs, search, draft('A.'), 'm').prompt;
    for (const prompt of [write, check]) expect(prompt).toContain('presumtionshyra: 0');
  });
});

describe('checks without a model', () => {
  const failures = (text: string) =>
    deterministicFailures(material, docs, draft(text)).map((f) => f.reason);

  it('wants quotes and figures from the material', () => {
    expect(failures('L lovar ”tillåta fri hyressättning i nyproduktion” inför 2026.')).toEqual([]);
    expect(failures('L lovar ”sänkta hyror för alla”.')).toEqual([
      'the quote is not in the material',
    ]);
    expect(failures('Hyrorna stiger med 47 procent.')).toEqual([
      'the figure 47 is not in the material',
    ]);
  });

  it('refuses a logbook', () => {
    expect(failures('L lovar det i juni.')).toHaveLength(1);
    expect(failures('L lovar det 2018, 2022 och 2026.')).toHaveLength(1);
  });

  it('refuses an em dash and a sentence that opens with a digit', () => {
    expect(failures('L vill det — igen.')).toEqual(['em dash']);
    expect(failures('2026 lovar L det igen.')).toEqual(['the sentence opens with a digit']);
  });

  it('numbers the headline and each sentence, and needs an answer for every one', () => {
    const d = draft('L lovar det. Lagen dröjer.');
    expect(sentences(d)).toEqual(['L når en bit på vägen', 'L lovar det.', 'Lagen dröjer.']);
    const ok = (n: number, value = true) => ({
      n,
      reason: 'r',
      ok: value,
      kind: value ? 'none' : 'style',
    });
    expect(parseCheck(d, { items: [ok(0), ok(1, false), ok(2)] })).toEqual([
      { sentence: 'L lovar det.', reason: 'r', style: true },
    ]);
    expect(() => parseCheck(d, { items: [ok(0), ok(1)] })).toThrow('no answer for item 2');
  });
});
