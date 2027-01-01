import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Evidence, PromiseRecord, RiksdagEvidence, Source } from '@/schema/promise';
import { FINDING_CATEGORIES } from '../../tools/lib/data-review/types';
import { buildReverseIndex } from '@/lib/agreement-index';
import { SUBMISSION_TEMPLATE } from '@/lib/repo';
import {
  buildTimelineSteps,
  retractionOf,
  reviewRecords,
  REVERT_REASONS,
  splitReasoning,
  whyFulfilled,
  withoutShownDocuments,
  type ReviewHistoryEntry,
  historyUrl,
  relatedFromOtherParties,
  suggestPromiseUrl,
  suggestSourceUrl,
  voteRows,
  voteSummary,
  VOTE_SYMBOLS,
  VOTE_LABELS,
} from '@/lib/promise-page';

const manifesto: Source = {
  id: 'm-2022',
  title: 'Valmanifest 2022',
  kind: 'manifesto',
  parties: ['M'],
  date: '2022-08-01',
  url: 'https://example.com/a',
  archive: 'https://example.com/b',
};
const doc = (
  kind: 'dir' | 'sou' | 'ds' | 'prop' | 'bet' | 'sfs' | 'mot',
  date: string,
): Evidence => ({
  kind,
  dok_id: `${kind}-${date}`,
  designation: kind,
  title: kind,
  date,
  url: 'https://example.com',
  relevance: 'full',
  note: null,
});
const agreement: Evidence = {
  kind: 'agreement',
  source: 'tidoavtalet',
  date: '2022-10-14',
  promises: ['tido-x'],
  outcome: 'included',
  note: null,
};
const budget: Evidence = {
  kind: 'budget',
  anslag: { kod: '1234567', namn: 'X', release: 2025 },
  years: { from: 2022, to: 2025 },
  amounts: { before: 1, after: 2 },
  date: '2024-09-20',
  relevance: 'full',
  note: null,
};
const types = (evidence: Evidence[], source: Source | undefined = manifesto) =>
  buildTimelineSteps({ source: { id: 'm-2022' }, evidence }, source).map((s) =>
    s.type === 'missing' || s.type === 'document' ? `${s.type}:${s.stage}` : s.type,
  );

