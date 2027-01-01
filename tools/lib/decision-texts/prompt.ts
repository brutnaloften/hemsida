/**
 * The writer prompt of the decision headlines (hemsida-5l60.11), what it is written from, and the
 * offline stand-in for the model.
 */
import { z } from 'zod';
import type { Ask, Request } from '../match/model.ts';
import type { Decision } from '../schema.ts';
import { MAX_HEADLINE, type Headline } from './checks.ts';

export const INSTRUCTIONS = `You write a one-sentence headline in Swedish for a decision of the Swedish Riksdag, shown on a site that tracks election promises. A reader who has not seen the matter must understand what the Riksdag does.

Give the same sentence twice:
- "present": present tense, for example "Riksdagen sänker reduktionsplikten till 6 procent".
- "past": the past tense. Copy the present sentence and change only the verb forms (sänker -> sänkte, säger -> sade, vill -> ville, tar bort -> tog bort). Change every verb, also in a clause after "som" or "att" ("en lag som ger" -> "en lag som gav"). An infinitive after "låter" stays unchanged ("låter utvinning prövas" -> "lät utvinning prövas"). Every other word, and every figure, stays the same. At most three words differ.

Rules:
- Start with "Riksdagen". Aim for 55 to 70 characters and never more than ${MAX_HEADLINE - 8}, spaces included: leave out details rather than run long. One sentence, no full stop, no colon, no dash.
- Say the concrete thing: what changes, what is bought, what is banned, what is asked for. Not the formal title ("Vissa ändringar i ...") and not "en proposition" or "ett förslag om ändring".
- Only what the source says. Never make it sound like more than was decided:
  - A law or an appropriation adopted: say what it does ("Riksdagen skärper straffen för vapenbrott").
  - A request to the government (tillkännagivande): "Riksdagen vill att regeringen ...".
  - Motions rejected: "Riksdagen säger nej till förslag om ..."; name the subject, not one motion.
  - A government proposal rejected: "Riksdagen säger nej till ...".
  - Part adopted, part not: name what is adopted, without claiming all of it is.
  - A constitutional amendment adopted as vilande is not yet law: say "som vilande".
  - A report or communication only noted: "Riksdagen avslutar ärendet om ...", never that something is decided, and never "avslutar granskningen" (the Riksdag closes a matter; the review is someone else's).
  - A plan or a goal is not a result: "vill", "öppnar för", "beslutar om mål". A spending frame over many years is a frame ("beslutar om en ram"), not money already granted.
  - A right given to the government to do something is not the thing done: "Riksdagen låter regeringen ...".
  - A temporary measure is "tillfälligt".
- Several unrelated things: name the most important one, or name the shared subject. Do not end with "och mer".
- A total for a whole expenditure area (utgiftsområde) or a whole budget belongs to all of it; never attach it to one part of it.
- A figure only if it is in the source and carries the point. Write it as digits ("6 procent", "2,5 miljarder kronor").
- Do not write "i dag" or "nu": the sentence stays on the site for years.
- Plain, grammatical Swedish, active voice, Swedish institutions and laws in lowercase. No judgement words.`;

const OUTCOMES: Record<Decision['outcome'], string> = {
  adopted: 'the proposal is adopted',
  rejected: 'the proposal is rejected',
  partly: 'part of the proposal is adopted',
  motions_rejected: 'only motions were handled, all rejected',
  motions_supported: 'only motions were handled, at least one got support',
  filed: 'a report or communication is noted',
  other: 'unclear from the data; go by the summary',
};

const answerSchema = z.object({ present: z.string(), past: z.string() });
const str = { type: 'string' };
export const JSON_SCHEMA = {
  type: 'object',
  properties: { present: str, past: str },
  required: ['present', 'past'],
  additionalProperties: false,
};

/** The text a headline's figures must come from. */
export const sourceText = (d: Decision): string =>
  [d.title, ...d.summary, ...d.points.map((p) => p.rubrik)].join('\n');

