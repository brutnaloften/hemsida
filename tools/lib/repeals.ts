/**
 * The repeal date of the base act of every law in the decision files, from its SFS register page
 * (tools/refresh-repeals.ts). Pure logic; the caller fetches, reads and writes.
 */
import type { Decision } from './schema.ts';
import type { RegisterPage } from './sfs-register.ts';

/** Base acts whose laws do not agree on the repeal date across the decision files. */
export function disagreeingActs(decisions: readonly Decision[]): string[] {
  const seen = new Map<string, string>();
  const out = new Set<string>();
  for (const law of decisions.flatMap((d) => d.laws)) {
    const value = `${law.repealed} ${law.repealed_by}`;
    if (seen.has(law.base_sfs) && seen.get(law.base_sfs) !== value) out.add(law.base_sfs);
    seen.set(law.base_sfs, value);
  }
  return [...out];
}

/**
 * The base acts to ask about: `first`, then those never checked, then the longest unchecked, at
 * most `limit`.
 * `checked` is base act -> ISO time of the last check.
 */
export function dueActs(
  acts: readonly string[],
  checked: Readonly<Record<string, string>>,
  limit: number,
  first: readonly string[] = [],
): string[] {
  const early = new Set(first);
  return [...new Set(acts)]
    .sort(
      (a, b) =>
        Number(early.has(b)) - Number(early.has(a)) ||
        (checked[a] ?? '').localeCompare(checked[b] ?? '') ||
        a.localeCompare(b),
    )
    .slice(0, limit);
}

/**
 * The decision with what the act's register page says on its laws: the repeal date (removed when
 * a fresh page has none, kept when the page is a cached one) and a missing Omfattning. Null when
 * nothing changes.
 */
export function applyRegisterPage(
  d: Decision,
  page: RegisterPage,
  opts: { fresh: boolean },
): Decision | null {
  const omfattning = new Map(page.amendments.map((a) => [a.sfs, a.omfattning]));
  let changed = false;
  const laws = d.laws.map((law) => {
    if (law.base_sfs !== page.base.sfs) return law;
    const next = { ...law };
    const found = omfattning.get(law.sfs);
    if (!next.omfattning && found) next.omfattning = found;
    if (page.base.repealed) {
      next.repealed = page.base.repealed;
      if (page.base.repealedBy) next.repealed_by = page.base.repealedBy;
      else if (opts.fresh) delete next.repealed_by;
    } else if (opts.fresh) {
      delete next.repealed;
      delete next.repealed_by;
    }
    if (
      next.repealed !== law.repealed ||
      next.repealed_by !== law.repealed_by ||
      next.omfattning !== law.omfattning
    ) {
      changed = true;
    }
    return next;
  });
  return changed ? { ...d, laws } : null;
}
