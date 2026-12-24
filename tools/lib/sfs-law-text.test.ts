import { describe, expect, it } from 'vitest';
import {
  isBudgetBill,
  keywordHits,
  lawCandidates,
  lawsInScope,
  lawTextFromPages,
  sfsPdfUrl,
} from './sfs-law-text.ts';
import { planOutsidePairs, buildPrompt, collectResults, trimSfsText } from './sfs-judge.ts';
import type { SfsLaw } from './sfs-register.ts';

const law = (sfs: string, props: string[], title = `Lag (${sfs}) om ändring i x`): SfsLaw => ({
  sfs,
  title,
  base_sfs: '1999:1229',
  omfattning: 'ändr. 1 §',
  ikraft: '2025-01-01',
  props,
  bets: ['2024/25:FiU1'],
  rskr: [],
  url: `https://svenskforfattningssamling.se/doc/${sfs.replace(':', '')}.html`,
});

const docs = [
  {
    dok_id: 'HC031',
    doktyp: 'prop',
    rm: '2024/25',
    beteckning: '1',
    titel: 'Budgetpropositionen för 2025',
  },
  {
    dok_id: 'HC031d3',
    doktyp: 'prop',
    rm: '2024/25',
    beteckning: '1',
    titel: 'Budgetpropositionen för 2025 - Utgiftsområde 2',
  },
  {
    dok_id: 'HC0399',
    doktyp: 'prop',
    rm: '2024/25',
    beteckning: '99',
    titel: 'Vårändringsbudget för 2025',
  },
  {
    dok_id: 'HC0350',
    doktyp: 'prop',
    rm: '2024/25',
    beteckning: '50',
    titel: 'Skärpta straff för brott',
  },
  { dok_id: 'HC01FiU1', doktyp: 'bet', rm: '2024/25', beteckning: 'FiU1', titel: 'Utgiftsramar' },
];

describe('isBudgetBill', () => {
  it('takes the budget bill (every document), ändringsbudgetar and the vårproposition', () => {
    expect(docs.filter(isBudgetBill).map((d) => d.dok_id)).toEqual(['HC031', 'HC031d3', 'HC0399']);
    expect(
      isBudgetBill({
        dok_id: 'x',
        doktyp: 'prop',
        rm: '2024/25',
        beteckning: '100',
        titel: '2025 års ekonomiska vårproposition',
      }),
    ).toBe(true);
    // a betänkande or an ordinary bill numbered 1 in a year with no budget title is not one
    expect(isBudgetBill({ ...docs[0]!, doktyp: 'bet' })).toBe(false);
    expect(isBudgetBill({ ...docs[0]!, titel: 'Något annat' })).toBe(false);
  });
});

describe('lawsInScope', () => {
  const sfs = {
    laws: {
      'sfs-2024-1': law('2024:1', ['HC031d3']),
      'sfs-2024-2': law('2024:2', ['HC0350']),
      'sfs-2024-3': law('2024:3', ['HC0350', 'HC0399']),
    },
  };
  it('picks budget laws, laws of unlinked propositions, or both', () => {
    const linked = new Set(['HC0350']);
    expect(lawsInScope(sfs, docs, linked, 'budget')).toEqual(['sfs-2024-1', 'sfs-2024-3']);
    expect(lawsInScope(sfs, docs, linked, 'unlinked')).toEqual(['sfs-2024-1']);
    expect(lawsInScope(sfs, docs, new Set(), 'unlinked')).toEqual([
      'sfs-2024-1',
      'sfs-2024-2',
      'sfs-2024-3',
    ]);
    expect(lawsInScope(sfs, docs, linked, 'all-outside')).toEqual(['sfs-2024-1', 'sfs-2024-3']);
  });
});

describe('sfsPdfUrl', () => {
  it('resolves the relative PDF link of the act page', () => {
    const html = '<a href="../sites/default/files/sfs/2022-12/SFS2022-1847.pdf">pdf</a>';
    expect(sfsPdfUrl(html, 'https://svenskforfattningssamling.se/doc/20221847.html')).toBe(
      'https://svenskforfattningssamling.se/sites/default/files/sfs/2022-12/SFS2022-1847.pdf',
    );
    expect(sfsPdfUrl('<p>no link</p>', 'https://x/doc/1.html')).toBeNull();
  });
});

describe('lawTextFromPages', () => {
  it('collapses whitespace and drops empty pages', () => {
    expect(lawTextFromPages(['a\n  b', '  ', 'c'])).toBe('a b\nc');
  });
});

describe('keywordHits', () => {
  const text = 'en lärare har befogenhet att visa ut en elev. jobbskatteavdraget höjs.';
  it('matches every content word by its stem at a word start', () => {
    expect(keywordHits(text, 'lärares befogenheter')).toBe(true);
    expect(keywordHits(text, 'jobbskatteavdrag')).toBe(true);
    expect(keywordHits(text, 'lärares arbetstid')).toBe(false);
    // inside a word does not count
    expect(keywordHits('ett skatteavdrag', 'avdrag')).toBe(false);
    // a phrase of stop words only never matches
    expect(keywordHits(text, 'för')).toBe(false);
  });
});

