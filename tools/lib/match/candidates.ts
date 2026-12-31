/**
 * Code narrowing for matching manifesto promises across election years (hemsida-gx7d.4): which earlier
 * promises of the same party a model is shown for each later one. Pure functions, no model calls.
 */

export interface ManifestoPromise {
  id: string;
  term: string;
  /** Election year of the manifesto. */
  year: number;
  party: string;
  area: string;
  type: string;
  title: string;
  description: string;
  keywords: string[];
  verdict: string;
  /** A promise not to do something. */
  negative: boolean;
  /** Ids of agreement promises that the earlier manifesto promise was carried into. */
  agreementPromises: string[];
}

const SUFFIXES = [
  'arnas',
  'ernas',
  'ornas',
  'arna',
  'erna',
  'orna',
  'ande',
  'ende',
  'ens',
  'ets',
  'ar',
  'er',
  'or',
  'en',
  'et',
  'na',
  'a',
  'e',
  's',
  't',
  'n',
];
const STOP = new Set(
  'alla andra att bli blir den denna dessa det eller ett från för genom göra gör inte kunna mellan mer möjlighet nya och oss på sig ska skall skulle som till utan vara vid vill åt är även över inför också fler sverige svenska'.split(
    ' ',
  ),
);

/** Crude Swedish stem, cut to 7 characters so compounds ("kärnkraft", "kärnkraftsreaktorer") meet. */
export function stem(word: string): string {
  for (const s of SUFFIXES) {
    if (word.length - s.length >= 4 && word.endsWith(s))
      return word.slice(0, -s.length).slice(0, 7);
  }
  return word.slice(0, 7);
}

export function terms(p: Pick<ManifestoPromise, 'title' | 'description' | 'keywords'>): string[] {
  const text = `${p.title} ${p.description} ${p.keywords.join(' ')}`.toLowerCase();
  return (text.match(/\p{L}{3,}/gu) ?? []).filter((w) => !STOP.has(w)).map(stem);
}

/** IDF-weighted cosine similarity between promises, over the vocabulary of all of them. */
export function createSimilarity(all: ManifestoPromise[]) {
  const sets = new Map(all.map((p) => [p.id, new Set(terms(p))]));
  const df = new Map<string, number>();
  for (const s of sets.values()) for (const t of s) df.set(t, (df.get(t) ?? 0) + 1);
  const idf = (t: string) => Math.log(1 + all.length / (df.get(t) ?? 1));
  const norm = new Map(
    [...sets].map(([id, s]) => [id, Math.sqrt([...s].reduce((a, t) => a + idf(t) ** 2, 0))]),
  );
  return (a: string, b: string): number => {
    const x = sets.get(a)!;
    const y = sets.get(b)!;
    let dot = 0;
    for (const t of x) if (y.has(t)) dot += idf(t) ** 2;
    const n = norm.get(a)! * norm.get(b)!;
    return n ? dot / n : 0;
  };
}

export type Similarity = ReturnType<typeof createSimilarity>;

export interface Block {
  party: string;
  area: string;
  laterYear: number;
  later: ManifestoPromise[];
  earlier: ManifestoPromise[];
}

export interface BlockOptions {
  /** Later promises per block. */
  chunk: number;
  /** Earlier promises of other areas added per later promise, if at least this similar. */
  crossTop: number;
  crossMin: number;
}
export const DEFAULT_BLOCK_OPTIONS: BlockOptions = { chunk: 10, crossTop: 3, crossMin: 0.12 };

const byId = (a: ManifestoPromise, b: ManifestoPromise) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * One block per party, area and later election year (split into chunks): the later promises, and every
 * earlier promise of the same party in that area plus the most similar ones from other areas.
 */
export function buildBlocks(
  all: ManifestoPromise[],
  sim: Similarity,
  opts: BlockOptions = DEFAULT_BLOCK_OPTIONS,
): Block[] {
  const groups = new Map<string, ManifestoPromise[]>();
  for (const p of [...all].sort(byId)) {
    const key = `${p.party}|${p.year}|${p.area}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const blocks: Block[] = [];
  for (const [, group] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const { party, area, year } = group[0]!;
    const older = all.filter((p) => p.party === party && p.year < year);
    if (!older.length) continue;
    for (let i = 0; i < group.length; i += opts.chunk) {
      const later = group.slice(i, i + opts.chunk);
      const earlier = new Map(older.filter((p) => p.area === area).map((p) => [p.id, p]));
      for (const l of later) {
        older
          .filter((p) => p.area !== area)
          .map((p) => [p, sim(l.id, p.id)] as const)
          .filter(([, s]) => s >= opts.crossMin)
          .sort((a, b) => b[1] - a[1] || byId(a[0], b[0]))
          .slice(0, opts.crossTop)
          .forEach(([p]) => earlier.set(p.id, p));
      }
      if (earlier.size) {
        blocks.push({
          party,
          area,
          laterYear: year,
          later,
          earlier: [...earlier.values()].sort((a, b) => a.year - b.year || byId(a, b)),
        });
      }
    }
  }
  return blocks;
}