export function material(d: Decision): string {
  return [
    `Title: ${d.title}`,
    `Outcome: ${OUTCOMES[d.outcome]}`,
    "The Riksdag's own summary:",
    ...(d.summary.length > 0 ? d.summary : ['(none)']),
    'Points decided (subject; what the point does; who wins):',
    ...d.points.map(
      (p) => `${p.punkt}. ${p.rubrik}; ${p.kind}; ${p.winner}${p.vilande ? '; vilande' : ''}`,
    ),
  ].join('\n');
}

/** `rejected` is the previous answer and why it was refused, for the one retry. */
export function writeRequest(
  d: Decision,
  model: string,
  rejected?: { headline: Headline; reasons: string[] },
): Request {
  const retry = rejected
    ? `\n\nYour previous answer was refused.\npresent: ${rejected.headline.present}\npast: ${rejected.headline.past}\nReasons:\n- ${rejected.reasons.join('\n- ')}\nWrite it again.`
    : '';
  return { model, instructions: INSTRUCTIONS, prompt: material(d) + retry, schema: JSON_SCHEMA };
}

export function parseAnswer(output: unknown): Headline {
  const { present, past } = answerSchema.parse(output);
  return { present: present.trim(), past: past.trim() };
}

export const CHECK_INSTRUCTIONS = `You check a one-sentence Swedish headline about a decision of the Swedish Riksdag before it is published, unread by any human, on a site that tracks election promises. You get the decision and the headline in the present and the past tense. A reader takes the headline as the whole truth about what was decided.

Answer "ok": false if the decision, as given, does not support what the headline says or what a reader would understand from it. Look for:
- Outcome: says something is done that was rejected, only noted, adopted only as vilande, or not part of the decision.
- Duty or possibility: "may" told as "must" or as something that now happens, or a duty told as a mere permission.
- Asking or deciding: a request to the government told as a change made; a request to investigate or consider told as a request to do it.
- Aim or effect: a stated purpose or hoped-for result told as what the decision does.
- Temporary: a temporary measure told as permanent.
- Who and how far: applies only to a certain group, authority, level (municipal or national) or situation, and the headline reads as general; or names one actor where the decision covers several.
- What is new: a change, extension or postponement of something that exists told as introducing it, or a postponement hidden.
- Figures and periods: a figure or period attached to the wrong thing, or "mostly" (mest) for what is not more than half.
- Language: not correct Swedish, or the past form is not the same statement in the past tense.

A headline is short and leaves out much: that is fine. Reject only when what is left out or said makes a reader believe something wrong. Check each claim against the summary and the points before answering.

In "problem", say in one sentence what is wrong, or "" when ok.`;

const checkSchema = z.object({ problem: z.string(), ok: z.boolean() });
export const CHECK_JSON_SCHEMA = {
  type: 'object',
  properties: { problem: str, ok: { type: 'boolean' } },
  required: ['problem', 'ok'],
  additionalProperties: false,
};

export function checkRequest(d: Decision, headline: Headline, model: string): Request {
  return {
    model,
    instructions: CHECK_INSTRUCTIONS,
    prompt: `${material(d)}\n\n## HEADLINE\npresent: ${headline.present}\npast: ${headline.past}`,
    schema: CHECK_JSON_SCHEMA,
  };
}

export function parseCheck(output: unknown): { ok: boolean; problem: string } {
  return checkSchema.parse(output);
}

/** Offline stand-in for tests and smoke runs: the title as the object of "beslutar om". */
export function fakeAsk(): Ask {
  return async ({ instructions, prompt }) => {
    const tokens = Math.ceil(prompt.length / 3);
    if (instructions === CHECK_INSTRUCTIONS) {
      return { output: { problem: '', ok: true }, tokens, cost_usd: 0 };
    }
    const title = prompt
      .split('\n')[0]!
      .replace(/^Title: /, '')
      .replace(/[.—]/g, '');
    let object = '';
    for (const word of title.split(' ')) {
      if (`Riksdagen beslutade om ${object}${word}`.length > MAX_HEADLINE) break;
      object += `${word} `;
    }
    return {
      output: {
        present: `Riksdagen beslutar om ${object}`.trim(),
        past: `Riksdagen beslutade om ${object}`.trim(),
      },
      tokens,
      cost_usd: 0,
    };
  };
}
