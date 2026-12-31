/**
 * The writer and checker prompts of the "Lovat förut" card texts, and the checks that need no model
 * (hemsida-gx7d.8). The writing rules are those of .claude/skills/swedish-copy/SKILL.md, "Writing so
 * the reader can follow" and "Analysis texts".
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Ask, Request } from '../match/model.ts';
import { passages, type CardMaterial } from './material.ts';

export const TERMS_INSTRUCTIONS = `You get a Swedish election promise, maybe in several wordings from different years. A full-text search in government agreements must find every passage about its subject, so that nobody can wrongly claim that an agreement does not mention it.
Answer with 4 to 12 lowercase Swedish search strings: the words, word stems and synonyms an agreement could use for the subject, also other names for the same reform and the broader reform it belongs to. A stem that matches its inflections and compounds is best ("strandskydd", "hyressätt", "nattåg", "sovvagn"). No word so general that it is everywhere ("sverige", "regeringen", "skola", "lag").`;

export const WRITE_INSTRUCTIONS = `You write the "Analys" text on a page of a Swedish site that tracks election promises. The page is about one promise that the party has made before. You write a headline and a short running text in Swedish, in the voice of a good news desk: plain, exact, for someone who has not seen our data.

An analysis argues one point: what the record adds up to, how far the demand gets, what stands in its way, what has changed.

Decide the conclusion first: write it in "point", one Swedish sentence. If you cannot, you only have a summary. Then write only what carries that point.

The argument:
- The headline states the point as a full sentence with a verb, at most 70 characters, no colon, no full stop.
- The text is 2 to 5 sentences and at most 90 words. Fewer is better.
- Running text, not a logbook. No sentence per year, term, party, document or step. Do not retell what happens in date order: start with where the demand stands or what decides it, and go back only for what explains that. An inquiry, a vote or a proposal that does not change the conclusion is left out. The last sentences are not a list of further measures. Name at most two years and no month. Verdict labels and document numbers stay behind the fold.
- A conclusion about events, not a grade: "Någon lag blir det inte" is analysis; "sviker sina väljare" is not allowed.

Possible to follow:
- Introduce everything you mention, and name an agreement by what it is ("januariavtalet, överenskommelsen som gör att S kan regera"). No "det nya avtalet", "den regeringen" or "förslaget" the text has not named.
- Every "den", "det", "partiet" and every verb has one possible referent; otherwise repeat the noun. Watch "och"-clauses whose subject could be two things.
- A party, person, event or agreement is there because of what it does to this demand, and the sentence says what. An agreement that does not touch the subject is mentioned only when that is the point.
- Connect sentences with "därför", "men", "i stället" only when the relation is real. A "när"-clause must give the time or the cause of the main clause.
- A party's claim about itself is the party's: "räknar det som sin seger".

Swedish:
- Present tense for decisions and events, also with a year; go back with "har". One tense through the text.
- Full sentences, each with its own verb. Name who acts. Never open a sentence with a digit. No em dash, no "inte bara ... utan också", no tidy triads, no colon reveals, no closing summary.
- No hedging and no "det betyder inte att". Not sure of a claim: leave it out. Nothing obvious.

Truth:
- Never make a result sound stronger or weaker than the verdict. "Löpt ut" is not broken; a law that covers part of a promise is part of it. That no document is linked does not show that nothing happens later. A budget proposed by an opposition party is not carried out. A current term that has just begun allows no "aldrig".
- You may use your own knowledge of Swedish politics for context and reasons (who a government depends on, why something stalls), only where you are certain. Quotes, figures, what a document or agreement says, and verdicts come from the material. Say that something is missing only about a government agreement, and only when the search of its full text shows no mention under any wording.
- Mind the dates: a manifesto is written before its election, when the roles of the previous term still hold. It is now the end of 2026: the 2022–2026 term is over and the 2026–2030 term has just begun.
- Do not claim more than you need: no who else wanted something, what a government or an inquiry thought, or in what order things came, unless the point rests on it and you are certain.

Example of the style (another card needs another argument; do not copy its shape or phrases):
point: L får bara igenom en del av kravet på fri hyressättning.
headline: Liberalerna får bara igenom en del av kravet
text: L får in fri hyressättning i januariavtalet, överenskommelsen som gör att S kan regera, men någon lag blir det inte. Vänsterpartiet, som regeringen också är beroende av, räknar det som sin seger att ha stoppat marknadshyrorna. I nästa regering räcker det till en mer flexibel presumtionshyra, där hyran fortfarande förhandlas. SD, som den regeringen behöver, säger nu nej till marknadshyror. När L går in i en ny regering 2026, med M, C och KD, finns hyrorna inte med i avtalet.

Silence is better than stretching. If the record and what you know with certainty support no conclusion beyond "the party has promised this before" (which the page already says), answer "conclusion": false with empty headline and text.`;

export const CHECK_INSTRUCTIONS = `You check a short Swedish analysis text about an election promise before it is published. A wrong claim damages the site; a missing text costs little. You get the material the writer had, the passages of the government agreements that a full-text search finds for the subject (with the number of hits per search string), and the draft split into numbered items (item 0 is the headline). Read the draft as a stranger, then judge every item.

House rules you must not object to:
- The present tense for past decisions and events is required, also with an earlier year ("Riksdagen beslutar 2022", "I juni 2022 beslutar riksdagen").
- It is now the end of 2026: the 2022–2026 term is over and the 2026–2030 term has just begun.
- The writer may use knowledge of Swedish politics that is not in the material. You know Swedish politics too: that a claim is missing from the material is not a reason by itself. Reject it if it is wrong or you are not certain of it.
- A party that promised something and is a party to an agreement that contains it may be said to get it in ("L får in"), unless another party to that agreement promised the same.
- A short description is not wrong for leaving out detail.

Set "ok": false with "kind": "error" only if a reader would be told something false or misleading, or could not follow:
- it contradicts the material, or a fact or reason is wrong or you are not certain of it;
- a quote, a figure, a verdict, or what a document or agreement says is not as the material has it;
- it says an agreement does not mention or contain something, and a passage does mention it, in any wording, or passages are cut off where it could be;
- it gets time wrong: who governs when a promise is made or an event happens, what comes before what. A manifesto is written before its election: "i opposition" or "i regering" about what a manifesto asks must fit the party's role when it wrote it, not the term that follows;
- it credits a party with something that is not its doing;
- it makes a result sound stronger or weaker than the verdicts and documents show. "Löpt ut" or a lack of linked documents alone does not show that nothing happened; accept "det blir ingen lag" only if you know it;
- a pronoun, subject or verb has two possible referents, something is used before it is introduced, or clauses do not fit together (a "när" or "men" with no real relation);
- it is not grammatical Swedish, or grades a party.
The headline is also an error if the text and material do not carry its conclusion.
Set "ok": false with "kind": "style" for anything less: wording that could be better or vaguer than it should, a step or measure the point does not need, a retelling in date order, a list at the end, a closing summary, a hedge.
"reason": at most 30 words of English, written before you decide. When "ok" is true, "kind" is "none".`;

const obj = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
export const TERMS_JSON_SCHEMA = obj({ terms: { type: 'array', items: { type: 'string' } } });
export const WRITE_JSON_SCHEMA = obj({
  point: { type: 'string' },
  conclusion: { type: 'boolean' },
  headline: { type: 'string' },
  text: { type: 'string' },
});
export const CHECK_JSON_SCHEMA = obj({
  items: {
    type: 'array',
    items: obj({
      n: { type: 'number' },
      reason: { type: 'string' },
      ok: { type: 'boolean' },
      kind: { type: 'string', enum: ['none', 'error', 'style'] },
    }),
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

export function termsRequest(m: CardMaterial, model: string): Request {
  return {
    model,
    instructions: TERMS_INSTRUCTIONS,
    prompt: m.subject,
    schema: TERMS_JSON_SCHEMA,
  };
}

export const parseTerms = (output: unknown): string[] =>
  z
    .object({ terms: z.array(z.string()).min(1) })
    .parse(output)
    .terms.map((t) => t.toLowerCase().trim())
    .filter((t) => t.length > 2);

/** The passages a search of each whole agreement finds for the card's keywords and `extra`. */
const agreementPassages = (
  m: CardMaterial,
  docs: ReadonlyMap<string, string>,
  extra: string[],
  maxChars: number,
): string => {
  const words = [...new Set([...m.terms, ...extra])];
  return m.agreements
    .map((id) => `### ${id}: passages\n${passages(docs.get(id) ?? '', words, maxChars)}`)
    .join('\n\n');
};

