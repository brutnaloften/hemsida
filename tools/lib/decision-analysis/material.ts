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
import { chamberMaterial } from './chamber.ts';
import { stanceWord, type LinkedPromise } from './data.ts';

export interface AnalysisDocument {
  id: string;
  kind: 'bet' | 'prop' | 'prot';
  label: string;
  fullText: string;
}

export interface DecisionMaterial {
  decision: Decision;
  linked: LinkedPromise[];
  documents: AnalysisDocument[];
  /** Opposition parties with a reservation or a motion against the proposal here. */
  opposing: string[];
  prompt: string;
  /** What the checker gets besides `prompt`: the documents without annexes, as whole as they fit. */
  checkText: string;
}

/** Fetches a document's `.text`, or null when there is none. */
export type FetchText = (dokId: string) => Promise<string | null>;

/** Propositions read per decision: a budget betänkande handles many. */
const MAX_PROPOSITIONS = 2;
/** What the writer gets of the betänkande and the proposition, in characters. */
const COMMITTEE_CHARS = 60_000;
const PROPOSITION_CHARS = 30_000;
const IMPACT_CHARS = 12_000;
/** Marks left-out text, so the writer and the checker know that a statement is not whole. */
export const CUT = '[… förkortat …]';
/** The writer gets reservations and särskilda yttranden whole, up to this far past any seen. */
const STATEMENT_CHARS = 150_000;
/** What the checker gets of all documents together; about 300 000 tokens. */
export const CHECK_CHARS = 750_000;
/** Under this many characters a document counts as having no text. */
const MIN_TEXT_CHARS = 200;

/** The utgiftsområde each committee's budget betänkande ("xxU1") decides, where it has just one. */
const BUDGET_AREAS: Record<string, number> = {
  KU1: 1,
  SkU1: 3,
  JuU1: 4,
  FöU1: 6,
  UFöU1: 6,
  UU1: 5,
  SfU1: 8,
  SoU1: 9,
  AU1: 14,
  UbU1: 16,
  KrU1: 17,
  CU1: 18,
  MJU1: 20,
  TU1: 22,
  NU1: 24,
};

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
 * The betänkande cut into the committee's text, the reservations and the särskilda yttranden. The
 * shared annotator stops calling a paragraph a reservation at "Förslag till riksdagsbeslut", so the
 * sections are cut out here by their headings.
 */
export function splitReservations(paras: readonly Paragraph[]) {
  const at = (pattern: RegExp, from: number) => {
    const i = paras.findIndex((p, j) => j > from && p.heading && pattern.test(p.text));
    return i < 0 ? paras.length : i;
  };
  const start = at(/^Reservation(er)?$/, -1);
  const special = at(/^Särskil(t|da) yttrande/, -1);
  const first = Math.min(start, special);
  const annex = at(/^(Bilaga|Förteckning)/, first);
  return {
    committee: paras.slice(0, first),
    reservations:
      start === paras.length ? [] : paras.slice(start, start < special ? special : annex),
    statements: special === paras.length ? [] : paras.slice(special, annex),
  };
}

/**
 * The reservations or särskilda yttranden, whole, those on the main point first. Each reservation's
 * proposed decision comes before its reasons.
 */
export function statements(paras: readonly Paragraph[], mainPunkt: number | null, label: string) {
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
    const whole =
      g.reasons.length === 0
        ? g.proposal.join(' ')
        : [
            g.proposal.length > 0 ? `Förslag till beslut: ${g.proposal.join(' ')}` : '',
            `Motivering: ${g.reasons.join(' ')}`,
          ]
            .filter(Boolean)
            .join(' ');
    const room = Math.max(0, STATEMENT_CHARS - used);
    const text = whole.length <= room ? whole : `${whole.slice(0, room)} ${CUT}`;
    used += text.length;
    lines.push(`[${label} (${g.parties.join(', ')}) · ${g.title}] ${text}`);
  }
  return { text: lines.join('\n'), parties: [...parties] };
}

/**
 * The part of a budget bill on one utgiftsområde, from its own heading to the next one's; all of
 * the document when it has no such part.
 */
export function expenditureArea(paras: readonly Paragraph[], area: number): Paragraph[] {
  const title = /^Utgiftsområde (\d{1,2}) – /;
  const start = paras.findIndex((p) => Number(title.exec(p.text)?.[1]) === area);
  if (start < 0) return [...paras];
  const end = paras.findIndex(
    (p, i) => i > start && Number(title.exec(p.text)?.[1] ?? area) !== area,
  );
  return paras.slice(start, end < 0 ? paras.length : end);
}

