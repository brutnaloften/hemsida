import { describe, expect, it } from 'vitest';
import {
  CUT_MARKER,
  excerptLawText,
  isBudgetBill,
  isCancelledAct,
  issuedDatesOfUndated,
  issuedOn,
  startLeftToGovernment,
  isRepealOnly,
  keywordHits,
  lawCandidates,
  lawsInScope,
  lawTextFromPages,
  predatesTerm,
  promiseTermStems,
  repealDateFromText,
  sfsPdfUrl,
  termStartYear,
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
    expect(lawsInScope(sfs, docs, linked, 'budget', 2022)).toEqual(['sfs-2024-1', 'sfs-2024-3']);
    expect(lawsInScope(sfs, docs, linked, 'unlinked', 2022)).toEqual(['sfs-2024-1']);
    expect(lawsInScope(sfs, docs, new Set(), 'unlinked', 2022)).toEqual([
      'sfs-2024-1',
      'sfs-2024-2',
      'sfs-2024-3',
    ]);
    expect(lawsInScope(sfs, docs, linked, 'all-outside', 2022)).toEqual([
      'sfs-2024-1',
      'sfs-2024-3',
    ]);
  });
  it('leaves out acts from before the term, which a law of the term only repeals', () => {
    const withOld = {
      laws: { ...sfs.laws, 'sfs-1921-628': law('1921:628', ['HC0399']) },
    };
    expect(lawsInScope(withOld, docs, new Set(), 'all-outside', 2022)).not.toContain(
      'sfs-1921-628',
    );
    expect(lawsInScope(withOld, docs, new Set(), 'all-outside', 1920)).toContain('sfs-1921-628');
  });
});

