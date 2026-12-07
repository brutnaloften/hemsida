import { describe, expect, it } from 'vitest';
import {
  esvBaselines,
  figuresFromPassages,
  lookupPriorYear,
  matchFigures,
  proposeEvidence,
  speakerFromLabel,
} from './budget-comparison.ts';
import { findPassages, type StoreDoc } from './eval-brief.ts';
import { annotateParagraphs, parseRiksdagText } from './riksdag-text.ts';
import { HC01SOU1_AMOUNT_PARAGRAPH, HD01SOU1_TEXT } from './riksdag-text.fixtures.ts';
import { evidenceSchema } from './schema.ts';
import type { PromiseRecord } from './schema.ts';

// `beteckning` is bare, as the real store (tools/lib/riksdag-ingest.ts, `StoredDocument`) has it --
// never pre-formatted like `Bet. <rm>:<beteckning>`. A fixture that fakes the formatted form here
// hides a real bug: see `proposeEvidence`'s dedicated test below.
const HD01SoU1: StoreDoc = {
  dok_id: 'HD01SoU1',
  doktyp: 'bet',
  rm: '2025/26',
  beteckning: 'SoU1',
  titel: 'Utgiftsområde 9 Hälsovård, sjukvård och social omsorg',
  datum: '2025-12-01',
  organ: 'SoU',
  url: 'https://data.riksdagen.se/dokument/HD01SoU1.html',
};

const HC01SoU1: StoreDoc = {
  dok_id: 'HC01SoU1',
  doktyp: 'bet',
  rm: '2024/25',
  beteckning: 'SoU1',
  titel: 'Utgiftsområde 9 Hälsovård, sjukvård och social omsorg',
  datum: '2024-12-01',
  organ: 'SoU',
  url: 'https://data.riksdagen.se/dokument/HC01SoU1.html',
};

const HB01SoU1: StoreDoc = {
  ...HC01SoU1,
  dok_id: 'HB01SoU1',
  rm: '2023/24',
  datum: '2023-12-01',
  url: 'https://data.riksdagen.se/dokument/HB01SoU1.html',
};

describe('lookupPriorYear', () => {
  const documents = [HD01SoU1, HC01SoU1];

  it('finds the prior-year counterpart and reports it linked when already evidence on the promise', () => {
    const result = lookupPriorYear(HD01SoU1, documents, new Set(['HC01SoU1']));
    expect(result).toEqual({ status: 'linked', prior: HC01SoU1 });
  });

  it('reports a gap when the prior-year counterpart is not linked (HC01SoU1 missed by candidate search)', () => {
    const result = lookupPriorYear(HD01SoU1, documents, new Set());
    expect(result).toEqual({ status: 'gap', prior: HC01SoU1 });
  });

  it('reports first_in_term when there is no earlier in-term riksmöte in the store', () => {
    const result = lookupPriorYear(HC01SoU1, [HC01SoU1], new Set());
    expect(result).toEqual({ status: 'first_in_term' });
  });

  it('is not_applicable for a non-budget document', () => {
    const other: StoreDoc = { ...HD01SoU1, titel: 'Ett betänkande om något annat' };
    const result = lookupPriorYear(other, documents, new Set());
    expect(result.status).toBe('not_applicable');
  });

  it('does not treat a document two riksmöten back as the prior year', () => {
    // HB01SoU1 (2023/24) is not HC01SoU1's (2024/25) prior year's counterpart for HD (2025/26).
    const result = lookupPriorYear(HD01SoU1, [HD01SoU1, HB01SoU1], new Set());
    expect(result).toEqual({ status: 'first_in_term' });
  });
});

describe('speakerFromLabel', () => {
  it('maps the government and committee labels', () => {
    expect(speakerFromLabel('Regeringen')).toEqual({ role: 'government' });
    expect(speakerFromLabel('Regeringen (refererad)')).toEqual({ role: 'government' });
    expect(speakerFromLabel('Utskottet (majoriteten)')).toEqual({ role: 'committee' });
  });

  it('maps reservations, special statements and motions with their party', () => {
    expect(speakerFromLabel('Reservation (M)')).toEqual({ role: 'reservation', party: 'M' });
    expect(speakerFromLabel('Särskilt yttrande (S)')).toEqual({ role: 'statement', party: 'S' });
    expect(speakerFromLabel('Motion (MP)')).toEqual({ role: 'statement', party: 'MP' });
  });

  it('returns null for sources that are not an authoritative stated intention', () => {
    expect(speakerFromLabel('Utredningen')).toBeNull();
    expect(speakerFromLabel('Okänd avsändare')).toBeNull();
    expect(speakerFromLabel('Bilaga')).toBeNull();
  });
});

