import { describe, expect, it } from 'vitest';
import {
  absenceWarnings,
  flatten,
  hasDelivery,
  hasStorablePair,
  isEmptyAnswer,
  perspectiveProblems,
  perspectivesJudge,
  PERSPECTIVES_INSTRUCTIONS,
  renderPerspectivesPrompt,
  toPerspectives,
  unflatten,
  type RawPerspectives,
  type RawSide,
} from './perspectives.ts';
import {
  executionAllowed,
  isOppositionOnly,
  ownActs,
  searchTerms,
  selectPassages,
  sourceExcerpt,
  type AnalysisContext,
} from './material.ts';
import type { Paragraph } from '../riksdag-text.ts';
import { promiseSchema } from '../schema.ts';
import { UNTRUSTED_DATA_RULE } from '../submission/untrusted.ts';

const promise = promiseSchema.parse({
  id: 'val2026-c-sank-elskatten',
  term: '2026-2030',
  title: 'Sänk elskatten',
  description: 'Elskatten ska sänkas för att dämpa elkostnaderna.',
  source: { id: 'valmanifest-2026-c', page: 2, quote: 'sänk elskatten' },
  parties: ['C'],
  roles: { C: 'government' },
  type: 'legislative',
  area: 'Ekonomi och skatter',
  keywords: ['elskatt', 'energiskatt'],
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
      note: null,
    },
  ],
});

const DOC_TEXT =
  'Naturskyddsföreningen och Statens energimyndighet avstyrker förslaget. Båda dessa nämner elskattens betydelse för att nå målen om energieffektivisering.\nSkattesatsen på energiskatt på el sänks till 36,0 öre per kilowattimme från den 1 februari 2027.';
const PAGES = [
  'Framsida',
  'Sänk kostnaderna på el. Bromsa höjningarna av elnätsavgifterna och sänk elskatten nu.',
];

const ctx = (termRunning = true): AnalysisContext => ({
  promise,
  termRunning,
  source: {
    id: 'valmanifest-2026-c',
    title: 'Valmanifest',
    pages: PAGES,
    excerpt: sourceExcerpt(PAGES, 2),
  },
  agreementNotes: [],
  documents: [
    {
      id: 'HE0334',
      kind: 'prop',
      label: 'Prop. 2026/27:34',
      fullText: DOC_TEXT,
      passages: DOC_TEXT,
    },
  ],
});

const TEXT =
  'Regeringen skriver i propositionen att elpriserna är höga, och flera remissinstanser välkomnar en lägre skatt eftersom den sänker kostnaderna för hushåll och företag i hela landet.';
const side = (over: Partial<RawSide> = {}): RawSide => ({
  text: TEXT,
  quote_text: '',
  quote_source: '',
  quote_by: '',
  ...over,
});
const none = side({ text: '' });
const raw = (over: Partial<RawPerspectives> = {}): RawPerspectives => ({
  promise_positive: side(),
  promise_negative: side(),
  execution_positive: side(),
  execution_negative: none,
  net_change: 'not_applicable',
  notes: '',
  ...over,
});
const docQuote = {
  quote_text:
    'Naturskyddsföreningen och Statens energimyndighet avstyrker förslaget. Båda dessa nämner elskattens betydelse',
  quote_source: 'HE0334',
  quote_by: 'Remissinstanser enligt propositionen',
};

function para(index: number, text: string, over: Partial<Paragraph> = {}): Paragraph {
  return {
    text,
    heading: false,
    index,
    section: '',
    anslag: null,
    speaker: { kind: 'government', parties: [], label: 'Regeringen' },
    ...over,
  };
}

describe('searchTerms', () => {
  it('takes keywords and title words, shortened to prefixes, without stop words', () => {
    const terms = searchTerms(promise);
    expect(terms).toContain('elskatt');
    expect(terms).toContain('energis');
    expect(terms).not.toContain('för');
  });
});

