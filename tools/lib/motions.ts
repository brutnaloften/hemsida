/**
 * Which motions get a page, and the parser from a `dokumentstatus` JSON response to a `Motion`
 * (src/schema/motion.ts, docs/data-model.md "Motions"). No file or network access.
 */
import { z } from 'zod';
import { decisionId, termOfRm } from './decisions.ts';
import { decodeEntities } from './riksdag-text.ts';
import {
  motionSchema,
  PARTIES,
  type Decision,
  type Motion,
  type PromiseRecord,
  type Yrkande,
} from './schema.ts';

/** A motion that may get a page; whether it does is decided by its `subtyp`. */
export interface Candidate {
  dok_id: string;
  rm: string;
  /** `2023/24:2761`. */
  designation: string;
  /** Cited as `mot` evidence on a promise. */
  evidence: boolean;
  /** Latest decision that answered it in a point decided by vote, or null. */
  decided: string | null;
}

/** `Mot. 2024/25:3125` or `2023/24:2761` -> `['2024/25', '3125']`, else null. */
export function splitDesignation(designation: string): [string, string] | null {
  const m = /(\d{4}\/\d{2}):(\d+)/.exec(designation);
  return m ? [m[1]!, m[2]!] : null;
}

/**
 * Every motion of `terms` that is `mot` evidence on a promise or is cited by a decision point that
 * was decided by a vote, sorted by dok_id. A motion's term is that of its own riksmöte.
 */
export function selectCandidates(
  decisions: readonly Pick<Decision, 'date' | 'points' | 'motions'>[],
  promises: readonly Pick<PromiseRecord, 'evidence'>[],
  terms: ReadonlySet<string>,
): { candidates: Candidate[]; outsideTerms: string[] } {
  const found = new Map<string, Candidate>();
  const outside = new Set<string>();
  const add = (dokId: string, designation: string): Candidate | null => {
    const parts = splitDesignation(designation);
    if (!parts) throw new Error(`${dokId}: unreadable motion designation "${designation}"`);
    const [rm, number] = parts;
    if (!terms.has(termOfRm(rm))) {
      outside.add(`${rm}:${number} (${dokId})`);
      return null;
    }
    let c = found.get(dokId);
    if (!c) {
      c = { dok_id: dokId, rm, designation: `${rm}:${number}`, evidence: false, decided: null };
      found.set(dokId, c);
    }
    return c;
  };
  for (const p of promises) {
    for (const e of p.evidence ?? []) {
      if (e.kind !== 'mot' || !e.dok_id) continue;
      const c = add(e.dok_id, e.designation ?? '');
      if (c) c.evidence = true;
    }
  }
  for (const d of decisions) {
    const voted = new Set(d.points.filter((p) => p.method === 'vote').map((p) => p.punkt));
    for (const m of d.motions) {
      if (!m.points.some((p) => voted.has(p))) continue;
      const c = add(m.dok_id, m.designation);
      if (c && (c.decided === null || d.date > c.decided)) c.decided = d.date;
    }
  }
  return {
    candidates: [...found.values()].sort((a, b) => a.dok_id.localeCompare(b.dok_id)),
    outsideTerms: [...outside].sort(),
  };
}

/** `Partimotion` -> party, `Kommittémotion` -> committee, anything else (no page) -> null. */
export function motionKind(subtyp: string): Motion['kind'] | null {
  if (subtyp === 'Partimotion') return 'party';
  return subtyp === 'Kommittémotion' ? 'committee' : null;
}

// --- parser -------------------------------------------------------------------------------------

