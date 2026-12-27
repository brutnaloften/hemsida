import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { DocumentStatus } from '../riksdag.ts';
import { evidenceBasis, promiseSchema, type Evidence, type PromiseRecord } from '../schema.ts';
import {
  buildReviewContext,
  DEFAULT_PASSAGES_PER_DOC,
  diffEvidence,
  evidenceKey,
  normalizeDigits,
  reasoningStems,
  absenceSubject,
  renderReviewContext,
  reviewProgress,
  toSearchStem,
  type BuildReviewContextInput,
} from './context.ts';

/** Real `Prop. 2026/27:1` chapters fetched verbatim from data.riksdagen.se (HE031d22, HE031d25) —
 * see the "finds the real relevant passage..." tests below (code review round 3). */
const FIXTURES_DIR = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures');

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

describe('toSearchStem', () => {
  it('trims a bounded suffix off a short-ish word, so Swedish inflection does not break matching', () => {
    // PR #326 C2: the real document says "urskog" (singular), the reasoning says "urskogar"
    // (plural). The full, un-trimmed stem does not fit as a substring of the shorter document
    // word at all; the trimmed one does.
    expect('urskog'.includes('urskogar')).toBe(false);
    expect(toSearchStem('urskogar')).toBe('urskog');
    expect('urskog'.includes(toSearchStem('urskogar'))).toBe(true);
  });

  it('keeps most of a long compound word (round 4: a fixed 6-char prefix was too aggressive)', () => {
    // A fixed 6-character PREFIX cut reduced "skogsskyddet" to "skogss", which also matched the
    // unrelated word "Skogsstyrelsen" — a false positive for a claim that is actually true
    // (round 4's real finding on HE031d22). The bounded suffix trim keeps 9 of 12 characters.
    expect(toSearchStem('skogsskyddet')).toBe('skogsskyd');
    expect('skogsstyrelsen'.includes(toSearchStem('skogsskyddet'))).toBe(false);
  });

  it('leaves a word stem at or below the min-kept length unchanged', () => {
    expect(toSearchStem('bidrag')).toBe('bidrag');
    expect(toSearchStem('löfte')).toBe('löfte');
  });

  it('never trims more than WORD_STEM_MAX_TRIM characters, regardless of word length', () => {
    // A very long word still keeps everything except its last 3 characters, never collapsing to
    // the old fixed 6-character floor once the word is long enough that doing so would lose more
    // than 3 characters' worth of (potentially distinguishing) suffix.
    const long = 'budgetpropositionens';
    expect(toSearchStem(long)).toBe(long.slice(0, long.length - 3));
  });

  it('normalizes a number stem instead of trimming it', () => {
    expect(toSearchStem('1,445')).toBe('1445');
  });
});

