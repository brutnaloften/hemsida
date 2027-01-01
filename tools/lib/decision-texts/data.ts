/** The decisions, their stored texts and which of them are linked to a promise, read from a root. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  buildPromiseIndex,
  countHandlers,
  touchedPromises,
  type LinkedPromiseData,
} from '../../../src/lib/decision-page.ts';
import { decisionSchema, decisionTextSchema, type Decision, type DecisionText } from '../schema.ts';

const jsonFiles = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .map((f) => resolve(dir, f))
    : [];

const read = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));

export const textPath = (root: string, d: Pick<Decision, 'term' | 'id'>): string =>
  resolve(root, 'src/data', d.term, 'decision-texts', `${d.id}.json`);

export interface DecisionData {
  decisions: Decision[];
  /** Ids of the decisions that touch a promise, as the decision page links them. */
  linked: Set<string>;
  texts: Map<string, DecisionText>;
}

export function loadDecisionData(root: string): DecisionData {
  const data = resolve(root, 'src/data');
  const terms = readdirSync(data).filter((n) => /^\d{4}-\d{4}$/.test(n));
  const files = (sub: string) => terms.sort().flatMap((t) => jsonFiles(resolve(data, t, sub)));
  const decisions = files('decisions').map((f) => decisionSchema.parse(read(f)));
  const index = buildPromiseIndex(
    // The pipeline's offline tests have promise files with no evidence list.
    files('promises').map(
      (f) => ({ evidence: [], ...(read(f) as object) }) as unknown as LinkedPromiseData,
    ),
  );
  const handlers = countHandlers(decisions);
  const linked = new Set(
    decisions
      .filter((d) => {
        const { same, against } = touchedPromises(d, index, handlers);
        return same.length + against.length > 0;
      })
      .map((d) => d.id),
  );
  const texts = new Map(
    files('decision-texts').map((f) => {
      const text = decisionTextSchema.parse(read(f));
      return [text.id, text] as const;
    }),
  );
  return { decisions, linked, texts };
}