describe('selectPassages', () => {
  it('keeps a short document whole, labelled with its speaker', () => {
    const out = selectPassages(
      [para(0, 'Regeringen föreslår att elskatten sänks till 36,0 öre.')],
      ['elskatt'],
    );
    expect(out).toBe('[Regeringen] Regeringen föreslår att elskatten sänks till 36,0 öre.');
  });

  it('picks matching paragraphs of a long document, in document order, preferring dissent', () => {
    const filler = 'Annan fråga om helt andra saker som inte rör det här löftet alls. '.repeat(20);
    const paras = [
      para(0, `Elskatten nämns här i en lång text. ${filler}`),
      para(1, filler),
      para(2, `Reservationen vill inte sänka elskatten. ${filler}`, {
        speaker: { kind: 'reservation', parties: ['V'], label: 'Reservation (V)' },
      }),
    ];
    const out = selectPassages(paras, ['elskatt'], 1500);
    expect(out).toContain('[Reservation (V)]');
    expect(out).not.toContain('Elskatten nämns här');
    const both = selectPassages(paras, ['elskatt'], 4000).split('\n');
    expect(both).toHaveLength(2);
    expect(both[0]).toMatch(/^\[Regeringen\] Elskatten/);
  });

  it("keeps every proposal of a long document's summary (hemsida-e5jq)", () => {
    const filler = 'Åldersgränsen för sociala medier skyddar barn enligt utredningen. '.repeat(20);
    const paras = [
      para(0, 'Utredningen föreslår en åldersgräns på 15 år för sociala medier.', {
        section: 'Sammanfattning',
      }),
      para(1, `Vårdnadshavare föreslås inte kunna samtycka till barnets tillgång. ${filler}`, {
        section: 'Sammanfattning',
      }),
      ...Array.from({ length: 10 }, (_, i) =>
        para(2 + i, `Åldersgränsen och sociala medier och barn. ${filler}`, {
          section: '12 Överväganden',
        }),
      ),
    ];
    const out = selectPassages(paras, ['åldersg', 'sociala', 'barn'], 4000);
    expect(out).toContain('Vårdnadshavare föreslås inte kunna samtycka');
    expect(out).toContain('Utredningen föreslår en åldersgräns');
    expect(out.length).toBeLessThan(4600);
  });

  it('spreads the ranked paragraphs over sections', () => {
    const filler = 'Elskatten diskuteras här på ett allmänt sätt i texten. '.repeat(12);
    const paras = [
      ...Array.from({ length: 6 }, (_, i) =>
        para(i, `Elskatten och elskatten. ${filler}`, { section: '3 Inledning' }),
      ),
      para(6, `Elskatten. ${filler}`, { section: '5 Förslag' }),
    ];
    const out = selectPassages(paras, ['elskatt'], 2200);
    expect(out).toContain('5 Förslag');
  });
});

describe('renderPerspectivesPrompt', () => {
  it('wraps document text as untrusted data and gives each source its id', () => {
    const prompt = renderPerspectivesPrompt(ctx());
    expect(prompt).toContain('<untrusted label="Prop. 2026/27:34, id HE0334">');
    expect(prompt).toContain('Källa, id valmanifest-2026-c');
    expect(prompt).toContain('Mandatperiod: 2026-2030 (pågår)');
    expect(PERSPECTIVES_INSTRUCTIONS).toContain(UNTRUSTED_DATA_RULE);
  });
});

