/**
 * Which committee points handle a motion's yrkanden, read from the text of the betänkande, and
 * which way of a point's vote was for the yrkande (docs/data-model.md, "Motions"). Pure: the
 * caller passes the cached XML and the decision file. Everything that cannot be read safely is
 * left out: a wrong point or vote would be a false claim about the motion.
 */
import { htmlParagraphs } from './decisions.ts';
import { normalizeAnswers } from './motions.ts';
import { decodeEntities } from './riksdag-text.ts';
import { PARTIES, type Decision, type Motion, type Yrkande, type YrkandePoint } from './schema.ts';

type Verb = YrkandePoint['proposed'];

/** One mention of a motion in a proposal text. */
export interface Citation {
  /** `2023/24:2761`. */
  motion: string;
  verb: Verb;
  /** The yrkanden named, or null when the motion is named as a whole. */
  yrkanden: Map<string, boolean> | null;
  /** For a whole-motion citation: only part of it (`i denna del`). */
  part: boolean;
}

export interface Reservation {
  punkt: number;
  parties: string[];
  citations: Citation[];
}

export interface ReportText {
  points: {
    punkt: number;
    citations: Citation[];
    /** The reservation the point's vote was held against, or null. */
    against: number | null;
    /** The copy holds the point's vote table. */
    voted: boolean;
  }[];
  reservations: Map<number, Reservation>;
}

// --- citations ----------------------------------------------------------------------------------

const EVENT = new RegExp(
  [
    // A motion: "av" keeps it apart from a proposition with the same number.
    '(?<motion>(?<![\\d:])\\d{4}/\\d{2}:\\d+(?=\\s+av\\s))',
    '(?<verb>(?:\\bdelvis\\s+)?\\b(?:bifaller|bifalls|avslår|avslås)\\b' +
      '(?:\\s+(?:också|även|därmed|dessutom))?(?:\\s+riksdagen)?' +
      '(?:\\s+(?:också|även))?(?:\\s+delvis)?)',
    // What ends the reach of a verb.
    '(?<reset>\\b(?:med anledning av|antar|godkänner|anvisar|tillkännager|lägger|ställer sig)\\b)',
    // What ends the text that belongs to a motion.
    '(?<other>\\b(?:proposition|framställning|skrivelse|redogörelse)\\w*)',
  ].join('|'),
  'gi',
);

// A number (`6.1` is a sub-yrkande) or a range of whole numbers.
const ITEM =
  /^\s*(?:(\d+\.\d+)|(\d+)(?:\s*[–-]\s*(\d+))?)(?!\.?\d)(\s+i (?:denna|motsvarande) del(?:en)?)?/;
const SEPARATOR = /^\s*(?:,|och\b|samt\b)/;
const ALL_PART = /^[\s,]*(?:båda|samtliga|alla)\s+i (?:denna|motsvarande) del/;
const PART = /\bi (?:denna|motsvarande) del|\bsåvitt\b/;

/** `1, 3–5 och 7 i denna del` -> number -> only in part; null when it cannot be read. */
function yrkandeList(text: string): Map<string, boolean> | null {
  const found = new Map<string, boolean>();
  let rest = text;
  for (;;) {
    const item = ITEM.exec(rest);
    if (!item) return null;
    const part = item[4] !== undefined;
    if (item[1]) {
      found.set(item[1], part);
    } else {
      const from = Number(item[2]);
      const to = Number(item[3] ?? item[2]);
      if (to < from || to - from > 500) return null;
      for (let n = from; n <= to; n++) found.set(String(n), part);
    }
    rest = rest.slice(item[0].length);
    const sep = SEPARATOR.exec(rest);
    if (!sep || !ITEM.test(rest.slice(sep[0].length))) break;
    rest = rest.slice(sep[0].length);
  }
  if (ALL_PART.test(rest) || /^\s*såvitt\b/.test(rest)) {
    for (const n of found.keys()) found.set(n, true);
  }
  // A number the list did not take in: the list was not understood.
  return /^\s*(?:(?:,|och|samt|eller|respektive)\s*)*\d+(?![\d/:])/.test(rest) ? null : found;
}

/** The yrkanden that follow a motion's signer, `av X m.fl. (S) yrkandena 2–4`. */
function cited(segment: string): Pick<Citation, 'yrkanden' | 'part'> | null {
  // "utom yrkande 2": everything but, which is not worked out.
  if (/\b(?:utom|förutom|undantag)\b/.test(segment)) return null;
  const list = /^\s+av\s+[^\d;:]*?\byrkande(?:na|n)?\b/.exec(segment);
  if (!list) return /yrkande/i.test(segment) ? null : { yrkanden: null, part: PART.test(segment) };
  const yrkanden = yrkandeList(segment.slice(list[0].length));
  return yrkanden && { yrkanden, part: false };
}