describe('lawCandidates', () => {
  const laws = new Map([
    ['sfs-2024-1', { law: law('2024:1', ['HC031']), text: 'Jobbskatteavdraget höjs. Skatt.' }],
    ['sfs-2024-2', { law: law('2024:2', ['HC031']), text: 'Skatt på energi tas ut.' }],
  ]);
  const promises = [
    { id: 'p-jobb', keywords: ['jobbskatteavdrag', 'skatt'] },
    { id: 'p-skatt', keywords: ['skatt'] },
  ];
  it('proposes pairs on a specific keyword, never on a generic one', () => {
    expect(lawCandidates(promises, laws)).toEqual([
      { promise_id: 'p-jobb', law: 'sfs-2024-1', hits: ['jobbskatteavdrag'] },
    ]);
  });
  it('drops a keyword most of the laws contain', () => {
    const many = new Map(
      Array.from({ length: 5 }, (_, i) => [
        `sfs-2024-${i + 1}`,
        { law: law(`2024:${i + 1}`, ['HC031']), text: 'tillsyn' },
      ]),
    );
    // in 5 of 5 laws: above the floor of three laws, so never a hit
    expect(lawCandidates([{ id: 'p', keywords: ['tillsyn'] }], many)).toEqual([]);
    const few = new Map([...many].slice(0, 3));
    expect(lawCandidates([{ id: 'p', keywords: ['tillsyn'] }], few)).toHaveLength(3);
  });
  it('skips pairs already reached and honours minHits', () => {
    expect(lawCandidates(promises, laws, new Set(['p-jobb::sfs-2024-1']))).toEqual([]);
    expect(lawCandidates(promises, laws, new Set(), 3)).toEqual([]);
  });
});

describe('planOutsidePairs', () => {
  const sfs = { laws: { 'sfs-2024-1': law('2024:1', ['HC031d3']) } };
  it('maps budget documents to the main one, keeps legislative promises, dedupes', () => {
    const pairs = planOutsidePairs(
      [
        { promise_id: 'p-leg', law: 'sfs-2024-1' },
        { promise_id: 'p-leg', law: 'sfs-2024-1' },
        { promise_id: 'p-budget', law: 'sfs-2024-1' },
        { promise_id: 'p-leg', law: 'sfs-missing' },
      ],
      [
        { id: 'p-leg', type: 'legislative' },
        { id: 'p-budget', type: 'budget' },
      ],
      sfs,
      docs,
    );
    expect(pairs).toEqual([
      {
        id: 'p-leg::sfs-2024-1',
        promise_id: 'p-leg',
        sfs_key: 'sfs-2024-1',
        prop_ids: ['HC031'],
        bet_ids: ['HC01FiU1'],
        outside: true,
      },
    ]);
  });
});

describe('outside prompt and results', () => {
  const input = {
    promise: { title: 'T', description: 'D' },
    law: law('2024:1', ['HC031']),
    propTexts: [],
  };
  it('adds the SFS text only when given, so existing prompts are unchanged', () => {
    expect(buildPrompt(input)).not.toContain('SVENSK FÖRFATTNINGSSAMLING');
    expect(buildPrompt({ ...input, sfsText: 'Lagtext' })).toContain(
      'LAGENS EGEN TEXT I SVENSK FÖRFATTNINGSSAMLING (SFS 2024:1)\nLagtext',
    );
  });
  it('cuts a long SFS text and marks it', () => {
    expect(trimSfsText('abcdef', 3)).toBe('abc\n[... avkortat ...]');
    expect(trimSfsText('abc', 3)).toBe('abc');
  });
  it('marks outside results with the law propositions', () => {
    const pair = {
      id: 'p::sfs-2024-1',
      promise_id: 'p',
      sfs_key: 'sfs-2024-1',
      prop_ids: ['HC031'],
      bet_ids: [],
      outside: true as const,
    };
    const coverage = {
      coverage: 'full' as const,
      confidence: 'high' as const,
      covered_sv: 'x',
      missing_sv: '',
      reason: 'r',
    };
    const cache = { has: () => true, get: () => ({ coverage, tokens: 1 }), put: () => {} };
    const { results } = collectResults(
      [{ pair, key: 'k', prompt: '', estimated_cost_usd: 0 }],
      cache,
      { 'sfs-2024-1': law('2024:1', ['HC031']) },
    );
    expect(results[0]).toMatchObject({ outside: true, prop_ids: ['HC031'], label: 'full' });
    const { results: plain } = collectResults(
      [{ pair: { ...pair, outside: undefined }, key: 'k', prompt: '', estimated_cost_usd: 0 }],
      cache,
      { 'sfs-2024-1': law('2024:1', ['HC031']) },
    );
    expect(plain[0]).not.toHaveProperty('outside');
  });
});
