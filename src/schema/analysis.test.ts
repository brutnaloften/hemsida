import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { evidenceSchema, promiseSchema } from '@/schema/promise';
import { evidenceBasis, isCurrent } from '@/schema/basis';
import { perspectivePairSchema } from '@/schema/perspectives';

const TEXT =
  'Regeringen skriver i propositionen att förslaget behövs, och partiet skriver samma sak i sitt valmanifest.';
const QUOTE = {
  text: 'Regeringen föreslår att skatten sänks från och med den 1 februari 2027.',
  source: 'HE0334',
  by: 'Regeringen i propositionen',
};
const IDEOLOGY_TEXT =
  'En läsning i den här traditionen lägger vikt vid hur förslaget påverkar hushållen, men ser också en spänning i hur kostnaden fördelas.';

const prop = {
  kind: 'prop',
  dok_id: 'HE0334',
  designation: 'Prop. 2026/27:34',
  title: 'Återställd energiskatt',
  date: '2026-12-21',
  url: 'https://data.riksdagen.se/dokument/HE0334.html',
  relevance: 'partial',
  note: 'Sänker skatten.',
};
const bet = {
  ...prop,
  kind: 'bet',
  dok_id: 'HE01SkU5',
  designation: 'Bet. 2026/27:SkU5',
  relevance: 'contradicts',
};

const base = {
  id: 'val2026-c-sank-elskatten',
  term: '2026-2030',
  title: 'Sänk elskatten',
  description: 'Elskatten ska sänkas.',
  source: { id: 'valmanifest-2026-c', page: 17, quote: 'sänk elskatten' },
  parties: ['C'],
  roles: { C: 'government' },
  type: 'legislative',
  area: 'Ekonomi och skatter',
  verdict: {
    value: 'in_progress',
    assessedBy: 'ai',
    reasoning: 'Regeringen föreslog.',
    date: '2026-12-21',
  },
  evidence: [prop, bet],
};

function analysis(extra: Record<string, unknown> = {}) {
  return {
    basis: evidenceBasis(promiseSchema.parse(base)),
    date: '2026-12-26',
    model: 'claude-sonnet-5-5',
    meaning: {
      by: 'ai',
      text: 'Förslaget gör att elskatten blir lika hög som när löftet gavs, i stället för att höjas med konsumentprisindex.',
      cites: ['HE0334'],
    },
    perspectives: {
      by: 'ai',
      promise: { positive: { text: TEXT, quote: QUOTE }, negative: { text: TEXT, quote: QUOTE } },
      execution: { positive: { text: TEXT } },
    },
    effects: {
      by: 'ai',
      doc: 'HE0334',
      figures: [
        {
          value: '0,15',
          unit: 'mdkr',
          text: 'Minskade skatteintäkter 2027.',
          quote: 'Förslaget minskar skatteintäkterna med 0,15 miljarder kronor 2027.',
        },
      ],
      notes: [],
    },
    ideology: {
      by: 'ai',
      liberalism: IDEOLOGY_TEXT,
      conservatism: IDEOLOGY_TEXT,
      socialism: IDEOLOGY_TEXT,
      ecologism: IDEOLOGY_TEXT,
    },
    ...extra,
  };
}

/** The basis a field written from `raw` (a promise without the field) carries. */
const currentBasis = (raw: Record<string, unknown>) =>
  evidenceBasis({
    ...(raw as never as Parameters<typeof evidenceBasis>[0]),
    evidence: ((raw.evidence as unknown[]) ?? []).map((e) => evidenceSchema.parse(e)),
  });