describe('termStartYear and predatesTerm', () => {
  it('reads the first year of a term and compares the SFS year with it', () => {
    expect(termStartYear('2018-2022')).toBe(2018);
    expect(() => termStartYear('2018')).toThrow();
    expect(predatesTerm({ sfs: '1985:706' }, 2018)).toBe(true);
    expect(predatesTerm({ sfs: '2017:1200' }, 2018)).toBe(true);
    // an act from the election year itself may belong to the new Riksdag
    expect(predatesTerm({ sfs: '2018:1951' }, 2018)).toBe(false);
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
  it('also takes the regulations/ folder some republished acts use', () => {
    const html = '<a href="../sites/default/files/regulations/2024-10/SFS2022-607.pdf">pdf</a>';
    expect(sfsPdfUrl(html, 'https://svenskforfattningssamling.se/doc/2022607.html')).toBe(
      'https://svenskforfattningssamling.se/sites/default/files/regulations/2024-10/SFS2022-607.pdf',
    );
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

describe('excerptLawText (hemsida-m4hj)', () => {
  const filler = (n: number, word = 'prisbasbelopp') =>
    Array.from({ length: n }, () => word).join(' ');
  const long =
    'Lag om ändring i inkomstskattelagen dels att 65 kap. 5 § ska ha följande lydelse. ' +
    filler(1500) +
    ' 65 kap. 5 § Den statliga inkomstskatten är 20 procent av den del som överstiger skiktgränsen. ' +
    filler(1500) +
    ' Denna lag träder i kraft den 1 januari 2020.';

  it('returns a text that fits unchanged', () => {
    expect(excerptLawText('kort lagtext', ['skiktg'], 100)).toBe('kort lagtext');
  });
  it('keeps the old head cut when no promise term occurs past the head', () => {
    expect(excerptLawText(long, ['uppskov'], 2000)).toBe(long.slice(0, 2000) + '\n' + CUT_MARKER);
    expect(trimSfsText(long, 2000)).toBe(long.slice(0, 2000) + '\n' + CUT_MARKER);
  });
  it('keeps the paragraph with the promise terms that a head cut loses', () => {
    expect(long.slice(0, 6000)).not.toContain('skiktgränsen');
    const out = excerptLawText(long, promiseTermStems(['skiktgräns', 'värnskatt']), 6000);
    expect(out).toContain('20 procent av den del som överstiger skiktgränsen');
    expect(out.startsWith('Lag om ändring i inkomstskattelagen')).toBe(true);
    expect(out).toContain('träder i kraft den 1 januari 2020.');
    expect(out).toContain(CUT_MARKER);
    expect(out.length).toBeLessThan(6000 + 3 * (CUT_MARKER.length + 2));
  });
  it('prefers the window with the most distinct terms when the budget is short', () => {
    const text =
      'Rubrik. ' +
      filler(400) +
      ' ENSAM uppskov. ' +
      filler(400) +
      ' BÅDA uppskov och schablonintäkt. ' +
      filler(400) +
      ' Slut.';
    const out = excerptLawText(text, promiseTermStems(['uppskov', 'schablonintäkt']), 2400);
    expect(out).toContain('BÅDA uppskov och schablonintäkt');
    expect(out).not.toContain('ENSAM');
  });
  it('builds stems from keywords and title without generic words', () => {
    expect(promiseTermStems(['Skatt på uppskov', 'Sänkt uppskovsränta'])).toEqual([
      'sänkt',
      'uppsk',
      'uppskovsrän',
    ]);
  });
});

describe('repeal-only acts (hemsida-8xp4)', () => {
  it('recognises a pure repeal by its Omfattning', () => {
    expect(isRepealOnly('upph. 17 kap. 6 a §')).toBe(true);
    expect(isRepealOnly('upph.')).toBe(true);
    expect(isRepealOnly('upph. 5 kap. 6 §, rubr. närmast före 5 kap. 6 §')).toBe(true);
    expect(isRepealOnly('upph. 9 kap.; ändr. 1 kap. 3 §')).toBe(false);
    expect(isRepealOnly('upph. p 13 ikrafttr.- och övergångsbest.')).toBe(false);
    expect(isRepealOnly('ändr. 1 §')).toBe(false);
    expect(isRepealOnly('utgår genom 2023:412')).toBe(false);
    expect(isRepealOnly(null)).toBe(false);
  });

  it('reads the day the repeal takes effect from the act text', () => {
    // SFS 2023:866, as fetch-sfs-text extracts it (footnote digits glued to words).
    expect(
      repealDateFromText(
        'Enligt riksdagens beslut1 föreskrivs att 17 kap. 6 a § miljöbalken2 ska upphöra att gälla vid utgången av december 2023. På regeringens vägnar',
      ),
    ).toBe('2024-01-01');
    expect(repealDateFromText('ska upphöra att gälla vid utgången av juni 2026.')).toBe(
      '2026-07-01',
    );
    expect(repealDateFromText('ska upphöra att gälla vid utgången av 2024.')).toBe('2025-01-01');
    expect(repealDateFromText('ska upphöra att gälla vid utgången av den 7 november 2024.')).toBe(
      '2024-11-08',
    );
    expect(repealDateFromText('ska upphöra att gälla vid utgången av den 31 december 2023.')).toBe(
      '2024-01-01',
    );
    expect(repealDateFromText('ska upphöra att gälla den 10 sep- tember 2031.')).toBe('2031-09-10');
    // Two dates: the earliest, as in the register's Ikraft.
    expect(
      repealDateFromText(
        '1 § ska upphöra att gälla den 1 juli 2025 och 2 § ska upphöra att gälla vid utgången av mars 2025.',
      ),
    ).toBe('2025-04-01');
  });

  it('gives null when the text names no date', () => {
    expect(
      repealDateFromText(
        'föreskrivs att 61 b § ska upphöra att gälla. Denna lag träder i kraft den dag som regeringen bestämmer.',
      ),
    ).toBeNull();
    expect(repealDateFromText('Denna lag träder i kraft den 1 januari 2024.')).toBeNull();
  });
});

describe('issue dates of undated laws (hemsida-29jr)', () => {
  it('reads "Utfärdad den" from the law text', () => {
    expect(issuedOn('Lag om ändring i brottsbalken Utfärdad den 20 augusti 2026 Enligt')).toBe(
      '2026-08-20',
    );
    expect(issuedOn('ingen sådan rad')).toBeUndefined();
  });

  it('knows a law whose start the government decides', () => {
    expect(
      startLeftToGovernment('1. Denna lag träder i kraft den dag som regeringen bestämmer.'),
    ).toBe(true);
    expect(startLeftToGovernment('ska upphöra att gälla den dag regeringen bestämmer')).toBe(true);
    expect(startLeftToGovernment('Denna lag träder i kraft den 1 juli 2023.')).toBe(false);
  });

  it('knows a cancelled act from its Omfattning', () => {
    expect(isCancelledAct('utgår genom 2021:1245')).toBe(true);
    expect(isCancelledAct('ändr. 1 kap. 3 §')).toBe(false);
    expect(isCancelledAct(null)).toBe(false);
  });

  it('dates only undated laws whose text has an issue date', () => {
    const gov = 'Denna lag träder i kraft den dag som rege- ringen bestämmer.';
    const texts: Record<string, string> = {
      a: `Utfärdad den 1 december 2022 ${gov}`,
      b: `Utfärdad den 2 december 2022 ${gov}`,
      c: `ingen rad ${gov}`,
      // An amendment of an amending act follows that act: not a law whose start is unset.
      d: 'Utfärdad den 3 december 2022 i stället för lydelsen enligt lagen (2022:887)',
      e: `Utfärdad den 4 december 2022 ${gov}`,
      f: `Utfärdad den 5 december 2022 ${gov}`,
    };
    expect(
      issuedDatesOfUndated(
        {
          a: { ikraft: null, omfattning: 'ändr. 2 §' },
          b: { ikraft: '2023-01-01', omfattning: null },
          c: { ikraft: null, omfattning: null },
          d: { ikraft: null, omfattning: null },
          // The government has set its start by an ikraftträdandeförordning.
          e: { ikraft: null, omfattning: 'upph.', start_set_by: ['2023:5'] },
          // It rewrites another act's in-force provision and quotes that act's start rule.
          f: { ikraft: null, omfattning: 'ändr. p 1 ikrafttr. till 2022:394' },
        },
        (k) => texts[k] ?? null,
      ),
    ).toEqual({ a: '2022-12-01' });
  });
});
