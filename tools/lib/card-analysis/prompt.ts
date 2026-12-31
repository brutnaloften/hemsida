/**
 * The writer and checker prompts of the "Lovat förut" card texts, and the checks that need no model
 * (hemsida-gx7d.8). The writing rules are those of .claude/skills/swedish-copy/SKILL.md, "Writing so
 * the reader can follow" and "Analysis texts".
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Ask, Request } from '../match/model.ts';
import { passages, type CardMaterial } from './material.ts';

export const WRITE_INSTRUCTIONS = `You write the "Analys" text on a page of a Swedish site that tracks election promises. The page is about one promise that the party has made before. You write a headline and a short running text in Swedish.

The headline states the conclusion about this promise: what the record adds up to. The text argues it: how far the demand has got, what has stood in its way, what has changed. It is one flowing piece of prose, the voice of a good Swedish news desk.

Rules:
- Lead with the point. The headline is a full sentence with a verb, at most 70 characters, no colon, no full stop.
- The text is 3 to 5 sentences and at most 90 words.
- It argues the headline, it does not tell the history. No logbook: no sentence per year, term, document or step, and not one sentence after another in date order. Keep only what the headline needs; an inquiry, a vote or a proposal that does not change the conclusion is left out. Name at most two years and no month. Verdict labels, document numbers and dates stay behind the fold.
- Present tense throughout, also about earlier terms.
- Check the logic: a sentence must not depend on something a later sentence says, and two sentences must not seem to contradict each other.
- Introduce everything you mention. No "det nya avtalet", "den regeringen" or "förslaget" that the text has not named. A verb says what it acts on.
- Only what belongs to the subject. A party, person or event appears because of something it does to or with the thing the text is about, and the sentence says what.
- A party's own claim is attributed: "räknar det som sin seger", not that it did it.
- No hedging, no disclaimers, no obvious context (that a term has ended or an election held). No editorialising ("sviker", "lyckas", "tyvärr", "äntligen"). No closing sentence that sums up.
- No elliptical clauses, no opening a sentence with a digit, no em dash, no "inte bara ... utan också".
- Never make a result sound stronger or weaker than the verdict. A promise that has run out is not broken. That no document is linked does not show that nothing happened. A budget proposed by an opposition party is not carried out.

What you may use: the material below, and your own knowledge of Swedish politics for context and reasons (who a government depends on, why a proposal stops). Use your own knowledge only where you are certain. Quotes, figures, what a document or agreement contains, and verdicts come from the material. Say that something is missing only about a government agreement whose text you have searched hits for.

Example of the style (another card may need a quite different argument, do not copy its shape or phrases):
headline: Liberalerna får bara igenom en del av kravet
text: L får in fri hyressättning i januariavtalet, överenskommelsen som gör att S kan regera, men någon lag blir det inte. Vänsterpartiet, som regeringen också är beroende av, räknar det som sin seger att ha stoppat marknadshyrorna. I nästa regering räcker det till en mer flexibel presumtionshyra, där hyran fortfarande förhandlas. SD, som den regeringen behöver, säger nu nej till marknadshyror. När L går in i en ny regering 2026, med M, C och KD, finns hyrorna inte med i avtalet.

Silence is better than stretching. If the record and what you know with certainty support no conclusion beyond "the party has promised this before" (which the page already says), answer "conclusion": false with empty headline and text.`;

export const CHECK_INSTRUCTIONS = `You fact-check a short Swedish analysis text about an election promise before it is published. A wrong claim damages the site; a missing text costs little. You get the material the writer had, passages or the full text of the government agreements, and the draft split into numbered items (item 0 is the headline).

Judge every item. Set "ok": false if any of these holds:
- it contradicts the material;
- a quote, a figure, a verdict, or a statement about what a document or agreement contains is not supported by the material;
- it says something is missing or not mentioned, and the agreement's full text does mention it, in any wording, or you only have passages of that agreement;
- it states a fact or a reason from outside the material that you are not certain of from your own knowledge of Swedish politics;
- it makes a result sound stronger or weaker than the verdicts and documents show, or concludes that nothing happened only because no document is linked;
- it names something the text has not introduced, or mentions a party, person or event without saying what it did to or with the subject;
- it hedges, adds a disclaimer or obvious context, editorialises, or is not in natural, grammatical Swedish in the present tense.
The headline is also false if the text and material do not carry its conclusion.
"reason": at most 30 words of English, written before you decide.`;

const obj = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
export const WRITE_JSON_SCHEMA = obj({
  conclusion: { type: 'boolean' },
  headline: { type: 'string' },
  text: { type: 'string' },
});
export const CHECK_JSON_SCHEMA = obj({
  items: {
    type: 'array',
    items: obj({ n: { type: 'number' }, reason: { type: 'string' }, ok: { type: 'boolean' } }),
  },
});

const draftSchema = z.object({ conclusion: z.boolean(), headline: z.string(), text: z.string() });
export type Draft = z.infer<typeof draftSchema>;
export const parseDraft = (output: unknown): Draft => {
  const d = draftSchema.parse(output);
  if (d.conclusion && !(d.headline.trim() && d.text.trim())) throw new Error('empty draft');
  return { conclusion: d.conclusion, headline: d.headline.trim(), text: d.text.trim() };
};

export const sentences = (d: Draft): string[] => [
  d.headline,
  ...d.text.split(/(?<=[.!?]["”]?)\s+(?=["”]?[A-ZÅÄÖ])/),
];

const agreementPassages = (m: CardMaterial, docs: ReadonlyMap<string, string>): string =>
  m.agreements
    .map((id) => `### ${id}: passages\n${passages(docs.get(id) ?? '', m.terms)}`)
    .join('\n\n');

export interface Failure {
  sentence: string;
  reason: string;
}

export function writeRequest(
  m: CardMaterial,
  docs: ReadonlyMap<string, string>,
  model: string,
  rejected?: { draft: Draft; failures: Failure[] },
): Request {
  const parts = [m.record, `## GOVERNMENT AGREEMENTS\n${agreementPassages(m, docs)}`];
  if (rejected) {
    parts.push(
      [
        '## YOUR EARLIER DRAFT WAS REJECTED',
        `headline: ${rejected.draft.headline}`,
        `text: ${rejected.draft.text}`,
        ...rejected.failures.map((f) => `Rejected: "${f.sentence}" because ${f.reason}`),
        'Write it again. Leave out what cannot be supported instead of rewording it. If no conclusion is left, answer "conclusion": false.',
      ].join('\n'),
    );
  }
  return {
    model,
    instructions: WRITE_INSTRUCTIONS,
    prompt: parts.join('\n\n'),
    schema: WRITE_JSON_SCHEMA,
  };
}

const MISSING = /nämn|saknas|\banger\b|\banges\b|tar (\S+ )?(\S+ )?inte upp|tiger om/i;
const AGREEMENT = /avtal|överenskommelse|uppgörelse|regeringsförklaring/i;
const NEGATION = /(^|\s)(inte|inga|ingen|inget|utan|bara|varken)(\s|[.,]|$)/i;

/** Whether an item claims that an agreement leaves something out. */
export const saysMissing = (d: Draft): boolean =>
  sentences(d).some((s) => MISSING.test(s) || (AGREEMENT.test(s) && NEGATION.test(s)));

