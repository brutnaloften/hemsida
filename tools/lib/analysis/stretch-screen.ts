/**
 * An independent second check on the "Perspektiv" sides and the "Kostnad och effekter" items (bead
 * hemsida-lhcx). The deterministic checks catch quotes, figures and time words, but not a
 * stretched side: a neighbouring measure counted as delivery, a shortfall that is none, the
 * writer's own inference, a figure for another proposal in the same report. A separate model call
 * reads each item against the same material the writer saw and says keep or drop. It can only drop
 * items, never rewrite or add one. An item is kept only with a "keep" verdict and a "no" on every
 * fault. Measured with tools/eval-stretch-screen.ts.
 */
import { z } from 'zod';
import type { Effects, Perspectives, PerspectiveSide } from '../schema.ts';
import { createStructuredJudgeFactory } from '../submission/structured-judge.ts';
import { NO_CREDENTIALS_RULE, UNTRUSTED_DATA_RULE } from '../submission/untrusted.ts';
import { absenceSentences } from '../write-reasoning.ts';

/** The faults the screen answers yes or no to, for each item. */
export const STRETCH_FAULTS = ['elsewhere', 'unsupported', 'beside'] as const;
type Fault = (typeof STRETCH_FAULTS)[number];

const SIDE_KEYS = [
  'promise_positive',
  'promise_negative',
  'execution_positive',
  'execution_negative',
] as const;
const FIGURE_KEYS = ['figure_1', 'figure_2', 'figure_3'] as const;
const NOTE_KEYS = ['note_1', 'note_2', 'note_3', 'note_4'] as const;
export const STRETCH_KEYS = [...SIDE_KEYS, ...FIGURE_KEYS, ...NOTE_KEYS] as const;
export type StretchKey = (typeof STRETCH_KEYS)[number];

export const STRETCH_SCREEN_INSTRUCTIONS = `You review short Swedish texts about one political promise on a fact-checking site. You see the material the writer saw (the promise, the site's verdict and reasoning, the evidence documents with the site's notes and passages) and then the texts to review. A writer model produced the texts. Most are sound; some are stretched, and the site would rather show nothing than a stretched text. Your task is to find the stretched ones, not to judge which texts are strong.

The texts are of these kinds:
- promise_positive / promise_negative: an argument someone has made for / against what is promised.
- execution_positive: what has been done, after the promise was made, toward what was promised.
- execution_negative: where what has been done is less than, narrower than or different from what was promised.
- figure_N / note_N: "costs and effects" of a proposal, from its impact assessment.

First pin down what the promise would do. Then, for every text given, write one short English sentence in <key>_reason on its weakest point, answer "yes" or "no" for each fault, and then "keep" or "drop" in <key>_verdict. Leave every field of a key without a text empty ("").

<key>_elsewhere: yes if what carries the text is about something other than the promised thing or any part of it: a neighbouring subject that the reader would not call the same matter (an inquiry about one thing credited to a promise about another), a different proposal or assignment in the same report or budget, the party's motion on another appropriation. For a figure or note: yes if it belongs to a proposal that does not do what the promise does, is a background fact or a baseline and not an effect, is a comparison with an unrelated cost, or is the total of a report that is mostly about other things. A proposal that does part of the promise, and that part's own costs and effects, is not elsewhere.

<key>_unsupported: yes if the text goes past its documents in a way that changes what the reader would conclude: it adds its own verdict on what something means ("that can make it less urgent", "so a reform is not needed", "the formal decision still rests with ..."), turns a neutral or opposite statement into an argument, leaves out the part of a note or passage that answers the text's own complaint, or contradicts the evidence notes or the verdict reasoning. Plain summary, a fair paraphrase, naming who says it, and saying what a proposal does not cover are all supported.

<key>_beside: yes if, even with its facts right, the text does not show what its kind claims. execution_positive: what it describes does not carry out any of the promise: the usual yearly funding or indexation or the approval of a routine plan, an unchanged level continued, a clarification of rules already decided, a related strategy or inquiry that does not take up the promised measure, a step from before the promise, or something the verdict reasoning says does not deliver it. execution_negative: the difference it names is no shortfall: a different way of reaching the same or a stronger result, how the measure is financed, when it starts, something the promise never included, or an action of the party that was never about this promise. promise_positive / promise_negative: it is not an argument about whether the promised thing is a good idea: only a description of the present situation or a budget amount, a complaint about how money is channelled while supporting the aim, an objection to another measure.

Never a fault: an inquiry, directive or bill that takes up the promised measure, whatever its stage, counts for execution_positive; a text that rightly says the steps taken cover only part of the promise, or concern something narrower, is a real execution_negative; a text may be short, plain or weaker than the other side of its pair.

Verdict "drop" when a fault is "yes", otherwise "keep". Answer "yes" only when you can say concretely what is stretched.

${UNTRUSTED_DATA_RULE}
${NO_CREDENTIALS_RULE}`;

