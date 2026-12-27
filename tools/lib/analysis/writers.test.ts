import { describe, expect, it } from 'vitest';
import {
  commonProblems,
  conclusionFirstProblems,
  containsNumber,
  remainingLineProblems,
  numbersIn,
  retryPrompt,
  startingPointProblems,
  unsupportedNumbers,
  yearsIn,
} from './checks.ts';
import { impactPassages, isDeadlineOnlyDirective, type AnalysisContext } from './material.ts';
import {
  flattenOverview,
  overviewJudge,
  overviewProblems,
  OVERVIEW_INSTRUCTIONS,
  renderOverviewPrompt,
  toOverviewSections,
  unflattenOverview,
  type RawOverview,
} from './overview.ts';
import {
  flattenProgress,
  progressAllowed,
  progressJudge,
  progressListsPossible,
  progressProblems,
  PROGRESS_INSTRUCTIONS,
  renderProgressPrompt,
  toProgress,
  unflattenProgress,
  withOmission,
  withoutSourceCites,
  type RawProgress,
} from './progress.ts';
import {
  applyScreen,
  ideologyScreenJudge,
  IDEOLOGY_SCREEN_INSTRUCTIONS,
  renderScreenPrompt,
  SCREEN_FAULTS,
  screenProblems,
  unflattenScreen,
} from './ideology-screen.ts';
import {
  applyDividedScreen,
  askedTraditions,
  dividedProblems,
  renderDividedPrompt,
  renderDividedScreenPrompt,
  toDividedNotes,
  unflattenDivided,
  unflattenDividedScreen,
  unreadTraditions,
  withDividedNotes,
} from './divided.ts';
import type { Paragraph } from '../riksdag-text.ts';
import { isCurrent, promiseSchema } from '../schema.ts';
import { UNTRUSTED_DATA_RULE } from '../submission/untrusted.ts';

const promise = promiseSchema.parse({
  id: 'val2026-c-sank-elskatten',
  term: '2026-2030',
  title: 'Sänk elskatten',
  description: 'Elskatten ska sänkas.',
  source: { id: 'valmanifest-2026-c', page: 1, quote: 'sänk elskatten' },
  parties: ['C'],
  roles: { C: 'government' },
  type: 'legislative',
  area: 'Ekonomi och skatter',
  keywords: ['elskatt'],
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
    {
      kind: 'bet',
      dok_id: 'HE01SkU5',
      designation: 'Bet. 2026/27:SkU5',
      title: 'Höjd skatt',
      date: '2026-12-22',
      url: 'https://data.riksdagen.se/dokument/HE01SkU5.html',
      relevance: 'contradicts',
      note: null,
    },
  ],
});

/** The same promise with a Riksdag decision (a betänkande) that delivers part of it. */
const withDecided = promiseSchema.parse({
  ...promise,
  evidence: [
    ...promise.evidence,
    {
      kind: 'bet',
      dok_id: 'HE01SkU1',
      designation: 'Bet. 2026/27:SkU1',
      title: 'Sänkt skatt',
      date: '2026-12-23',
      url: 'https://data.riksdagen.se/dokument/HE01SkU1.html',
      relevance: 'partial',
      note: null,
    },
  ],
});
const DECIDED_DONE = {
  text: 'Riksdagen har beslutat om en lägre skatt för en del av hushållen.',
  cites: ['HE01SkU1'],
};

const PROP_TEXT =
  'Energiskatten på el är 36,0 öre per kilowattimme 2026 och blir 36,2 öre 2027 efter uppräkningen. Regeringen föreslår att skatten sätts till 36,0 öre per kilowattimme från den 1 februari 2027. Förslaget minskar skatteintäkterna med 0,15 miljarder kronor 2027. Hushåll och företag får lägre elkostnader.';

const ctx = (over: Partial<AnalysisContext> = {}): AnalysisContext => ({
  promise,
  termRunning: true,
  source: {
    id: 'valmanifest-2026-c',
    title: 'Valmanifest',
    pages: ['Sänk elskatten nu.'],
    excerpt: '(s. 1) Sänk elskatten nu.',
  },
  agreementNotes: [],
  documents: [
    {
      id: 'HE0334',
      kind: 'prop',
      label: 'Prop. 2026/27:34',
      fullText: PROP_TEXT,
      passages: PROP_TEXT,
      impact: 'Förslaget minskar skatteintäkterna med 0,15 miljarder kronor 2027.',
    },
    {
      id: 'HE01SkU5',
      kind: 'bet',
      label: 'Bet. 2026/27:SkU5',
      fullText: 'Utskottet föreslår en höjning av skatten.',
      passages: 'Utskottet föreslår en höjning av skatten.',
    },
  ],
  ...over,
});

describe('the date of a betänkande (hemsida-ycuf)', () => {
  const render = (decided?: string) =>
    renderProgressPrompt(
      ctx({
        promise: withDecided,
        documents: [
          {
            id: 'HE01SkU1',
            kind: 'bet',
            label: 'Bet. 2026/27:SkU1',
            ...(decided ? { decided } : {}),
            fullText: 'Sänkt skatt.',
            passages: 'Sänkt skatt.',
          },
        ],
      }),
    );

  it('gives the writer the decision date next to the publication date', () => {
    expect(render('2027-01-13')).toContain('publicerat 2026-12-23, riksdagen beslutade 2027-01-13');
  });

  it('says the decision date is unknown when there is none', () => {
    expect(render()).toContain('publicerat 2026-12-23, beslutsdatum okänt');
  });
});