export function checkRequest(
  m: CardMaterial,
  docs: ReadonlyMap<string, string>,
  draft: Draft,
  model: string,
): Request {
  // The whole documents are large, so only a draft that says something is missing pays for them.
  const full = saysMissing(draft)
    ? m.agreements.map((id) => `### ${id}: full text\n${docs.get(id) ?? ''}`).join('\n\n')
    : agreementPassages(m, docs);
  const items = sentences(draft).map((s, n) => `${n}. ${s}`);
  return {
    model,
    instructions: CHECK_INSTRUCTIONS,
    prompt: [m.record, '## GOVERNMENT AGREEMENTS', full, '## DRAFT', ...items].join('\n\n'),
    schema: CHECK_JSON_SCHEMA,
  };
}

const checkSchema = z.object({
  items: z.array(z.object({ n: z.number(), reason: z.string(), ok: z.boolean() })),
});

/** The rejected sentences. Every item must be answered. */
export function parseCheck(draft: Draft, output: unknown): Failure[] {
  const answers = new Map(checkSchema.parse(output).items.map((i) => [i.n, i]));
  return sentences(draft).flatMap((sentence, n) => {
    const a = answers.get(n);
    if (!a) throw new Error(`no answer for item ${n}`);
    return a.ok ? [] : [{ sentence, reason: a.reason }];
  });
}

