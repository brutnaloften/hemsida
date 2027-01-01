/**
 * What the writer of a decision's Analys sees (bead hemsida-5l60.15): the decision file, the linked
 * promises, passages from the proposition and the betänkande, and the reservations.
 */
import { mainPoint, partyStance } from '../../../src/lib/decision-page.ts';
import { impactPassages, searchTerms, selectPassages } from '../analysis/material.ts';
import {
  annotateParagraphs,
  parseRiksdagText,
  trailingParties,
  type Paragraph,
} from '../riksdag-text.ts';
import { PARTIES, type Decision, type DecisionPoint } from '../schema.ts';
import { renderUntrusted } from '../submission/untrusted.ts';
import { stanceWord, type LinkedPromise } from './data.ts';

export interface AnalysisDocument {
  id: string;
  kind: 'bet' | 'prop';
  label: string;
  fullText: string;
}

export interface DecisionMaterial {
  decision: Decision;
  linked: LinkedPromise[];
  documents: AnalysisDocument[];
  /** Parties with a reservation or a motion against the proposal here. */
  opposing: string[];
  prompt: string;
}

/** Fetches a document's `.text`, or null when there is none. */
export type FetchText = (dokId: string) => Promise<string | null>;

/** Propositions read per decision: a budget betänkande handles many. */
const MAX_PROPOSITIONS = 2;
const RESERVATION_CHARS = 2800;
const RESERVATIONS_TOTAL = 16_000;
/** What a reservation past the total still gets: what it proposes. */
const PROPOSAL_ONLY_CHARS = 600;
/** Marks left-out text, so the writer and the screen know that a reservation is not whole. */
export const CUT = '[… förkortat …]';
/** Under this many characters a document counts as having no text. */
const MIN_TEXT_CHARS = 200;

const plain = (paras: readonly Paragraph[]) => paras.map((p) => p.text).join('\n');

function voteLine(d: Decision, p: DecisionPoint): string {
  const head = `Punkt ${p.punkt}, ${p.rubrik}${p.punkt === d.main_point ? ' (huvudpunkten)' : ''}`;
  const winner =
    p.winner === 'reservation'
      ? ', en reservation vann'
      : p.winner === 'rejected'
        ? ', utskottets förslag föll'
        : '';
  if (!p.vote) {
    const how =
      p.method === 'vote'
        ? 'omröstning utan redovisade siffror'
        : 'beslutad utan omröstning, så inget parti röstar ja eller nej';
    return `${head}${winner}: ${how}`;
  }
  const [ja, nej, avstar] = p.vote.totals;
  const side = (value: string) =>
    PARTIES.filter((party) => partyStance(p.vote!.parties[party]) === value).join(', ') || '-';
  const rows = PARTIES.flatMap((party) => {
    const row = p.vote!.parties[party];
    return row ? [`${party} ${row[0]}/${row[1]}/${row[2]}`] : [];
  }).join(', ');
  const about = p.vote.about === 'reasoning' ? ' (omröstning om motiveringen)' : '';
  return `${head}${winner}${about}: ${ja} ja mot ${nej} nej, ${avstar} avstår. Ja: ${side('yes')}. Nej: ${side('no')}. Avstår: ${side('abstain')}. Ja/nej/avstår per parti: ${rows}.`;
}

function promiseLines(d: Decision, linked: readonly LinkedPromise[]): string[] {
  const vote = mainPoint(d)?.vote;
  return linked.map((p) => {
    const way = p.against
      ? 'beslutet MOTVERKAR löftet'
      : p.relevance === 'full'
        ? 'beslutet går i löftets riktning (hela löftet)'
        : 'beslutet går i löftets riktning (en del av löftet)';
    const parties = p.parties
      .map((party) => {
        const stance =
          vote?.about === 'decision'
            ? stanceWord(partyStance(vote.parties[party as keyof typeof vote.parties]))
            : undefined;
        return `${party} (${p.roles[party] ?? 'okänd roll'}${stance ? `, röstade ${stance} på huvudpunkten` : ''})`;
      })
      .join(', ');
    return `- ${parties}: "${p.title}". ${p.description} [${way}]`;
  });
}

/**
 * Where the betänkande's reservations start and end. The shared annotator stops calling a paragraph
 * a reservation at "Förslag till riksdagsbeslut", so the section is cut out here by its headings.
 */
export function splitReservations(paras: readonly Paragraph[]) {
  const start = paras.findIndex((p) => p.heading && /^Reservation(er)?$/.test(p.text));
  if (start < 0) return { committee: [...paras], reservations: [] };
  const after = paras.findIndex(
    (p, i) => i > start && p.heading && /^(Särskil|Bilaga|Förteckning)/.test(p.text),
  );
  return {
    committee: paras.slice(0, start),
    reservations: paras.slice(start, after < 0 ? paras.length : after),
  };
}

/**
 * At most about `max` characters: the start and the end, since reservations close with what they
 * want ("Med hänvisning till det anförda anser vi ...").
 */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.4);
  return `${text.slice(0, head)} ${CUT} ${text.slice(head - max)}`;
}

/**
 * The reservations' text, those on the main point first. Each one's proposed decision comes first,
 * then its reasons. What is too long loses its middle, marked: mostly the reasons, but a proposal
 * longer than its half of the room is cut too.
 */
