/**
 * One decision's headline: written, checked in code and by a second model (hemsida-5l60.12), and
 * asked for once more when refused. Only an approved headline may be stored.
 */
import type { Request } from '../match/model.ts';
import type { Decision } from '../schema.ts';
import { headlineFailures, type Headline } from './checks.ts';
import { checkRequest, parseAnswer, parseCheck, sourceText, writeRequest } from './prompt.ts';

/** Answers one request, or undefined when it failed. Throws when the cost cap is reached. */
export type Send = <T>(request: Request, parse: (output: unknown) => T) => Promise<T | undefined>;

export interface Attempt {
  headline: Headline;
  /** Why it was refused; empty when approved. */
  reasons: string[];
  retried: boolean;
}

/**
 * Undefined when a request failed: nothing is approved then. `rejected` is a stored headline with a
 * reader's objection to it.
 */
export async function checkedHeadline(
  d: Decision,
  send: Send,
  models: { write: string; check: string },
  rejected?: { headline: Headline; reasons: string[] },
): Promise<Attempt | undefined> {
  let previous = rejected;
  for (const retried of [false, true]) {
    const headline = await send(writeRequest(d, models.write, previous), parseAnswer);
    if (!headline) return undefined;
    let reasons = headlineFailures(headline, sourceText(d));
    if (reasons.length === 0) {
      const verdict = await send(checkRequest(d, headline, models.check), parseCheck);
      if (!verdict) return undefined;
      if (!verdict.ok) reasons = [verdict.problem || 'the decision does not support it'];
    }
    previous = { headline, reasons };
    if (reasons.length === 0 || retried) return { headline, reasons, retried };
  }
  return undefined;
}
