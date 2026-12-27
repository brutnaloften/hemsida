/**
 * An independent second check on the "Ideologiska perspektiv" readings (bead hemsida-7gt3). The
 * deterministic checks in overview.ts catch parties, conclusions and figures that are not on the
 * page, but not a stretched reading: one that dresses a generic argument for or against the
 * promise (often the negative perspective's) in a tradition's name, or adds a "samtidigt kan ..."
 * hedge for balance. A separate cheap model call reads each reading against the promise, the
 * meaning text and the perspectives and says keep or drop. It can only drop readings, never
 * rewrite or add one; a section whose readings are all dropped is left out.
 */
import { z } from 'zod';
import { IDEOLOGIES, type Ideology, type Perspectives } from '../schema.ts';
import { createStructuredJudgeFactory } from '../submission/structured-judge.ts';
import { NO_CREDENTIALS_RULE, UNTRUSTED_DATA_RULE } from '../submission/untrusted.ts';

export const IDEOLOGY_SCREEN_TEMPLATE_VERSION = 'v1';
export const DEFAULT_SCREEN_MODEL = 'claude-haiku-5-5';

type Tradition = (typeof IDEOLOGIES)[number];

export const IDEOLOGY_SCREEN_INSTRUCTIONS = `You check short readings of a political promise for a Swedish fact-checking site. Each reading describes how one political tradition (liberalism, conservatism, socialism, ecologism) can look at the promise. The site's rule is: better no reading than a stretched one.

For every reading given, answer "keep" or "drop" in <tradition>_verdict and one short English sentence why in <tradition>_reason. Leave both fields empty ("") for a tradition that has no reading.

Keep a reading only if all of these hold:
- The tradition has a direct, non-forced stake in what the promise does. The link follows from the tradition's own core concerns (liberalism: individual freedom and rights, markets, limits of the state; conservatism: tradition, family, community, order, cautious change; socialism: equality, distribution, work, collective solutions; ecologism: nature, climate, resource use, ecological limits), not from a loose association.
- Every point in it, praise and criticism alike, is built from those concerns. A tension is fine when it follows from the tradition's own values.

Drop a reading if any of these hold:
- It takes a generic argument for or against the promise that any observer could make (the rules can be circumvented, the effect is small, it costs the state money, the problem just moves elsewhere) and puts the tradition's name on it. Compare with the perspectives given: a reading that restates their arguments without the tradition's own reason is recycled.
- It adds a hedge or counterweight for balance ("Samtidigt kan ...", "Spänningen är ...") that does not come from the tradition's concerns.
- The tradition's link to the promise is a stretch: the promise is not about anything the tradition centrally cares about, and the reading has to reach to make one.

Judge each reading on its own. Do not drop a reading only because it is short or plain. Answer "keep" or "drop", nothing else, in the verdict fields.

${UNTRUSTED_DATA_RULE}
${NO_CREDENTIALS_RULE}`;

const FLAT_KEYS = [...IDEOLOGIES.flatMap((k) => [`${k}_verdict`, `${k}_reason`]), 'notes'];

export const IDEOLOGY_SCREEN_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: FLAT_KEYS,
  properties: Object.fromEntries(FLAT_KEYS.map((k) => [k, { type: 'string' }])),
} as const;

export const flatIdeologyScreenSchema = z.strictObject(
  Object.fromEntries(FLAT_KEYS.map((k) => [k, z.string()])) as Record<string, z.ZodString>,
);

export interface ScreenVerdict {
  verdict: string;
  reason: string;
}
export type RawIdeologyScreen = Record<Tradition, ScreenVerdict> & { notes: string };

export function unflattenScreen(flat: Record<string, string>): RawIdeologyScreen {
  const out = { notes: flat.notes ?? '' } as RawIdeologyScreen;
  for (const k of IDEOLOGIES) {
    out[k] = {
      verdict: (flat[`${k}_verdict`] ?? '').trim().toLowerCase(),
      reason: (flat[`${k}_reason`] ?? '').trim(),
    };
  }
  return out;
}

export interface ScreenInput {
  title: string;
  description?: string;
  meaning?: string;
  perspectives?: Perspectives;
  ideology: Ideology;
}

export function renderScreenPrompt(input: ScreenInput): string {
  const lines = [`Löftet: ${input.title}`];
  if (input.description) lines.push(`Beskrivning: ${input.description}`);
  if (input.meaning) lines.push('', `Vad det betyder: ${input.meaning}`);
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

/** Readings without a clear keep/drop, or a verdict for a tradition that has no reading. */
export function screenProblems(raw: RawIdeologyScreen, ideology: Ideology): string[] {
  const out: string[] = [];
  for (const k of IDEOLOGIES) {
    const v = raw[k].verdict;
    if (ideology[k] === undefined) {
      if (v !== '') out.push(`${k}: has no reading, leave its fields empty`);
    } else if (v !== 'keep' && v !== 'drop') {
      out.push(`${k}: verdict must be "keep" or "drop", not "${v}"`);
    }
  }
  return out;
}

/**
 * The readings that survive the screen. Only a clear "keep" keeps one, so an unclear answer drops
 * it; returns undefined when none is left.
 */
export function applyScreen(ideology: Ideology, raw: RawIdeologyScreen): Ideology | undefined {
  const kept = IDEOLOGIES.filter((k) => ideology[k] !== undefined && raw[k].verdict === 'keep');
  if (kept.length === 0) return undefined;
  return { by: ideology.by, ...Object.fromEntries(kept.map((k) => [k, ideology[k]])) };
}

export const ideologyScreenJudge = createStructuredJudgeFactory<
  { prompt: string },
  Record<string, string>
>({
  toolName: 'screen_ideology',
  toolDescription: 'Say keep or drop for each ideology reading of the promise.',
  schema: flatIdeologyScreenSchema,
  jsonSchema: IDEOLOGY_SCREEN_JSON_SCHEMA as unknown as Record<string, unknown>,
  renderUserMessage: (c) => c.prompt,
  maxOutputTokens: 1000,
  // Offline: keep every reading the prompt lists.
  fakeOutput: (c) =>
    Object.fromEntries([
      ...IDEOLOGIES.flatMap((k) => {
        const listed = c.prompt.includes(`\n- ${k}: `);
        return [
          [`${k}_verdict`, listed ? 'keep' : ''],
          [`${k}_reason`, listed ? 'fake' : ''],
        ];
      }),
      ['notes', 'fake'],
    ]),
});
