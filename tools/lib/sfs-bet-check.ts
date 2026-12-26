/**
 * Laws whose deciding betänkande does not treat the proposition the SFS register cites
 * (hemsida-deee). The register and the SFS print can cite the wrong proposition (SFS 2021:747 cites
 * Prop. 2020/21:181 while Bet. 2020/21:MJU23 decides Prop. 2020/21:180; hand-corrected in
 * tools/sfs-prop-corrections.json). The register's `bets` designations are resolved to dok_ids
 * through the Riksdag store and each betänkande's `behandlar` references are read from its cached
 * text (`propsHandledBy`). Warning only: nothing here changes data. Pure apart from `readBetXml`.
 */
import { propsHandledBy } from './decided-by.ts';
import type { SfsLaw, SfsPropCorrections } from './sfs-register.ts';

export interface SfsBetMismatch {
  /** Store key, `sfs-YYYY-N`. */
  key: string;
  sfs: string;
  title: string;
  /** Proposition dok_ids the register cites. */
  props: string[];
  /** Each resolvable betänkande and the propositions it treats. */
  bets: { designation: string; dok_id: string; treats: string[] }[];
}

/** `rm:beteckning` (`2020/21:MJU23`) -> bet dok_id, from the Riksdag store's documents. */
export function betIdsByDesignation(
  documents: Iterable<{ dok_id: string; doktyp: string; rm: string; beteckning: string }>,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of documents) if (d.doktyp === 'bet') out.set(`${d.rm}:${d.beteckning}`, d.dok_id);
  return out;
}

/**
 * Laws with at least one cited proposition and at least one betänkande whose text is available,
 * where no such betänkande treats any cited proposition. A correction in `corrections` counts as a
 * cited proposition too, so a corrected law is listed only if its correction is not treated either.
 * Laws whose betänkanden cannot be resolved or read are left out (unknown, not a mismatch).
 */
export function lawsWithUntreatedProps(
  laws: Readonly<Record<string, SfsLaw>>,
  betIds: ReadonlyMap<string, string>,
  readBetXml: (dokId: string) => string | undefined,
  corrections: SfsPropCorrections = {},
): SfsBetMismatch[] {
  const out: SfsBetMismatch[] = [];
  for (const [key, law] of Object.entries(laws)) {
    const props = [...law.props, ...(corrections[key] ? [corrections[key].prop] : [])];
    if (props.length === 0) continue;
    const bets: SfsBetMismatch['bets'] = [];
    for (const designation of law.bets) {
      const dok_id = betIds.get(designation);
      const xml = dok_id && readBetXml(dok_id);
      if (dok_id && xml) bets.push({ designation, dok_id, treats: propsHandledBy(xml) });
    }
    if (bets.length === 0) continue;
    if (bets.some((b) => b.treats.some((p) => props.includes(p)))) continue;
    out.push({ key, sfs: law.sfs, title: law.title, props: law.props, bets });
  }
  return out.sort((a, b) => a.sfs.localeCompare(b.sfs, 'sv', { numeric: true }));
}

/** One warning line per mismatch, for the console. */
export function renderUntreatedProps(mismatches: readonly SfsBetMismatch[]): string[] {
  return mismatches.map(
    (m) =>
      `  SFS ${m.sfs} ${m.title.slice(0, 80)}: cites ${m.props.join(' ')}; ` +
      m.bets
        .map(
          (b) =>
            `Bet. ${b.designation} (${b.dok_id}) treats ${b.treats.join(' ') || 'no proposition'}`,
        )
        .join('; '),
  );
}