const flat = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ');

/** Quotes and figures against the material, and the rules a regular expression can hold. */
export function deterministicFailures(
  m: CardMaterial,
  docs: ReadonlyMap<string, string>,
  draft: Draft,
): Failure[] {
  const material = flat([m.record, ...m.agreements.map((id) => docs.get(id) ?? '')].join(' '));
  const figures = new Set(material.match(/\d+(?:[ ,.]\d+)*/g));
  const out: Failure[] = [];
  for (const [n, sentence] of sentences(draft).entries()) {
    const fail = (reason: string) => out.push({ sentence, reason });
    for (const [, quote] of sentence.matchAll(/[”"]([^”"]+)[”"]/g)) {
      if (!material.includes(flat(quote!))) fail('the quote is not in the material');
    }
    for (const figure of sentence.match(/\d+(?:[ ,.]\d+)*/g) ?? []) {
      if (!figures.has(figure) && !material.includes(figure)) {
        fail(`the figure ${figure} is not in the material`);
      }
    }
    if (sentence.includes('—')) fail('em dash');
    if (/^\d/.test(sentence)) fail('the sentence opens with a digit');
    if (n === 0 && sentence.length > 80) fail('the headline is longer than 70 characters');
  }
  const month =
    /(^|\s)(januari|februari|mars|april|maj|juni|juli|augusti|september|oktober|november|december)(\s|[.,]|$)/i;
  if (month.test(draft.text)) {
    out.push({
      sentence: draft.text,
      reason: 'the text names a month; dates stay behind the fold',
    });
  }
  if (new Set(draft.text.match(/\b20\d\d\b/g)).size > 2) {
    out.push({ sentence: draft.text, reason: 'the text names more than two years: a logbook' });
  }
  if (draft.text.split(/\s+/).length > 110) {
    out.push({ sentence: draft.text, reason: 'the text is longer than 90 words' });
  }
  return out;
}

/** What a card text was written from; a change of any of it rewrites the card. */
export const cardInput = (m: CardMaterial): string =>
  createHash('sha256')
    .update(JSON.stringify([WRITE_INSTRUCTIONS, CHECK_INSTRUCTIONS, m.record, m.agreements]))
    .digest('hex')
    .slice(0, 16);

/** Offline stand-in for tests: one plain sentence from the promise's title, always accepted. */
export function fakeAsk(): Ask {
  return async ({ instructions, prompt }) => {
    let output: unknown;
    if (instructions === WRITE_INSTRUCTIONS) {
      const title = /^### (.+?) \(term /m.exec(prompt)![1];
      output = {
        conclusion: true,
        headline: `Kravet ${title} står kvar`,
        text: `Partiet driver kravet ${title} igen.`,
      };
    } else {
      const n = (prompt.split('## DRAFT')[1]!.match(/^\d+\. /gm) ?? []).length;
      output = {
        items: Array.from({ length: n }, (_, i) => ({ n: i, reason: 'fake judge', ok: true })),
      };
    }
    return { output, tokens: Math.ceil(prompt.length / 3), cost_usd: 0 };
  };
}
