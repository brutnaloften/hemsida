import { describe, expect, it } from 'vitest';
import { EXPIRED_FALLBACK } from '../schema/promise';
import { EVIDENCE_KINDS, PARTIES, PROMISE_TYPES, VERDICTS } from '@/schema/promise';
import {
  EVIDENCE_KIND_LABELS,
  PARTY_NAMES,
  SPEAKER_ROLE_LABELS,
  TYPE_LABELS,
  VERDICT_DESCRIPTIONS,
  aiTagKind,
} from '@/lib/promise-labels';
import { PARTY_DISPLAY_NAMES } from '../../tools/lib/submission/issue.ts';

describe('promise labels', () => {
  it.each([
    ['party names', PARTIES, PARTY_NAMES],
    ['type labels', PROMISE_TYPES, TYPE_LABELS],
    ['evidence kind labels', EVIDENCE_KINDS, EVIDENCE_KIND_LABELS],
    ['verdict descriptions', VERDICTS, VERDICT_DESCRIPTIONS],
  ] as const)('%s cover every schema value', (_name, keys, map) => {
    for (const key of keys) {
      expect((map as Record<string, string>)[key]).toBeTruthy();
    }
  });

  it('speaker role labels cover every evidence-figure speaker role', () => {
    for (const role of ['government', 'committee', 'reservation', 'statement'] as const) {
      expect(SPEAKER_ROLE_LABELS[role]).toBeTruthy();
    }
  });

  it(
    "tools/lib/submission/issue.ts's PARTY_DISPLAY_NAMES matches PARTY_NAMES (kept as a hand " +
      'duplicate because tools/ cannot resolve the @/ path alias under nodenext; this test catches drift)',
    () => {
      expect(PARTY_DISPLAY_NAMES).toEqual(PARTY_NAMES);
    },
  );
});

describe('aiTagKind', () => {
  const v = {
    value: 'expired' as const,
    assessedBy: 'ai' as const,
    history: [{ value: 'unassessed' as const }],
  };

  it('tags a model-set verdict', () => {
    expect(aiTagKind({ ...v, value: 'fulfilled', reasoning: 'x' })).toBe('verdict');
  });

  it('tags only the reasoning of a swept verdict, and only when a model wrote it', () => {
    expect(aiTagKind({ ...v, reasoning: 'Riksdagen beslutade om en del.' })).toBe('reasoning');
    expect(aiTagKind({ ...v, reasoning: EXPIRED_FALLBACK })).toBeUndefined();
  });

  it('tags the verdict of an expiry a model judged, which replaced a decisive verdict', () => {
    const history = [{ value: 'unassessed' as const }, { value: 'fulfilled' as const }];
    expect(
      aiTagKind({ ...v, history, reasoning: 'Lagen sänker skatten till 2022 års nivå.' }),
    ).toBe('verdict');
  });

  it('treats the fallback reasoning as the sweep whatever it replaced', () => {
    const history = [{ value: 'partially_fulfilled' as const }];
    expect(aiTagKind({ ...v, history, reasoning: EXPIRED_FALLBACK })).toBeUndefined();
  });

  it('counts a replaced in_progress as swept', () => {
    const history = [{ value: 'in_progress' as const }];
    expect(aiTagKind({ ...v, history, reasoning: 'x' })).toBe('reasoning');
  });

  it('has no tag without assessedBy ai', () => {
    expect(aiTagKind({ value: 'unassessed', reasoning: '' })).toBeUndefined();
  });
});
