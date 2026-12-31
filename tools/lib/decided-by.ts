/**
 * Which betänkande decided which proposition, and whether a betänkande has actually been decided
 * (as opposed to merely planned). A betänkande's dokumentstatus XML lists the documents it handles
 * as `<referens>` blocks with `referenstyp` `behandlar`; the ones with `ref_dok_typ` `prop` are the
 * propositions it decides. Pure parsing; callers read the files (the cached `dokument/<id>.text`
 * payload, which carries the same dokumentstatus-shaped data as `dokumentstatus/<id>.json`).
 */

/** Proposition dok_ids a betänkande handles (empty for any other document type). */
export function propsHandledBy(xml: string): string[] {
  if (!/<doktyp>bet<\/doktyp>/.test(xml.slice(0, xml.indexOf('</dokument>')))) return [];
  const ids = new Set<string>();
  for (const block of xml.split('<referens>').slice(1)) {
    const body = block.split('</referens>')[0];
    if (!/<referenstyp>behandlar<\/referenstyp>/.test(body)) continue;
    if (!/<ref_dok_typ>prop<\/ref_dok_typ>/.test(body)) continue;
    const id = body.match(/<ref_dok_id>([^<]+)<\/ref_dok_id>/)?.[1];
    if (id) ids.add(id);
  }
  return [...ids];
}

/** Adds a betänkande's propositions to a prop dok_id -> deciding bet dok_ids map. */
export function addDecisions(map: Map<string, string[]>, betId: string, xml: string): void {
  for (const prop of propsHandledBy(xml)) {
    const list = map.get(prop) ?? [];
    if (!list.includes(betId)) list.push(betId);
    map.set(prop, list);
  }
}

/**
 * Whether a betänkande's own XML records an actual Riksdag decision, not merely a planned one.
 * `dokumentstatus`'s `status` field (`Klar`, `planerat`, ...) is not reliable for this (hemsida-itie:
 * it is not one lifecycle per doktyp, and a bet can carry a near-future placeholder `datum` while
 * still `planerat`). The decision itself shows up as a `dokuppgift` entry with `kod` `rdbeslut` (the
 * decision text, e.g. "Kammaren biföll utskottets förslag.") and non-empty `text` -- see
 * docs/riksdag-api.md ("dokuppgift.uppgift[] and dokaktivitet.aktivitet[]"). `beslutdatumtid` is
 * deliberately NOT used: a live-cache check (hemsida-itie review round 2) found it can be recorded
 * days before the actual vote (e.g. HA01AU10, 5 days early; 14 of 1443 cached bets showed this), so
 * it is not a reliable decided-signal on its own -- only `rdbeslut` is.
 */
export function isBetDecided(xml: string): boolean {
  const closeIdx = xml.indexOf('</dokument>');
  if (closeIdx === -1) return false;
  if (!/<doktyp>bet<\/doktyp>/.test(xml.slice(0, closeIdx))) return false;
  for (const block of xml.split('<uppgift>').slice(1)) {
    const body = block.split('</uppgift>')[0] ?? '';
    const kod = body.match(/<kod>([^<]*)<\/kod>/)?.[1];
    if (kod !== 'rdbeslut') continue;
    const text = (body.match(/<text>([^<]*)<\/text>/)?.[1] ?? '').trim();
    if (text !== '') return true;
  }
  return false;
}

/**
 * The day the Riksdag decided a betänkande (YYYY-MM-DD), from its own XML: the latest `BES`
 * activity that has happened (`inträffat`), and only when the decision is recorded (`isBetDecided`).
 * The document's `datum`, which a `bet` evidence entry stores, is its publication date, usually
 * one to three weeks earlier (hemsida-vq7f).
 */
export function betDecisionDate(xml: string): string | undefined {
  if (!isBetDecided(xml)) return undefined;
  const dates: string[] = [];
  for (const block of xml.split('<aktivitet>').slice(1)) {
    const body = block.split('</aktivitet>')[0] ?? '';
    if (!body.includes('<kod>BES</kod>') || !body.includes('<status>inträffat</status>')) continue;
    const date = body.match(/<datum>(\d{4}-\d{2}-\d{2})/)?.[1];
    if (date) dates.push(date);
  }
  return dates.sort().at(-1);
}