describe('perspectiveProblems', () => {
  it('accepts a clean answer', () => {
    expect(perspectiveProblems(raw(), ctx())).toEqual([]);
  });

  it('rejects a negative that faults time during a running term, but not after it', () => {
    const r = raw({ execution_negative: side({ text: `${TEXT} Det är ännu bara ett förslag.` }) });
    expect(perspectiveProblems(r, ctx()).map((p) => p.side)).toEqual(['execution_negative']);
    expect(perspectiveProblems(r, ctx(false))).toEqual([]);
  });

  it('rejects a negative that faults the start date during a running term', () => {
    for (const extra of [
      'Sänkningen börjar gälla den 1 februari 2027, inte vid årsskiftet.',
      'Lagen träder i kraft först 2028.',
      'Reglerna gäller inte förrän i juli.',
    ]) {
      const r = raw({ execution_negative: side({ text: `${TEXT} ${extra}` }) });
      const problems = perspectiveProblems(r, ctx());
      expect(
        problems.some((p) => p.side === 'execution_negative' && /faults time/.test(p.problem)),
      ).toBe(true);
      expect(perspectiveProblems(r, ctx(false)).some((p) => /faults time/.test(p.problem))).toBe(
        false,
      );
    }
    // A positive may say when a measure starts.
    const pos = raw({
      execution_positive: side({ text: `${TEXT} Sänkningen börjar gälla den 1 februari 2027.` }),
    });
    expect(perspectiveProblems(pos, ctx())).toEqual([]);
  });

  it('rejects an execution pair for an opposition party that has not acted itself', () => {
    const opp = { ...ctx(), opposition: { acts: [] } };
    expect(executionAllowed(opp)).toBe(false);
    expect(perspectiveProblems(raw(), opp).map((p) => p.side)).toEqual(['execution_positive']);
    const acted = { ...ctx(), opposition: { acts: ['Reservation (C) i Bet. 2026/27:NU3'] } };
    expect(executionAllowed(acted)).toBe(true);
    expect(perspectiveProblems(raw(), acted)).toEqual([]);
    expect(renderPerspectivesPrompt(opp)).toContain('Lämna paret "Om genomförandet" helt tomt');
    expect(renderPerspectivesPrompt(acted)).toContain('Reservation (C) i Bet. 2026/27:NU3');
  });

  it('rejects calling a measure "an inquiry, not a law" during a running term', () => {
    const r = raw({
      execution_negative: side({ text: `${TEXT} Det är en utredning, inte en straffskärpning.` }),
    });
    expect(perspectiveProblems(r, ctx()).some((p) => /faults time/.test(p.problem))).toBe(true);
  });

  it('rejects an unquoted claim in the execution pair that something is missing', () => {
    const r = raw({
      execution_negative: side({ text: `${TEXT} Stödet till föräldrar berörs inte i direktivet.` }),
    });
    expect(perspectiveProblems(r, ctx())[0]?.problem).toMatch(/missing without a quote/);
  });

  it('rejects text about the material itself', () => {
    const r = raw({
      execution_negative: side({ text: `${TEXT} Mer framgår av de utdrag som finns.` }),
    });
    expect(perspectiveProblems(r, ctx()).some((p) => /material/.test(p.problem))).toBe(true);
  });

  it('verifies quotes verbatim against the cited document and the source', () => {
    const ok = raw({
      promise_positive: side({
        quote_text:
          'Sänk kostnaderna på el. Bromsa höjningarna av elnätsavgifterna och sänk elskatten nu.',
        quote_source: 'valmanifest-2026-c',
        quote_by: 'Partiets valmanifest',
      }),
      promise_negative: side(docQuote),
    });
    expect(perspectiveProblems(ok, ctx())).toEqual([]);
    const changed = raw({
      promise_positive: side({
        ...docQuote,
        quote_text: docQuote.quote_text.replace('avstyrker', 'tillstyrker'),
      }),
      promise_negative: side(docQuote),
    });
    expect(perspectiveProblems(changed, ctx())[0]?.problem).toMatch(/not verbatim/);
    const elsewhere = raw({
      promise_positive: side({ ...docQuote, quote_source: 'HE01FiU1' }),
      promise_negative: side(docQuote),
    });
    expect(perspectiveProblems(elsewhere, ctx())[0]?.problem).toMatch(/not in the material/);
  });

  it('wants quotes on both sides of a pair or on neither', () => {
    const r = raw({ promise_positive: side(docQuote) });
    expect(perspectiveProblems(r, ctx())[0]?.problem).toMatch(/one side only/);
  });

  it('rejects verdict words and document ids, and tells an all-empty answer apart', () => {
    expect(
      perspectiveProblems(
        raw({ promise_positive: side({ text: `${TEXT} Löftet är uppfyllt.` }) }),
        ctx(),
      ),
    ).toHaveLength(1);
    expect(
      perspectiveProblems(raw({ promise_positive: side({ text: `${TEXT} Se HE0334.` }) }), ctx()),
    ).toHaveLength(1);
    const blank = raw({ promise_positive: none, promise_negative: none, execution_positive: none });
    expect(perspectiveProblems(blank, ctx())).toEqual([]);
    expect(isEmptyAnswer(blank)).toBe(true);
    expect(isEmptyAnswer(raw())).toBe(false);
  });
});

