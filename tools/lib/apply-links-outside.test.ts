import { describe, expect, it } from 'vitest';
import {
  preExpiryVerdict,
  REOPENS_EXPIRED,
  withOutsideLawPairs,
  type JudgedPair,
  type SfsJudgement,
} from './apply-links.ts';

const pair = (document_id: string, label: JudgedPair['label'], proposed = true): JudgedPair => ({
  promise_id: 'p',
  document_id,
  label,
  stage: 'preparatory',
  confidence: 'high',
  proposed,
});
const j = (label: SfsJudgement['label'], confidence: SfsJudgement['confidence'] = 'high') => ({
  label,
  confidence,
  missing_sv: '',
});

describe('withOutsideLawPairs', () => {
  const outside = [{ id: 'p::sfs-2024-1', promise_id: 'p', sfs: '2024:1', prop_ids: ['HC031'] }];
  it('links the law proposition when the law delivers', () => {
    const out = withOutsideLawPairs(new Map(), outside, new Map([['p::sfs-2024-1', j('full')]]));
    expect(out.get('p')).toEqual([
      expect.objectContaining({ document_id: 'HC031', label: 'match', proposed: true }),
    ]);
    const partial = withOutsideLawPairs(
      new Map(),
      outside,
      new Map([['p::sfs-2024-1', j('weaker', 'medium')]]),
    );
    expect(partial.get('p')![0]).toMatchObject({ label: 'partial', confidence: 'medium' });
  });
  it('adds nothing for none, low confidence or a missing judgement', () => {
    for (const judgements of [
      new Map([['p::sfs-2024-1', j('none')]]),
      new Map([['p::sfs-2024-1', j('full', 'low')]]),
      new Map<string, SfsJudgement>(),
    ]) {
      expect(withOutsideLawPairs(new Map(), outside, judgements).get('p')).toBeUndefined();
    }
  });
  it('keeps a proposed pair, replaces a no_match one, and leaves the input alone', () => {
    const judgements = new Map([['p::sfs-2024-1', j('full')]]);
    const kept = new Map([['p', [pair('HC031', 'partial')]]]);
    expect(withOutsideLawPairs(kept, outside, judgements).get('p')).toEqual([
      pair('HC031', 'partial'),
    ]);
    const noMatch = new Map([['p', [pair('HC031', 'no_match', false), pair('X', 'match')]]]);
    const out = withOutsideLawPairs(noMatch, outside, judgements);
    expect(out.get('p')!.map((p) => `${p.document_id}:${p.label}`)).toEqual([
      'X:match',
      'HC031:match',
    ]);
    expect(noMatch.get('p')).toHaveLength(2);
  });
});

describe('preExpiryVerdict', () => {
  const expired = {
    value: 'expired' as const,
    assessedBy: 'ai' as const,
    reasoning: 'r',
    date: '2026-11-25',
    history: [
      { value: 'unassessed' as const, reasoning: '', date: '2022-10-14' },
      {
        value: 'in_progress' as const,
        assessedBy: 'ai' as const,
        reasoning: 'r',
        date: '2026-11-11',
      },
    ],
  };
  it('returns the verdict the sweep replaced', () => {
    expect(preExpiryVerdict(expired)).toEqual({
      value: 'in_progress',
      assessedBy: 'ai',
      reasoning: 'r',
      date: '2026-11-11',
      history: [{ value: 'unassessed', reasoning: '', date: '2022-10-14' }],
    });
  });
  it('is unassessed for an empty history and a no-op for other verdicts', () => {
    expect(preExpiryVerdict({ ...expired, history: [] }).value).toBe('unassessed');
    const ip = { ...expired, value: 'in_progress' as const };
    expect(preExpiryVerdict(ip)).toBe(ip);
  });
  it('only a delivered law reopens', () => {
    expect([...REOPENS_EXPIRED].sort()).toEqual(['fulfilled', 'partially_fulfilled']);
  });
});