const MONTHS = [
  'januari',
  'februari',
  'mars',
  'april',
  'maj',
  'juni',
  'juli',
  'augusti',
  'september',
  'oktober',
  'november',
  'december',
];
const MONTH = `(${MONTHS.join('|')})(?!\\p{L})(?:\\s+(\\d{4}))?`;
const WHEN = `(?:i|den\\s+\\d{1,2})\\s+${MONTH}`;
const DECIDED_VERB = '(?:beslutade|beslutat|antog|antagit|sade|sa|sagt|röstade|biföll)';
// Only small words may stand between the verb and the date: "beslutade att lagen ska börja
// gälla i juli" is about the law's start, not the day of the decision.
const FILLER =
  '(?:\\s+(?:sedan|därefter|också|även|senare|redan|slutligen|det|den|detta|förslaget|ja|nej|till' +
  '|om\\s+det|om\\s+detta|om\\s+ändringar\\s+i\\s+\\p{L}+|propositionen|regeringens\\s+(?:förslag|proposition)))*';
const DECISION_CLAIMS = [
  `riksdagen(?:\\s+har)?\\s+${DECIDED_VERB}${FILLER}\\s+${WHEN}`,
  // Only when the date opens the clause: in "efter ett förslag i mars beslutade riksdagen" the
  // month is the proposal's.
  `(?:^|[.!?;:,]\\s+|(?<!\\p{L})(?:och|men)\\s+)${WHEN}\\s+${DECIDED_VERB}\\s+riksdagen`,
];

/**
 * The months a Swedish text says the Riksdag decided something in that none of `decisionDates`
 * falls in (a claimed year must match too). With no known date, every such month is returned.
 */
export function wrongDecisionMonths(text: string, decisionDates: readonly string[]): string[] {
  const wrong: string[] = [];
  for (const pattern of DECISION_CLAIMS) {
    for (const m of text.matchAll(new RegExp(pattern, 'giu'))) {
      const month = String(MONTHS.indexOf(m[1]!.toLowerCase()) + 1).padStart(2, '0');
      const year = m[2];
      const known = decisionDates.some(
        (d) => d.slice(5, 7) === month && (!year || d.startsWith(year)),
      );
      if (!known) wrong.push(year ? `${m[1]} ${year}` : m[1]!);
    }
  }
  return wrong;
}

/**
 * Whether one of a betänkande's own committee points (`utskottsforslag`) adopts a bill only as
 * vilande ("Riksdagen antar som vilande ...", a first reading of a constitutional amendment) or
 * declares it vilande (a vilandeförklaring): the final decision is then taken by the next Riksdag
 * (hemsida-7lus). Only the points' `rubrik` and `forslag` are read, not the body text, which may
 * mention another betänkande's first reading (an abortion-law betänkande citing KU's).
 */
export function hasVilandeDecision(xml: string): boolean {
  const closeIdx = xml.indexOf('</dokument>');
  if (closeIdx === -1 || !/<doktyp>bet<\/doktyp>/.test(xml.slice(0, closeIdx))) return false;
  for (const block of xml.split('<utskottsforslag>').slice(1)) {
    const body = block.split('</utskottsforslag>')[0] ?? '';
    const text = [/<rubrik>([^<]*)<\/rubrik>/, /<forslag>([^<]*)<\/forslag>/]
      .map((re) => body.match(re)?.[1] ?? '')
      .join(' ')
      // the fields carry escaped HTML: drop the tags so a span cannot split the words
      .replace(/&lt;[^]*?&gt;/g, ' ')
      .replace(/\s+/g, ' ');
    if (/\bsom vilande\b|\bvilandeförklar/i.test(text)) return true;
  }
  return false;
}

/**
 * Whether a cached document is a betänkande that is NOT yet known to have a recorded decision
 * (`isBetDecided`) -- i.e. its cached XML is stale and worth refetching (hemsida-ber9: the text
 * fetcher caches a document's XML forever, so a bet fetched while still only planned would
 * otherwise never pick up the real decision once it happens). A non-`bet` document, or a `bet`
 * that already shows a decision, is not stale: a decision is permanent, so once this returns
 * false for a given dok_id's cached XML it stays false for that same dok_id's text forever.
 */