describe('number checks', () => {
  it('finds figures, folds thousands spaces and ignores ids', () => {
    expect(numbersIn('Skatten är 36,0 öre, 1 000 000 kr, se HE0334.')).toEqual(['36,0', '1000000']);
    expect(containsNumber('från 136,05 öre', '36,0')).toBe(false);
    expect(containsNumber('till 36,0 öre', '36,0')).toBe(true);
    expect(unsupportedNumbers('Skatten blir 35,5 öre från 1 april.', [PROP_TEXT])).toEqual([
      '35,5',
    ]);
  });

  it('reads Swedish number words as figures', () => {
    expect(numbersIn('Ett maxstraff på tolv års fängelse och tjugofem fall.')).toEqual([
      '12',
      '25',
    ]);
    expect(containsNumber('straffet är tolv år', '12')).toBe(true);
    expect(containsNumber('straffet är 12 år', '12')).toBe(true);
    expect(containsNumber('tolvhundra', '12')).toBe(false);
    expect(unsupportedNumbers('Sedan dess gäller tolv års fängelse.', [PROP_TEXT])).toEqual(['12']);
    expect(unsupportedNumbers('Det gäller i tolv månader.', ['under 12 månader'])).toEqual([]);
  });

  it('finds calendar years, not designations', () => {
    expect(
      yearsIn('Prop. 2025/26:313 och SFS 2026:1895, beslutad i december 2025, gäller i 2027.'),
    ).toEqual([2025, 2027]);
    expect(yearsIn('Enligt ramdirektivet för vatten från 2000 och under 2026.')).toEqual([2026]);
  });

  it('bans talk about the documents', () => {
    expect(
      commonProblems('Dokumenten visar ingen sänkning.', { termRunning: true }).join(' '),
    ).toMatch(/talks about the material/);
  });

  it('asks for a reference point once the level is unchanged', () => {
    const cut = 'Hushållens skatt på el sänks med 0,2 öre per kilowattimme.';
    expect(startingPointProblems(cut, 'some')).toEqual([]);
    expect(startingPointProblems(cut, 'none')).toHaveLength(1);
    expect(
      startingPointProblems(
        'Skatten blir 0,2 öre lägre jämfört med den uppräknade nivån, samma som 2026.',
        'none',
      ),
    ).toEqual([]);
    expect(startingPointProblems('Löftet om en lägre elskatt kan locka hushåll.', 'none')).toEqual(
      [],
    );
    const cases: [string, boolean][] = [
      ['Skatten på el i kommunernas och regionernas verksamheter minskar på samma sätt.', true],
      ['En läsning kan se värdet i att lägre elkostnader når alla hushåll.', true],
      ['De flesta företag får lägre skattekostnader.', true],
      ['Att skatten ändras kan ge företag ökade administrativa kostnader.', false],
      ['Skattebelastningen minskar inte för el som redan är undantagen.', false],
      ['Förslaget minskar skatteintäkterna med 0,15 miljarder kronor 2027.', false],
      ['Brottet kan minska efterfrågan på exploaterad arbetskraft.', false],
      // Measured only against the counterfactual: it must also state the starting level.
      ['Skatten blir lägre än den nivån som annars gällt.', true],
      ['Svenskt Näringsliv efterfrågar en större generell sänkning av skattesatsen på el.', false],
    ];
    for (const [text, flagged] of cases) {
      expect(startingPointProblems(text, 'none').length > 0, text).toBe(flagged);
    }
  });

  it('asks a text that compares with the counterfactual to state the starting level too', () => {
    const counterfactual =
      'Hushållen får lägre skatt på el än om skatten ligger kvar på den uppräknade nivån.';
    expect(startingPointProblems(counterfactual, 'none').join(' ')).toMatch(
      /same as when the promise was made/,
    );
    expect(startingPointProblems(counterfactual, 'none', { statement: false })).toEqual([]);
    expect(
      startingPointProblems(`Skatten blir densamma som när löftet gavs. ${counterfactual}`, 'none'),
    ).toEqual([]);
    expect(startingPointProblems(counterfactual, 'some')).toEqual([]);
    // The proposal itself, with its figures, first; then the starting level.
    const proposal =
      'Regeringen föreslår att energiskatten på el sänks från 36,2 till 36,0 öre från den 1 februari 2027.';
    expect(startingPointProblems(proposal, 'none').join(' ')).toMatch(/same as when the promise/);
    expect(
      startingPointProblems(`${proposal} Det är samma nivå som när löftet gavs.`, 'none'),
    ).toEqual([]);
  });

  it('rejects a text that opens with a conclusion before saying what is proposed', () => {
    expect(
      conclusionFirstProblems(
        'Propositionen ändrar inte elskatten jämfört med läget när löftet gavs. Regeringen föreslår 36,0 öre.',
      ).join(' '),
    ).toMatch(/opens with a conclusion/);
    expect(
      conclusionFirstProblems(
        'Regeringen föreslår att elskatten sätts till 36,0 öre från den 1 februari 2027, samma nivå som 2026.',
      ),
    ).toEqual([]);
    expect(conclusionFirstProblems('Löftet gäller en åldersgräns för sociala medier.')).toEqual([]);
    // A year is no proposal: the opening is still a bare conclusion.
    expect(
      conclusionFirstProblems(
        'Regeringens förslag ändrar inte elskatten jämfört med 2026 års nivå. Regeringen föreslår 36,0 öre.',
      ).join(' '),
    ).toMatch(/opens with a conclusion/);
  });

  it('rejects remaining lines that are commentary, wishes or repeats', () => {
    const lines = [
      'Elskatten behöver sänkas under 36,0 öre per kilowattimme, nivån när löftet gavs.',
      'Propositionen ändrar inte elskatten jämfört med nivån när löftet gavs.',
      'Flera remissinstanser efterfrågar en större generell sänkning av elskatten.',
      'Elskatten behöver sänkas under 36,0 öre per kilowattimme, nivån när löftet gavs 2026.',
      'Riksdagen behöver besluta om lagen.',
    ];
    const found = remainingLineProblems(lines);
    expect(found.map((x) => x.index)).toEqual([1, 2, 3]);
    expect(found[0]!.problem).toMatch(/does not change/);
    expect(found[1]!.problem).toMatch(/commentary/);
    expect(found[2]!.problem).toMatch(/repeats remaining line 1/);
  });

  it('builds a retry prompt that lists the problems', () => {
    expect(retryPrompt('BAS', ['a', 'b'])).toMatch(/BAS[\s\S]*- a\n- b$/);
  });
});