const fields = (k: string) => [
  `${k}_reason`,
  ...STRETCH_FAULTS.map((f) => `${k}_${f}`),
  `${k}_verdict`,
];
const FLAT_KEYS = [...STRETCH_KEYS.flatMap(fields), 'notes'];

export const STRETCH_SCREEN_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: FLAT_KEYS,
  properties: Object.fromEntries(FLAT_KEYS.map((k) => [k, { type: 'string' }])),
} as const;

export const flatStretchScreenSchema = z.strictObject(
  Object.fromEntries(FLAT_KEYS.map((k) => [k, z.string()])) as Record<string, z.ZodString>,
);

export type StretchVerdict = Record<Fault | 'verdict' | 'reason', string>;
export type RawStretchScreen = Record<StretchKey, StretchVerdict> & { notes: string };

export function unflattenStretch(flat: Record<string, string>): RawStretchScreen {
  const out = { notes: flat.notes ?? '' } as RawStretchScreen;
  const word = (key: string) => (flat[key] ?? '').trim().toLowerCase();
  for (const k of STRETCH_KEYS) {
    out[k] = {
      verdict: word(`${k}_verdict`),
      reason: (flat[`${k}_reason`] ?? '').trim(),
      ...(Object.fromEntries(STRETCH_FAULTS.map((f) => [f, word(`${k}_${f}`)])) as Record<
        Fault,
        string
      >),
    };
  }
  return out;
}

export interface StretchInput {
  perspectives?: Perspectives;
  effects?: Effects;
}

function sideText(s: PerspectiveSide): string {
  return s.quote ? `${s.text}\n  Citat (${s.quote.by}): "${s.quote.text}"` : s.text;
}

/** The texts to review, by key; a key is present only when there is a text. */
export function stretchItems(input: StretchInput): Partial<Record<StretchKey, string>> {
  const out: Partial<Record<StretchKey, string>> = {};
  for (const pair of ['promise', 'execution'] as const) {
    for (const side of ['positive', 'negative'] as const) {
      const s = input.perspectives?.[pair]?.[side];
      if (s) out[`${pair}_${side}`] = sideText(s);
    }
  }
  input.effects?.figures.forEach((f, i) => {
    const key = FIGURE_KEYS[i];
    if (key) out[key] = `${f.value} ${f.unit}: ${f.text}\n  Citat: "${f.quote}"`;
  });
  input.effects?.notes.forEach((n, i) => {
    const key = NOTE_KEYS[i];
    if (key) out[key] = n;
  });
  return out;
}

/** The writer's material followed by the texts to review. */
export function renderStretchPrompt(material: string, input: StretchInput): string {
  const items = stretchItems(input);
  return [
    material,
    '',
    'Texter att pröva:',
    ...STRETCH_KEYS.flatMap((k) => (items[k] === undefined ? [] : [`- ${k}: ${items[k]}`])),
  ].join('\n');
}

/** Items without a clear keep/drop and yes/no. Fields for a key without a text are ignored. */
export function stretchProblems(raw: RawStretchScreen, input: StretchInput): string[] {
  const out: string[] = [];
  const items = stretchItems(input);
  for (const k of STRETCH_KEYS) {
    if (items[k] === undefined) continue;
    const v = raw[k].verdict;
    if (v !== 'keep' && v !== 'drop') {
      out.push(`${k}: verdict must be "keep" or "drop", not "${v}"`);
    }
    for (const f of STRETCH_FAULTS) {
      if (raw[k][f] !== 'yes' && raw[k][f] !== 'no') {
        out.push(`${k}: ${f} must be "yes" or "no", not "${raw[k][f]}"`);
      }
    }
  }
  return out;
}