/** Every motion a proposal text cites under a "bifaller" or an "avslår". */
export function citations(text: string): Citation[] {
  const events = [...text.matchAll(EVENT)];
  const out: Citation[] = [];
  let verb: Verb | null = null;
  let previous = 0;
  for (const [i, m] of events.entries()) {
    const groups = m.groups!;
    if (groups['verb']) {
      verb = /delvis/i.test(m[0]) ? 'delvis' : /bif/i.test(m[0]) ? 'bifall' : 'avslag';
    } else if (groups['reset']) {
      verb = null;
    } else if (groups['motion']) {
      // "... och delvis motion": applies to this motion and those listed after it.
      if (verb && /\bdelvis\b/.test(text.slice(previous, m.index))) verb = 'delvis';
      const end = m.index + m[0].length;
      const found = cited(text.slice(end, events[i + 1]?.index ?? text.length));
      if (verb && found) out.push({ motion: m[0], verb, ...found });
    }
    previous = m.index + m[0].length;
  }
  return out;
}

/**
 * The citations that are about one yrkande of a motion. A motion named as a whole counts for a
 * motion with one yrkande, or when the text nowhere names yrkanden of it.
 */
export function citationsOf(
  all: readonly Citation[],
  motion: string,
  number: string,
  yrkanden: number,
): { verb: Verb; part: boolean }[] {
  const mine = all.filter((c) => c.motion === motion);
  const numbered = mine.some((c) => c.yrkanden !== null);
  return mine.flatMap((c) => {
    if (c.yrkanden === null) {
      return yrkanden === 1 || !numbered ? [{ verb: c.verb, part: c.part }] : [];
    }
    const part = c.yrkanden.get(number);
    return part === undefined ? [] : [{ verb: c.verb, part }];
  });
}

// --- the betänkande -----------------------------------------------------------------------------

const raw = (block: string, tag: string): string =>
  block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1] ?? '';

// `..., punkt 2 (S, V)`; a betänkande with one point leaves out the point.
const HEADING = /^(?:(\d+)\.\s*)?.*?(?:, punkt (\d+))? \(([^()]*)\)$/;
const PARTY_LIST = new RegExp(`^(?:(?:${PARTIES.join('|')}|-)(?:\\s*,\\s*|\\s+och\\s+|$))+$`);

function headingOf(paragraph: string): RegExpExecArray | null {
  if (paragraph.startsWith('av ')) return null;
  const heading = HEADING.exec(paragraph);
  return heading && PARTY_LIST.test(heading[3]!) ? heading : null;
}

/**
 * The reservations by number, from the betänkande's running text. A sole reservation is printed
 * without a number (under `Reservation`) and is number 1. `only` is the point of a betänkande with
 * one point, whose headings name none.
 */
function reservationsOf(paragraphs: string[], only: number | null): Map<number, Reservation> {
  const found = new Map<number, Reservation | null>();
  const starts = paragraphs.flatMap((p, i) => (p === 'Förslag till riksdagsbeslut' ? [i] : []));
  for (const i of starts) {
    // The heading stands just above, usually with a line of names (`av ...`) in between.
    let at = i - 1;
    while (at >= Math.max(1, i - 4) && !headingOf(paragraphs[at]!)) at--;
    const heading = headingOf(paragraphs[at] ?? '');
    if (!heading) continue;
    const before = paragraphs[at - 1] ?? '';
    const sole = starts.length === 1 && /^Reservation(?:er)?$/.test(before);
    const number = Number(heading[1] ?? /^(\d+)\.$/.exec(before)?.[1] ?? (sole ? 1 : 0));
    const punkt = Number(heading[2] ?? only ?? 0);
    if (!number || !punkt) continue;
    let end = i + 1;
    while (end < paragraphs.length && paragraphs[end] !== 'Ställningstagande') end++;
    // Without its end the proposal cannot be told from the text around it.
    if (end === paragraphs.length || end - i > 200) continue;
    // Two reservations under one number: neither is used.
    found.set(
      number,
      found.has(number)
        ? null
        : {
            punkt,
            parties: heading[3]!.split(/[\s,]+|\boch\b/).filter(Boolean),
            citations: citations(paragraphs.slice(i + 1, end).join(' ')),
          },
    );
  }
  return new Map([...found].flatMap(([n, r]) => (r ? [[n, r] as const] : [])));
}

// --- the list of rejected motions in an annex ---------------------------------------------------

