/**
 * An independent second check on the "Ideologiska perspektiv" readings (beads hemsida-7gt3 and
 * hemsida-1xlm). The deterministic checks in overview.ts catch parties, conclusions and figures
 * that are not on the page, but not a stretched reading: a generic argument under a tradition's
 * name, an argument borrowed from the documents or the party, a two-sided weighing, or the promise
 * said again. A separate model call reads each reading against the promise, the page's texts and
 * the perspectives, names the faults and says keep or drop. It can only drop readings, never
 * rewrite or add one; a section whose readings are all dropped is left out. A reading is kept only
 * with a "keep" verdict and a "no" on every fault. Measured with tools/eval-ideology-screen.ts.
 */
import { z } from 'zod';
import { IDEOLOGIES, type Effects, type Ideology, type Perspectives } from '../schema.ts';
import { createStructuredJudgeFactory } from '../submission/structured-judge.ts';
import { NO_CREDENTIALS_RULE, UNTRUSTED_DATA_RULE } from '../submission/untrusted.ts';

export const DEFAULT_SCREEN_MODEL = 'claude-sonnet-5-5';

type Tradition = (typeof IDEOLOGIES)[number];

/** The faults the screen answers yes or no to, for each reading. */
export const SCREEN_FAULTS = ['borrowed', 'balanced', 'restates', 'generic'] as const;
type Fault = (typeof SCREEN_FAULTS)[number];

export const IDEOLOGY_SCREEN_INSTRUCTIONS = `You are a strict reviewer of short readings of a political promise for a Swedish fact-checking site. Each reading claims to show how one political tradition (liberalism, conservatism, socialism, ecologism) looks at the promise. The section is optional and the site's rule is silence over stretching: a missing reading costs nothing, a weak one damages the site's credibility. A writer model produced these readings and many of them are weak; expect to drop about half. When in doubt, drop.

A good reading says something only that tradition would say: it names a core concern of the tradition (liberalism: individual freedom and rights, free markets, limits on state power; conservatism: tradition, family, community, order, inherited institutions, cautious change; socialism: equality, distribution, work, collective solutions; ecologism: nature, climate, resources, ecological limits), points at what the promise itself would change, and draws from that concern a clear view of that change.

For every reading given, first write one short English sentence in <tradition>_reason on its weakest point, then answer "yes" or "no" for each fault, then "keep" or "drop" in <tradition>_verdict. Leave every field of a tradition without a reading empty ("").

<tradition>_borrowed: yes if the substance of the reading is someone else's argument, aim or assessment instead of the tradition's own reasoning: what an inquiry, directive, bill, committee, authority, election programme or party says the problem is, what it weighs, concludes, proposes, instructs or wants to achieve. Also yes if it rests on a detail (a figure, an interval, a clause, a proposal) taken from a document about something other than what the promise does. Citing a document's words in passing to support the tradition's own point is not borrowed.

<tradition>_balanced: yes if the reading sits on the fence: it weighs one value against another, says it "can be seen as A but also as B", turns to a counterweight ("Samtidigt ..."), or ends by saying that some question becomes central, has to be followed or remains open, without saying what the tradition makes of the promise. A reading that welcomes one thing and questions another because of the same value is not balanced. The cautious phrasing "can see" or "can be seen as" (Swedish "kan se", "kan ses", "kan lägga vikt vid") is the required house style and is never a reason for "yes": judge what follows it.

<tradition>_restates: yes if, once the opening phrase naming the tradition is removed, what is left is mainly the promise, the proposal or the perspectives said again ("this tradition can see the promise as a matter of X", where X is the promise's own subject), with no reason of the tradition's own.

<tradition>_generic: yes if any observer could make the point (cost, effect, clarity, predictability, faster handling, cooperation, "a shared task for society"), if the sentence would fit many other promises just as well, or if the tradition's link to what the promise does is a stretch or a loose association.

Verdict "keep" only when all four answers are "no" and you would defend the reading to a critical reader of the site. Do not drop a reading only because it is short or plain.

${UNTRUSTED_DATA_RULE}
${NO_CREDENTIALS_RULE}`;

const fields = (k: string) => [
  `${k}_reason`,
  ...SCREEN_FAULTS.map((f) => `${k}_${f}`),
  `${k}_verdict`,
];
const FLAT_KEYS = [...IDEOLOGIES.flatMap(fields), 'notes'];

export const IDEOLOGY_SCREEN_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: FLAT_KEYS,
  properties: Object.fromEntries(FLAT_KEYS.map((k) => [k, { type: 'string' }])),
} as const;

export const flatIdeologyScreenSchema = z.strictObject(
  Object.fromEntries(FLAT_KEYS.map((k) => [k, z.string()])) as Record<string, z.ZodString>,
);

export type ScreenVerdict = Record<Fault | 'verdict' | 'reason', string>;
export type RawIdeologyScreen = Record<Tradition, ScreenVerdict> & { notes: string };