/** Undefined when the betänkande or a proposition has no text: nothing is written from thin air. */
export async function decisionMaterial(
  decision: Decision,
  linked: LinkedPromise[],
  fetchText: FetchText,
  /** The parties in or behind the government this term: never part of the opposition. */
  governing: ReadonlySet<string>,
  /** The protocol item of a chamber vote. */
  fetchProtocol?: (dokId: string) => Promise<readonly string[] | undefined>,
): Promise<DecisionMaterial | { missing: string[] }> {
  const d = decision;
  if (d.chamber_vote) {
    const paragraphs = await fetchProtocol?.(d.dok_id);
    return paragraphs ? chamberMaterial(d, linked, paragraphs) : { missing: [d.dok_id] };
  }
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
  const whole: { heading: string; paragraphs: readonly Paragraph[] }[] = [];
  let opposing: string[] = [];
  let reservationText = '';
  let statementText = '';
  // A budget betänkande is about one utgiftsområde of a bill of millions of characters.
  const area = Number(
    /^Utgiftsområde (\d{1,2})\b/.exec(d.title)?.[1] ?? /uo(\d{1,2})$/i.exec(d.id)?.[1],
  );
  const budgetArea = /^(?!Fi)\p{L}+U1$/u.test(d.beteckning)
    ? Number.isInteger(area)
      ? area
      : BUDGET_AREAS[d.beteckning]
    : undefined;
  for (const doc of documents) {
    const heading = `${doc.label}, id ${doc.id}`;
    if (doc.kind === 'prop') {
      const paragraphs = budgetArea ? expenditureArea(doc.paragraphs, budgetArea) : doc.paragraphs;
      whole.push({ heading: `${heading} (regeringens proposition)`, paragraphs });
      passages.push(
        `${heading} (regeringens proposition):`,
        renderUntrusted(heading, selectPassages(paragraphs, terms, PROPOSITION_CHARS)),
      );
      const impact = impactPassages(paragraphs, terms, IMPACT_CHARS);
      if (impact) {
        passages.push(
          `${heading}, konsekvensanalysen:`,
          renderUntrusted(`${heading}, konsekvenser`, impact),
        );
      }
    } else {
      whole.push({ heading: `${heading} (utskottets betänkande)`, paragraphs: doc.paragraphs });
      const split = splitReservations(doc.paragraphs);
      passages.push(
        `${heading} (utskottets betänkande):`,
        renderUntrusted(heading, selectPassages(split.committee, terms, COMMITTEE_CHARS)),
      );
      const r = statements(split.reservations, d.main_point, 'Reservation');
      reservationText = r.text;
      opposing = r.parties;
      statementText = statements(split.statements, d.main_point, 'Särskilt yttrande').text;
    }
  }
  const against = d.points.flatMap((p) => p.vote?.against ?? []);
  const motionParties = d.motions.flatMap((m) => (m.follow_up && m.party ? [m.party] : []));
  opposing = [...new Set([...opposing, ...against, ...motionParties])]
    .filter((p) => !governing.has(p))
    .sort();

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
    `Regeringspartier under mandatperioden: ${[...governing].join(', ') || 'inga'}. De är inte oppositionen.`,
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
    ...(statementText
      ? [
          '',
          `Särskilda yttranden i ${documents[0]!.label} (partier som röstar med eller avstår men har en egen ståndpunkt):`,
          renderUntrusted('särskilda yttranden', statementText),
        ]
      : []),
  ].join('\n');

  // The betänkande first and whole; each proposition gets what is left, and passages when too long.
  const checked: string[] = [];
  let left = CHECK_CHARS;
  for (const { heading, paragraphs: withAnnexes } of whole) {
    // A proposition's annexes are the inquiry's summary and drafts, not what is decided.
    const annex = withAnnexes.findIndex((p) => p.heading && /^Bilaga 1 /.test(p.text));
    const paragraphs = annex > 0 ? withAnnexes.slice(0, annex) : withAnnexes;
    const all = plain(paragraphs);
    const text = all.length <= left ? all : selectPassages(paragraphs, terms, left);
    left = Math.max(0, left - text.length);
    checked.push(
      `${heading}${text === all ? ', hela texten' : ', utdrag'}:`,
      renderUntrusted(heading, text),
    );
  }

  return {
    decision: d,
    linked,
    documents: documents.map(({ paragraphs: _, ...doc }) => doc),
    opposing,
    prompt,
    checkText: checked.join('\n'),
  };
}
