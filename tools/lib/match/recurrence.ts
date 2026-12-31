/**
 * The second check of a `same` pair before the "Lovat förut" card shows it (hemsida-gx7d.5): one
 * stricter yes/no question per pair, asked with its own prompt and without the first pass's note, so
 * the two judgements are independent. Pure functions.
 */
import { z } from 'zod';
import type { PairIds, Request } from './model.ts';

export interface CheckedPromise {
  id: string;
  year: number;
  party: string;
  title: string;
  description: string;
  /** Verbatim words of the manifesto. */
  quote: string;
}

export const CHECK_INSTRUCTIONS = `A Swedish website tracks election promises. On the page of a LATER promise it wants to print: "<party> lovade samma sak inför valet <year of EARLIER>." (the party promised the same thing before that election), and list the EARLIER promise under it. You decide whether that sentence is true. A visitor will read both promises side by side, and a wrong claim damages the site, while a missing one costs little.

Answer "same": true only if it is one and the same commitment: the same concrete change, in the same direction, for the same group or object, with the same reach. Different wording, a different reason given, or extra background is fine.
Answer false if any of these holds, or if you are unsure:
- one of them is clearly broader or narrower: it covers only new cases against all cases, one group against everyone, one tool against the whole goal, or adds or drops a substantial second commitment;
- a figure, level, age limit, date or condition differs in a way that changes what is promised;
- one is a general aim or an inquiry and the other a specific measure;
- they are different measures on the same topic, or one is only an exception to, or a consequence of, the other;
- the titles look alike but the manifesto wording shows they ask for different things.
Judge from the text given, and weigh the manifesto quote over the summary.
"reason": at most 20 words of English, written before you decide.`;

export const CHECK_JSON_SCHEMA = {
  type: 'object',
  properties: { reason: { type: 'string' }, same: { type: 'boolean' } },
  required: ['reason', 'same'],
  additionalProperties: false,
} satisfies Record<string, unknown>;

const answerSchema = z.object({ reason: z.string(), same: z.boolean() });
export type CheckAnswer = z.infer<typeof answerSchema>;
export const parseCheck = (output: unknown): CheckAnswer => answerSchema.parse(output);

const block = (label: string, p: CheckedPromise): string =>
  [
    `${label} (election ${p.year})`,
    `Title: ${p.title}`,
    `Summary: ${p.description}`,
    `Manifesto: ${p.quote}`,
  ].join('\n');

export function checkRequest(
  earlier: CheckedPromise,
  later: CheckedPromise,
  model: string,
): Request {
  return {
    model,
    instructions: CHECK_INSTRUCTIONS,
    prompt: `Party: ${later.party}\n\n${block('EARLIER', earlier)}\n\n${block('LATER', later)}`,
    schema: CHECK_JSON_SCHEMA,
  };
}

export const pairKey = (p: PairIds): string => `${p.earlier} ${p.later}`;

export interface Check extends PairIds, CheckAnswer {}

/** The `same` pairs to check: everything the first pass called the same, less the hand exclusions. */
export function pairsToCheck(
  pairs: readonly (PairIds & { relation: string })[],
  exclusions: Readonly<Record<string, string>>,
): PairIds[] {
  return pairs
    .filter((p) => p.relation === 'same' && !(pairKey(p) in exclusions))
    .map(({ earlier, later }) => ({ earlier, later }))
    .sort((a, b) => (`${a.later} ${a.earlier}` < `${b.later} ${b.earlier}` ? -1 : 1));
}

/** Later promise -> the earlier promises that passed the check: what the card may cite. */
export function acceptedPairs(checks: readonly Check[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const c of [...checks].sort((a, b) => (pairKey(a) < pairKey(b) ? -1 : 1))) {
    if (c.same) (out[c.later] ??= []).push(c.earlier);
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}