export function isUndecidedBet(xml: string): boolean {
  const closeIdx = xml.indexOf('</dokument>');
  if (closeIdx === -1) return false;
  if (!/<doktyp>bet<\/doktyp>/.test(xml.slice(0, closeIdx))) return false;
  return !isBetDecided(xml);
}

/**
 * Age beyond which a still-undecided bet (`isUndecidedBet`) is treated as abandoned rather than
 * refetched forever (hemsida-yyut, follow-up from hemsida-ber9): the refetched-forever set grows
 * by roughly 6 bets per riksmöte and never shrinks on its own, since some undecided bets are never
 * actually voted on (withdrawn, superseded, or simply left to die when a riksmöte ends) and so
 * never get an `rdbeslut` to stop refetching them -- e.g. HA01KU10 has been `planerat` since 2022.
 * A bet is normally decided within the riksmöte it is published in, or occasionally the next one
 * -- a matter of weeks to a few months, never years. 730 days (two years, several riksmöten of
 * margin beyond that) is generous enough that no bet seen in this project's data has ever taken
 * anywhere near this long to get its eventual decision, while still bounding the refetch set's
 * growth instead of letting it accumulate indefinitely.
 */
export const MAX_UNDECIDED_BET_AGE_DAYS = 730;

/**
 * Whether a bet's own publication date (`datum` on its store entry, `tools/lib/riksdag-ingest.ts`)
 * is old enough (`MAX_UNDECIDED_BET_AGE_DAYS`) that it should stop being refetched even while still
 * undecided -- i.e. treated as abandoned rather than merely pending. A missing or unparsable
 * `datum` is never treated as abandoned (refetch rather than risk silently giving up on a real,
 * still-pending bet over a data gap).
 */
export function isAbandonedUndecidedBet(datum: string, now: Date = new Date()): boolean {
  if (!datum) return false;
  const published = new Date(datum).getTime();
  if (Number.isNaN(published)) return false;
  const ageMs = now.getTime() - published;
  return ageMs > MAX_UNDECIDED_BET_AGE_DAYS * 24 * 60 * 60 * 1000;
}

/** How long after its decision a betänkande is refetched while the source is still filling it in. */
export const INCOMPLETE_DECIDED_BET_DAYS = 30;

/**
 * Whether a decided betänkande's XML lacks something the Riksdag publishes after the decision: its
 * own summary (`notis`), or the vote table of a point that names a `votering_id`.
 */
export function isIncompleteDecidedBet(xml: string): boolean {
  if (!isBetDecided(xml)) return false;
  const hasNotis = xml
    .split('<uppgift>')
    .slice(1)
    .some((block) => {
      const body = block.split('</uppgift>')[0] ?? '';
      return body.includes('<kod>notis</kod>') && /<text>\s*[^<\s]/.test(body);
    });
  if (!hasNotis) return true;
  return xml
    .split('<utskottsforslag>')
    .slice(1)
    .some((block) => {
      const body = block.split('</utskottsforslag>')[0] ?? '';
      // Point 0 is a procedural yrkande, which `parseDecision` skips.
      if (Number(body.match(/<punkt>([^<]*)<\/punkt>/)?.[1]) === 0) return false;
      if (!/<votering_id>[^<\s]/.test(body)) return false;
      return !/<votering_sammanfattning_html>[\s\S]*?(?:&lt;|<)table/.test(body);
    });
}

/**
 * `tools/fetch-riksdag-text.ts`'s `refetchIf`: still undecided and not yet given up on, or decided
 * less than `INCOMPLETE_DECIDED_BET_DAYS` ago with its summary or a vote table still missing.
 */
export function shouldRefetchBet(
  cachedXml: string,
  datum: string,
  now: Date = new Date(),
): boolean {
  if (isUndecidedBet(cachedXml)) return !isAbandonedUndecidedBet(datum, now);
  if (!isIncompleteDecidedBet(cachedXml)) return false;
  const decided = new Date(betDecisionDate(cachedXml) ?? datum).getTime();
  return now.getTime() - decided < INCOMPLETE_DECIDED_BET_DAYS * 24 * 60 * 60 * 1000;
}
