/**
 * The fingerprint of what a model-written text about a promise was written from (bead hemsida-jpgr,
 * docs/design/analys-page.md, "Staleness"). Both `progress` (Klart / Återstår) and `analysis` carry
 * it as `basis`; when the promise's verdict, reasoning, source reference or evidence changes, the
 * stored basis no longer matches and the site stops showing the text until it is written again.
 *
 * Kept free of node:crypto and of the promise schema, so the site and the tools can both compute it
 * and promise.ts can import the field schemas without a cycle.
 */

/** The parts of a promise the fingerprint covers. */
export interface BasisInput {
  source: { id: string; page?: number | undefined; quote?: string | undefined };
  verdict: { value: string; reasoning: string };
  evidence: readonly object[];
}

/** Evidence kinds that are Riksdag documents (mirrors EVIDENCE_KINDS in promise.ts). */
const RIKSDAG_KINDS = new Set(['dir', 'sou', 'ds', 'prop', 'bet', 'sfs', 'mot', 'skr', 'vote']);

/** A Riksdag document counts by what it says (document, relevance, note), so filling in votes later
 * does not make a text stale; every other entry counts as a whole. */
function evidenceKey(e: object): unknown {
  const r = e as Record<string, unknown>;
  return RIKSDAG_KINDS.has(String(r.kind)) ? [r.kind, r.dok_id, r.relevance, r.note ?? null] : e;
}

/** 64-bit FNV-1a over the UTF-16 code units, as 16 hex digits. A change detector, not a security
 * hash. */
export function fnv1a64(s: string): string {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < s.length; i++) {
    h ^= BigInt(s.charCodeAt(i));
    h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, '0');
}

export function evidenceBasis(p: BasisInput): string {
  return fnv1a64(
    JSON.stringify([
      p.verdict.value,
      p.verdict.reasoning,
      p.source.id,
      p.source.page ?? null,
      p.source.quote ?? null,
      p.evidence.map(evidenceKey),
    ]),
  );
}

export const BASIS_PATTERN = /^[0-9a-f]{16}$/;

/** True when `field` (a `progress` or `analysis` record) was written from the promise as it is now. */
export function isCurrent(p: BasisInput, field: { basis: string } | undefined): boolean {
  return field !== undefined && field.basis === evidenceBasis(p);
}

/** What a decision's headline is written from (bead hemsida-5l60.11): the title, the outcome, the
 * riksdag's summary and the points. Vote tallies, laws and motions are left out, so filling them in
 * later does not make a text stale. */
export function decisionTextBasis(d: {
  title: string;
  outcome: string;
  summary: readonly string[];
  points: readonly {
    punkt: number;
    rubrik: string;
    kind: string;
    winner: string;
    vilande?: true | undefined;
  }[];
}): string {
  return fnv1a64(
    JSON.stringify([
      d.title,
      d.outcome,
      d.summary,
      d.points.map((p) => [p.punkt, p.rubrik, p.kind, p.winner, p.vilande ?? false]),
    ]),
  );
}

/** What a decision's Analys is written from (bead hemsida-5l60.15): everything the headline is
 * written from, the votes on each point and the linked promises. Laws and motion files are left
 * out, so filling them in later does not make a text stale. */
export function decisionAnalysisBasis(
  d: Omit<Parameters<typeof decisionTextBasis>[0], 'points'> & {
    points: readonly (Parameters<typeof decisionTextBasis>[0]['points'][number] & {
      vote?: { totals: readonly number[] } | undefined;
    })[];
  },
  linked: readonly { id: string; relevance: string; against: boolean }[],
): string {
  return fnv1a64(
    JSON.stringify([
      decisionTextBasis(d),
      d.points.map((p) => p.vote?.totals ?? null),
      [...linked]
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((l) => [l.id, l.relevance, l.against]),
    ]),
  );
}