describe('buildTimelineSteps', () => {
  it('shows the promise and a dashed step per pipeline stage when there is no evidence', () => {
    expect(types([])).toEqual([
      'promise',
      'missing:dir',
      'missing:utredning',
      'missing:prop',
      'missing:bet',
      'missing:sfs',
    ]);
  });

  it('shows a contradicting document without letting it fill its stage', () => {
    const against = { ...doc('sou', '2025-01-01'), relevance: 'contradicts' } as Evidence;
    expect(types([against])).toEqual([
      'promise',
      'document:utredning',
      'missing:dir',
      'missing:utredning',
      'missing:prop',
      'missing:bet',
      'missing:sfs',
    ]);
  });

  it('shows no missing law step next to the contradicting law of a broken promise', () => {
    const law = { ...doc('sfs', '2025-01-01'), relevance: 'contradicts' } as Evidence;
    const sfsMissing = (
      value: 'broken' | 'unassessed',
      role: 'government' | 'support' | 'opposition',
    ) =>
      buildTimelineSteps(
        { source: { id: 'm-2022' }, evidence: [law], roles: { M: role }, verdict: { value } },
        manifesto,
      ).some((s) => s.type === 'missing' && s.stage === 'sfs');

    expect(sfsMissing('broken', 'government')).toBe(false);
    expect(sfsMissing('broken', 'support')).toBe(false);
    expect(sfsMissing('broken', 'opposition')).toBe(true);
    expect(sfsMissing('unassessed', 'government')).toBe(true);
  });

  it('keeps the other stages of a broken promise missing when their documents contradict it', () => {
    const against = { ...doc('prop', '2025-01-01'), relevance: 'contradicts' } as Evidence;
    const steps = buildTimelineSteps(
      {
        source: { id: 'm-2022' },
        evidence: [against],
        roles: { M: 'government' },
        verdict: { value: 'broken' },
      },
      manifesto,
    );
    expect(steps.flatMap((s) => (s.type === 'missing' ? [s.stage] : []))).toEqual([
      'dir',
      'utredning',
      'prop',
      'bet',
      'sfs',
    ]);
  });

  it('lets the ruled-out act fill its stage on a broken negative promise', () => {
    const against = { ...doc('dir', '2022-06-30'), relevance: 'contradicts' } as Evidence;
    const missing = (negative: true | undefined, role: 'government' | 'opposition') =>
      buildTimelineSteps(
        {
          source: { id: 'm-2022' },
          evidence: [against],
          roles: { M: role },
          verdict: { value: 'broken' },
          negative,
        },
        manifesto,
      ).flatMap((s) => (s.type === 'missing' ? [s.stage] : []));
    expect(missing(true, 'government')).toEqual(['utredning', 'prop', 'bet', 'sfs']);
    expect(missing(undefined, 'government')).toContain('dir');
    expect(missing(true, 'opposition')).toContain('dir');
  });

  it("lets a contrary decision with the party's own vote fill its stage on a broken promise", () => {
    const point = { punkt: '1', rubrik: 'Vilande förslag', votering_id: 'V1' };
    const against = (votes: Record<string, string>) =>
      ({
        ...doc('bet', '2026-11-05'),
        relevance: 'contradicts',
        votes,
        vote_point: point,
      }) as Evidence;
    const missing = (votes: Record<string, string>, value: 'broken' | 'unassessed') =>
      buildTimelineSteps(
        {
          source: { id: 'm-2022' },
          evidence: [against(votes)],
          parties: ['C'],
          roles: { C: 'opposition' },
          verdict: { value },
        },
        manifesto,
      ).flatMap((s) => (s.type === 'missing' ? [s.stage] : []));
    expect(missing({ C: 'yes' }, 'broken')).not.toContain('bet');
    expect(missing({ C: 'yes' }, 'unassessed')).toContain('bet');
    expect(missing({ M: 'yes' }, 'broken')).toContain('bet');
  });

  it('has no agreement step without agreement evidence', () => {
    expect(types([])).not.toContain('agreement');
  });

  it('adds the agreement step only', () => {
    expect(types([agreement]).slice(0, 3)).toEqual(['promise', 'agreement', 'missing:dir']);
  });

  it('orders a full chain by date and treats sou/ds as one stage', () => {
    const out = types([
      doc('sfs', '2024-06-01'),
      doc('prop', '2023-03-01'),
      doc('ds', '2022-12-01'),
      doc('bet', '2023-05-01'),
      doc('dir', '2022-11-01'),
      agreement,
    ]);
    expect(out).toEqual([
      'promise',
      'agreement',
      'document:dir',
      'document:utredning',
      'document:prop',
      'document:bet',
      'document:sfs',
    ]);
  });

  it('sorts every dated step by date, whatever its kind', () => {
    const out = buildTimelineSteps(
      {
        source: { id: 'm-2022' },
        evidence: [
          budget,
          doc('mot', '2023-02-01'),
          doc('prop', '2025-01-01'),
          doc('bet', '2023-01-01'),
          agreement,
        ],
      },
      manifesto,
    );
    const dated = out.flatMap((s) =>
      s.type === 'document' || s.type === 'budget' || s.type === 'agreement'
        ? [s.evidence.date]
        : [],
    );
    expect(dated).toEqual(['2022-10-14', '2023-01-01', '2023-02-01', '2024-09-20', '2025-01-01']);
  });

  it('shows a document listed twice only once', () => {
    expect(types([doc('prop', '2023-01-01'), doc('prop', '2023-01-01')])).toEqual([
      'promise',
      'document:prop',
      'missing:dir',
      'missing:utredning',
      'missing:bet',
      'missing:sfs',
    ]);
  });

  it('adds no missing steps to a not_assessable promise', () => {
    const steps = buildTimelineSteps(
      { source: { id: 'm-2022' }, evidence: [], verdict: { value: 'not_assessable' } },
      manifesto,
    );
    expect(steps.map((s) => s.type)).toEqual(['promise']);
  });

  it('labels the first step by source kind, and survives a missing source', () => {
    const tido: Source = { ...manifesto, kind: 'government_agreement', shortTitle: 'Tidöavtalet' };
    const first = (s: Source | undefined) =>
      buildTimelineSteps({ source: { id: 'x', page: 3 }, evidence: [] }, s)[0];
    expect(first(manifesto)).toMatchObject({ label: 'Vallöfte', date: '2022-08-01', page: 3 });
    expect(first(tido)).toMatchObject({ label: 'Utfäst i Tidöavtalet' });
    expect(first(undefined)).toMatchObject({ label: 'Utfäst', date: undefined });
  });
});