export interface Failure {
  sentence: string;
  reason: string;
  /** True and clear, but not needed by the point: asks for a rewrite, never drops a card. */
  style?: boolean;
}

export function writeRequest(
  m: CardMaterial,
  docs: ReadonlyMap<string, string>,
  search: string[],
  model: string,
  rejected?: { draft: Draft; failures: Failure[]; final?: boolean },
): Request {
  const parts = [m.record, `## GOVERNMENT AGREEMENTS\n${agreementPassages(m, docs, search, 4000)}`];
  if (rejected) {
    parts.push(
      [
        '## YOUR EARLIER DRAFT WAS REJECTED',
        `headline: ${rejected.draft.headline}`,
        `text: ${rejected.draft.text}`,
        ...rejected.failures.map((f) => `Rejected: "${f.sentence}" because ${f.reason}`),
        'Write it again. Leave out what cannot be supported or is not needed instead of rewording it, and do not put other details in its place. If no conclusion is left, answer "conclusion": false.',
        ...(rejected.final
          ? [
              'This is the last attempt. Deleting a rejected sentence is fine when what is left still argues the point; keep the sentences that were not rejected where they still hold.',
            ]
          : []),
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

export function checkRequest(
  m: CardMaterial,
  docs: ReadonlyMap<string, string>,
  search: string[],
  draft: Draft,
  model: string,
): Request {
  const items = sentences(draft).map((s, n) => `${n}. ${s}`);
  return {
    model,
    instructions: CHECK_INSTRUCTIONS,
    prompt: [
      m.record,
      `## GOVERNMENT AGREEMENTS\n${agreementPassages(m, docs, search, 9000)}`,
      '## DRAFT',
      ...items,
    ].join('\n\n'),
    schema: CHECK_JSON_SCHEMA,
  };
}

const checkSchema = z.object({
  items: z.array(
    z.object({ n: z.number(), reason: z.string(), ok: z.boolean(), kind: z.string().optional() }),
  ),
});

/** The rejected sentences. Every item must be answered. */
export function parseCheck(draft: Draft, output: unknown): Failure[] {
  const answers = new Map(checkSchema.parse(output).items.map((i) => [i.n, i]));
  return sentences(draft).flatMap((sentence, n) => {
    const a = answers.get(n);
    if (!a) throw new Error(`no answer for item ${n}`);
    return a.ok ? [] : [{ sentence, reason: a.reason, style: a.kind === 'style' }];
  });
}

/** Sentences a reader does not need, or that only our linked documents could carry. */
const OUR_DATA =
  /\bdet enda\b|\bfinns (det )?bara (en|ett)\b|(anslaget|budgeten|statistiken|uppgifterna) (visar|säger) (inte|inget)|säger (den |det )?(inget|ingenting) om|betyder inte att|\bdokumenten\b|löper ut med mandatperioden|när mandatperioden (tar slut|löper ut)/i;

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
    if (OUR_DATA.test(sentence)) {
      fail(
        'a claim from how much we have linked ("det enda", "finns bara en"), a disclaimer, or obvious context',
      );
    }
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
    .update(
      JSON.stringify([
        TERMS_INSTRUCTIONS,
        WRITE_INSTRUCTIONS,
        CHECK_INSTRUCTIONS,
        m.core,
        m.agreements,
      ]),
    )
    .digest('hex')
    .slice(0, 16);

/** Offline stand-in for tests: one plain sentence from the promise's title, always accepted. */
export function fakeAsk(): Ask {
  return async ({ instructions, prompt }) => {
    let output: unknown;
    if (instructions === TERMS_INSTRUCTIONS) {
      output = { terms: ['fake'] };
    } else if (instructions === WRITE_INSTRUCTIONS) {
      const title = /^### (.+?) \(term /m.exec(prompt)![1];
      output = {
        point: `Kravet ${title} står kvar.`,
        conclusion: true,
        headline: `Kravet ${title} står kvar`,
        text: `Partiet driver kravet ${title} igen.`,
      };
    } else {
      const n = (prompt.split('## DRAFT')[1]!.match(/^\d+\. /gm) ?? []).length;
      output = {
        items: Array.from({ length: n }, (_, i) => ({
          n: i,
          reason: 'fake judge',
          ok: true,
          kind: 'none',
        })),
      };
    }
    return { output, tokens: Math.ceil(prompt.length / 3), cost_usd: 0 };
  };
}