export function unflattenScreen(flat: Record<string, string>): RawIdeologyScreen {
  const out = { notes: flat.notes ?? '' } as RawIdeologyScreen;
  const word = (key: string) => (flat[key] ?? '').trim().toLowerCase();
  for (const k of IDEOLOGIES) {
    out[k] = {
      verdict: word(`${k}_verdict`),
      reason: (flat[`${k}_reason`] ?? '').trim(),
      ...(Object.fromEntries(SCREEN_FAULTS.map((f) => [f, word(`${k}_${f}`)])) as Record<
        Fault,
        string
      >),
    };
  }
  return out;
}

export interface ScreenInput {
  title: string;
  description?: string;
  meaning?: string;
  /** "Vem påverkas?" and "Kostnad och effekter", so the screen sees what a reading borrows. */
  affected?: readonly string[];
  effects?: Effects;
  perspectives?: Perspectives;
  ideology: Ideology;
}

export function renderScreenPrompt(input: ScreenInput): string {
  const lines = [`Löftet: ${input.title}`];
  if (input.description) lines.push(`Beskrivning: ${input.description}`);
  if (input.meaning) lines.push('', `Vad det betyder: ${input.meaning}`);
  for (const a of input.affected ?? []) lines.push(`- Vem påverkas: ${a}`);
  const effects = [
    ...(input.effects?.figures.map((f) => f.text) ?? []),
    ...(input.effects?.notes ?? []),
  ];
  if (effects.length > 0) lines.push('', `Kostnad och effekter: ${effects.join(' ')}`);
  const pair = input.perspectives?.promise;
  if (pair?.positive || pair?.negative) {
    lines.push('', 'Perspektiv om löftet:');
    if (pair.positive) lines.push(`- Positivt: ${pair.positive.text}`);
    if (pair.negative) lines.push(`- Negativt: ${pair.negative.text}`);
  }
  const exec = input.perspectives?.execution;
  if (exec?.positive || exec?.negative) {
    lines.push('', 'Perspektiv om genomförandet:');
    if (exec.positive) lines.push(`- Positivt: ${exec.positive.text}`);
    if (exec.negative) lines.push(`- Negativt: ${exec.negative.text}`);
  }
  lines.push('', 'Läsningar att pröva:');
  for (const k of IDEOLOGIES) {
    const t = input.ideology[k];
    if (t !== undefined) lines.push(`- ${k}: ${t}`);
  }
  return lines.join('\n');
}

/**
 * Readings without a clear keep/drop and yes/no. Fields for a tradition that has no reading are
 * ignored (applyScreen never keeps one), so they do not cost a retry.
 */
export function screenProblems(raw: RawIdeologyScreen, ideology: Ideology): string[] {
  const out: string[] = [];
  for (const k of IDEOLOGIES) {
    if (ideology[k] === undefined) continue;
    const v = raw[k].verdict;
    if (v !== 'keep' && v !== 'drop') {
      out.push(`${k}: verdict must be "keep" or "drop", not "${v}"`);
    }
    for (const f of SCREEN_FAULTS) {
      if (raw[k][f] !== 'yes' && raw[k][f] !== 'no') {
        out.push(`${k}: ${f} must be "yes" or "no", not "${raw[k][f]}"`);
      }
    }
  }
  return out;
}

/** The turns that mark a reading as two-sided, whatever the model answered. */
const HEDGE = /(?<!\p{L})(samtidigt|men också|spänningen|å andra sidan)(?!\p{L})/iu;

/** Why a reading is dropped, or undefined when it is kept: only a clear answer keeps one. */
export function dropReason(text: string, v: ScreenVerdict): string | undefined {
  const faults: string[] = SCREEN_FAULTS.filter((f) => v[f] !== 'no');
  const hedge = HEDGE.exec(text);
  if (hedge) faults.push(`hedge "${hedge[1]}"`);
  if (v.verdict === 'keep' && faults.length === 0) return undefined;
  return [faults.join(', '), v.reason].filter(Boolean).join(': ');
}

/** The readings that survive the screen; returns undefined when none is left. */
export function applyScreen(ideology: Ideology, raw: RawIdeologyScreen): Ideology | undefined {
  const kept = IDEOLOGIES.filter(
    (k) => ideology[k] !== undefined && dropReason(ideology[k], raw[k]) === undefined,
  );
  if (kept.length === 0) return undefined;
  return { by: ideology.by, ...Object.fromEntries(kept.map((k) => [k, ideology[k]])) };
}

export const ideologyScreenJudge = createStructuredJudgeFactory<
  { prompt: string },
  Record<string, string>
>({
  toolName: 'screen_ideology',
  toolDescription: 'Name the faults of each ideology reading and say keep or drop.',
  schema: flatIdeologyScreenSchema,
  jsonSchema: IDEOLOGY_SCREEN_JSON_SCHEMA as unknown as Record<string, unknown>,
  renderUserMessage: (c) => c.prompt,
  maxOutputTokens: 2000,
  // Offline: keep every reading the prompt lists.
  fakeOutput: (c) =>
    Object.fromEntries([
      ...IDEOLOGIES.flatMap((k) => {
        const listed = c.prompt.includes(`\n- ${k}: `);
        return fields(k).map((key) => {
          const value = key.endsWith('_verdict') ? 'keep' : key.endsWith('_reason') ? 'fake' : 'no';
          return [key, listed ? value : ''];
        });
      }),
      ['notes', 'fake'],
    ]),
});