/**
 * "Riksdagen avslår de motionsyrkanden som finns upptagna under denna punkt i utskottets
 * förteckning över avstyrkta motionsyrkanden", or the same with "i bilaga 2".
 */
function refersToAnnex(forslag: string): boolean {
  return forslag
    .split(/(?<=\.)\s+(?=\p{Lu})/u)
    .some(
      (s) =>
        /\bavslår\b/i.test(s) &&
        !/\bbifaller\b/i.test(s) &&
        /\bmotion/i.test(s) &&
        /\b(?:förteckning|bilaga)/i.test(s),
    );
}

const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

export interface AnnexGroup {
  title: string;
  citations: Citation[];
}

/** One row of the annex: the motion and its `Yrkanden` cell, empty for the motion as a whole. */
function annexRow(motion: string, list: string): Citation | null {
  if (list === '') return { motion, verb: 'avslag', yrkanden: null, part: false };
  // The whole cell must be read: a list is the only thing in it.
  const rest = list.replace(
    /\d+(?:\.\d+|\s*[–-]\s*\d+)?|i (?:denna|motsvarande) del(?:en)?|båda|samtliga|och|samt|[\s,]/g,
    '',
  );
  const yrkanden = rest === '' ? yrkandeList(list) : null;
  return yrkanden && { motion, verb: 'avslag', yrkanden, part: false };
}

/**
 * The annex tables `Motion | Motionärer | Yrkanden`, by the point number of their group headings
 * (`5. Motioner som bereds förenklat`).
 */
function annexOf(escaped: string): Map<number, AnnexGroup> {
  const groups = new Map<number, AnnexGroup>();
  const unread = new Set<string>();
  for (const table of decodeEntities(escaped).match(/<table[\s\S]*?<\/table>/g) ?? []) {
    let group: AnnexGroup | undefined;
    let listing = false;
    for (const row of table.match(/<tr[\s\S]*?<\/tr>/g) ?? []) {
      const cells = [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) =>
        htmlParagraphs(c[1]!).join(' '),
      );
      if (cells.join('|') === 'Motion|Motionärer|Yrkanden') {
        listing = true;
        continue;
      }
      if (!listing) continue;
      const heading = cells.length === 1 ? /^(\d+)\.\s*(.+)$/.exec(cells[0]!) : null;
      if (heading) {
        const punkt = Number(heading[1]);
        group = groups.get(punkt) ?? { title: heading[2]!, citations: [] };
        groups.set(punkt, group);
      } else if (cells.length === 3 && /^\d{4}\/\d{2}:\d+$/.test(cells[0]!)) {
        const citation = annexRow(cells[0]!, cells[2]!);
        if (citation) group?.citations.push(citation);
        else unread.add(cells[0]!);
      }
    }
  }
  // A motion with a row that could not be read is left out altogether.
  for (const g of groups.values()) {
    g.citations = g.citations.filter((c) => !unread.has(c.motion));
  }
  return groups;
}

/** What the matching needs of a cached betänkande (`<dok_id>.xml`). */
export function parseReportText(xml: string): ReportText {
  const annex = annexOf(raw(xml, 'html'));
  const points = xml
    .split('<utskottsforslag>')
    .slice(1)
    .map((b) => b.split('</utskottsforslag>')[0]!)
    .flatMap((block) => {
      const punkt = Number(raw(block, 'punkt'));
      if (!punkt) return [];
      const named = Number(raw(block, 'motforslag_nummer')) || null;
      const caption = /mot reservation (\d+)/i.exec(
        raw(block, 'votering_sammanfattning_html'),
      )?.[1];
      const forslag = htmlParagraphs(raw(block, 'forslag')).join(' ');
      // The annex group must be this point's: same number and same heading.
      const listed = refersToAnnex(forslag) ? annex.get(punkt) : undefined;
      const rubrik = htmlParagraphs(raw(block, 'rubrik')).join(' ');
      return [
        {
          punkt,
          citations: [
            ...citations(forslag),
            ...(listed && letters(listed.title) === letters(rubrik) ? listed.citations : []),
          ],
          against: caption && Number(caption) !== named ? null : named,
          voted: raw(block, 'votering_sammanfattning_html').includes('caption'),
        },
      ];
    });
  const only = points.length === 1 ? points[0]!.punkt : null;
  return { points, reservations: reservationsOf(htmlParagraphs(raw(xml, 'html')), only) };
}

/**
 * False for a copy saved before the chamber decided: it lacks a point of the decision, or the vote
 * table of a point that was voted on. Such a copy counts as no copy.
 */
