import { describe, expect, it } from 'vitest';
import { evidenceSchema, promiseSchema } from '@/schema/promise';
import { evidenceBasis } from '@/schema/basis';
import {
  decidedCiteIds,
  progressCiteId,
  progressLineSchema,
  shownProgressLists,
} from '@/schema/progress';

const doc = (kind: string, dok_id: string, relevance: string) => ({
  kind,
  dok_id,
  designation: `${kind} ${dok_id}`,
  title: 'Titel',
  date: '2026-12-21',
  url: `https://data.riksdagen.se/dokument/${dok_id}.html`,
  relevance,
});

const base = {
  id: 'val2026-m-exempel',
  term: '2026-2030',
  title: 'Exempel',
  description: 'Ett exempel.',
  source: { id: 'valmanifest-2026-m', page: 3 },
  parties: ['M'],
  roles: { M: 'government' },
  type: 'legislative',
  area: 'Ekonomi och skatter',
  verdict: {
    value: 'in_progress',
    assessedBy: 'ai',
    reasoning: 'Ett förslag.',
    date: '2026-12-21',
  },
  evidence: [doc('prop', 'P1', 'partial'), doc('bet', 'B1', 'contradicts')],
};

const line = (text: string, cites: string[] = ['P1']) => ({ text, cites });
const DONE = line('Regeringen har lagt fram ett förslag om sänkt skatt.');
const LEFT = line('En sänkning jämfört med nivån när löftet gavs.');
const AGAINST = line('Utskottet föreslår en höjning av skatten.', ['B1']);

function progress(extra: Record<string, unknown> = {}) {
  return {
    basis: '0123456789abcdef',
    date: '2026-12-26',
    by: 'ai',
    model: 'claude-sonnet-5-5',
    done: [],
    remaining: [LEFT],
    against: [],
    ...extra,
  };
}

/** The basis a field written from `raw` (a promise without the field) carries. */
const currentBasis = (raw: Record<string, unknown>) =>
  evidenceBasis({
    ...(raw as never as Parameters<typeof evidenceBasis>[0]),
    evidence: ((raw.evidence as unknown[]) ?? []).map((e) => evidenceSchema.parse(e)),
  });