// Real documents named in the bead: HD01SoU1 ("kvinnors och flickors hälsa och mödravården
// ... 1 000 000 000" for 2026) and the HC01SoU1-shaped passage ("förlossningsvård och kvinnors
// hälsa ... 1 600 000 000", quoted verbatim in docs/data-model.md's own example for bet
// 2024/25:SoU1). These are the exact fixtures tools/lib/eval-brief.ts already tests the amount
// parser and passage finder against (hemsida-4np.16); reused here rather than fabricated.
describe('figuresFromPassages on the real HC01SoU1/HD01SoU1 passages', () => {
  const terms = ['förlossningsvård', 'förlossning', 'kvinnors hälsa', 'mödravården'];

  it('extracts the maternity-care figure for HD01SoU1 (2026, 1 000 000 000 kr, government)', () => {
    const paragraphs = annotateParagraphs(parseRiksdagText(HD01SOU1_TEXT), 'bet');
    const passages = findPassages(paragraphs, terms, 4, ['mödravården', 'kvinnors']);
    const figures = figuresFromPassages(passages);
    const maternity = figures.find((f) => f.amount === 1000);
    expect(maternity).toBeDefined();
    expect(maternity).toMatchObject({
      year: 2026,
      amount: 1000,
      tier: 'intention',
      speaker: { role: 'government' },
    });
    expect(maternity!.quote).toContain('kvinnors och flickors hälsa och mödravården');
    // The special statement and motion passages are not authoritative sources for a figure.
    expect(figures.every((f) => f.speaker.role !== 'statement')).toBe(true);
  });

  it('extracts the HC01SoU1 figure (1 600 000 000 kr, parsed year 2024, committee)', () => {
    const paragraphs = annotateParagraphs(
      [{ text: HC01SOU1_AMOUNT_PARAGRAPH, heading: false }],
      'bet',
    );
    const passages = findPassages(paragraphs, terms, 4, ['förlossningsvård']);
    const figures = figuresFromPassages(passages);
    expect(figures).toHaveLength(1);
    expect(figures[0]).toMatchObject({
      year: 2024,
      amount: 1600,
      tier: 'intention',
      speaker: { role: 'committee' },
    });
    expect(figures[0]!.quote).toBe(HC01SOU1_AMOUNT_PARAGRAPH);
  });

  it('matches the two documents own figures, closest-year pairs first, with the real delta', () => {
    const hdParagraphs = annotateParagraphs(parseRiksdagText(HD01SOU1_TEXT), 'bet');
    const hdFigures = figuresFromPassages(findPassages(hdParagraphs, terms, 4, ['mödravården']));
    const hcParagraphs = annotateParagraphs(
      [{ text: HC01SOU1_AMOUNT_PARAGRAPH, heading: false }],
      'bet',
    );
    const hcFigures = figuresFromPassages(
      findPassages(hcParagraphs, terms, 4, ['förlossningsvård']),
    );

    const matches = matchFigures(hdFigures, hcFigures);
    expect(matches.length).toBeGreaterThan(0);
    const maternityMatch = matches.find(
      (m) => m.current.amount === 1000 && m.prior.amount === 1600,
    );
    expect(maternityMatch).toBeDefined();
    expect(maternityMatch!.deltaMnKr).toBeCloseTo(-600);
    expect(maternityMatch!.deltaPercent).toBeCloseTo(-37.5, 1);
  });
});

describe('proposeEvidence', () => {
  it('shapes a draft bet evidence entry with its figures, marked for review', () => {
    const figures = figuresFromPassages(
      findPassages(
        annotateParagraphs([{ text: HC01SOU1_AMOUNT_PARAGRAPH, heading: false }], 'bet'),
        ['förlossningsvård'],
        4,
        ['förlossningsvård'],
      ),
    );
    const proposal = proposeEvidence(HC01SoU1, figures);
    expect(proposal).toMatchObject({
      kind: 'bet',
      dok_id: 'HC01SoU1',
      // HC01SoU1.beteckning above is the bare 'SoU1', as the real store has it: this must come out
      // as the full display designation, not the bare beteckning (the bug this regression test
      // guards against -- a fixture that pre-formats beteckning would hide it).
      designation: 'Bet. 2024/25:SoU1',
      title: 'Utgiftsområde 9 Hälsovård, sjukvård och social omsorg',
      url: 'https://data.riksdagen.se/dokument/HC01SoU1.html',
      relevance: 'partial',
    });
    expect(proposal.figures).toEqual(figures);
    expect(proposal.note).toContain('utkast');
    expect(proposal.note).not.toMatch(/tools\/|hemsida-|Figures/);

    // Shaped like `riksdagEvidenceSchema`: a pasted-in proposal must actually validate.
    expect(() => evidenceSchema.parse(proposal)).not.toThrow();
  });

  it('builds the designation from rm/beteckning for a prop, not the bare beteckning', () => {
    const prop: StoreDoc = {
      dok_id: 'HC03SoU1',
      doktyp: 'prop',
      rm: '2024/25',
      beteckning: '1',
      titel: 'Budgetpropositionen för 2025 Utgiftsområde 9',
      datum: '2024-09-20',
      organ: '',
      url: 'https://data.riksdagen.se/dokument/HC03SoU1.html',
    };
    const proposal = proposeEvidence(prop, []);
    expect(proposal.kind).toBe('prop');
    expect(proposal.designation).toBe('Prop. 2024/25:1');
    expect(() => evidenceSchema.parse(proposal)).not.toThrow();
  });
});

describe('esvBaselines', () => {
  it('reads the existing kind budget evidence as the ESV baseline for the first in-term year', () => {
    const promise = {
      evidence: [
        {
          kind: 'budget',
          anslag: {
            kod: '2201001',
            namn: 'Utveckling av statens transportinfrastruktur',
            release: 2025,
          },
          years: { from: 2024, to: 2025 },
          amounts: { before: 32872.1, after: 37836.1 },
          tier: 'outcome',
          date: '2025-12-31',
          relevance: 'partial',
          note: null,
        },
        {
          kind: 'bet',
          dok_id: 'HA01TU1',
          designation: 'Bet. 2022/23:TU1',
          title: 'Utgiftsområde 22',
          date: '2022-12-01',
          url: 'https://data.riksdagen.se/dokument/HA01TU1.html',
          relevance: 'partial',
          note: null,
        },
      ],
    } as unknown as PromiseRecord;

    const baselines = esvBaselines(promise);
    expect(baselines).toHaveLength(1);
    expect(baselines[0]).toMatchObject({
      anslag: '2201001 Utveckling av statens transportinfrastruktur',
      tier: 'outcome',
      amounts: { before: 32872.1, after: 37836.1 },
    });
  });
});