describe('opposition acts', () => {
  const opposition = { ...promise, roles: { C: 'opposition' as const } };
  const doc = (kind: string, paragraphs: Paragraph[], relevance = 'partial') => ({
    kind,
    designation: 'Bet. 2026/27:NU3',
    relevance,
    paragraphs,
  });
  const reservation = (parties: string[], text: string) =>
    para(0, text, {
      speaker: { kind: 'reservation', parties, label: `Reservation (${parties.join(', ')})` },
    });

  it('tells opposition-only promises apart', () => {
    expect(isOppositionOnly(promise)).toBe(false);
    expect(isOppositionOnly(opposition)).toBe(true);
  });

  it("finds the party's own reservation on the promise, a linked motion, and nothing else", () => {
    expect(
      ownActs(opposition, [doc('bet', [reservation(['C'], 'Elskatten bör sänkas mer.')])]),
    ).toEqual(['Reservation (C) i Bet. 2026/27:NU3']);
    expect(
      ownActs(opposition, [doc('bet', [reservation(['V'], 'Elskatten bör sänkas mer.')])]),
    ).toEqual([]);
    expect(ownActs(opposition, [doc('bet', [reservation(['C'], 'Om något helt annat.')])])).toEqual(
      [],
    );
    expect(ownActs(opposition, [doc('bet', [para(0, 'Regeringen sänker elskatten.')])])).toEqual(
      [],
    );
    const statement = para(0, 'Elskatten bör sänkas mer.', {
      speaker: { kind: 'special_statement', parties: ['C'], label: 'Särskilt yttrande (C)' },
    });
    expect(ownActs(opposition, [doc('bet', [statement])])).toEqual([]);
    expect(ownActs(opposition, [doc('mot', [])])).toEqual(['motion Bet. 2026/27:NU3']);
    expect(ownActs(opposition, [doc('mot', [], 'contradicts')])).toEqual([]);
  });

  it('needs a proposal on one of the keywords, not a shared title word', () => {
    const mp = {
      ...opposition,
      parties: ['MP' as const],
      roles: { MP: 'opposition' as const },
      title: 'Höga straff för sexualbrott och andra brott som allvarligt kränker människor',
      keywords: ['sexualbrott', 'straffskalor'],
    };
    const heading = (text: string) =>
      para(0, text, {
        section: 'Skydd och stöd till offer för människohandel, punkt 2 (V, MP)',
        speaker: { kind: 'reservation', parties: ['V', 'MP'], label: 'Reservation (V, MP)' },
      });
    // Heading and signatures only: "människohandel" shares a stem with the title, nothing more.
    expect(
      ownActs(mp, [
        doc('bet', [
          heading('Skydd och stöd till offer för människohandel, punkt 2 (V, MP)'),
          heading('av Tobias Smedberg (V) och Ulrika Westerlund (MP).'),
        ]),
      ]),
    ).toEqual([]);
    // A keyword without a proposal is a view, not an act.
    expect(ownActs(mp, [doc('bet', [heading('Sexualbrott är allvarliga brott.')])])).toEqual([]);
    expect(
      ownActs(mp, [
        doc('bet', [
          heading('Skydd och stöd, punkt 2 (V, MP)'),
          heading('Regeringen bör skärpa straffskalorna för sexualbrott.'),
        ]),
      ]),
    ).toEqual(['Reservation (V, MP) i Bet. 2026/27:NU3']);
  });
});

