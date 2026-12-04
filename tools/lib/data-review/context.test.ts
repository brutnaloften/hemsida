import { describe, expect, it } from 'vitest';
import type { DocumentStatus } from '../riksdag.ts';
import { promiseSchema, type Evidence, type PromiseRecord } from '../schema.ts';
import {
  buildReviewContext,
  diffEvidence,
  evidenceKey,
  normalizeDigits,
  reasoningStems,
  renderReviewContext,
  type BuildReviewContextInput,
} from './context.ts';

// Verbatim reasoning strings from PR #326's real production data (commit 6877efda, src/data/2026-2030/
// promises/val2026-c-skydda-urskogar.json and val2026-s-ta-fram-en-vattenstrategi-och-vidta-atgarder-for-en-
// trygg-ti.json), pasted exactly as committed — NOT invented — so the regression tests below prove the
// fix against the actual cases code review round 2 reported as still failing, not a synthetic stand-in.
const REAL_URSKOGAR_REASONING =
  'Regeringen lade i november 2026 fram budgetpropositionen för 2027 för området klimat, miljö och natur. ' +
  'Den innehåller anslag för skydd av värdefull natur, cirka 775,5 miljoner kronor, och för åtgärder för ' +
  'värdefull natur, som kan användas till skogsskydd. Dokumentet visar ett förslag och gäller en del av ' +
  'löftet, eftersom urskogar inte nämns särskilt.';
const REAL_VATTENSTRATEGI_REASONING =
  'Regeringen föreslog i budgetpropositionen för 2027, den 12 november 2026, medel till åtgärder för ' +
  'beredskap inom livsmedels- och dricksvattenområdet: 1,445 miljoner kronor samt en ' +
  'beställningsbemyndigande på 2,180 miljoner. Förslaget hör till delen av löftet som gäller åtgärder för ' +
  'trygg tillgång till rent vatten. Dokumentet visar förslag, inget beslut, och inga steg för själva ' +
  'vattenstrategin.';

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

describe('normalizeDigits', () => {
  it('makes a comma-decimal and a space-thousands notation of the same figure compare equal', () => {
    expect(normalizeDigits('1,445')).toBe(normalizeDigits('1 445'));
    expect(normalizeDigits('1,445')).toBe('1445');
  });

  it('strips a no-break space between digits too', () => {
    expect(normalizeDigits('1 445')).toBe('1445');
  });

  it('leaves non-digit-adjacent punctuation alone', () => {
    expect(normalizeDigits('Dokumentet visar förslag, inget beslut.')).toBe(
      'Dokumentet visar förslag, inget beslut.',
    );
  });
});

describe('reasoningStems', () => {
  it('picks up the real urskogar reversed-absence-claim case (PR #326 C2)', () => {
    // "urskogar inte nämns särskilt" is the REVERSED word order ("inte nämns", not "nämns inte"):
    // absenceSentences alone misses it, which is exactly why REVERSED_ABSENCE is reused here.
    const stems = reasoningStems(REAL_URSKOGAR_REASONING);
    expect(stems).toContain('urskogar');
    // The amount in an unrelated, unflagged sentence is still picked up (numbers are global).
    expect(stems).toContain('775,5');
  });

  it('picks up the real vattenstrategi unit-error case (PR #326 C3)', () => {
    // Neither "1,445 miljoner kronor samt en beställningsbemyndigande på 2,180 miljoner" nor the
    // sentence it sits in makes an absence or decision claim, so the OLD (round-2) code that only
    // looked at flagged sentences returned [] for this reasoning — verified by running it before
    // this fix (code review round 2's own repro). Numbers are now pulled from the whole reasoning.
    const stems = reasoningStems(REAL_VATTENSTRATEGI_REASONING);
    expect(stems).toContain('1,445');
    expect(stems).toContain('2,180');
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

  it('finds a real full-text passage for the real urskogar reversed-absence-claim case (PR #326 C2)', () => {
    const newDoc = riksdagEvidence({ kind: 'prop', dok_id: 'P1' });
    const head = promise({
      evidence: [newDoc],
      verdict: {
        value: 'in_progress',
        reasoning: REAL_URSKOGAR_REASONING,
        date: '2026-12-04',
        history: [],
      },
    });
    const raw = `<dokument><text>Något helt annat stycke som bara är utfyllnad utan betydelse alls.
Utredningen föreslår riktade medel för skydd av gammal skog och urskogar i norra Sverige, utöver det generella naturvårdsanslaget.</text></dokument>`;
    const ctx = buildReviewContext(input({ head, rawTextByDokId: { P1: raw } }));
    const passages = ctx.documents[0]!.passages;
    const match = passages.find((p) => p.text.includes('urskogar'));
    expect(match).toBeDefined();
    // The ORIGINAL paragraph text is shown verbatim, not a digit-normalized matching copy (there
    // is no number in this paragraph to normalize, but the sentence must be byte-for-byte intact).
    expect(match!.text).toContain(
      'Utredningen föreslår riktade medel för skydd av gammal skog och urskogar i norra Sverige, utöver det generella naturvårdsanslaget.',
    );
  });

  it('finds a real full-text passage for the real vattenstrategi unit-error case (PR #326 C3), across notations', () => {
    const newDoc = riksdagEvidence({ kind: 'prop', dok_id: 'P1' });
    const head = promise({
      evidence: [newDoc],
      verdict: {
        value: 'in_progress',
        reasoning: REAL_VATTENSTRATEGI_REASONING,
        date: '2026-12-04',
        history: [],
      },
    });
    // The source document's own Swedish thousands notation: a SPACE between "1" and "445", not the
    // reasoning's decimal comma — exactly the mismatch `normalizeDigits` exists to bridge.
    const raw = `<dokument><text>Något helt annat stycke som bara är utfyllnad utan betydelse alls.
Regeringen avsätter 1 445 miljoner kronor till åtgärder för livsmedels- och dricksvattenberedskap under perioden.</text></dokument>`;
    const ctx = buildReviewContext(input({ head, rawTextByDokId: { P1: raw } }));
    const passages = ctx.documents[0]!.passages;
    expect(passages.some((p) => p.text.includes('1 445 miljoner'))).toBe(true);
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
