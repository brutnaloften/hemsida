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
