import { describe, expect, it } from 'vitest';
import type { DocumentStatus } from '../riksdag.ts';
import { promiseSchema, type Evidence, type PromiseRecord } from '../schema.ts';
import {
  buildReviewContext,
  diffEvidence,
  evidenceKey,
  reasoningStems,
  renderReviewContext,
  type BuildReviewContextInput,
} from './context.ts';

const base = promiseSchema.parse({
  id: 'val2026-x',
  term: '2026-2030',
  title: 'X',
  description: 'Beskrivning av löftet X.',
  source: { id: 'val2026' },
  parties: ['C'],
  roles: { C: 'government' },
  type: 'legislative',
  area: 'Arbetsmarknad',
  verdict: { value: 'unassessed', reasoning: '', date: '2026-11-01', history: [] },
});

function promise(overrides: Partial<PromiseRecord>): PromiseRecord {
  return { ...base, ...overrides } as PromiseRecord;
}

function riksdagEvidence(over: Partial<Evidence> & { kind: string; dok_id: string }): Evidence {
  return {
    designation: `Doc ${over.dok_id}`,
    title: `Title ${over.dok_id}`,
    date: '2026-11-01',
    url: `https://data.riksdagen.se/dokument/${over.dok_id}.html`,
    relevance: 'full',
    note: null,
    ...over,
  } as Evidence;
}

function docMetaOf(decided: boolean): DocumentStatus {
  return {
    document: {
      dok_id: 'B1',
      doktyp: 'bet',
      subtyp: '',
      rm: '2026/27',
      beteckning: 'X1',
      nummer: 'X1',
      datum: '2026-11-01',
      publicerad: '2026-11-01 10:00:00',
      titel: 'Title',
      status: 'Klar',
      organ: 'X',
      dokument_url_html: 'https://data.riksdagen.se/dokument/P1.html',
      dokumentstatus_url_xml: 'https://data.riksdagen.se/dokumentstatus/P1.xml',
    },
    references: [],
    committeeProposals: [],
    activities: [],
    notes: decided ? [{ kod: 'rdbeslut', text: 'Kammaren biföll utskottets förslag.' }] : [],
  };
}

function input(over: Partial<BuildReviewContextInput>): BuildReviewContextInput {
  return {
    path: 'src/data/2026-2030/promises/val2026-x.json',
    base: undefined,
    head: base,
    docMeta: {},
    rawTextByDokId: {},
    preflightFindings: [],
    ...over,
  };
}

describe('evidenceKey / diffEvidence', () => {
  it('keys riksdag evidence on dok_id', () => {
    const e = riksdagEvidence({ kind: 'prop', dok_id: 'P1' });
    expect(evidenceKey(e)).toBe('riksdag:P1');
  });

  it('splits evidence into added, removed, changed and unchanged', () => {
    const kept = riksdagEvidence({ kind: 'dir', dok_id: 'D1' });
    const removedEntry = riksdagEvidence({ kind: 'sou', dok_id: 'S1' });
    const changedBefore = riksdagEvidence({ kind: 'prop', dok_id: 'P1', relevance: 'partial' });
    const changedAfter = riksdagEvidence({ kind: 'prop', dok_id: 'P1', relevance: 'full' });
    const added = riksdagEvidence({ kind: 'bet', dok_id: 'B1' });

    const diff = diffEvidence([kept, removedEntry, changedBefore], [kept, changedAfter, added]);
    expect(diff.unchanged).toEqual([kept]);
    expect(diff.removed).toEqual([removedEntry]);
    expect(diff.changed).toEqual([{ before: changedBefore, after: changedAfter }]);
    expect(diff.added).toEqual([added]);
  });

  it('treats every entry as added when base is a new promise file (undefined)', () => {
    const e = riksdagEvidence({ kind: 'dir', dok_id: 'D1' });
    const diff = diffEvidence(undefined, [e]);
    expect(diff.added).toEqual([e]);
    expect(diff.removed).toEqual([]);
  });
});

describe('reasoningStems', () => {
  it('picks words and the amount from an absence-claim sentence (PR #326 C3 shape)', () => {
    // The exact shape of PR #326's real unit-error case: a short Swedish-notation amount
    // ("1,445" is a decimal fraction, not "1 445 miljoner") inside the flagged sentence itself.
    const stems = reasoningStems('Beloppet 1,445 miljoner nämns inte i propositionen.');
    expect(stems).toContain('beloppet');
    expect(stems).toContain('miljoner');
    expect(stems).toContain('1,445');
  });

  it('picks words from a decision-claim sentence', () => {
    const stems = reasoningStems('Riksdagen fattade beslut om ett nytt bidrag till kommunerna.');
    expect(stems).toContain('bidrag');
    expect(stems).toContain('kommunerna');
  });

  it('picks "biföll" as a decision claim, the most common real wording, and its amount', () => {
    const stems = reasoningStems('Riksdagen biföll förslaget om 250 miljoner till satsningen.');
    expect(stems).toContain('satsningen');
    expect(stems).toContain('250');
  });

  it('also catches godkände / antog / avslog decision wordings', () => {
    expect(reasoningStems('Riksdagen godkände propositionen om bidraget.')).toContain('bidraget');
    expect(reasoningStems('Riksdagen antog lagförslaget om satsningen.')).toContain('satsningen');
    expect(reasoningStems('Riksdagen avslog motionen om satsningen.')).toContain('satsningen');
  });

  it('is empty when the reasoning makes neither claim', () => {
    expect(reasoningStems('Propositionen bereds fortfarande av utskottet.')).toEqual([]);
  });
});

