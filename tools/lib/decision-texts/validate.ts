/**
 * Whether a changed decision text file may be committed by an automated run (hemsida-5l60.12): used
 * by the weekly pipeline on what it wrote and by the data-PR review.
 */
import { analysisProblems } from '../decision-analysis/checks.ts';
import {
  decisionSchema,
  decisionTextBasis,
  decisionTextSchema,
  type Decision,
  type DecisionText,
} from '../schema.ts';
import { headlineFailures } from './checks.ts';
import { sourceText } from './prompt.ts';

export interface DecisionTextChange {
  /** Repo-relative path of the text file. */
  path: string;
  base: string | undefined;
  head: string;
  /** The content of the decision file of the same term and id, if there is one. */
  decision: string | undefined;
}

const parse = (text: string | undefined): unknown => {
  try {
    return text === undefined ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** What is wrong with the file, or undefined. A headline left stale by new facts is allowed. */
export function decisionTextProblem(change: DecisionTextChange): string | undefined {
  const text = decisionTextSchema.safeParse(parse(change.head));
  if (!text.success) {
    return `does not parse against the decision text schema: ${text.error.message}`;
  }
  const decision = decisionSchema.safeParse(parse(change.decision));
  if (!decision.success) return 'has no valid decision file beside it';
  const d = decision.data;
  const { id, headline } = text.data;
  if (id !== d.id || change.path !== `src/data/${d.term}/decision-texts/${d.id}.json`) {
    return `does not match its own id ${id} and decision ${d.id}`;
  }
  const before = decisionTextSchema.safeParse(parse(change.base)).data;
  return headlineProblem(d, before, text.data) ?? analysisProblem(d, before, text.data);
}

function headlineProblem(
  d: Decision,
  before: DecisionText | undefined,
  { headline }: DecisionText,
): string | undefined {
  if (!headline) return before?.headline ? 'dropped the headline' : undefined;
  if (headline.basis !== decisionTextBasis(d)) {
    return JSON.stringify(headline) === JSON.stringify(before?.headline)
      ? undefined
      : 'has a new headline that was not written from the current decision';
  }
  const failures = headlineFailures(headline, sourceText(d));
  return failures.length > 0 ? `has a refused headline: ${failures.join('; ')}` : undefined;
}

/** A new or changed Analys is held to the checks that need neither the documents nor the promises. */
function analysisProblem(
  d: Decision,
  before: DecisionText | undefined,
  { analysis }: DecisionText,
): string | undefined {
  if (!analysis) return before?.analysis ? 'dropped the Analys' : undefined;
  if (JSON.stringify(analysis) === JSON.stringify(before?.analysis)) return undefined;
  const failures = analysisProblems(analysis, d);
  return failures.length > 0 ? `has a refused Analys: ${failures.join('; ')}` : undefined;
}