describe('the new side rules', () => {
  const dated = (date: string): AnalysisContext => ({
    ...ctx(),
    promiseDate: '2026-09-01',
    promise: {
      ...promise,
      evidence: [{ ...promise.evidence[0]!, date } as (typeof promise.evidence)[number]],
    },
  });
  const quoted = (text: string) =>
    side({
      text,
      quote_text:
        'Naturskyddsföreningen och Statens energimyndighet avstyrker förslaget. Båda dessa nämner elskattens betydelse',
      quote_source: 'HE0334',
      quote_by: 'Regeringen i propositionen',
    });

  it('keeps each side to three sentences', () => {
    const long =
      'Regeringen skriver det. Utskottet håller med. Partiet vill mer. Remissinstanser tvekar.';
    expect(
      perspectiveProblems(raw({ execution_positive: side({ text: `${long} ${TEXT}` }) }), ctx())
        .map((p) => p.problem)
        .join(' '),
    ).toMatch(/sentences/);
  });

  it('does not credit a step from before the promise', () => {
    const early = raw({
      execution_positive: side({ text: `I december 2025 beslutade regeringen om pengar. ${TEXT}` }),
    });
    expect(
      perspectiveProblems(early, dated('2026-12-21'))
        .map((p) => p.problem)
        .join(' '),
    ).toMatch(/from 2025, before the promise/);
    const both = raw({
      promise_positive: quoted(TEXT),
      promise_negative: quoted(TEXT),
      execution_positive: quoted(TEXT),
      execution_negative: quoted(TEXT),
    });
    expect(
      perspectiveProblems(both, dated('2025-12-01'))
        .map((p) => p.problem)
        .join(' '),
    ).toMatch(/before the promise as delivery/);
    expect(perspectiveProblems(both, dated('2026-12-21'))).toEqual([]);
  });

  it('applies the starting point to the execution pair once a call found no change', () => {
    const cut = raw({
      execution_positive: side({
        text: 'Regeringen föreslår i propositionen att skatten sänks till 36,0 öre per kilowattimme från den 1 februari 2027, och hushållen betalar då mindre för elen.',
      }),
    });
    expect(perspectiveProblems(cut, ctx())).toEqual([]);
    expect(
      perspectiveProblems(cut, { ...ctx(), netChange: 'none' })
        .map((p) => p.problem)
        .join(' '),
    ).toMatch(/compared with what|same as when the promise was made/);
    expect(perspectiveProblems({ ...cut, net_change: 'none' }, ctx()).length).toBeGreaterThan(0);
  });
});