describe('absenceSubject', () => {
  it('takes the content word nearest before the negation, else the first after it', () => {
    expect(absenceSubject('Skogsskyddet nämns inte, och inga medel anvisas till det.')).toBe(
      'skogsskyddet',
    );
    expect(absenceSubject('Satsningen på urskogar nämns inte i betänkandet.')).toBe('urskogar');
    expect(absenceSubject('Dokumentet visar förslag och inga steg för vattenstrategin.')).toBe(
      'steg',
    );
    expect(absenceSubject('Det finns inte.')).toBeUndefined();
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
    // "2026" and "2027" are dropped (year-shaped): on a real budget document almost every
    // paragraph mentions the fiscal year, so keeping them would swamp the ranking (round 3).
    expect(stems).not.toContain('2026');
    expect(stems).not.toContain('2027');
    // Boilerplate words carry no topic information and are excluded too (round 3).
    expect(stems).not.toContain('dokumentet');
    expect(stems).not.toContain('förslag');
    expect(stems).not.toContain('gäller');
    expect(stems).not.toContain('löftet');
    expect(stems).not.toContain('eftersom');
    expect(stems).not.toContain('nämns');
  });

  it('picks up the real vattenstrategi unit-error case (PR #326 C3)', () => {
    // Neither "1,445 miljoner kronor samt en beställningsbemyndigande på 2,180 miljoner" nor the
    // sentence it sits in makes an absence or decision claim, so the OLD (round-2) code that only
    // looked at flagged sentences returned [] for this reasoning — verified by running it before
    // this fix (code review round 2's own repro). Numbers are now pulled from the whole reasoning.
    const stems = reasoningStems(REAL_VATTENSTRATEGI_REASONING);
    expect(stems).toContain('1,445');
    expect(stems).toContain('2,180');
    expect(stems).not.toContain('2026');
    expect(stems).not.toContain('2027');
  });

  it('drops a year-shaped bare number but keeps a decimal amount of the same length', () => {
    const stems = reasoningStems(
      'Riksdagen fattade beslut 2026 om 1,234 miljoner till ett nytt bidrag.',
    );
    expect(stems).not.toContain('2026');
    expect(stems).toContain('1,234');
  });

  it('does not merge two distinct numbers separated by a comma-and-space into one stem', () => {
    // "2025, 2026" (two enumerated years) must not become the garbage stem "20252026" — both are
    // dropped anyway (year-shaped), but the regex itself must not bridge them in the first place
    // (round 3: the old `/\d[\d\s.,]*\d/` pattern did exactly that).
    const stems = reasoningStems(
      'Riksdagen biföll förslaget för åren 2025, 2026 om 5,678 miljoner.',
    );
    expect(stems).not.toContain('20252026');
    expect(stems).toContain('5,678');
  });

  it('excludes the absence/decision trigger words themselves as stems (they find the sentence, not its topic)', () => {
    const stems = reasoningStems('Riksdagen fattade beslut om ett nytt bidrag till kommunerna.');
    expect(stems).not.toContain('beslut');
    expect(stems).not.toContain('riksdagen');
    expect(stems).not.toContain('fattade');
    // "till" is common enough on its own (round 5: 34% of real paragraphs in a real fixture) to
    // swamp the ranking just like a year number does.
    expect(stems).not.toContain('till');
  });

  it('excludes "inga", "ingen" and "inget" (round 5: each matches ~550 real paragraphs as a substring of "-ningar"/"-ningen" word endings)', () => {
    const stems = reasoningStems(
      'Skogsskyddet nämns inte, och inga eller inget av detta finns, ingen del kvarstår.',
    );
    expect(stems).not.toContain('inga');
    expect(stems).not.toContain('ingen');
    expect(stems).not.toContain('inget');
    expect(stems).toContain('skogsskyddet');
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

  it('finds the real relevant passage, ranked into the top 5, for the real urskogar case against the REAL cited document (PR #326 C2)', () => {
    // The ACTUAL document cited by this promise's evidence (HE031d22, Prop. 2026/27:1, Utgiftsområde
    // 20) fetched from data.riksdagen.se and committed verbatim as a fixture (code review round 3:
    // two prior rounds used an invented document, which proved nothing about real ranking behaviour
    // against the dozens of real, genuinely competing budget paragraphs this document actually has).
    const raw = readFileSync(resolve(FIXTURES_DIR, 'HE031d22.xml'), 'utf8');
    const newDoc = riksdagEvidence({ kind: 'prop', dok_id: 'HE031d22' });
    const head = promise({
      evidence: [newDoc],
      verdict: {
        value: 'in_progress',
        reasoning: REAL_URSKOGAR_REASONING,
        date: '2026-12-04',
        history: [],
      },
    });
    const ctx = buildReviewContext(input({ head, rawTextByDokId: { HE031d22: raw } }));
    const passages = ctx.documents[0]!.passages;
    expect(passages.length).toBeGreaterThan(0);
    expect(passages.length).toBeLessThanOrEqual(DEFAULT_PASSAGES_PER_DOC);
    // The real document says "urskog" (singular); the reasoning says "urskogar" (plural) — this is
    // the exact inflection mismatch the suffix-trim fix (`toSearchStem`) exists to bridge.
    expect(passages.some((p) => p.text.toLowerCase().includes('urskog'))).toBe(true);
  });

  it('finds the real relevant passage, ranked into the top 5, for the real vattenstrategi case against the REAL cited document (PR #326 C3)', () => {
    // The ACTUAL document cited by this promise's evidence (HE031d25, Prop. 2026/27:1, Utgiftsområde
    // 23), fetched and committed verbatim, same as the urskogar fixture above.
    const raw = readFileSync(resolve(FIXTURES_DIR, 'HE031d25.xml'), 'utf8');
    const newDoc = riksdagEvidence({ kind: 'prop', dok_id: 'HE031d25' });
    const head = promise({
      evidence: [newDoc],
      verdict: {
        value: 'in_progress',
        reasoning: REAL_VATTENSTRATEGI_REASONING,
        date: '2026-12-04',
        history: [],
      },
    });
    const ctx = buildReviewContext(input({ head, rawTextByDokId: { HE031d25: raw } }));
    const passages = ctx.documents[0]!.passages;
    expect(passages.length).toBeGreaterThan(0);
    expect(passages.length).toBeLessThanOrEqual(DEFAULT_PASSAGES_PER_DOC);
    // The document's own thousands notation ("1 445 000", space-separated) vs. the reasoning's
    // decimal-comma notation ("1,445 miljoner") — exactly the `normalizeDigits` case.
    expect(passages.some((p) => p.text.includes('1 445'))).toBe(true);
    expect(passages.some((p) => p.text.includes('2 180') || p.text.includes('1:26'))).toBe(true);
  });

  it('returns NO passages for a TRUE absence claim against the REAL document (round 4: the prefix cut was too aggressive)', () => {
    // "skogsskyddet" does not occur anywhere in the real HE031d22 fixture (only "Skogsstyrelsen"
    // does, an unrelated word). A 6-character PREFIX cut ("skogss") matched that unrelated word in
    // 17 real paragraphs, feeding the judge spurious "nearby" passages for a claim that is actually
    // TRUE — the opposite failure mode from this bead's purpose. The bounded SUFFIX trim
    // (`toSearchStem`'s `WORD_STEM_MAX_TRIM`) keeps enough of the word that it correctly finds none.
    const raw = readFileSync(resolve(FIXTURES_DIR, 'HE031d22.xml'), 'utf8');
    const newDoc = riksdagEvidence({ kind: 'prop', dok_id: 'HE031d22' });
    const head = promise({
      evidence: [newDoc],
      verdict: {
        value: 'in_progress',
        reasoning: 'Skogsskyddet nämns inte i propositionen.',
        date: '2026-12-04',
        history: [],
      },
    });
    const ctx = buildReviewContext(input({ head, rawTextByDokId: { HE031d22: raw } }));
    expect(ctx.documents[0]!.passages).toEqual([]);
  });

  it('does not merge a year and a following amount in the same sentence into one unmatchable stem', () => {
    // "den 2027 1 445" previously matched NUMBER_STEM's old alternative greedily as one blob
    // ("2027 1 445" -> "20271445" after normalization), hiding the real "1 445" amount from the
    // real document. Each space-separated continuation group must now be exactly 3 digits (a real
    // Swedish thousands group), so the year and the amount stay separate tokens.
    const raw = readFileSync(resolve(FIXTURES_DIR, 'HE031d25.xml'), 'utf8');
    const newDoc = riksdagEvidence({ kind: 'prop', dok_id: 'HE031d25' });
    const head = promise({
      evidence: [newDoc],
      verdict: {
        value: 'in_progress',
        reasoning: 'Riksdagen fattade beslut den 2027 1 445 om satsningen.',
        date: '2026-12-04',
        history: [],
      },
    });
    const ctx = buildReviewContext(input({ head, rawTextByDokId: { HE031d25: raw } }));
    const passages = ctx.documents[0]!.passages;
    expect(passages.some((p) => p.text.includes('1 445'))).toBe(true);
  });

  it('does not merge a year and a following 3-digit-first-group amount into one unmatchable stem', () => {
    // Round 4's own fix (one continuation group must be exactly 3 digits) still merged "2027 445
    // 000" into one "2027445000" blob, because nothing bounded the FIRST group's length: a 4-digit
    // year followed by a 3-digit continuation group still matched the old pattern entirely. The
    // first group is now bounded to 1-3 digits (a real Swedish thousands group's first group is
    // never 4+ digits), so the year and the amount stay separate tokens.
    const raw = readFileSync(resolve(FIXTURES_DIR, 'HE031d25.xml'), 'utf8');
    const newDoc = riksdagEvidence({ kind: 'prop', dok_id: 'HE031d25' });
    const head = promise({
      evidence: [newDoc],
      verdict: {
        value: 'in_progress',
        reasoning: 'Riksdagen fattade beslut 2027 445 000 om satsningen.',
        date: '2026-12-04',
        history: [],
      },
    });
    const ctx = buildReviewContext(input({ head, rawTextByDokId: { HE031d25: raw } }));
    const passages = ctx.documents[0]!.passages;
    expect(passages.some((p) => p.text.includes('1 445 000'))).toBe(true);
  });

  it('returns NO passages for a true absence claim that also uses "till"/"inga"/"inget" (round 5: these function words alone matched hundreds of real paragraphs)', () => {
    // Isolates exactly the round-5 fix: every word here besides the claim's own subject
    // ("skogsskyddet", genuinely absent from the real document) is a stopword, including "till",
    // "inga" and "inget" — before round 5 these three alone were common enough (the reviewer found
    // "till" in 34% of real paragraphs) to make this return spurious passages regardless of what
    // the claim is actually about.
    const raw = readFileSync(resolve(FIXTURES_DIR, 'HE031d22.xml'), 'utf8');
    const newDoc = riksdagEvidence({ kind: 'prop', dok_id: 'HE031d22' });
    const head = promise({
      evidence: [newDoc],
      verdict: {
        value: 'in_progress',
        reasoning:
          'Skogsskyddet nämns inte i propositionen. Det gäller inte till någon del, och inga eller inget av detta finns.',
        date: '2026-12-04',
        history: [],
      },
    });
    const ctx = buildReviewContext(input({ head, rawTextByDokId: { HE031d22: raw } }));
    expect(ctx.documents[0]!.passages).toEqual([]);
  });

  it.each([
    'Skogsskyddet nämns inte, och inga medel anvisas till det.',
    'Skogsskyddet nämns inte i propositionen och ingen satsning görs.',
  ])(
    'returns NO passages when a true absence claim also has generic words (hemsida-a41w): %s',
    (reasoning) => {
      const raw = readFileSync(resolve(FIXTURES_DIR, 'HE031d22.xml'), 'utf8');
      const newDoc = riksdagEvidence({ kind: 'prop', dok_id: 'HE031d22' });
      const head = promise({
        evidence: [newDoc],
        verdict: { value: 'in_progress', reasoning, date: '2026-12-04', history: [] },
      });
      const ctx = buildReviewContext(input({ head, rawTextByDokId: { HE031d22: raw } }));
      expect(ctx.documents[0]!.passages).toEqual([]);
    },
  );

  it('drops a stem that becomes a stopword after trimming ("beslutats" -> "beslut")', () => {
    const newDoc = riksdagEvidence({ kind: 'bet', dok_id: 'B1' });
    const head = promise({
      evidence: [newDoc],
      verdict: {
        value: 'in_progress',
        reasoning: 'Urskogar nämns inte, och inget har beslutats.',
        date: '2026-12-01',
        history: [],
      },
    });
    const raw = `<dokument><html><p>Ett stycke om skydd av urskogar som är långt nog att räknas här.</p>
<p>Ett annat stycke där riksdagen har beslutat något helt annat i en annan fråga.</p></html></dokument>`;
    const ctx = buildReviewContext(input({ head, rawTextByDokId: { B1: raw } }));
    const passages = ctx.documents[0]!.passages;
    expect(passages.map((p) => p.text)).toEqual([
      'Ett stycke om skydd av urskogar som är långt nog att räknas här.',
    ]);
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

describe('the decision date of a betänkande (hemsida-vq7f)', () => {
  it('shows the judge the decision date next to the publication date', () => {
    const head = promise({
      evidence: [riksdagEvidence({ kind: 'bet', dok_id: 'B1', date: '2026-05-28' })],
    });
    const meta: DocumentStatus = {
      ...docMetaOf(true),
      activities: [
        { kod: 'BES', namn: '', datum: '2026-06-15 00:00:00', status: 'inträffat', ordning: '' },
      ],
    };
    const ctx = buildReviewContext(input({ head, docMeta: { B1: meta } }));
    expect(ctx.documents[0]!.live).toEqual({ decided: true, decisionDate: '2026-06-15' });
    expect(renderReviewContext(ctx)).toContain(
      'decided 2026-06-15; the document date is its publication',
    );
  });
});

describe('reviewProgress / the progress section (hemsida-jpgr)', () => {
  const doc = riksdagEvidence({ kind: 'prop', dok_id: 'P1', designation: 'Prop. 2026/27:42' });
  const law = riksdagEvidence({
    kind: 'sfs',
    dok_id: 'sfs-2026-1',
    designation: 'SFS 2026:1',
    relevance: 'partial',
  });
  const assessed = promise({
    evidence: [doc, law],
    verdict: {
      value: 'in_progress',
      reasoning: 'Regeringen har lagt fram Prop. 2026/27:42 om saken.',
      date: '2026-12-01',
      history: [],
    },
  });
  const lists = {
    date: '2026-12-26',
    by: 'ai' as const,
    model: 'claude-sonnet-5-5',
    done: [{ text: 'Riksdagen har beslutat lagen om en del av saken.', cites: ['sfs-2026-1'] }],
    remaining: [{ text: 'Regeringen behöver lägga fram resten av förslaget.', cites: ['P1'] }],
    against: [],
  };
  const withLists = (p: PromiseRecord, basis = evidenceBasis(p)): PromiseRecord =>
    ({ ...p, progress: { basis, ...lists } }) as PromiseRecord;

  it('shows current lists, marked as new when base had none', () => {
    const head = withLists(assessed);
    const ctx = buildReviewContext(input({ head }));
    expect(ctx.progress).toEqual({
      changed: true,
      done: lists.done,
      remaining: lists.remaining,
      against: [],
    });
    const text = renderReviewContext(ctx);
    expect(text).toContain('Progress lists shown on the promise page');
    expect(text).toContain('new or changed in this PR');
    expect(text).toContain('[cites: P1]');
    expect(text).toContain('[cites: sfs-2026-1]');
  });

  it('marks lists that base already had, unchanged and current', () => {
    const head = withLists(assessed);
    expect(reviewProgress(head, head)?.changed).toBe(false);
  });

  it('leaves out stale lists: the site does not show them', () => {
    const head = withLists(assessed, '0000000000000000');
    const ctx = buildReviewContext(input({ head }));
    expect(ctx.progress).toBeUndefined();
    expect(renderReviewContext(ctx)).not.toContain('Progress lists');
  });

  it('leaves out lists the page does not show (no decided Klart line)', () => {
    const head = {
      ...assessed,
      progress: { basis: evidenceBasis(assessed), ...lists, done: [] },
    } as PromiseRecord;
    expect(reviewProgress(undefined, head)).toBeUndefined();
  });

  it('leaves out an omitted record (no lists on purpose): the site shows none', () => {
    const head = {
      ...assessed,
      progress: {
        basis: evidenceBasis(assessed),
        ...lists,
        done: [],
        remaining: [],
        omitted: true,
      },
    } as PromiseRecord;
    const ctx = buildReviewContext(input({ head }));
    expect(ctx.progress).toBeUndefined();
    expect(renderReviewContext(ctx)).not.toContain('Progress lists');
  });

  it('counts lists replacing an omitted record as new', () => {
    const omitted = {
      ...assessed,
      progress: {
        basis: evidenceBasis(assessed),
        ...lists,
        done: [],
        remaining: [],
        omitted: true,
      },
    } as PromiseRecord;
    expect(reviewProgress(omitted, withLists(assessed))?.changed).toBe(true);
  });

  it('leaves out the section when there are no lists', () => {
    expect(reviewProgress(undefined, assessed)).toBeUndefined();
  });
});
