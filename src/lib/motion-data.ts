/**
 * Server-side data of the motion list: the page renders the first rows and the counts, and the
 * island fetches the full list from `<term>/motioner.json` (kept out of the HTML for size).
 */
import { getCollection } from 'astro:content';
import { newestFirst, type MotionRowData } from '@/lib/motion-filter';
import { motionRow } from '@/lib/motion-list';
import { buildMotionPromiseIndex, byReport } from '@/lib/motion-page';
import { getTerms } from '@/lib/term-data';
import { partyRole, type Role } from '@/lib/terms';
import { PARTIES } from '@/schema/promise';

/** Once per build: documents are looked up across all terms, as on the motion page. */
let shared: Promise<Awaited<ReturnType<typeof load>>> | undefined;

async function load() {
  return {
    motions: (await getCollection('motions')).map((e) => e.data),
    reports: byReport((await getCollection('decisions')).map((e) => e.data)),
    index: buildMotionPromiseIndex((await getCollection('promises')).map((e) => e.data)),
  };
}

export async function getMotionData(term: string) {
  const { motions, reports, index } = await (shared ??= load());
  const record = (await getTerms()).find((t) => t.id === term);
  const rows: MotionRowData[] = motions
    .filter((m) => m.term === term)
    .map((m) => motionRow(m, reports, index.get(m.dok_id)?.length ?? 0))
    .sort(newestFirst);

  const roles: Record<string, Role> = {};
  for (const party of PARTIES) {
    const role = record ? partyRole(record, party) : undefined;
    if (role) roles[party] = role;
  }
  return { rows, roles };
}

/** The terms that have motions, oldest first. */
export async function termsWithMotions(): Promise<string[]> {
  const { motions } = await (shared ??= load());
  return [...new Set(motions.map((m) => m.term))].sort();
}