describe('suggestSourceUrl, suggestPromiseUrl and historyUrl', () => {
  const title = 'Ett mycket långt löfte & mer?';
  const evidence = new URL(suggestSourceUrl({ id: 'm-x', title }));
  const promise = new URL(suggestPromiseUrl());

  it('opens the submission form prefilled for evidence on the promise', () => {
    expect(evidence.pathname).toBe('/brutnaloften/hemsida/issues/new');
    expect(Object.fromEntries(evidence.searchParams)).toEqual({
      template: SUBMISSION_TEMPLATE,
      submission_type: 'Nytt belägg för ett befintligt löfte',
      promise: 'm-x',
      title: `Inskick: belägg för ${title}`,
    });
    expect(evidence.search).not.toContain(' ');
    expect(evidence.search).toContain('%26+mer%3F');
  });
  it('opens the submission form prefilled for a new promise', () => {
    expect(promise.pathname).toBe('/brutnaloften/hemsida/issues/new');
    expect(Object.fromEntries(promise.searchParams)).toEqual({
      template: SUBMISSION_TEMPLATE,
      submission_type: 'Nytt löfte',
    });
  });
  it('only prefills field ids and options that the issue form has', () => {
    const yaml = readFileSync(
      new URL(`../../.github/ISSUE_TEMPLATE/${SUBMISSION_TEMPLATE}`, import.meta.url),
      'utf8',
    );
    // One block per form element, so an option is looked up in its own dropdown.
    const blocks = yaml.split(/^  - type: /m);
    for (const url of [evidence, promise]) {
      for (const [key, value] of url.searchParams) {
        if (key === 'template' || key === 'title') continue;
        const block = blocks.find((b) => b.split('\n').includes(`    id: ${key}`));
        expect(block, `field id ${key}`).toBeDefined();
        if (key === 'submission_type') expect(block?.split('\n')).toContain(`        - ${value}`);
      }
    }
  });
  it('links the promise file history when the term is known', () => {
    expect(historyUrl('2022-2026', 'm-x')).toMatch(/src\/data\/2022-2026\/promises\/m-x\.json$/);
    expect(historyUrl(undefined, 'm-x')).toBeUndefined();
  });
});

describe('relatedFromOtherParties', () => {
  const mk = (id: string, parties: string[], evidence: Evidence[] = []) => ({
    id,
    title: id,
    parties,
    evidence,
  });
  const m = mk('m-a', ['M'], [agreement]);
  const kd = mk('kd-a', ['KD'], [agreement]);
  const m2 = mk('m-b', ['M'], [agreement]);
  const reverse = new Map([['tido-x', [m, kd, m2]]]);
  it('finds other parties promises linked to the same agreement point', () => {
    expect(relatedFromOtherParties(m, reverse).map((p) => p.id)).toEqual(['kd-a']);
  });
  it('is empty without agreement links or other parties', () => {
    expect(relatedFromOtherParties(mk('s', ['S']), reverse)).toEqual([]);
    expect(relatedFromOtherParties(m, new Map([['tido-x', [m, m2]]]))).toEqual([]);
  });
});

describe('basedOn via buildReverseIndex', () => {
  it('lists the manifesto promises behind an agreement point, and nothing for a manifesto promise', () => {
    const point = { id: 'tido-x', title: 'T', parties: ['M'], evidence: [] };
    const m = { id: 'm-a', title: 'A', parties: ['M'], evidence: [agreement] };
    const index = buildReverseIndex([point, m]);
    expect(index.get('tido-x')?.map((p) => p.id)).toEqual(['m-a']);
    expect(index.get('m-a')).toBeUndefined();
  });
});

