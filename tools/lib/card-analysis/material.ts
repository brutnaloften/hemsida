/**
 * What the writer and the checker of a "Lovat förut" card text are given (hemsida-gx7d.8): the
 * promise, the earlier promises, the agreement promises linked from them, other promises on the same
 * subject, the parties' roles per term, and the government agreements of the terms involved.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { VERDICT_LABELS, type PromiseRecord, type Source } from '../schema.ts';

export interface Term {
  id: string;
  roles: Record<string, string>;
  rolesPending?: boolean;
  agreements?: string[];
  role_changes?: { date: string; party: string; role: string; note: string }[];
}

export interface Data {
  promises: Map<string, PromiseRecord>;
  terms: Term[];
  sources: Map<string, Source>;
  /** Later promise -> the earlier ones its card cites (src/data/promised-before.json). */
  cards: Record<string, string[]>;
}

export function loadData(root: string): Data {
  const dataDir = resolve(root, 'src/data');
  const read = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8'));
  const jsonFiles = (dir: string) =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((f) => f.endsWith('.json'))
          .sort()
          .map((f) => resolve(dir, f))
      : [];
  const terms: Term[] = [];
  const promises = new Map<string, PromiseRecord>();
  for (const id of readdirSync(dataDir)
    .filter((t) => /^\d{4}-\d{4}$/.test(t))
    .sort()) {
    terms.push(read<Term>(resolve(dataDir, id, 'term.json')));
    for (const f of jsonFiles(resolve(dataDir, id, 'promises'))) {
      const p = read<PromiseRecord>(f);
      promises.set(p.id, p);
    }
  }
  const sources = new Map(
    jsonFiles(resolve(dataDir, 'sources'))
      .map((f) => read<Source>(f))
      .map((s) => [s.id, s]),
  );
  return { promises, terms, sources, cards: read(resolve(dataDir, 'promised-before.json')) };
}

const ROLE: Record<string, string> = {
  government: 'in government',
  support: 'supports the government without being in it',
  opposition: 'in opposition',
};

const keywordsOf = (p: PromiseRecord): string[] => (p.keywords ?? []).map((k) => k.toLowerCase());
const year = (p: PromiseRecord): number => Number(p.term.slice(0, 4));

/** Promises of any party and term on the same subject, by shared keywords; rare ones weigh more. */
export function relatedPromises(data: Data, own: PromiseRecord[], limit = 12): PromiseRecord[] {
  const taken = new Set(own.map((p) => p.id));
  const wanted = new Set(own.flatMap(keywordsOf));
  const areas = new Set(own.map((p) => p.area));
  const frequency = new Map<string, number>();
  for (const p of data.promises.values()) {
    for (const k of keywordsOf(p)) frequency.set(k, (frequency.get(k) ?? 0) + 1);
  }
  return [...data.promises.values()]
    .filter((p) => !taken.has(p.id))
    .flatMap((p) => {
      const shared = [...new Set(keywordsOf(p))].filter((k) => wanted.has(k));
      if (!shared.length || (shared.length < 2 && !areas.has(p.area))) return [];
      return [{ p, score: shared.reduce((s, k) => s + 1 / frequency.get(k)!, 0) }];
    })
    .sort((a, b) => b.score - a.score || (a.p.id < b.p.id ? -1 : 1))
    .slice(0, limit)
    .map((r) => r.p);
}

function evidenceLine(data: Data, e: PromiseRecord['evidence'][number]): string {
  if (e.kind === 'agreement') {
    const name = data.sources.get(e.source)?.shortTitle ?? e.source;
    const points = e.promises.map((id) => data.promises.get(id)?.title ?? id);
    return `- ${name}: ${e.outcome}${points.length ? ` (its points: ${points.join('; ')})` : ''}${e.note ? `. ${e.note}` : ''}`;
  }
  if (e.kind === 'budget') {
    return `- ${e.date} budget, ${e.anslag.namn}: ${e.amounts.before} mnkr ${e.years.from} -> ${e.amounts.after} mnkr ${e.years.to}${e.note ? `. ${e.note}` : ''}`;
  }
  if (e.kind === 'statistic') {
    return `- ${e.date} statistics ${e.series}: ${e.baseline.v} (${e.baseline.period}) -> ${e.latest.v} (${e.latest.period})${e.note ? `. ${e.note}` : ''}`;
  }
  const votes = e.votes
    ? ` Votes: ${Object.entries(e.votes)
        .map(([party, v]) => `${party} ${v}`)
        .join(', ')}.`
    : '';
  return `- ${e.date} ${e.designation} "${e.title}" (${e.relevance})${e.note ? `. ${e.note}` : ''}${votes}`;
}

/** A party's role when it wrote its manifesto: the one at the end of the term before. */
function roleWhenWritten(data: Data, p: PromiseRecord): string {
  const before = data.terms.find((t) => t.id.slice(-4) === p.term.slice(0, 4));
  if (!before || data.sources.get(p.source.id)?.kind !== 'manifesto') return '';
  const roles = p.parties.map((party) => {
    const role = (before.role_changes ?? []).findLast((c) => c.party === party)?.role;
    return `${party} was ${ROLE[role ?? before.roles[party] ?? ''] ?? 'in an unknown role'}`;
  });
  return `Written before the ${p.term.slice(0, 4)} election, when ${roles.join(', ')} (not the role below)`;
}