export function isCurrentText(text: ReportText, decision: Decision): boolean {
  return decision.points.every((p) =>
    text.points.some((t) => t.punkt === p.punkt && (!p.vote || t.voted)),
  );
}

// --- matching -----------------------------------------------------------------------------------

const ANSWER: Record<Verb, string> = {
  bifall: 'Bifall',
  delvis: 'Bifall delvis',
  avslag: 'Avslag',
};

const sameParties = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((p) => b.includes(p));

/** The vote option that was for the yrkande, when the point's vote was about it. */
function supportOf(
  report: ReportText,
  decision: Decision,
  point: ReportText['points'][number],
  motion: Motion,
  number: string,
  proposed: Verb,
  part: boolean,
): YrkandePoint['support'] {
  const decided = decision.points.find((p) => p.punkt === point.punkt);
  const vote = decided?.vote;
  if (!vote || vote.about !== 'decision' || decided.winner === 'unknown') return undefined;
  const reservation = report.reservations.get(point.against ?? 0);
  if (!reservation || reservation.punkt !== point.punkt) return undefined;
  if (!sameParties(reservation.parties, vote.against)) return undefined;
  const parties = [...new Set(motion.signers.flatMap((s) => (s.party ? [s.party] : [])))];
  if (parties.length === 0) return undefined;
  const behind = parties.map((p) => vote.against.includes(p));
  const taken = citationsOf(
    reservation.citations,
    `${motion.rm}:${motion.number}`,
    number,
    motion.yrkanden.length,
  );
  const says = new Set(taken.map((c) => c.verb));
  if (says.size !== 1) return undefined;
  // It takes up only a part of what the point handles.
  if (!part && taken.every((c) => c.part)) return undefined;
  // The motion's own party's reservation asks for what the motion asks for.
  if (proposed === 'avslag' && says.has('bifall') && behind.every(Boolean)) return 'nej';
  // The committee is for the motion, and the reservation of others is against it.
  if (proposed === 'bifall' && says.has('avslag') && !behind.some(Boolean)) return 'ja';
  return undefined;
}

/** The points that handle one yrkande of a decided betänkande, or undefined when unsure. */
export function matchYrkande(
  motion: Motion,
  yrkande: Yrkande,
  report: ReportText,
  decision: Decision,
): YrkandePoint[] | undefined {
  const { committee, chamber } = yrkande;
  if (committee === null || chamber === null) return undefined;
  const designation = `${motion.rm}:${motion.number}`;
  const matched: { point: YrkandePoint; winner: string }[] = [];
  for (const point of report.points) {
    const found = citationsOf(point.citations, designation, yrkande.number, motion.yrkanden.length);
    if (found.length === 0) continue;
    const verbs = new Set(found.map((c) => c.verb));
    const decided = decision.points.find((p) => p.punkt === point.punkt);
    if (!decided || verbs.size !== 1) return undefined;
    const proposed = found[0]!.verb;
    const part = found.every((c) => c.part);
    const support = supportOf(report, decision, point, motion, yrkande.number, proposed, part);
    matched.push({
      winner: decided.winner,
      point: {
        punkt: point.punkt,
        proposed,
        ...(part ? { part: true as const } : {}),
        ...(support ? { support } : {}),
      },
    });
  }
  if (matched.length === 0 || matched.length < (yrkande.split ?? 0)) return undefined;
  // The text must say what the Riksdag's own register says about the yrkande.
  const registered = new Set(committee.split(', '));
  const read = new Set(matched.map((m) => ANSWER[m.point.proposed]));
  if (registered.size !== read.size || [...read].some((a) => !registered.has(a))) return undefined;
  if (chamber !== committee && matched.every((m) => m.winner === 'committee')) return undefined;
  return matched.map((m) => m.point).sort((a, b) => a.punkt - b.punkt);
}

export interface Report {
  text: ReportText;
  decision: Decision;
}

/**
 * `motion` with the points of every yrkande. `reports` answers by designation (`2023/24:MJU5`):
 * null for a betänkande that is not decided, undefined when its text is not at hand, in which case
 * what `motion` already says is kept.
 */
export function matchMotion(
  motion: Motion,
  reports: (designation: string) => Report | null | undefined,
): Motion {
  return {
    ...motion,
    yrkanden: motion.yrkanden.map((original) => {
      const { points: before, ...yrkande } = normalizeAnswers(original);
      const report = yrkande.report ? reports(yrkande.report) : null;
      const points =
        report === undefined
          ? before
          : report && matchYrkande(motion, yrkande, report.text, report.decision);
      return { ...yrkande, ...(points ? { points } : {}) };
    }),
  };
}