const str = z
  .union([z.string(), z.null()])
  .optional()
  .transform((v) =>
    decodeEntities(v ?? '')
      .replace(/\u00ad/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
  );

/** Absent / null / single object / array -> array. */
function many<T extends z.ZodType>(item: T) {
  return z
    .union([z.array(item), item, z.null()])
    .optional()
    .transform((v): z.output<T>[] => (v == null ? [] : Array.isArray(v) ? v : [v]));
}

const statusSchema = z.object({
  dokumentstatus: z.object({
    dokument: z.object({
      dok_id: str,
      rm: str,
      beteckning: str,
      subtyp: str,
      titel: str,
      subtitel: str,
      organ: str,
      datum: str,
    }),
    dokforslag: z
      .object({
        forslag: many(
          z.object({
            nummer: str,
            lydelse: str,
            lydelse2: str,
            utskottet: str,
            kammaren: str,
            behandlas_i: str,
          }),
        ),
      })
      .nullish(),
    dokintressent: z
      .object({ intressent: many(z.object({ namn: str, partibet: str, roll: str })) })
      .nullish(),
    dokuppgift: z.object({ uppgift: many(z.object({ kod: str, text: str })) }).nullish(),
  }),
});

const PARTY_SET: ReadonlySet<string> = new Set(PARTIES);

const spelled = (answer: string) => answer.trim().replace(/^Bifall ?delvis$/i, 'Bifall delvis');

/**
 * One spelling of an answer: `BifallDelvis` -> `Bifall delvis`, `Avslag,Avslag` -> `Avslag` (the
 * count is kept in `split`). Answers that differ stay listed: `Avslag, Bifall`.
 */
export function normalizeAnswers<T extends Pick<Yrkande, 'committee' | 'chamber' | 'split'>>(
  yrkande: T,
): T {
  const parts = (v: string | null) => (v === null ? [] : v.split(',').map(spelled));
  const committee = parts(yrkande.committee);
  const chamber = parts(yrkande.chamber);
  const join = (v: string[]) => (v.length === 0 ? null : [...new Set(v)].join(', '));
  // `, ` is what `join` writes for differing answers: already counted.
  const raw = [yrkande.committee, yrkande.chamber].some((v) => v !== null && /,(?! )/.test(v));
  const split = raw ? Math.max(committee.length, chamber.length) : yrkande.split;
  return {
    ...yrkande,
    committee: join(committee),
    chamber: join(chamber),
    ...(split ? { split } : {}),
  };
}

/** A motion from its `dokumentstatus` JSON, or null when it is an individual member's motion. */
export function parseMotion(json: unknown): Motion | null {
  const s = statusSchema.parse(json).dokumentstatus;
  const d = s.dokument;
  const kind = motionKind(d.subtyp);
  if (!kind) return null;
  const parsed = motionSchema.safeParse({
    id: decisionId(d.rm, d.beteckning),
    term: termOfRm(d.rm),
    dok_id: d.dok_id,
    rm: d.rm,
    number: d.beteckning,
    kind,
    title: d.titel,
    committee: d.organ || null,
    filed: d.datum.slice(0, 10),
    by: d.subtitel.replace(/^av /, ''),
    signers: (s.dokintressent?.intressent ?? [])
      .filter((i) => i.roll === 'undertecknare')
      .map((i) => ({ name: i.namn, party: PARTY_SET.has(i.partibet) ? i.partibet : null })),
    answers: s.dokuppgift?.uppgift.find((u) => u.kod === 'motgrund')?.text || null,
    yrkanden: (s.dokforslag?.forslag ?? []).map((f) =>
      normalizeAnswers({
        number: f.nummer || '1',
        text: [f.lydelse, f.lydelse2].filter(Boolean).join(' '),
        committee: f.utskottet || null,
        chamber: f.kammaren || null,
        report: f.behandlas_i || null,
      }),
    ),
  });
  if (!parsed.success) throw new Error(`${d.dok_id}: ${parsed.error.message}`);
  return parsed.data;
}

// --- refresh ------------------------------------------------------------------------------------

/** A motion filed longer ago than this is taken to have got every answer it will get. */
export const PENDING_DAYS = 500;

/** True while a yrkande may still get its answer: the file is fetched again. */
export function isPending(motion: Motion, today: string): boolean {
  const age = (Date.parse(today) - Date.parse(motion.filed)) / 86_400_000;
  // No yrkanden at all is a response given before the Riksdag had registered them.
  const open = motion.yrkanden.length === 0 || motion.yrkanden.some((y) => y.chamber === null);
  return age <= PENDING_DAYS && open;
}

/** What `next` says less about than `prev`: non-empty means the response was incomplete. */
export function lostMotionContent(next: Motion, prev: Motion): string[] {
  const lost: string[] = [];
  for (const key of ['yrkanden', 'signers'] as const) {
    if (next[key].length < prev[key].length) {
      lost.push(`${key} ${prev[key].length} -> ${next[key].length}`);
    }
  }
  for (const key of ['committee', 'answers'] as const) {
    if (prev[key] !== null && next[key] === null) lost.push(key);
  }
  const answered = (m: Motion, key: 'committee' | 'chamber' | 'report') =>
    m.yrkanden.filter((y) => y[key] !== null).length;
  for (const key of ['committee', 'chamber', 'report'] as const) {
    if (answered(next, key) < answered(prev, key)) lost.push(`${key} answers`);
  }
  return lost;
}
