/**
 * Shared by the Start page and the Partier table so the two always count the same thing:
 * only manifesto promises ("vallöften") count per party. Agreement points and mid-term
 * pledges (e.g. speeches) are tracked elsewhere.
 */
import type { AgreementOutcome } from '@/schema/promise';

/** Ids of the sources of kind `manifesto`. */
export function manifestoSourceIds(sources: readonly { id: string; kind: string }[]): Set<string> {
  return new Set(sources.filter((s) => s.kind === 'manifesto').map((s) => s.id));
}

/** Keeps only promises whose own source is a manifesto. */
export function manifestoOnly<T extends { source: { id: string } }>(
  promises: readonly T[],
  sources: readonly { id: string; kind: string }[],
): T[] {
  const ids = manifestoSourceIds(sources);
  return promises.filter((p) => ids.has(p.source.id));
}

/** Row label per outcome in the count grids; the key order is the display order. */
export const OUTCOME_LABELS: Record<AgreementOutcome, string> = {
  included: 'Finns med',
  strengthened: 'Skärpta',
  weakened: 'Urvattnade',
  contradicted: 'Motsägs',
  not_addressed: 'Saknas',
};
