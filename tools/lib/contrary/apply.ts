/**
 * Writing an accepted contrary judgement (hemsida-fu6g): the decisions become `contradicts`
 * evidence ("Motverkar") on the target promise, a betänkande act with the party votes of its point,
 * and the verdict becomes `broken` (`assessedBy: ai`) with the judge's reasoning, the earlier
 * verdict going to `history`. The result must pass `promiseSchema` (which checks that `broken`
 * cites a contrary act it accepts); if it does not, nothing is written.
 *
 * `broken` is not final: a later law that delivers the promise in the same term can move it on
 * (`tools/lib/apply-links.ts`), and the reasoning then tells the whole story, the break included.
 */
import type { PromiseRecord, RiksdagEvidence } from '../schema.ts';
import { isRiksdagEvidence, promiseSchema } from '../schema.ts';
import type { AcceptedAct } from './judge.ts';

export type BrokenResult = { ok: true; promise: PromiseRecord } | { ok: false; issues: string[] };

function contraryEntry(act: AcceptedAct): RiksdagEvidence {
  const e = act.material.entry;
  const base: RiksdagEvidence = {
    kind: e.kind,
    dok_id: e.dok_id,
    designation: e.designation,
    title: e.title,
    date: e.date,
    url: e.url,
    relevance: 'contradicts',
    note: null,
  };
  const point = act.point;
  if (point?.votes && Object.keys(point.votes).length > 0) {
    return {
      ...base,
      votes: point.votes,
      vote_point: { punkt: point.punkt, rubrik: point.rubrik, votering_id: point.votering_id },
    };
  }
  return base;
}

export function applyBroken(
  promise: PromiseRecord,
  accepted: { acts: readonly AcceptedAct[]; against: readonly AcceptedAct[]; reasoning: string },
  today: string,
): BrokenResult {
  const added = new Map<string, RiksdagEvidence>();
  // Acts win over a mere "works against" on the same document.
  for (const a of [...accepted.against, ...accepted.acts])
    added.set(a.material.entry.dok_id, contraryEntry(a));
  const kept = promise.evidence.filter((e) => !(isRiksdagEvidence(e) && added.has(e.dok_id)));
  const others = kept.filter((e) => !isRiksdagEvidence(e));
  const riksdag = [...kept.filter(isRiksdagEvidence), ...added.values()].sort(
    (a, b) => a.date.localeCompare(b.date) || a.dok_id.localeCompare(b.dok_id),
  );
  const prev = promise.verdict;
  const next: PromiseRecord = {
    ...promise,
    evidence: [...others, ...riksdag],
    verdict: {
      value: 'broken',
      assessedBy: 'ai',
      reasoning: accepted.reasoning,
      date: today,
      history: [
        ...prev.history,
        {
          value: prev.value,
          ...(prev.assessedBy ? { assessedBy: prev.assessedBy } : {}),
          reasoning: prev.reasoning,
          date: prev.date,
        },
      ],
    },
  };
  // Klart / Återstår lists were written for the old verdict; the progress step rewrites them.
  delete (next as { progress?: unknown }).progress;
  const parsed = promiseSchema.safeParse(next);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    };
  }
  return { ok: true, promise: next };
}