/** Parses with `a` stamped as current, so the evidence-dependent rules apply. */
const parse = (a: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  promiseSchema.safeParse({
    ...base,
    ...over,
    analysis: { ...a, basis: currentBasis({ ...base, ...over }) },
  });
const messages = (r: ReturnType<typeof parse>) =>
  r.success ? [] : r.error.issues.map((i) => i.message).join(' | ');

describe('analysis field', () => {
  it('accepts a full analysis', () => {
    const r = parse(analysis());
    expect(messages(r)).toEqual([]);
  });

  it('needs meaning or perspectives', () => {
    expect(messages(parse(analysis({ meaning: undefined, perspectives: undefined })))).toMatch(
      /needs "meaning" or "perspectives"/,
    );
    expect(parse(analysis({ perspectives: undefined })).success).toBe(true);
    expect(parse(analysis({ meaning: undefined })).success).toBe(true);
  });

  it('needs a Riksdag evidence document', () => {
    const r = parse(analysis(), {
      evidence: [
        {
          kind: 'agreement',
          source: 'samarbetsregeringen-2026',
          date: '2026-11-27',
          promises: [],
          outcome: 'not_addressed',
        },
      ],
      verdict: { value: 'unassessed', reasoning: '', date: '2026-12-21' },
    });
    expect(messages(r)).toMatch(/at least one Riksdag evidence document/);
  });

  it('requires model when a section is by ai, not when all are human', () => {
    expect(messages(parse(analysis({ model: undefined })))).toMatch(/model is required/);
    const human = analysis({ model: undefined });
    for (const k of ['meaning', 'perspectives', 'effects', 'ideology'] as const) {
      (human[k] as { by: string }).by = 'human';
    }
    expect(parse(human).success).toBe(true);
    expect(parse(analysis({ meaning: { ...analysis().meaning, by: 'robot' } })).success).toBe(
      false,
    );
  });

  it('checks cite and quote targets against the promise', () => {
    expect(messages(parse(analysis({ meaning: { ...analysis().meaning, cites: ['X'] } })))).toMatch(
      /X is neither/,
    );
    expect(
      parse(analysis({ meaning: { ...analysis().meaning, cites: ['valmanifest-2026-c'] } }))
        .success,
    ).toBe(true);
    const badQuote = analysis();
    badQuote.perspectives.promise.positive.quote = { ...QUOTE, source: 'NOPE' };
    expect(messages(parse(badQuote))).toMatch(/quote source NOPE/);
  });

  it('takes effects only from an attached prop, sou or ds that is not contradicting', () => {
    expect(
      messages(parse(analysis({ effects: { ...analysis().effects, doc: 'HE01SkU5' } }))),
    ).toMatch(/impact assessment/);
    expect(messages(parse(analysis({ effects: { ...analysis().effects, doc: 'X' } })))).toMatch(
      /impact assessment/,
    );
  });

  it('requires a figure quote to contain the figure, and effects to say something', () => {
    const e = analysis().effects;
    expect(
      parse(analysis({ effects: { ...e, figures: [{ ...e.figures[0]!, value: '0,99' }] } }))
        .success,
    ).toBe(false);
    expect(messages(parse(analysis({ effects: { ...e, figures: [], notes: [] } })))).toMatch(
      /figure or a note/,
    );
    expect(
      parse(
        analysis({
          effects: { ...e, figures: [e.figures[0]!, e.figures[0]!, e.figures[0]!, e.figures[0]!] },
        }),
      ).success,
    ).toBe(false);
  });

  it('takes a note on a tradition without a reading, not on one with', () => {
    const note = {
      why: 'outside',
      text: 'Löftet rör inte natur eller klimat, som ekologismen utgår från.',
    };
    const { ecologism: _drop, ...three } = analysis().ideology;
    const noted = { ...three, silent: { ecologism: note } };
    expect(parse(analysis({ ideology: noted })).success).toBe(true);
    expect(parse(analysis({ ideology: { by: 'ai', silent: { ecologism: note } } })).success).toBe(
      true,
    );
    expect(messages(parse(analysis({ ideology: { by: 'ai', silent: {} } })))).toMatch(
      /at least one reading or note/,
    );
    const both = { ...analysis().ideology, silent: { ecologism: note } };
    expect(messages(parse(analysis({ ideology: both })))).toMatch(/not both/);
  });

  it('takes each ideology reading on its own, but not an empty section', () => {
    const { ecologism: _drop, ...three } = analysis().ideology;
    expect(parse(analysis({ ideology: three })).success).toBe(true);
    expect(parse(analysis({ ideology: { by: 'ai', socialism: IDEOLOGY_TEXT } })).success).toBe(
      true,
    );
    expect(messages(parse(analysis({ ideology: { by: 'ai' } })))).toMatch(/at least one reading/);
    expect(parse(analysis({ ideology: undefined })).success).toBe(true);
    expect(
      parse(analysis({ ideology: { ...analysis().ideology, feminism: IDEOLOGY_TEXT } })).success,
    ).toBe(false);
  });

  it('keeps the perspective pair rules', () => {
    const lone = analysis();
    lone.perspectives.promise = { positive: { text: TEXT }, negative: undefined } as never;
    expect(messages(parse(lone))).toMatch(/promise pair needs both sides/);
    expect(
      perspectivePairSchema.safeParse({
        positive: { text: TEXT, quote: QUOTE },
        negative: { text: TEXT },
      }).success,
    ).toBe(false);
    expect(
      perspectivePairSchema.safeParse({ positive: { text: TEXT, quote: QUOTE } }).success,
    ).toBe(false);
    expect(perspectivePairSchema.safeParse({}).success).toBe(false);
  });
});

describe('evidenceBasis', () => {
  const p = promiseSchema.parse(base);

  it('is stable and current for an unchanged promise', () => {
    expect(evidenceBasis(p)).toMatch(/^[0-9a-f]{16}$/);
    expect(isCurrent(p, { basis: evidenceBasis(p) })).toBe(true);
    expect(isCurrent(p, undefined)).toBe(false);
  });

  it('changes with the verdict, reasoning, source or an evidence note, not with votes', () => {
    const b = evidenceBasis(p);
    expect(evidenceBasis({ ...p, verdict: { ...p.verdict, value: 'fulfilled' } })).not.toBe(b);
    expect(evidenceBasis({ ...p, verdict: { ...p.verdict, reasoning: 'Annat.' } })).not.toBe(b);
    expect(evidenceBasis({ ...p, source: { ...p.source, page: 18 } })).not.toBe(b);
    expect(evidenceBasis({ ...p, evidence: [{ ...prop, note: 'Ny.' }, bet] })).not.toBe(b);
    expect(evidenceBasis({ ...p, evidence: [prop, { ...bet, votes: { C: 'yes' } }] })).toBe(b);
  });
});

describe('a stale analysis', () => {
  it('still validates when the evidence it cites is removed afterwards', () => {
    const stale = { ...analysis(), basis: evidenceBasis(promiseSchema.parse(base)) };
    const r = promiseSchema.safeParse({ ...base, evidence: [], analysis: stale });
    expect(r.success ? [] : r.error.issues.filter((i) => i.path[0] === 'analysis')).toEqual([]);
  });

  it('is checked again once it is current', () => {
    expect(parse(analysis(), { evidence: [] }).success).toBe(false);
  });
});

describe('promise files', () => {
  it('every promise file with analysis or progress still validates', () => {
    const root = fileURLToPath(new URL('../data/', import.meta.url));
    for (const term of readdirSync(root).filter((d) => /^\d{4}-\d{4}$/.test(d))) {
      const dir = `${root}${term}/promises/`;
      for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
        const raw = JSON.parse(readFileSync(dir + f, 'utf8')) as Record<string, unknown>;
        if (!('analysis' in raw) && !('progress' in raw)) continue;
        const r = promiseSchema.safeParse(raw);
        expect(r.success ? [] : r.error.issues, f).toEqual([]);
      }
    }
  });
});