describe('the positive execution side', () => {
  const NEGATIVE =
    'Regeringen föreslår i propositionen 36,0 öre per kilowattimme, jämfört med den uppräknade nivån, och det är samma nivå som när löftet gavs, så skatten ändras inte jämfört med det läget.';

  it('is left out when the level does not move from the starting point', () => {
    const withPositive = raw({ execution_negative: side({ text: NEGATIVE }) });
    for (const [r, c] of [
      [{ ...withPositive, net_change: 'none' }, ctx()],
      [withPositive, { ...ctx(), netChange: 'none' as const }],
    ] as const) {
      expect(
        perspectiveProblems(r, c)
          .filter((p) => p.side === 'execution_positive')
          .map((p) => p.problem)
          .join(' '),
      ).toMatch(/net_change is none: .*leave execution_positive empty/);
    }
    expect(renderPerspectivesPrompt({ ...ctx(), netChange: 'none' })).toMatch(
      /lämna execution_positive tom/,
    );
    expect(PERSPECTIVES_INSTRUCTIONS).toMatch(
      /Är net_change "none"[^\n]*positiva sidan om genomförandet tom/,
    );
  });

  it('stores the negative side alone, which the schema accepts', () => {
    const r = raw({
      execution_positive: none,
      execution_negative: side({ text: NEGATIVE }),
      net_change: 'none',
    });
    expect(perspectiveProblems(r, ctx())).toEqual([]);
    const stored = toPerspectives(r);
    expect(stored?.execution).toEqual({ negative: { text: NEGATIVE } });
  });

  it('is left out when the only new document gives an inquiry more time', () => {
    const title =
      'Tilläggsdirektiv till Utredningen om en åldersgräns på sociala medier (S 2025:11)';
    const text = `Dir. 2026:123 ${title} 2026-10-22\nFörlängd tid för uppdraget\nUtredningstiden förlängs. Uppdraget ska i stället redovisas senast den 31 december 2026.`;
    const p = promiseSchema.parse({
      ...promise,
      evidence: [
        {
          kind: 'dir',
          dok_id: 'HEB1123',
          designation: 'Dir. 2026:123',
          title,
          date: '2026-10-22',
          url: 'https://data.riksdagen.se/dokument/HEB1123.html',
          relevance: 'partial',
          note: null,
        },
      ],
    });
    const c: AnalysisContext = {
      ...ctx(),
      promise: p,
      documents: [
        { id: 'HEB1123', kind: 'dir', label: 'Dir. 2026:123', fullText: text, passages: text },
      ],
    };
    expect(hasDelivery(c)).toBe(false);
    expect(hasDelivery(ctx())).toBe(true);
    expect(
      perspectiveProblems(raw(), c)
        .map((x) => x.problem)
        .join(' '),
    ).toMatch(/a deadline extension is not delivery/);
    expect(renderPerspectivesPrompt(c)).toMatch(/Inget dokument efter löftet levererar/);
    expect(perspectiveProblems(raw({ execution_positive: none }), c)).toEqual([]);
  });
});

describe('absenceWarnings', () => {
  it('flags an unquoted claim that something is missing in the promise pair', () => {
    const r = raw({
      promise_negative: side({ text: `${TEXT} Höjningen nämns inte i propositionen.` }),
    });
    expect(absenceWarnings(r).map((w) => w.side)).toEqual(['promise_negative']);
  });
});

describe('toPerspectives', () => {
  it('builds a section and drops empty sides', () => {
    const rec = toPerspectives(raw());
    expect(rec?.by).toBe('ai');
    expect(rec?.execution).toEqual({ positive: { text: TEXT } });
  });

  it('leaves out a promise pair with only one side', () => {
    const rec = toPerspectives(raw({ promise_negative: none }));
    expect(rec?.promise).toBeUndefined();
    expect(rec?.execution?.positive?.text).toBe(TEXT);
  });

  it('drops the execution pair when it is not allowed, and says when nothing is left', () => {
    const rec = toPerspectives(raw(), { execution: false });
    expect(rec?.execution).toBeUndefined();
    expect(rec?.promise).toBeDefined();
    const onlyExecution = raw({ promise_negative: none });
    expect(hasStorablePair(onlyExecution)).toBe(true);
    expect(hasStorablePair(onlyExecution, false)).toBe(false);
    expect(toPerspectives(onlyExecution, { execution: false })).toBeUndefined();
  });

  it('carries a verified quote with its attribution', () => {
    const rec = toPerspectives(
      raw({ promise_positive: side(docQuote), promise_negative: side(docQuote) }),
    );
    expect(rec?.promise?.positive?.quote).toEqual({
      text: docQuote.quote_text,
      source: 'HE0334',
      by: docQuote.quote_by,
    });
  });
});

describe('flat output', () => {
  it('round-trips and the fake judge returns a usable answer', async () => {
    expect(unflatten(flatten(raw()))).toEqual(raw());
    const judge = perspectivesJudge.createFakeJudge();
    const res = await judge.judge({
      instructions: PERSPECTIVES_INSTRUCTIONS,
      context: { prompt: 'x' },
    });
    expect(perspectiveProblems(unflatten(res.output), ctx())).toEqual([]);
  });

  it('refuses an API key for the local-login judge', () => {
    expect(() => perspectivesJudge.createJudge('claude', 'm', { ANTHROPIC_API_KEY: 'k' })).toThrow(
      /local subscription login/,
    );
  });
});
