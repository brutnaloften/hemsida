import { describe, expect, it } from 'vitest';
import { promiseSchema } from '@/schema/promise';
import {
  hasPerspectiveMaterial,
  perspectivePairSchema,
  perspectivesAreCurrent,
  perspectivesBasis,
} from '@/schema/perspectives';

const TEXT =
  'Regeringen skriver i propositionen att förslaget behövs, och partiet skriver samma sak i sitt valmanifest.';
const QUOTE = {
  text: 'Regeringen föreslår att skatten sänks från och med den 1 februari 2027.',
  source: 'HE0334',
  by: 'Regeringen i propositionen',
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
  evidence: [
    {
      kind: 'prop',
      dok_id: 'HE0334',
      designation: 'Prop. 2026/27:34',
      title: 'Återställd energiskatt',
      date: '2026-12-21',
      url: 'https://data.riksdagen.se/dokument/HE0334.html',
      relevance: 'partial',
      note: 'Sänker skatten.',
    },
  ],
};

function withPerspectives(extra: Record<string, unknown> = {}) {
  const p = promiseSchema.parse(base);
  return {
    ...base,
    perspectives: {
      basis: perspectivesBasis(p),
      date: '2026-12-26',
      model: 'claude-sonnet-5-5',
      promise: { positive: { text: TEXT, quote: QUOTE }, negative: { text: TEXT, quote: QUOTE } },
      execution: { positive: { text: TEXT } },
      ...extra,
    },
  };
}

describe('perspectivesBasis', () => {
  const p = promiseSchema.parse(base);

  it('is stable and 16 hex digits', () => {
    expect(perspectivesBasis(p)).toMatch(/^[0-9a-f]{16}$/);
    expect(perspectivesBasis(p)).toBe(perspectivesBasis(promiseSchema.parse(base)));
  });

  it('changes with the verdict, its reasoning, the evidence and its note', () => {
    const b = perspectivesBasis(p);
    expect(perspectivesBasis({ ...p, verdict: { ...p.verdict, value: 'fulfilled' } })).not.toBe(b);
    expect(perspectivesBasis({ ...p, verdict: { ...p.verdict, reasoning: 'Annat.' } })).not.toBe(b);
    expect(perspectivesBasis({ ...p, evidence: [] })).not.toBe(b);
    const noted = [{ ...p.evidence[0]!, note: 'Ny anteckning.' }];
    expect(perspectivesBasis({ ...p, evidence: noted })).not.toBe(b);
  });

  it('ignores votes filled in later on a Riksdag document', () => {
    const voted = [{ ...p.evidence[0]!, votes: { S: 'yes' } }];
    expect(perspectivesBasis({ ...p, evidence: voted })).toBe(perspectivesBasis(p));
  });
});

describe('perspectivesAreCurrent', () => {
  it('is true for text written from the promise as it is', () => {
    expect(perspectivesAreCurrent(promiseSchema.parse(withPerspectives()))).toBe(true);
  });

  it('is false once the verdict changes, and when there are none', () => {
    const p = promiseSchema.parse(withPerspectives());
    expect(perspectivesAreCurrent({ ...p, verdict: { ...p.verdict, reasoning: 'Nytt.' } })).toBe(
      false,
    );
    expect(perspectivesAreCurrent(promiseSchema.parse(base))).toBe(false);
  });
});

describe('perspectivePairSchema', () => {
  it('takes quotes on both sides or on neither', () => {
    expect(
      perspectivePairSchema.safeParse({ positive: { text: TEXT }, negative: { text: TEXT } })
        .success,
    ).toBe(true);
    expect(
      perspectivePairSchema.safeParse({
        positive: { text: TEXT, quote: QUOTE },
        negative: { text: TEXT },
      }).success,
    ).toBe(false);
  });

  it('allows a lone side without a quote, not with one', () => {
    expect(perspectivePairSchema.safeParse({ positive: { text: TEXT } }).success).toBe(true);
    expect(
      perspectivePairSchema.safeParse({ negative: { text: TEXT, quote: QUOTE } }).success,
    ).toBe(false);
  });

  it('rejects an empty pair', () => {
    expect(perspectivePairSchema.safeParse({}).success).toBe(false);
  });
});

describe('perspectives on a promise', () => {
  it('needs both sides of the promise pair, while the execution pair may have one', () => {
    expect(promiseSchema.safeParse(withPerspectives()).success).toBe(true);
    const lone = withPerspectives({ promise: { positive: { text: TEXT } } });
    expect(promiseSchema.safeParse(lone).success).toBe(false);
  });

  it('accepts quotes from the evidence and the source', () => {
    const fromSource = { ...QUOTE, source: 'valmanifest-2026-c' };
    const p = withPerspectives({
      promise: {
        positive: { text: TEXT, quote: fromSource },
        negative: { text: TEXT, quote: QUOTE },
      },
    });
    expect(promiseSchema.safeParse(p).success).toBe(true);
  });

  it('rejects a quote from a document outside the evidence', () => {
    const other = { ...QUOTE, source: 'HE01FiU1' };
    const p = withPerspectives({
      promise: { positive: { text: TEXT, quote: other }, negative: { text: TEXT, quote: QUOTE } },
    });
    const r = promiseSchema.safeParse(p);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toMatch(/quote source HE01FiU1/);
  });

  it('rejects perspectives on a promise with no usable evidence', () => {
    const agreementOnly = [
      {
        kind: 'agreement',
        source: 'samarbetsregeringen-2026',
        date: '2026-11-27',
        promises: [],
        outcome: 'not_addressed',
        note: null,
      },
    ];
    const p = {
      ...withPerspectives({ promise: undefined, execution: { positive: { text: TEXT } } }),
      evidence: agreementOnly,
    };
    expect(
      promiseSchema.safeParse({
        ...p,
        verdict: { value: 'unassessed', reasoning: '', date: '2026-11-27' },
      }).success,
    ).toBe(false);
  });
});

describe('hasPerspectiveMaterial', () => {
  it('needs a Riksdag document or an agreement that takes up the promise', () => {
    expect(hasPerspectiveMaterial({ evidence: [] })).toBe(false);
    expect(
      hasPerspectiveMaterial({ evidence: [{ kind: 'agreement', outcome: 'not_addressed' }] }),
    ).toBe(false);
    expect(hasPerspectiveMaterial({ evidence: [{ kind: 'agreement', outcome: 'weakened' }] })).toBe(
      true,
    );
    expect(hasPerspectiveMaterial({ evidence: [{ kind: 'dir', dok_id: 'HEB1' }] })).toBe(true);
  });
});