function promiseBlock(data: Data, p: PromiseRecord): string {
  const source = data.sources.get(p.source.id);
  const roles = p.parties
    .map((party) => `${party}: ${ROLE[p.roles[party] ?? ''] ?? 'role unknown'}`)
    .join(', ');
  return [
    `### ${p.title} (term ${p.term}; ${p.parties.join(', ')}; ${source?.shortTitle ?? source?.title ?? p.source.id})`,
    roleWhenWritten(data, p),
    `Roles in the term, after the election: ${roles}`,
    `Summary: ${p.description}`,
    p.source.quote ? `Verbatim: ${p.source.quote}` : '',
    `Verdict: ${VERDICT_LABELS[p.verdict.value]}${p.verdict.reasoning ? `. ${p.verdict.reasoning}` : ''}`,
    p.evidence.length ? p.evidence.map((e) => evidenceLine(data, e)).join('\n') : 'No documents.',
  ]
    .filter(Boolean)
    .join('\n');
}

export interface CardMaterial {
  id: string;
  /** What the writer and the checker read of the committed data. */
  record: string;
  /**
   * The record less the other promises on the subject: hashed, so a change rewrites the card. A new
   * verdict on a related promise does not, or one pipeline run would rewrite a large part of them.
   */
  core: string;
  /** The card's keywords, searched for in the agreements. */
  terms: string[];
  /** The promise and its earlier wordings, for the call that names more search strings. */
  subject: string;
  /** Ids of the agreements whose full text the card needs. */
  agreements: string[];
}

export function cardMaterial(data: Data, id: string): CardMaterial {
  const get = (i: string): PromiseRecord => {
    const p = data.promises.get(i);
    if (!p) throw new Error(`unknown promise: ${i}`);
    return p;
  };
  const card = get(id);
  const earlier = (data.cards[id] ?? []).map(get).sort((a, b) => year(a) - year(b));
  const own = [card, ...earlier];
  const linked = [
    ...new Set(
      own.flatMap((p) => p.evidence.flatMap((e) => (e.kind === 'agreement' ? e.promises : []))),
    ),
  ]
    .filter((i) => !own.some((p) => p.id === i))
    .map(get);
  const related = relatedPromises(data, [...own, ...linked]);
  const first = Math.min(...own.map(year));
  const terms = data.terms.filter((t) => Number(t.id.slice(0, 4)) >= first && t.id <= card.term);
  const agreements = terms.flatMap((t) => t.agreements ?? []);
  const termBlock = (t: Term) =>
    [
      `### Term ${t.id}${t.rolesPending ? ' (government not yet formed)' : ''}`,
      `Roles: ${Object.entries(t.roles)
        .map(([party, r]) => `${party} ${ROLE[r] ?? r}`)
        .join('; ')}`,
      ...(t.role_changes ?? []).map((c) => `${c.date}: ${c.note}`),
      ...(t.agreements ?? []).map((a) => {
        const s = data.sources.get(a);
        return `Agreement: ${s?.shortTitle ?? a} (${s?.date}, ${s?.parties.join(', ')}): ${s?.title}`;
      }),
    ].join('\n');
  const section = (title: string, list: PromiseRecord[]) =>
    list.length ? `## ${title}\n${list.map((p) => promiseBlock(data, p)).join('\n\n')}` : '';
  const render = (others: PromiseRecord[]) =>
    [
      section('THE PROMISE (the page the text is on)', [card]),
      section('THE SAME COMMITMENT EARLIER (listed under the text, behind a fold)', earlier),
      section('AGREEMENT POINTS LINKED FROM THESE', linked),
      section('OTHER PROMISES ON THE SAME SUBJECT', others),
      `## TERMS AND ROLES\n${terms.map(termBlock).join('\n\n')}`,
    ]
      .filter(Boolean)
      .join('\n\n');
  return {
    id,
    record: render(related),
    core: render([]),
    terms: [...new Set(own.flatMap(keywordsOf))],
    agreements,
    subject: own
      .map((p) => `${p.title}. ${p.description}${p.source.quote ? ` "${p.source.quote}"` : ''}`)
      .join('\n'),
  };
}

/** Sentences of `text` around each hit of `words`, with the number of hits per word. */
export function passages(text: string, words: string[], maxChars: number): string {
  const sentences = text.replace(/\s+/g, ' ').split(/(?<=[.!?]) /);
  const lower = sentences.map((s) => s.toLowerCase());
  const counts = words.map((w) => `${w}: ${lower.join(' ').split(w).length - 1}`);
  const keep = new Set<number>();
  lower.forEach((s, i) => {
    if (words.some((w) => s.includes(w))) [i - 1, i, i + 1].forEach((n) => keep.add(n));
  });
  let out = '';
  let last = -2;
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (i < 0 || i >= sentences.length) continue;
    const next = `${i === last + 1 ? ' ' : '\n[...] '}${sentences[i]}`;
    if (out.length + next.length > maxChars) {
      out += '\n[more hits not shown]';
      break;
    }
    out += next;
    last = i;
  }
  return `Hits in the whole document: ${counts.join(', ')}\n${out.trim()}`;
}