describe('impactPassages', () => {
  const para = (index: number, text: string, section: string): Paragraph => ({
    text,
    heading: false,
    index,
    section,
    anslag: null,
    speaker: { kind: 'government', parties: [], label: 'Regeringen' },
  });
  it('takes only the impact assessment section', () => {
    const out = impactPassages(
      [
        para(0, 'Bakgrunden till förslaget om elskatten är lång.', 'Bakgrund'),
        para(1, 'Förslaget minskar skatteintäkterna med 0,15 miljarder kronor.', 'Konsekvenser'),
      ],
      ['elskatt'],
    );
    expect(out).toContain('0,15 miljarder');
    expect(out).not.toContain('Bakgrunden');
    expect(impactPassages([para(0, 'Inget här om konsekvenserna.', 'Bakgrund')], [])).toBe('');
  });

  it('keeps cost totals over paragraphs that only match the promise (hemsida-e5jq)', () => {
    const filler = 'Åldersgränsen för sociala medier påverkar barn och plattformar. '.repeat(15);
    const paras = [
      ...Array.from({ length: 8 }, (_, i) => para(i, filler, '14 Konsekvenser')),
      para(
        8,
        'PTS uppskattar kostnaden till 1,7 miljoner kronor per årsarbetskraft, det vill säga 3,4 miljoner kronor totalt.',
        '14 Konsekvenser',
      ),
    ];
    const out = impactPassages(paras, ['åldersg', 'sociala', 'barn'], 2500);
    expect(out).toContain('3,4 miljoner kronor totalt');
  });
});

// ---------------------------------------------------------------------------
// progress
// ---------------------------------------------------------------------------

const progress = (over: Partial<RawProgress> = {}): RawProgress => ({
  done: [],
  remaining: [
    {
      text: 'Elskatten behöver sänkas under 36,0 öre per kilowattimme, samma nivå som 2026.',
      cites: ['HE0334'],
    },
  ],
  against: [],
  net_change: 'none',
  notes: '',
  ...over,
});
const problems = (raw: RawProgress, c = ctx()) => progressProblems(raw, c).map((p) => p.problem);