/** Parses with `p` stamped as current, so the verdict- and evidence-dependent rules apply. */
const parse = (p: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  promiseSchema.safeParse({
    ...base,
    ...over,
    progress: { ...p, basis: currentBasis({ ...base, ...over }) },
  });
const messages = (r: ReturnType<typeof parse>) =>
  // Only the progress rules: the verdicts here are not backed by the evidence checkVerdictEvidence wants.
  r.success
    ? ''
    : r.error.issues
        .filter((i) => i.path[0] === 'progress')
        .map((i) => i.message)
        .join(' | ');
const verdict = (value: string) => ({
  verdict: {
    value,
    assessedBy: 'ai',
    reasoning: value === 'unassessed' ? '' : 'Motivering.',
    date: '2026-12-21',
  },
});

describe('progress field', () => {
  it('is optional: a promise without it is unchanged', () => {
    const r = promiseSchema.parse(base);
    expect('progress' in r).toBe(false);
  });

  it('accepts in_progress with an empty done list (the starting-point case)', () => {
    expect(messages(parse(progress()))).toBe('');
  });

  it('is not allowed on unassessed, no_evidence or not_assessable', () => {
    for (const v of ['unassessed', 'not_assessable']) {
      expect(messages(parse(progress(), verdict(v)))).toMatch(/no progress lists/);
    }
  });

  it('applies the verdict rules', () => {
    expect(messages(parse(progress({ remaining: [] })))).toMatch(/lists what is not delivered/);
    expect(messages(parse(progress({ done: [DONE] }), verdict('fulfilled')))).toMatch(
      /fulfilled promise has nothing remaining/,
    );
    expect(messages(parse(progress({ done: [DONE], remaining: [] }), verdict('fulfilled')))).toBe(
      '',
    );
    expect(messages(parse(progress({ done: [], remaining: [] }), verdict('fulfilled')))).toMatch(
      /at least one done line/,
    );
    expect(messages(parse(progress(), verdict('partially_fulfilled')))).toMatch(
      /lists what is done/,
    );
    expect(messages(parse(progress({ done: [DONE] }), verdict('partially_fulfilled')))).toBe('');
    expect(messages(parse(progress({ remaining: [] }), verdict('expired')))).toMatch(
      /verdict expired lists what is not delivered/,
    );
  });

  it('accepts deliberately omitted lists, but only empty ones and not on unassessed', () => {
    const omitted = progress({ remaining: [], omitted: true });
    expect(messages(parse(omitted))).toBe('');
    expect(messages(parse(omitted, verdict('fulfilled')))).toBe('');
    expect(messages(parse(progress({ omitted: true })))).toMatch(/omitted progress has no lines/);
    expect(messages(parse(omitted, verdict('unassessed')))).toMatch(/no progress lists/);
  });

  it('applies the broken rules', () => {
    const broken = {
      ...verdict('broken'),
      negative: true,
    };
    const r = parse(progress({ remaining: [], against: [AGAINST] }), broken);
    expect(messages(r)).toBe('');
    expect(messages(parse(progress({ remaining: [] }), broken))).toMatch(
      /broken promise lists what works against it/,
    );
    expect(messages(parse(progress({ against: [AGAINST] }), broken))).toMatch(
      /broken promise has no remaining list/,
    );
  });

  it('checks cites: own evidence, done not contradicting, against only contradicting', () => {
    expect(
      messages(parse(progress({ done: [line('Ett förslag som citerar fel.', ['X'])] }))),
    ).toMatch(/X is not an evidence entry/);
    expect(
      messages(parse(progress({ done: [line('Ett förslag som motverkar.', ['B1'])] }))),
    ).toMatch(/done line may not cite B1/);
    expect(
      messages(parse(progress({ against: [line('Ett förslag som delvis går.', ['P1'])] }))),
    ).toMatch(/against line may not cite P1/);
    expect(
      messages(parse(progress({ done: [line('Ett förslag utan något belägg.', [])] }))),
    ).toMatch(/cites at least one evidence entry/);
    expect(
      messages(parse(progress({ remaining: [line('Något som inte har ett belägg.', [])] }))),
    ).toBe('');
  });

  it('allows at most four lines per list', () => {
    expect(parse(progress({ remaining: [LEFT, LEFT, LEFT, LEFT, LEFT] })).success).toBe(false);
  });

  it('requires model for by ai', () => {
    expect(messages(parse(progress({ model: undefined })))).toMatch(/model is required/);
    expect(parse(progress({ model: undefined, by: 'human' })).success).toBe(true);
  });
});

describe('progressLineSchema', () => {
  it('rejects time words and judging words, accepts a plain statement', () => {
    for (const t of [
      'Riksdagen har ännu inte röstat om förslaget.',
      'Än så länge finns bara ett direktiv om saken.',
      'Regeringen har inte hunnit lägga fram förslaget.',
      'Förslaget sänker endast skatten för hushåll.',
      'Regeringen har äntligen lagt fram ett förslag.',
    ]) {
      expect(progressLineSchema.safeParse({ text: t, cites: [] }).success, t).toBe(false);
    }
    expect(
      progressLineSchema.safeParse({
        text: 'Förslaget håller skatten på 36,0 öre per kilowattimme, samma nivå som 2026.',
        cites: ['P1'],
      }).success,
    ).toBe(true);
    // "bara" inside a word ("barack") is no judging word
    expect(
      progressLineSchema.safeParse({ text: 'Försvaret får fler baracker i norr.', cites: [] })
        .success,
    ).toBe(true);
  });

  it('bounds the length', () => {
    expect(progressLineSchema.safeParse({ text: 'Kort.', cites: [] }).success).toBe(false);
    expect(progressLineSchema.safeParse({ text: 'x'.repeat(221), cites: [] }).success).toBe(false);
  });
});

describe('progressCiteId', () => {
  it('names each kind of evidence', () => {
    expect(progressCiteId({ kind: 'prop', dok_id: 'P1' })).toBe('P1');
    expect(progressCiteId({ kind: 'budget', anslag: { kod: '1234567' } })).toBe('budget:1234567');
    expect(progressCiteId({ kind: 'statistic', series: 'scb-x' })).toBe('statistic:scb-x');
    expect(progressCiteId({ kind: 'agreement' })).toBeUndefined();
  });
});

describe('a stale progress field', () => {
  const issues = (raw: Record<string, unknown>) => {
    const r = promiseSchema.safeParse(raw);
    return r.success ? [] : r.error.issues.filter((i) => i.path[0] === 'progress');
  };
  const writtenFor = (over: Record<string, unknown>) => ({
    ...progress({ done: [DONE] }),
    basis: currentBasis({ ...base, ...over }),
  });

  it('validates after a revert to unassessed', () => {
    const p = writtenFor({});
    expect(issues({ ...base, ...verdict('unassessed'), progress: p })).toEqual([]);
  });

  it('validates after a promotion to fulfilled with remaining lines left', () => {
    expect(issues({ ...base, ...verdict('fulfilled'), progress: writtenFor({}) })).toEqual([]);
  });

  it('validates after a cited evidence entry is removed or relabelled', () => {
    const p = writtenFor({});
    expect(issues({ ...base, evidence: [doc('bet', 'B1', 'contradicts')], progress: p })).toEqual(
      [],
    );
    expect(
      issues({
        ...base,
        evidence: [doc('prop', 'P1', 'contradicts'), doc('bet', 'B1', 'contradicts')],
        progress: p,
      }),
    ).toEqual([]);
  });

  it('still has its own shape checked', () => {
    const p = { ...writtenFor({}), done: [line('Ännu inte gjort, men på gång nu.')] };
    expect(issues({ ...base, ...verdict('unassessed'), progress: p }).length).toBeGreaterThan(0);
  });
});

describe('shownProgressLists (hemsida-144y)', () => {
  const evidence = [
    doc('prop', 'P1', 'partial'),
    doc('bet', 'B2', 'partial'),
    doc('sfs', 'S1', 'full'),
    doc('dir', 'D1', 'full'),
    doc('bet', 'B1', 'contradicts'),
  ];
  const lists = (done: { text: string; cites: string[] }[], remaining = [LEFT]) => ({
    done,
    remaining,
    against: [],
  });
  const shown = (value: string, l: ReturnType<typeof lists>) =>
    shownProgressLists({ verdict: { value }, evidence, progress: l });
  const decidedLine = line('Riksdagen har beslutat om en del av sänkningen.', ['B2']);

  it('shows in_progress and partially_fulfilled with a decided part and a remaining line', () => {
    for (const v of ['in_progress', 'partially_fulfilled']) {
      expect(shown(v, lists([decidedLine]))?.done).toEqual([decidedLine]);
    }
    const law = line('Riksdagen har beslutat lagen om sänkt skatt.', ['S1']);
    expect(shown('partially_fulfilled', lists([law]))?.done).toEqual([law]);
  });

  it('never counts an inquiry, directive, proposal or motion as Klart', () => {
    expect(shown('in_progress', lists([DONE]))).toBeUndefined();
    expect(
      shown('in_progress', lists([line('Regeringen har tillsatt en utredning.', ['D1'])])),
    ).toBeUndefined();
    // Mixed: the proposal-only line is dropped, the decided one stays.
    expect(shown('in_progress', lists([DONE, decidedLine]))?.done).toEqual([decidedLine]);
  });

  it('needs a remaining line', () => {
    expect(shown('in_progress', lists([decidedLine], []))).toBeUndefined();
  });

  it('never shows a line that describes a proposal or cites a motion, whatever else it cites', () => {
    const proposal = line('Utskottet föreslår att riksdagen antar förslaget.', ['B2']);
    expect(shown('in_progress', lists([proposal]))).toBeUndefined();
    const withMot = shownProgressLists({
      verdict: { value: 'in_progress' },
      evidence: [...evidence, doc('mot', 'M1', 'full')],
      progress: lists([line('Partiet har lagt en motion om sänkt skatt.', ['M1', 'B2'])]),
    });
    expect(withMot).toBeUndefined();
  });

  it('counts a betänkande only with a linked proposition it decided, not vilande', () => {
    const betOnly = [doc('dir', 'D1', 'full'), doc('bet', 'B2', 'partial')];
    const l = lists([decidedLine]);
    // A betänkande alone only rejects motions (an opposition promise's own motion, for one).
    expect(
      shownProgressLists({ verdict: { value: 'in_progress' }, evidence: betOnly, progress: l }),
    ).toBeUndefined();
    expect(decidedCiteIds(evidence)).toEqual(new Set(['B2', 'S1']));
    // The tools' XML check: not decided, or adopted as vilande.
    expect(decidedCiteIds(evidence, { betDecides: () => false })).toEqual(new Set(['S1']));
    expect(
      shownProgressLists(
        { verdict: { value: 'in_progress' }, evidence, progress: l },
        { betDecides: () => false },
      ),
    ).toBeUndefined();
  });

  it('counts a budget entry only with a tier, and nothing from before the promise', () => {
    const budget = (tier?: string) => ({
      kind: 'budget',
      anslag: { kod: '1234567' },
      relevance: 'partial',
      date: '2026-10-01',
      ...(tier ? { tier } : {}),
    });
    expect(decidedCiteIds([budget()]).size).toBe(0);
    expect(decidedCiteIds([budget('ceiling')])).toEqual(new Set(['budget:1234567']));
    expect(decidedCiteIds([budget('ceiling')], { promiseDate: '2026-11-01' }).size).toBe(0);
  });

  it('shows nothing for any other verdict', () => {
    for (const v of ['fulfilled', 'broken', 'unfulfilled', 'abandoned', 'expired', 'unassessed']) {
      expect(shown(v, lists([decidedLine]))).toBeUndefined();
    }
  });
});