describe('voteRows', () => {
  it('lists recorded parties in party order with Swedish labels', () => {
    expect(voteRows({ V: 'no', S: 'abstain' })).toEqual([
      { party: 'S', vote: 'abstain', label: 'Avstår', role: undefined },
      { party: 'V', vote: 'no', label: 'Nej', role: undefined },
    ]);
    expect(voteRows({})).toEqual([]);
  });
  it('takes roles from the term record, for every voting party', () => {
    const term = { roles: { S: 'opposition', M: 'government', SD: 'support' } } as const;
    expect(voteRows({ S: 'no', M: 'yes', SD: 'yes' }, term).map((r) => [r.party, r.role])).toEqual([
      ['S', 'opposition'],
      ['M', 'government'],
      ['SD', 'support'],
    ]);
  });
  it('gives no role while the term roles are pending', () => {
    expect(voteRows({ S: 'no' }, { roles: {} })[0]?.role).toBeUndefined();
  });
});

describe('voteSummary', () => {
  it('counts parties per vote in Swedish and skips empty groups', () => {
    expect(voteSummary({ M: 'yes', SD: 'yes', S: 'no' })).toBe('Ja: 2 partier, Nej: 1 parti');
    expect(voteSummary({ V: 'absent' })).toBe('Frånvarande: 1 parti');
    expect(voteSummary({})).toBe('');
  });

  it('gives every vote its own symbol and word (colour is never the only signal)', () => {
    expect(new Set(Object.values(VOTE_SYMBOLS)).size).toBe(4);
    expect(new Set(Object.values(VOTE_LABELS)).size).toBe(4);
  });
});

describe('withoutShownDocuments', () => {
  it('drops documents already in the timeline or in an earlier linked one, and empty groups', () => {
    const own = doc('prop', '2023-01-01');
    const shared = doc('bet', '2023-02-01') as RiksdagEvidence;
    const out = withoutShownDocuments(
      [own],
      [
        { id: 'a', evidence: [own as RiksdagEvidence, shared] },
        { id: 'b', evidence: [shared] },
      ],
    );
    expect(out).toEqual([{ id: 'a', evidence: [shared] }]);
  });
});

describe('retractionOf', () => {
  const verdict = (history: PromiseRecord['verdict']['history'] = []) => ({
    value: 'unassessed' as const,
    reasoning: '',
    date: '2026-12-04',
    history,
  });
  const entry = (categories: string[], from = 'in_progress'): ReviewHistoryEntry => ({
    id: 'p',
    date: '2026-12-04',
    source: 'reviewer_revert',
    from_verdict: from,
    categories,
  });

  it('has a reason for every finding category that can reject a verdict', () => {
    expect(Object.keys(REVERT_REASONS).sort()).toEqual(
      FINDING_CATEGORIES.filter((c) => c !== 'minor').sort(),
    );
  });
  it('uses the latest rejection of this promise, without the minor category', () => {
    const out = retractionOf({ id: 'p', verdict: verdict() }, [
      entry(['unit_error']),
      entry(['evidence_mismatch', 'minor']),
      { ...entry(['unit_error']), id: 'other' },
    ]);
    expect(out?.text).toContain('”Pågår”');
    expect(out?.reasons).toEqual([REVERT_REASONS.evidence_mismatch]);
  });
  it('speaks of rejected evidence when no verdict was proposed', () => {
    const out = retractionOf({ id: 'p', verdict: verdict() }, [entry([], 'unassessed')]);
    expect(out?.text).toContain('föreslog ett belägg');
    expect(out?.reasons).toEqual([]);
  });
  it('falls back to the verdict history, without inventing a reason', () => {
    const history = [
      { value: 'in_progress' as const, reasoning: 'x', date: '2026-11-11' },
      { value: 'unassessed' as const, reasoning: '', date: '2026-11-12' },
    ];
    const out = retractionOf({ id: 'p', verdict: verdict(history) }, []);
    expect(out?.text).toContain('”Pågår” (2026-11-11)');
    expect(out?.reasons).toEqual([]);
  });
  it('says nothing for a never assessed or a currently assessed promise', () => {
    expect(retractionOf({ id: 'p', verdict: verdict() }, [])).toBeUndefined();
    expect(
      retractionOf({ id: 'p', verdict: { ...verdict(), value: 'in_progress' } }, [entry([])]),
    ).toBeUndefined();
  });
});