/** Why an item is dropped, or undefined when it is kept: only a clear answer keeps one. */
export function stretchDropReason(v: StretchVerdict): string | undefined {
  const faults = STRETCH_FAULTS.filter((f) => v[f] !== 'no');
  if (v.verdict === 'keep' && faults.length === 0) return undefined;
  return [faults.join(', '), v.reason].filter(Boolean).join(': ');
}

/** The dropped items and why, for the run report. */
export function stretchDrops(raw: RawStretchScreen, input: StretchInput): string[] {
  const items = stretchItems(input);
  return STRETCH_KEYS.flatMap((k) => {
    if (items[k] === undefined) return [];
    const why = stretchDropReason(raw[k]);
    return why === undefined ? [] : [`dropped ${k}: ${why}`];
  });
}

const withoutQuote = (s: PerspectiveSide): PerspectiveSide => ({ text: s.text });

/**
 * The sections without the dropped items, under the schema's pair rules: the "promise" pair is
 * shown only with both sides, and a lone "execution" side carries no quote. A side that says
 * something is missing needs its quote (perspectiveProblems), so it is dropped rather than left
 * without one. A section with nothing left is undefined.
 */
export function applyStretchScreen(input: StretchInput, raw: RawStretchScreen): StretchInput {
  const keep = (k: StretchKey) => stretchDropReason(raw[k]) === undefined;
  const out: StretchInput = {};

  const p = input.perspectives;
  if (p) {
    const promise =
      p.promise?.positive && p.promise.negative && keep('promise_positive')
        ? keep('promise_negative')
          ? p.promise
          : undefined
        : undefined;
    const positive = p.execution?.positive;
    const negative = p.execution?.negative;
    const pos = positive && keep('execution_positive') ? positive : undefined;
    const neg = negative && keep('execution_negative') ? negative : undefined;
    const alone = (s: PerspectiveSide): PerspectiveSide | undefined =>
      s.quote && absenceSentences(s.text).length > 0 ? undefined : withoutQuote(s);
    const positiveLeft = pos && !neg ? alone(pos) : pos;
    const negativeLeft = neg && !pos ? alone(neg) : neg;
    const execution =
      positiveLeft || negativeLeft
        ? {
            ...(positiveLeft ? { positive: positiveLeft } : {}),
            ...(negativeLeft ? { negative: negativeLeft } : {}),
          }
        : undefined;
    if (promise || execution) {
      out.perspectives = {
        by: p.by,
        ...(promise ? { promise } : {}),
        ...(execution ? { execution } : {}),
      };
    }
  }

  const e = input.effects;
  if (e) {
    const figures = e.figures.filter((_, i) => keep(FIGURE_KEYS[i]!));
    const notes = e.notes.filter((_, i) => keep(NOTE_KEYS[i]!));
    if (figures.length > 0 || notes.length > 0) out.effects = { ...e, figures, notes };
  }
  return out;
}

export const stretchScreenJudge = createStructuredJudgeFactory<
  { prompt: string },
  Record<string, string>
>({
  toolName: 'screen_stretch',
  toolDescription:
    'Name the faults of each perspective side and effects item and say keep or drop.',
  schema: flatStretchScreenSchema,
  jsonSchema: STRETCH_SCREEN_JSON_SCHEMA as unknown as Record<string, unknown>,
  renderUserMessage: (c) => c.prompt,
  maxOutputTokens: 4000,
  // Offline: keep every item the prompt lists.
  fakeOutput: (c) =>
    Object.fromEntries([
      ...STRETCH_KEYS.flatMap((k) => {
        const listed = c.prompt.includes(`\n- ${k}: `);
        return fields(k).map((key) => {
          const value = key.endsWith('_verdict') ? 'keep' : key.endsWith('_reason') ? 'fake' : 'no';
          return [key, listed ? value : ''];
        });
      }),
      ['notes', 'fake'],
    ]),
});