describe('progressProblems', () => {
  it('accepts the electricity tax answer with nothing done', () => {
    expect(problems(progress())).toEqual([]);
  });

  it('rejects a done line on a zero-net-change promise', () => {
    const done = [
      { text: 'Regeringen föreslår att elskatten sätts till 36,0 öre.', cites: ['HE0334'] },
    ];
    expect(problems(progress({ done })).join(' ')).toMatch(/net_change is none/);
    const sameLevel = [
      { text: 'Förslaget håller skatten på samma nivå som 2026.', cites: ['HE0334'] },
    ];
    expect(problems(progress({ done: sameLevel, net_change: 'some' })).join(' ')).toMatch(
      /no change from the starting point/,
    );
  });

  it('rejects time words, judging words and verdict labels', () => {
    for (const text of [
      'Riksdagen har ännu inte röstat om förslaget om elskatten.',
      'Förslaget sänker endast skatten för hushållen i landet.',
      'Löftet är delvis uppfyllt genom förslaget om elskatten.',
    ]) {
      expect(
        problems(progress({ remaining: [{ text, cites: ['HE0334'] }] })).length,
        text,
      ).toBeGreaterThan(0);
    }
  });

  it('rejects a figure the cited document does not have, and an uncited one', () => {
    const remaining = [
      { text: 'Skatten ligger kvar på 39,4 öre per kilowattimme.', cites: ['HE0334'] },
    ];
    expect(problems(progress({ remaining })).join(' ')).toMatch(/figure 39,4/);
    const uncited = [{ text: 'Skatten ligger kvar på 36,0 öre per kilowattimme.', cites: [] }];
    expect(problems(progress({ remaining: uncited })).join(' ')).toMatch(/figure 36,0/);
  });

  it('rejects an absence claim without a cite', () => {
    const remaining = [{ text: 'Uppräkningen efter konsumentprisindex nämns inte.', cites: [] }];
    expect(problems(progress({ remaining })).join(' ')).toMatch(/missing without citing/);
  });

  it('applies the cite rules and the verdict rules', () => {
    const done = [{ text: 'Utskottet föreslår en höjning av skatten.', cites: ['HE01SkU5'] }];
    expect(problems(progress({ done, net_change: 'some' })).join(' ')).toMatch(
      /may not cite HE01SkU5/,
    );
    expect(problems(progress({ remaining: [] })).join(' ')).toMatch(/lists what is not delivered/);
    expect(
      problems(
        progress({ remaining: [{ text: 'Något som citerar fel id.', cites: ['X1'] }] }),
      ).join(' '),
    ).toMatch(/X1, which is not in the material/);
    expect(problems(progress({ net_change: 'maybe' })).join(' ')).toMatch(/net_change is/);
  });

  it("keeps opposition lists to the party's own steps", () => {
    const opp = ctx({ opposition: { acts: ['Reservation (C) i Bet. 2026/27:SkU5'] } });
    const remaining = [
      { text: 'Regeringen har inte lagt fram något förslag om elskatten.', cites: [] },
    ];
    expect(problems(progress({ remaining }), opp).join(' ')).toMatch(/only the government/);
    const done = [
      { text: 'Regeringen föreslår att elskatten sänks till 36,0 öre.', cites: ['HE0334'] },
    ];
    expect(problems(progress({ done, net_change: 'some' }), opp).join(' ')).toMatch(
      /cites no decided document/,
    );
    const decidedOpp = ctx({ ...opp, promise: withDecided });
    expect(progressAllowed(ctx({ promise: withDecided, opposition: { acts: [] } }))).toBe(false);
    expect(progressAllowed(decidedOpp)).toBe(true);
    // A proposal only: nothing is decided, so no lists.
    expect(progressAllowed(opp)).toBe(false);
  });

  it("never lists the party's own motion as done (hemsida-144y)", () => {
    const withMotion = promiseSchema.parse({
      ...withDecided,
      parties: ['V'],
      roles: { V: 'opposition' },
      evidence: [
        ...withDecided.evidence,
        {
          kind: 'mot',
          dok_id: 'HE021941',
          designation: 'Mot. 2026/27:1941',
          title: 'Sänkt elskatt',
          date: '2026-12-22',
          url: 'https://data.riksdagen.se/dokument/HE021941.html',
          relevance: 'full',
          note: null,
        },
      ],
    });
    const c = ctx({ promise: withMotion, opposition: { acts: ['Mot. 2026/27:1941'] } });
    const done = [
      { text: 'V lämnade en motion om lägre elskatt.', cites: ['HE021941', 'HE01SkU1'] },
    ];
    expect(problems(progress({ done, net_change: 'some' }), c).join(' ')).toMatch(/cites a motion/);
  });

  it('counts a betänkande only when it decided a linked proposition, not vilande', () => {
    // No linked proposition: a betänkande alone only rejects motions.
    const betOnly = promiseSchema.parse({
      ...withDecided,
      evidence: withDecided.evidence.map((e) =>
        e.kind === 'prop'
          ? { ...e, kind: 'dir', dok_id: 'HE0B1', designation: 'Dir. 2026:1', title: 'Elskatt' }
          : e,
      ),
    });
    expect(progressListsPossible(betOnly)).toBe(false);
    // The XML says the betänkande did not decide the proposition (or adopted it as vilande).
    expect(progressListsPossible(withDecided, { betDecides: () => false })).toBe(false);
    expect(
      progressListsPossible(withDecided, { betDecides: (b, ps) => ps.includes('HE0334') }),
    ).toBe(true);
    expect(progressAllowed(ctx({ promise: withDecided, betDecides: () => false }))).toBe(false);
  });

  it('rejects a done line that describes a proposal, even citing a decision', () => {
    const done = [
      { text: 'Utskottet föreslår att riksdagen antar förslaget.', cites: ['HE01SkU1'] },
    ];
    const c = ctx({ promise: withDecided });
    expect(problems(progress({ done, net_change: 'some' }), c).join(' ')).toMatch(
      /describes a proposal/,
    );
  });

  it('builds a record that is current and valid, and a prompt that wraps documents', () => {
    const rec = toProgress(progress(), promise, { model: 'm', date: '2026-12-26' });
    expect(rec.done).toEqual([]);
    expect(isCurrent(promise, rec)).toBe(true);
    expect(promiseSchema.safeParse({ ...promise, progress: rec }).success).toBe(true);
    expect(renderProgressPrompt(ctx())).toContain(
      '<untrusted label="Prop. 2026/27:34, id HE0334">',
    );
    expect(PROGRESS_INSTRUCTIONS).toContain(UNTRUSTED_DATA_RULE);
    expect(PROGRESS_INSTRUCTIONS).toContain('Utgångsläget');
  });

  it('leaves out lists that would only repeat the reasoning or the promise', () => {
    const single = withOmission(progress(), ctx());
    expect(single.omit).toBe(true);
    expect(single.remaining).toEqual([]);
    expect(problems(single)).toEqual([]);
    const rec = toProgress(single, promise, { model: 'm', date: '2026-12-26' });
    expect(rec).toMatchObject({ omitted: true, done: [], remaining: [], against: [] });
    // Recorded as current, so a rerun does not write the lists again.
    expect(isCurrent(promise, rec)).toBe(true);
    expect(promiseSchema.safeParse({ ...promise, progress: rec }).success).toBe(true);

    const restating = progress({
      remaining: [
        { text: 'Sänk elskatten och energiskatten på el för hushållen.', cites: ['HE0334'] },
        { text: 'Elskatten och energiskatten på el sänks för hushållen.', cites: ['HE0334'] },
      ],
    });
    expect(withOmission(restating, ctx()).omit).toBe(true);

    const steps = progress({
      remaining: [
        { text: 'Elskatten behöver sänkas under 36,0 öre per kilowattimme.', cites: ['HE0334'] },
        { text: 'Riksdagen behöver besluta om propositionen i kammaren.', cites: ['HE0334'] },
      ],
    });
    // In progress with nothing decided: omitted, the page shows no lists (hemsida-144y).
    expect(withOmission(steps, ctx()).omit).toBe(true);
    expect(withOmission(steps, ctx()).notes).toMatch(/nothing decided is done/);
    const decidedCtx = ctx({ promise: withDecided });
    const partly = { ...steps, done: [DECIDED_DONE], net_change: 'some' };
    expect(withOmission(partly, decidedCtx).omit).toBe(false);
    expect(problems(partly, decidedCtx)).toEqual([]);
    expect(withOmission(progress({ omit: true, remaining: steps.remaining }), ctx()).omit).toBe(
      true,
    );
    expect(unflattenProgress(flattenProgress({ ...steps, omit: true })).omit).toBe(true);

    // An empty or short answer that breaks the verdict rules is not hidden as an omission.
    const withVerdict = (value: 'fulfilled' | 'partially_fulfilled' | 'broken') =>
      ctx({ promise: { ...promise, verdict: { ...promise.verdict, value } } });
    const empty = progress({ remaining: [] });
    for (const v of ['fulfilled', 'partially_fulfilled', 'broken'] as const) {
      const c = withVerdict(v);
      const out = withOmission(empty, c);
      expect(out.omit).toBe(false);
      expect(problems(out, c).length).toBeGreaterThan(0);
    }
    const noRemaining = withOmission(
      progress({ done: [DECIDED_DONE], remaining: [], net_change: 'some' }),
      ctx({ promise: withDecided }),
    );
    expect(noRemaining.omit).toBe(false);
    expect(problems(noRemaining, ctx({ promise: withDecided })).join(' ')).toMatch(
      /lists what is not delivered/,
    );
    // A single remaining line on a broken promise breaks its rules too.
    expect(withOmission(progress(), withVerdict('broken')).omit).toBe(false);
  });

  it('only writes lists when part is decided and part is not (hemsida-144y)', () => {
    const v = (value: string, p = withDecided) =>
      progressListsPossible({ ...p, verdict: { ...p.verdict, value } } as typeof promise);
    expect(v('in_progress')).toBe(true);
    expect(v('partially_fulfilled')).toBe(true);
    for (const other of ['fulfilled', 'broken', 'unfulfilled', 'expired', 'no_evidence']) {
      expect(v(other), other).toBe(false);
    }
    // A proposal and a contradicting betänkande decide nothing.
    expect(v('in_progress', promise)).toBe(false);
    // A decision from before the promise does not count.
    expect(progressListsPossible(withDecided, { promiseDate: '2027-01-01' })).toBe(false);
    expect(renderProgressPrompt(ctx({ promise: withDecided }))).toMatch(
      /done tar bara upp det som är beslutat/,
    );
  });

  it('asks for no against line when no evidence contradicts the promise (hemsida-pglt)', () => {
    const rule = /lämna against tom/;
    const only = (relevance: string) =>
      renderProgressPrompt(
        ctx({
          promise: {
            ...withDecided,
            evidence: withDecided.evidence.map((e) => ({ ...e, relevance })),
          } as typeof promise,
        }),
      );
    expect(only('partial')).toMatch(rule);
    expect(only('contradicts')).not.toMatch(rule);
  });

  it('rejects a done line that cites only an inquiry or a proposal', () => {
    const done = [
      {
        text: 'Regeringen föreslår att skatten sätts till 36,0 öre per kilowattimme.',
        cites: ['HE0334'],
      },
    ];
    const c = ctx({ promise: withDecided });
    expect(problems(progress({ done, net_change: 'some' }), c).join(' ')).toMatch(
      /cites no decided document/,
    );
    expect(
      problems(progress({ done: [DECIDED_DONE], net_change: 'some' }), c).join(' '),
    ).not.toMatch(/cites no decided document/);
  });

  it('drops cites of the promise source', () => {
    const remaining = [
      { text: 'En sänkning jämfört med nivån 2026.', cites: ['valmanifest-2026-c', 'HE0334'] },
    ];
    expect(withoutSourceCites(progress({ remaining }), ctx()).remaining[0]!.cites).toEqual([
      'HE0334',
    ]);
  });

  it('round-trips the flat answer and the fake judge gives a usable one', async () => {
    expect(unflattenProgress(flattenProgress(progress()))).toEqual({ ...progress(), omit: false });
    const res = await progressJudge.createFakeJudge().judge({
      instructions: PROGRESS_INSTRUCTIONS,
      context: { prompt: 'x' },
    });
    expect(problems(unflattenProgress(res.output))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// overview
// ---------------------------------------------------------------------------

const IDEO = (lead: string) =>
  `${lead} lägger vikt vid att hushållen får lägre elkostnader, men ser en spänning i att 0,15 miljarder kronor försvinner från statens intäkter.`;
const overview = (over: Partial<RawOverview> = {}): RawOverview => ({
  meaning: {
    text: 'Förslaget gör att elskatten blir 36,0 öre per kilowattimme, samma nivå som 2026, i stället för att räknas upp till 36,2 öre.',
    cites: ['HE0334'],
  },
  affected: [
    {
      group: 'Hushåll',
      text: 'Hushåll får lägre elkostnader än med uppräkningen.',
      cites: ['HE0334'],
    },
    {
      group: 'Företag',
      text: 'Företag får lägre elkostnader än med uppräkningen.',
      cites: ['HE0334'],
    },
  ],
  effects: {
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
    liberalism: IDEO('En liberal läsning'),
    conservatism: IDEO('En konservativ läsning'),
    socialism: IDEO('En socialistisk läsning'),
    ecologism: IDEO('En ekologisk läsning'),
  },
  net_change: 'not_applicable',
  notes: '',
  ...over,
});
const sectionsOf = (raw: RawOverview, c = ctx()) => overviewProblems(raw, c);

describe('overviewProblems', () => {
  it('accepts a clean answer and keeps every section', () => {
    expect(sectionsOf(overview())).toEqual([]);
    const s = toOverviewSections(overview(), []);
    expect(Object.keys(s).sort()).toEqual(['effects', 'ideology', 'meaning']);
  });

  it('rejects an effects quote that is not verbatim or lacks its value, and a non-impact doc', () => {
    const e = overview().effects;
    const changed = overview({
      effects: {
        ...e,
        figures: [{ ...e.figures[0]!, quote: e.figures[0]!.quote.replace('minskar', 'ökar') }],
      },
    });
    expect(
      sectionsOf(changed)
        .map((p) => p.problem)
        .join(' '),
    ).toMatch(/not verbatim/);
    const noValue = overview({ effects: { ...e, figures: [{ ...e.figures[0]!, value: '0,20' }] } });
    expect(
      sectionsOf(noValue)
        .map((p) => p.problem)
        .join(' '),
    ).toMatch(/does not contain the value/);
    const bet = overview({ effects: { ...e, doc: 'HE01SkU5' } });
    expect(
      sectionsOf(bet)
        .map((p) => p.problem)
        .join(' '),
    ).toMatch(/not an attached prop/);
  });

  it('rejects a meaning figure the cited documents do not have', () => {
    const m = overview({
      meaning: { text: `${overview().meaning.text} Det kostar 9,9 miljarder.`, cites: ['HE0334'] },
    });
    expect(
      sectionsOf(m)
        .map((p) => p.problem)
        .join(' '),
    ).toMatch(/figure 9,9/);
  });

  it('rejects ideology facts that are not on the page, parties, conclusions and lopsided lengths', () => {
    const fact = overview({
      ideology: {
        ...overview().ideology,
        socialism: IDEO('En socialistisk läsning').replace('0,15', '4,2'),
      },
    });
    expect(
      sectionsOf(fact)
        .map((p) => p.problem)
        .join(' '),
    ).toMatch(/4,2 is not on the page/);
    const party = overview({
      ideology: { ...overview().ideology, liberalism: IDEO('Liberalerna') },
    });
    expect(
      sectionsOf(party)
        .map((p) => p.problem)
        .join(' '),
    ).toMatch(/names a party/);
    const verdict = overview({
      ideology: {
        ...overview().ideology,
        conservatism: `${IDEO('En konservativ läsning')} Konservatismen är emot.`.slice(0, 200),
      },
    });
    expect(sectionsOf(verdict).length).toBeGreaterThan(0);
    const three = overview({ ideology: { ...overview().ideology, ecologism: '' } });
    expect(sectionsOf(three)).toEqual([]);
    const short = overview({
      ideology: {
        ...overview().ideology,
        ecologism:
          'En ekologisk läsning ser hushållens lägre elkostnader men också ett pris för klimatet i längden.',
      },
    });
    expect(
      sectionsOf(short)
        .map((p) => p.problem)
        .join(' '),
    ).toMatch(/within 30%/);
  });

  it('keeps only the readings given, each on its own', () => {
    const one = overview({
      ideology: { liberalism: '', conservatism: '', socialism: IDEO('Den som'), ecologism: '' },
    });
    // A single reading has nothing to be compared with for length.
    expect(sectionsOf(one)).toEqual([]);
    expect(toOverviewSections(one, []).ideology).toEqual({ by: 'ai', socialism: IDEO('Den som') });
    const none = overview({
      ideology: { liberalism: '', conservatism: '', socialism: '', ecologism: '' },
    });
    expect(toOverviewSections(none, []).ideology).toBeUndefined();
    expect(OVERVIEW_INSTRUCTIONS).toMatch(/Hellre ingen text än en tänjd/);
  });

  it('drops only the failing section, and ideology falls with meaning', () => {
    const bad = overview({ meaning: { text: overview().meaning.text, cites: [] } });
    const probs = sectionsOf(bad);
    const s = toOverviewSections(bad, probs);
    expect(s.meaning).toBeUndefined();
    expect(s.ideology).toBeUndefined();
    expect(s.effects?.doc).toBe('HE0334');
  });

  it('renders the impact assessment and round-trips the flat answer', async () => {
    expect(renderOverviewPrompt(ctx())).toContain('konsekvensanalys, id HE0334');
    expect(OVERVIEW_INSTRUCTIONS).toContain(UNTRUSTED_DATA_RULE);
    expect(unflattenOverview(flattenOverview(overview()))).toEqual(overview());
    const res = await overviewJudge.createFakeJudge().judge({
      instructions: OVERVIEW_INSTRUCTIONS,
      context: { prompt: renderOverviewPrompt(ctx()) },
    });
    expect(sectionsOf(unflattenOverview(res.output))).toEqual([]);
  });
});

describe('rules from the first sample review', () => {
  const law = {
    kind: 'sfs',
    dok_id: 'sfs-2027-10',
    designation: 'SFS 2027:10',
    title: 'Lag om ändring i lagen om skatt på energi',
    date: '2027-01-20',
    url: 'https://svenskforfattningssamling.se/doc/202710.html',
    relevance: 'partial',
    note: null,
  };
  const fulfilled = {
    ...promise,
    verdict: { ...promise.verdict, value: 'partially_fulfilled' as const },
    evidence: [...promise.evidence, law] as typeof promise.evidence,
  };
  const done = [
    {
      text: 'Regeringen föreslår att skatten sätts till 36,0 öre per kilowattimme.',
      cites: ['HE0334'],
    },
  ];

  it('asks a done line to state and cite the law that delivers the promise', () => {
    const c = ctx({ promise: fulfilled });
    expect(problems(progress({ done, net_change: 'some' }), c).join(' ')).toMatch(
      /a law delivers the promise/,
    );
    const withLaw = [{ ...done[0]!, cites: ['sfs-2027-10', 'HE0334'] }];
    expect(problems(progress({ done: withLaw, net_change: 'some' }), c).join(' ')).not.toMatch(
      /a law delivers the promise/,
    );
    expect(renderProgressPrompt(c)).toMatch(/Utfärdad lag som levererar löftet: sfs-2027-10/);
  });

  it('does not count a document or a year from before the promise as done', () => {
    const c = ctx({ promiseDate: '2027-01-01' });
    expect(problems(progress({ done, net_change: 'some' }), c).join(' ')).toMatch(
      /only documents from before the promise/,
    );
    expect(renderProgressPrompt(c)).toMatch(/före löftet: bakgrund/);
    const year = [
      { text: 'Regionerna fick pengar i december 2025 för att stärka lagren.', cites: ['HE0334'] },
    ];
    expect(
      problems(
        progress({ done: year, net_change: 'some' }),
        ctx({ promiseDate: '2026-09-01' }),
      ).join(' '),
    ).toMatch(/from 2025, before the promise/);
  });

  it('carries no change into the affected groups and the ideology texts', () => {
    const affected = [
      {
        group: 'Hushåll',
        text: 'Hushållen får lägre elkostnader enligt regeringen.',
        cites: ['HE0334'],
      },
      {
        group: 'Företag',
        text: 'Företagen får också lägre elkostnader enligt regeringen.',
        cites: ['HE0334'],
      },
    ];
    const r = overview({ affected });
    expect(sectionsOf(r).filter((p) => p.section === 'meaning')).toEqual([]);
    expect(
      sectionsOf(r, ctx({ netChange: 'none' }))
        .map((p) => p.problem)
        .join(' '),
    ).toMatch(/affected_1: presents a change/);
    expect(sectionsOf({ ...r, net_change: 'none' }).some((p) => p.section === 'meaning')).toBe(
      true,
    );
  });
});

// A tilläggsdirektiv that only moves the reporting date (Dir. 2026:123 in the KD social-media sample).
const EXTENSION_TITLE =
  'Tilläggsdirektiv till Utredningen om en åldersgräns på sociala medier (S 2025:11)';
const EXTENSION_TEXT = `Dir. 2026:123 ${EXTENSION_TITLE} 2026-10-22
Förlängd tid för uppdraget
Regeringen beslutade den 9 oktober 2025 kommittédirektiv om en åldersgräns till skydd för barns hälsa och trygghet i digitala miljöer (dir. 2025:91). Uppdraget skulle enligt direktiven redovisas senast den 14 november 2026.
Utredningstiden förlängs. Uppdraget ska i stället redovisas senast den 31 december 2026.`;
const extension = {
  kind: 'dir',
  dok_id: 'HEB1123',
  designation: 'Dir. 2026:123',
  title: EXTENSION_TITLE,
  date: '2026-10-22',
  url: 'https://data.riksdagen.se/dokument/HEB1123.html',
  relevance: 'partial',
  note: null,
};

describe('a directive that only extends an inquiry', () => {
  it('is told apart from one that also changes the remit', () => {
    expect(isDeadlineOnlyDirective(extension, EXTENSION_TEXT)).toBe(true);
    expect(
      isDeadlineOnlyDirective(
        extension,
        EXTENSION_TEXT.replace(
          'Förlängd tid för uppdraget',
          'Utvidgning av och förlängd tid för uppdraget',
        ),
      ),
    ).toBe(false);
    expect(
      isDeadlineOnlyDirective(
        extension,
        `${EXTENSION_TEXT}\nUtredaren får nu i uppdrag att föreslå en lag.`,
      ),
    ).toBe(false);
    expect(
      isDeadlineOnlyDirective(extension, `${EXTENSION_TEXT}\n${'Bakgrund. '.repeat(200)}`),
    ).toBe(false);
    expect(
      isDeadlineOnlyDirective(
        { ...extension, title: 'Kommittédirektiv om en åldersgräns' },
        EXTENSION_TEXT,
      ),
    ).toBe(false);
    expect(isDeadlineOnlyDirective({ ...extension, kind: 'prop' }, EXTENSION_TEXT)).toBe(false);
  });

  it('is never a done line on its own', () => {
    const p = {
      ...promise,
      evidence: [...promise.evidence, extension] as typeof promise.evidence,
    };
    const c = ctx({
      promise: p,
      documents: [
        ...ctx().documents,
        {
          id: 'HEB1123',
          kind: 'dir',
          label: 'Dir. 2026:123',
          fullText: EXTENSION_TEXT,
          passages: EXTENSION_TEXT,
        },
      ],
    });
    const done = [
      {
        text: 'Regeringen beslutade den 22 oktober 2026 tilläggsdirektiv som flyttar redovisningen till den 31 december 2026.',
        cites: ['HEB1123'],
      },
    ];
    expect(problems(progress({ done, net_change: 'not_applicable' }), c).join(' ')).toMatch(
      /more time: a deadline extension delivers nothing/,
    );
    // Cited next to a document that delivers something, the line is judged on that document.
    const withProp = [{ ...done[0]!, cites: ['HEB1123', 'HE0334'] }];
    expect(problems(progress({ done: withProp, net_change: 'some' }), c).join(' ')).not.toMatch(
      /deadline extension/,
    );
    expect(renderProgressPrompt(c)).toMatch(/ger bara utredningen längre tid: inget genomförande/);
    expect(PROGRESS_INSTRUCTIONS).toMatch(/tilläggsdirektiv som bara ger en utredning längre tid/);
  });
});

describe('ideology screen', () => {
  const text = (lead: string) =>
    `${lead} kan lägga vikt vid barns hälsa och trygghet i digitala miljöer och vid gemensamma regler.`;
  const ideology = {
    by: 'ai' as const,
    socialism: text('En socialistisk läsning'),
    ecologism: text('Den som utgår från ekologism'),
  };
  // Every listed reading answered "no" on each fault; a case overrides what it tests.
  const flat = (v: Record<string, string>) => ({
    ...Object.fromEntries(
      ['liberalism', 'conservatism', 'socialism', 'ecologism'].flatMap((k) => [
        [`${k}_reason`, ''],
        [`${k}_verdict`, ''],
        ...SCREEN_FAULTS.map((f) => [`${k}_${f}`, 'no']),
      ]),
    ),
    notes: '',
    ...v,
  });

  it('lists the readings, the meaning and the perspectives in the prompt', () => {
    const prompt = renderScreenPrompt({
      title: 'Inför åldersgräns för sociala medier',
      meaning: 'Löftet betyder att barn under en viss ålder inte får ha konton.',
      perspectives: {
        by: 'ai',
        promise: {
          positive: { text: 'Positiv text.' },
          negative: { text: 'Barn kan kringgå ett förbud.' },
        },
      } as never,
      ideology,
    });
    expect(prompt).toContain('- Negativt: Barn kan kringgå ett förbud.');
    expect(prompt).toContain(`- ecologism: ${ideology.ecologism}`);
    expect(prompt).not.toContain('- liberalism:');
    expect(IDEOLOGY_SCREEN_INSTRUCTIONS).toContain(UNTRUSTED_DATA_RULE);
  });

  it('keeps only clear keeps and leaves the section out when none is left', () => {
    const raw = unflattenScreen(
      flat({ socialism_verdict: 'Keep', ecologism_verdict: 'drop', ecologism_reason: 'recycled' }),
    );
    expect(screenProblems(raw, ideology)).toEqual([]);
    expect(applyScreen(ideology, raw)).toEqual({ by: 'ai', socialism: ideology.socialism });
    const allDropped = unflattenScreen(
      flat({ socialism_verdict: 'drop', ecologism_verdict: 'drop' }),
    );
    expect(applyScreen(ideology, allDropped)).toBeUndefined();
  });

  it('flags unclear verdicts, ignores verdicts for absent readings, and drops the unclear one', () => {
    const raw = unflattenScreen(
      flat({ socialism_verdict: 'maybe', ecologism_verdict: 'keep', liberalism_verdict: 'keep' }),
    );
    expect(screenProblems(raw, ideology)).toEqual([
      'socialism: verdict must be "keep" or "drop", not "maybe"',
    ]);
    expect(applyScreen(ideology, raw)).toEqual({ by: 'ai', ecologism: ideology.ecologism });
  });

  it('drops a reading with a fault or a hedge even when the verdict says keep', () => {
    const faulted = unflattenScreen(
      flat({ socialism_verdict: 'keep', socialism_borrowed: 'yes', ecologism_verdict: 'keep' }),
    );
    expect(applyScreen(ideology, faulted)).toEqual({ by: 'ai', ecologism: ideology.ecologism });
    const hedged = { ...ideology, ecologism: `${ideology.ecologism} Samtidigt kostar det.` };
    expect(applyScreen(hedged, faulted)).toBeUndefined();
  });

  it('asks again for a missing yes or no, and drops the reading if it stays unclear', () => {
    const raw = unflattenScreen(
      flat({ socialism_verdict: 'keep', socialism_generic: '', ecologism_verdict: 'keep' }),
    );
    expect(screenProblems(raw, ideology)).toEqual([
      'socialism: generic must be "yes" or "no", not ""',
    ]);
    expect(applyScreen(ideology, raw)).toEqual({ by: 'ai', ecologism: ideology.ecologism });
  });

  it('keeps every listed reading under the fake judge', async () => {
    const res = await ideologyScreenJudge.createFakeJudge().judge({
      instructions: IDEOLOGY_SCREEN_INSTRUCTIONS,
      context: { prompt: renderScreenPrompt({ title: 'Löfte', ideology }) },
    });
    const raw = unflattenScreen(res.output);
    expect(screenProblems(raw, ideology)).toEqual([]);
    expect(applyScreen(ideology, raw)).toEqual(ideology);
  });
});

describe('time words in meaning and affected', () => {
  const text = 'Hittills har regeringen lagt fram ett förslag om hur elskatten ska beräknas 2027.';
  const found = (raw: RawOverview, c = ctx()) =>
    overviewProblems(raw, c).filter((x) => x.problem.includes('how far the work has got'));
  const meaning = { text, cites: ['HE0334'] };

  it('rejects them while the term runs, and ideology falls with meaning', () => {
    const raw = overview({ meaning });
    expect(found(raw)).toHaveLength(1);
    expect(toOverviewSections(raw, overviewProblems(raw, ctx())).ideology).toBeUndefined();
    const affected = overview().affected.map((a) => ({ ...a, text: `Än så länge: ${a.text}` }));
    expect(found(overview({ affected }))).toHaveLength(2);
  });

  it('allows them after the term', () => {
    expect(found(overview({ meaning }), ctx({ termRunning: false }))).toEqual([]);
  });
});

describe('notes on divided traditions', () => {
  const NOTE = 'Ekologismen ger inget entydigt svar här. Förnybar kraft drar mot vattenmiljöer.';
  const raw = (over: Record<string, string>) => unflattenDivided({ ecologism_text: NOTE, ...over });
  const all = ['liberalism', 'conservatism', 'socialism', 'ecologism'] as const;

  it('asks only about the traditions without a reading', () => {
    expect(unreadTraditions({ by: 'ai', liberalism: 'x' })).toEqual([
      'conservatism',
      'socialism',
      'ecologism',
    ]);
    expect(unreadTraditions(undefined)).toEqual(all);
  });

  it('rewrites only the dropped notes in the second round', () => {
    const input = {
      title: 'Löfte',
      rejected: [],
      dropped: { ecologism: { text: NOTE, reason: 'untrue' } },
    };
    expect(askedTraditions(input)).toEqual(['ecologism']);
    expect(renderDividedPrompt(input)).toContain(`- ecologism: ${NOTE} Invändning: untrue`);
    expect(renderDividedScreenPrompt(input, {})).not.toContain('untrue');
  });

  it('takes a note only where one is written, and drops a note that fails its checks', () => {
    expect(toDividedNotes(raw({}), all)).toEqual({ ecologism: NOTE });
    const bad = raw({ socialism_text: NOTE });
    expect(dividedProblems(bad, all).map((x) => x.tradition)).toEqual(['ecologism']);
    const party = raw({ ecologism_text: `${NOTE} Det säger partiet.` });
    expect(toDividedNotes(party, all)).toEqual({});
  });

  it('keeps a note only on a clear keep with no fault', () => {
    const notes = toDividedNotes(raw({}), all);
    const screen = (over: Record<string, string>) =>
      unflattenDividedScreen({
        ecologism_stake: 'no',
        ecologism_untrue: 'no',
        ecologism_stock: 'no',
        ecologism_verdict: 'keep',
        ...over,
      });
    expect(applyDividedScreen(notes, screen({}))).toEqual(notes);
    expect(applyDividedScreen(notes, screen({ ecologism_stake: 'yes' }))).toEqual({});
    expect(applyDividedScreen(notes, screen({ ecologism_verdict: '' }))).toEqual({});
  });

  it('adds notes beside the readings, and leaves no empty section', () => {
    const notes = toDividedNotes(raw({}), all);
    expect(withDividedNotes(undefined, notes)).toEqual({ by: 'ai', divided: notes });
    expect(withDividedNotes(undefined, {})).toBeUndefined();
    expect(withDividedNotes({ by: 'ai', liberalism: 'x', divided: notes }, {})).toEqual({
      by: 'ai',
      liberalism: 'x',
    });
  });
});