describe('whyFulfilled', () => {
  const why = (
    type: PromiseRecord['type'],
    evidence: Evidence[],
    value: PromiseRecord['verdict']['value'] = 'fulfilled',
    role: 'government' | 'opposition' = 'government',
  ) =>
    whyFulfilled({
      type,
      parties: ['M'],
      roles: { M: role },
      evidence,
      verdict: { value, reasoning: 'x', date: '2026-01-01', history: [] },
    });

  it('names the rule for the promise type', () => {
    expect(why('inquiry', [doc('dir', '2023-01-01')])).toContain('direktiv');
    expect(why('legislative', [doc('sfs', '2023-01-01')])).toContain('Lagen är utfärdad');
    expect(
      why('other_action', [
        { ...doc('sfs', '2022-01-01'), title: 'Förordning (2021:936) med x' } as Evidence,
      ]),
    ).toContain('förordningen är utfärdad');
    expect(why('budget', [doc('mot', '2023-01-01')], 'fulfilled', 'opposition')).toContain(
      'budgetmotion',
    );
    expect(why('other_action', [doc('bet', '2023-01-01')])).toContain('åtgärd');
  });
  it('explains an opposition inquiry promise fulfilled on the party own motion', () => {
    expect(why('inquiry', [doc('mot', '2023-01-01')], 'fulfilled', 'opposition')).toContain(
      'motion',
    );
    // A governing party's motion is not the route, and a directive still takes precedence.
    expect(why('inquiry', [doc('mot', '2023-01-01')])).toBeUndefined();
    expect(
      why(
        'inquiry',
        [doc('dir', '2022-04-28'), doc('mot', '2023-01-01')],
        'fulfilled',
        'opposition',
      ),
    ).toContain('direktiv');
  });
  it('is silent for other verdicts and when no rule applies', () => {
    expect(why('legislative', [doc('sfs', '2023-01-01')], 'in_progress')).toBeUndefined();
    expect(why('legislative', [])).toBeUndefined();
  });
});

describe('splitReasoning', () => {
  it('keeps short reasoning whole', () => {
    expect(splitReasoning('Kort. Text.')).toEqual({ lead: 'Kort. Text.', details: [] });
  });
  it('leads with the first sentence, does not split at abbreviations and loses no text', () => {
    const text = [
      'Regeringen lade fram Prop. Mot. förslag om bl.a. Arbetsförmedlingen.',
      ...Array.from({ length: 12 }, (_, i) => `Mening nummer ${i} handlar om förslaget i fråga.`),
    ].join(' ');
    const { lead, details } = splitReasoning(text);
    expect(lead).toBe('Regeringen lade fram Prop. Mot. förslag om bl.a. Arbetsförmedlingen.');
    expect(details.length).toBeGreaterThan(1);
    expect([lead, ...details].join(' ')).toBe(text);
  });
});

describe('reviewRecords', () => {
  const record = (over: Partial<Parameters<typeof reviewRecords>[1][number]> = {}) => ({
    id: 'p',
    date: '2026-12-01',
    source: 'reviewer_revert',
    categories: ['evidence_mismatch', 'minor'],
    ...over,
  });

  it('keeps reviewer records for the promise, newest first, with Swedish reasons', () => {
    const out = reviewRecords('p', [
      record(),
      record({ id: 'other' }),
      record({ source: 'manual' }),
      record({ date: '2026-12-09', source: 'reviewer_retry', pr_number: 326 }),
    ]);
    expect(out.map((r) => r.date)).toEqual(['2026-12-09', '2026-12-01']);
    expect(out[0]?.pr).toEqual({
      number: 326,
      url: 'https://github.com/brutnaloften/hemsida/pull/326',
    });
    expect(out[0]?.text).toContain('omarbetat');
    expect(out[1]?.reasons).toEqual(['Belägget handlade inte om den åtgärd som löftet gäller.']);
  });

  it('never invents a pull request', () => {
    expect(reviewRecords('p', [record()])[0]?.pr).toBeUndefined();
  });
});

describe('a promise with only chamber votes', () => {
  it('lists no missing pipeline stages', () => {
    const vote = { ...(doc('bet', '2026-11-30') as object), kind: 'vote' } as Evidence;
    const promise = {
      source: { id: 'm-2022', page: 1, quote: 'q' },
      evidence: [vote],
      verdict: { value: 'unassessed', reasoning: '', date: '2027-01-01', history: [] },
    } as unknown as PromiseRecord;
    expect(buildTimelineSteps(promise, manifesto).map((s) => s.type)).toEqual([
      'promise',
      'document',
    ]);
  });
});