describe('buildReviewContext', () => {
  it('lists every NEW riksdag document with header, live status and tier-1 extract', () => {
    const newDoc = riksdagEvidence({ kind: 'bet', dok_id: 'B1', designation: 'Bet. 2026/27:X1' });
    const head = promise({
      evidence: [newDoc],
      verdict: {
        value: 'in_progress',
        reasoning: 'Riksdagen fattade beslut om saken.',
        date: '2026-12-01',
        history: [],
      },
    });
    const ctx = buildReviewContext(
      input({
        head,
        docMeta: { B1: docMetaOf(true) },
        rawTextByDokId: {
          B1: '<dokument><text>Riksdagen beslutar att saken genomförs.</text></dokument>',
        },
      }),
    );
    expect(ctx.documents).toHaveLength(1);
    const doc = ctx.documents[0]!;
    expect(doc.dok_id).toBe('B1');
    expect(doc.designation).toBe('Bet. 2026/27:X1');
    expect(doc.live).toEqual({ decided: true });
    expect(doc.tier1Text).toContain('Titel: Title B1');
  });

  it('marks live status unknown when docMeta has no entry for the new document', () => {
    const newDoc = riksdagEvidence({ kind: 'bet', dok_id: 'B1' });
    const head = promise({ evidence: [newDoc] });
    const ctx = buildReviewContext(input({ head }));
    expect(ctx.documents[0]!.live).toBeUndefined();
  });

  it('carries preflight findings through unchanged', () => {
    const finding = {
      category: 'unit_error' as const,
      severity: 'attention' as const,
      detail: 'x',
    };
    const ctx = buildReviewContext(input({ preflightFindings: [finding] }));
    expect(ctx.preflightFindings).toEqual([finding]);
  });

  it('picks full-text passages matching the reasoning stems, not just the tier-1 extract', () => {
    const newDoc = riksdagEvidence({ kind: 'bet', dok_id: 'B1' });
    const head = promise({
      evidence: [newDoc],
      verdict: {
        value: 'in_progress',
        reasoning: 'Satsningen på urskogar nämns inte i betänkandet.',
        date: '2026-12-01',
        history: [],
      },
    });
    // A paragraph that WOULD be cut from the tier-1 extract (no recognised committee heading), but
    // is still in the document's full text, so a reviewer limited to tier-1 would miss it.
    const raw = `<dokument><text>Något helt annat stycke som bara är utfyllnad utan betydelse alls.
Utskottet konstaterar att frågan om skydd av urskogar har behandlats i ett annat sammanhang tidigare under året.</text></dokument>`;
    const ctx = buildReviewContext(input({ head, rawTextByDokId: { B1: raw } }));
    const passages = ctx.documents[0]!.passages;
    expect(passages.some((p) => p.text.includes('urskogar'))).toBe(true);
  });

  it('cuts the tier-1 extract to maxCharsPerDoc', () => {
    const newDoc = riksdagEvidence({ kind: 'bet', dok_id: 'B1' });
    const head = promise({ evidence: [newDoc] });
    const longParagraph = 'Utskottet föreslår riksdagsbeslut i frågan. '.repeat(500);
    const raw = `<dokument><text>${longParagraph}</text></dokument>`;
    const ctx = buildReviewContext(
      input({ head, rawTextByDokId: { B1: raw }, maxCharsPerDoc: 500 }),
    );
    expect(ctx.documents[0]!.tier1Text.length).toBeLessThanOrEqual(500);
    expect(ctx.documents[0]!.tier1Text).toContain('avkortat');
  });

  it('notes missing cached text instead of throwing', () => {
    const newDoc = riksdagEvidence({ kind: 'bet', dok_id: 'B1' });
    const head = promise({ evidence: [newDoc] });
    const ctx = buildReviewContext(input({ head, rawTextByDokId: {} }));
    expect(ctx.documents[0]!.tier1Text).toContain('ingen cachad text');
    expect(ctx.documents[0]!.passages).toEqual([]);
  });
});

describe('renderReviewContext', () => {
  it('renders new evidence in full and base evidence as a one-line summary', () => {
    const kept = riksdagEvidence({ kind: 'dir', dok_id: 'D1', designation: 'Dir. 2026:1' });
    const added = riksdagEvidence({ kind: 'bet', dok_id: 'B1', designation: 'Bet. 2026/27:X1' });
    const headPromise = promise({ evidence: [kept, added] });
    const basePromise = promise({ evidence: [kept] });
    const ctx = buildReviewContext(input({ base: basePromise, head: headPromise }));
    const rendered = renderReviewContext(ctx);
    expect(rendered).toContain('"dok_id": "B1"');
    expect(rendered).toContain('Dir. 2026:1');
    expect(rendered).not.toContain('"dok_id": "D1"');
  });
});