export function reservations(paras: readonly Paragraph[], mainPunkt: number | null) {
  const groups: { parties: string[]; title: string; proposal: string[]; reasons: string[] }[] = [];
  let reasons = false;
  for (const p of paras) {
    const parties = p.heading ? trailingParties(p.text) : [];
    if (parties.length > 0) {
      groups.push({ parties, title: p.text, proposal: [], reasons: [] });
      reasons = false;
    } else if (p.heading) {
      // Subheadings of the reasons stay in the reasons.
      reasons ||= /^Ställningstagande/.test(p.text);
    } else if (!/^(av [A-ZÅÄÖ]|\d{4}\/\d{2}:)/.test(p.text)) {
      groups.at(-1)?.[reasons ? 'reasons' : 'proposal'].push(p.text);
    }
  }
  const main = (title: string) =>
    mainPunkt !== null && new RegExp(`punkt ${mainPunkt}(?!\\d)`).test(title) ? 0 : 1;
  groups.sort((a, b) => main(a.title) - main(b.title));
  const lines: string[] = [];
  let used = 0;
  const parties = new Set<string>();
  for (const g of groups) {
    g.parties.forEach((x) => parties.add(x));
    const full = used < RESERVATIONS_TOTAL;
    const proposal = clip(g.proposal.join(' '), full ? RESERVATION_CHARS / 2 : PROPOSAL_ONLY_CHARS);
    const why = full ? clip(g.reasons.join(' '), RESERVATION_CHARS - proposal.length) : CUT;
    const text = [
      proposal ? `Förslag till beslut: ${proposal}` : '',
      g.reasons.length > 0 ? `Motivering: ${why}` : '',
    ]
      .filter(Boolean)
      .join(' ');
    used += text.length;
    lines.push(`[Reservation (${g.parties.join(', ')}) · ${g.title}] ${text}`);
  }
  return { text: lines.join('\n'), parties: [...parties] };
}

/** Undefined when the betänkande or a proposition has no text: nothing is written from thin air. */
export async function decisionMaterial(
  decision: Decision,
  linked: LinkedPromise[],
  fetchText: FetchText,
): Promise<DecisionMaterial | { missing: string[] }> {
  const d = decision;
  const wanted = [
    { id: d.dok_id, kind: 'bet' as const, label: `Bet. ${d.rm}:${d.beteckning}` },
    ...d.proposals
      .filter((p) => p.kind === 'proposition')
      .slice(0, MAX_PROPOSITIONS)
      .map((p) => ({ id: p.dok_id, kind: 'prop' as const, label: `Prop. ${p.designation}` })),
  ];
  const documents: (AnalysisDocument & { paragraphs: Paragraph[] })[] = [];
  const missing: string[] = [];
  for (const doc of wanted) {
    const raw = await fetchText(doc.id);
    const paragraphs = raw ? annotateParagraphs(parseRiksdagText(raw), doc.kind) : [];
    const fullText = plain(paragraphs);
    if (fullText.length < MIN_TEXT_CHARS) missing.push(doc.id);
    else documents.push({ ...doc, fullText, paragraphs });
  }
  if (missing.length > 0) return { missing };

  const terms = searchTerms({
    title: d.title,
    description: linked.map((p) => p.title).join(' '),
    keywords: linked.flatMap((p) => p.keywords),
  });
  const passages: string[] = [];
  let opposing: string[] = [];
  let reservationText = '';
  for (const doc of documents) {
    const heading = `${doc.label}, id ${doc.id}`;
    if (doc.kind === 'prop') {
      passages.push(
        `${heading} (regeringens proposition):`,
        renderUntrusted(heading, selectPassages(doc.paragraphs, terms, 10000)),
      );
      const impact = impactPassages(doc.paragraphs, terms, 7000);
      if (impact) {
        passages.push(
          `${heading}, konsekvensanalysen:`,
          renderUntrusted(`${heading}, konsekvenser`, impact),
        );
      }
    } else {
      const split = splitReservations(doc.paragraphs);
      passages.push(
        `${heading} (utskottets betänkande):`,
        renderUntrusted(
          heading,
          selectPassages(split.committee, terms, documents.length > 1 ? 7000 : 14000),
        ),
      );
      const r = reservations(split.reservations, d.main_point);
      reservationText = r.text;
      opposing = r.parties;
    }
  }
  const against = d.points.flatMap((p) => p.vote?.against ?? []);
  const motionParties = d.motions.flatMap((m) => (m.follow_up && m.party ? [m.party] : []));
  opposing = [...new Set([...opposing, ...against, ...motionParties])].sort();

  const prompt = [
    `Beslut: ${d.title} (Bet. ${d.rm}:${d.beteckning}), beslutat ${d.date}.`,
    'Riksdagens egen sammanfattning (visas redan på sidan):',
    ...(d.summary.length > 0 ? d.summary : ['(ingen)']),
    ...(d.laws.length > 0
      ? ['Lagar:', ...d.laws.map((l) => `- ${l.title}; gäller från ${l.in_force ?? 'okänt datum'}`)]
      : []),
    '',
    'Omröstningar (tabellen visas redan på sidan):',
    ...d.points
      .filter((p) => p.method === 'vote' || p.punkt === d.main_point)
      .map((p) => voteLine(d, p)),
    '',
    'Löften som beslutet rör (listan visas redan på sidan, med varje partis röst):',
    ...promiseLines(d, linked),
    '',
    'Dokument:',
    ...passages,
    ...(reservationText
      ? [
          '',
          `Reservationer i ${documents[0]!.label}:`,
          renderUntrusted('reservationer', reservationText),
        ]
      : []),
  ].join('\n');

  return {
    decision: d,
    linked,
    documents: documents.map(({ paragraphs: _, ...doc }) => doc),
    opposing,
    prompt,
  };
}
