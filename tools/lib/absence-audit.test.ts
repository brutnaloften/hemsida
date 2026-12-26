import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ABSENCE_AUDIT_TEMPLATE_VERSION,
  absenceAuditCacheKey,
  auditAbsenceClaim,
  cleanStems,
  createAbsenceAuditJudge,
  createFakeAbsenceAuditJudge,
  pickPassages,
  type AbsenceAuditJudge,
  noteSentences,
  promiseClaims,
} from './absence-audit.ts';
import type { PromiseRecord } from './schema.ts';

describe('absence audit passages', () => {
  it('cleans stems', () => {
    expect(cleanStems([' Ungdomsfängel ', 'ab', 'Maxtid'])).toEqual(['ungdomsfängel', 'maxtid']);
  });

  it('ranks by distinct stems and caps per document and in total', () => {
    const docs = [
      {
        designation: 'Prop. A',
        paragraphs: [
          'Särskilda ungdomsfängelser inrättas och maxtiden förlängs.',
          'Bara ungdomsfängelser nämns här.',
          'Inget relevant.',
        ],
      },
      { designation: 'Bet. B', paragraphs: ['Maxtid för sluten ungdomsvård.', 'Annat.'] },
    ];
    const stems = ['ungdomsfängel', 'maxtid'];
    const out = pickPassages(docs, stems);
    expect(out.map((p) => p.score)).toEqual([2, 1, 1]);
    expect(out[0]!.designation).toBe('Prop. A');
    expect(pickPassages(docs, stems, 1)).toHaveLength(2);
    expect(pickPassages(docs, stems, 5, 2)).toHaveLength(2);
    expect(pickPassages(docs, ['saknas helt'])).toEqual([]);
  });
});

describe('auditAbsenceClaim', () => {
  it('picks stems, finds passages, and passes them to the judge', async () => {
    const seenPassages: string[] = [];
    const judge: AbsenceAuditJudge = {
      kind: 'stub',
      async stems() {
        return ['ungdomsfängel', 'maxtid'];
      },
      async judge(_claim, passagesText) {
        seenPassages.push(passagesText);
        return { verdict: 'false', quote: 'maxtiden förlängs', doc: 'Prop. A', why: 'it is there' };
      },
    };
    const docs = [
      { designation: 'Prop. A', paragraphs: ['Särskilda ungdomsfängelser och maxtiden förlängs.'] },
    ];
    const outcome = await auditAbsenceClaim(
      judge,
      { title: 'T', description: 'D', sentence: 'Detta nämns inte i betänkandet.' },
      docs,
    );
    expect(outcome.stems).toEqual(['ungdomsfängel', 'maxtid']);
    expect(outcome.judgement.verdict).toBe('false');
    expect(seenPassages[0]).toContain('maxtiden förlängs');
  });

  it('renders the no-passages placeholder when nothing matches the stems', async () => {
    const seenPassages: string[] = [];
    const judge: AbsenceAuditJudge = {
      kind: 'stub',
      async stems() {
        return ['saknas helt'];
      },
      async judge(_claim, passagesText) {
        seenPassages.push(passagesText);
        return { verdict: 'true', quote: '', doc: '', why: 'nothing found' };
      },
    };
    await auditAbsenceClaim(judge, { title: 'T', description: 'D', sentence: 'x' }, [
      { designation: 'Prop. A', paragraphs: ['Inget relevant.'] },
    ]);
    expect(seenPassages[0]).toMatch(/inga passager/);
  });
});

describe('createFakeAbsenceAuditJudge', () => {
  it('confirms the absence claim by default (offline, deterministic)', async () => {
    const judge = createFakeAbsenceAuditJudge();
    const outcome = await auditAbsenceClaim(
      judge,
      { title: 'T', description: 'D', sentence: 'Detta nämns inte i betänkandet.' },
      [],
    );
    expect(outcome.judgement.verdict).toBe('true');
  });

  it('reports a false verdict when the sentence carries the forcing sentinel', async () => {
    const judge = createFakeAbsenceAuditJudge();
    const outcome = await auditAbsenceClaim(
      judge,
      { title: 'T', description: 'D', sentence: 'x FAKE_ABSENCE_AUDIT_FALSE' },
      [],
    );
    expect(outcome.judgement.verdict).toBe('false');
  });
});

describe('createAbsenceAuditJudge', () => {
  it('rejects an unknown judge kind', () => {
    expect(() => createAbsenceAuditJudge('api', 'claude-sonnet-5-5', {})).toThrow(
      /unknown judge kind/,
    );
  });

  it('refuses the claude kind when an API key env var is set', () => {
    expect(() =>
      createAbsenceAuditJudge('claude', 'claude-sonnet-5-5', {
        ANTHROPIC_API_KEY: 'sk-test',
      }),
    ).toThrow(/unset it to use the subscription login/);
  });

  it('builds the offline fake judge without any env gate', () => {
    const judge = createAbsenceAuditJudge('fake', 'claude-sonnet-5-5', {});
    expect(judge.kind).toBe('fake');
  });
});

describe('noteSentences', () => {
  it('takes every negated sentence and keeps abbreviations together', () => {
    expect(
      noteSentences(
        'Lagen höjer straffet. Den höjer inte minimistraffet. Ingen regel om beslag (t.ex. bilar) införs.',
      ),
    ).toEqual(['Den höjer inte minimistraffet.', 'Ingen regel om beslag (t.ex. bilar) införs.']);
  });
});

describe('promiseClaims', () => {
  const evidence = (kind: string, dok_id: string, note: string | null) => ({
    kind,
    dok_id,
    designation: dok_id,
    note,
  });
  const promise = {
    id: 'p',
    title: 'T',
    description: 'D',
    verdict: { value: 'partially_fulfilled', assessedBy: 'ai', reasoning: 'Avgiften nämns inte.' },
    evidence: [
      evidence('prop', 'prop-1', 'Ingen avgift.'),
      evidence('sfs', 'sfs-1', 'Lagen inför ingen avgift.'),
      evidence('sfs', 'sfs-2', 'Lagen inför ingen avgift.'),
    ],
  } as unknown as PromiseRecord;

  it('audits only the reasoning by default', () => {
    expect(promiseClaims(promise).map((c) => [c.source, c.sentence])).toEqual([
      ['reasoning', 'Avgiften nämns inte.'],
    ]);
  });

  it('adds sfs notes once per sentence, checked against the other documents', () => {
    const claims = promiseClaims(promise, { sfsNotes: true });
    expect(claims.map((c) => c.source)).toEqual(['reasoning', 'sfs-note']);
    expect(claims[1]!.sentence).toBe('Lagen inför ingen avgift.');
    expect(claims[1]!.docs.map((d) => d.dok_id)).toEqual(['prop-1']);
  });
});

describe('absenceAuditCacheKey', () => {
  const input = {
    model: 'm',
    title: 't',
    description: 'd',
    sentence: 's',
    docs: [{ dok_id: 'X1', paragraphs: ['first', 'second'] }],
  };
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');

  it('keeps the layout the existing cache files were written under', () => {
    const fingerprints = [{ dok_id: 'X1', textHash: sha('first\nsecond') }];
    expect(absenceAuditCacheKey(input)).toBe(
      sha(JSON.stringify([ABSENCE_AUDIT_TEMPLATE_VERSION, 'm', 't', 'd', 's', fingerprints])),
    );
  });

  it("changes when a cited document's text changes", () => {
    const changed = { ...input, docs: [{ dok_id: 'X1', paragraphs: ['first', 'edited'] }] };
    expect(absenceAuditCacheKey(changed)).not.toBe(absenceAuditCacheKey(input));
  });
});
