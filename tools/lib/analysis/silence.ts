/**
 * The short notes on why a tradition has no reading under "Ideologiska perspektiv" (bead
 * hemsida-mu5g). Written after the ideology screen, for the traditions left without a reading, by a
 * call of its own with three answers: `divided`, `outside` or `direct`. `direct` (the tradition has
 * a stake, whether or not a reading of it survived) gives no note: a weak writer attempt must never
 * turn into "this tradition has nothing to say". A second, independent call then screens each note
 * and can only drop it.
 */
import { z } from 'zod';
import { IDEOLOGIES, SILENCE_KINDS, type Ideology, type SilentNotes } from '../schema.ts';
import { createStructuredJudgeFactory } from '../submission/structured-judge.ts';
import { NO_CREDENTIALS_RULE, UNTRUSTED_DATA_RULE } from '../submission/untrusted.ts';
import { commonProblems, numbersIn } from './checks.ts';
import { PARTY_ABBREVIATIONS, PARTY_WORDS } from './overview.ts';

type Tradition = (typeof IDEOLOGIES)[number];
type SilenceKind = (typeof SILENCE_KINDS)[number];

const CONCERNS = `liberalism: individens frihet och rättigheter, marknaden, statens gränser; konservatism: tradition, familj, gemenskap, ordning, nedärvda institutioner, försiktig förändring; socialism: jämlikhet, fördelning, klass, arbete, gemensamma lösningar; ekologism: natur, klimat, resursanvändning, ekologiska gränser`;

export const SILENCE_INSTRUCTIONS = `Du skriver för en svensk sajt som granskar politiska löften. Under "Ideologiska perspektiv" står fyra idétraditioner. Vissa har en läsning av löftet. Du får de traditioner som saknar en, och ska för var och en säga om det går att förklara ärligt varför.

Traditionernas kärnfrågor: ${CONCERNS}.

Välj för varje tradition ett svar i <tradition>_why:
- "divided": traditionen har något att säga om just det löftet gäller, men den ger inget entydigt svar, eftersom värden eller riktningar inom traditionen drar åt olika håll. Det ska vara en verklig och välkänd spänning, inte att man alltid kan tänka sig för och emot.
- "outside": det löftet ändrar ligger utanför det traditionen främst bryr sig om.
- "direct": traditionen har en tydlig koppling till löftet och ett rimligt entydigt sätt att se på det. Välj "direct" också när du är osäker. Då visas ingenting för traditionen, och det är bättre än ett påstående som inte håller. Att en läsning har underkänts betyder bara att den texten var svag, inte att traditionen saknar något att säga.

Är svaret "divided" eller "outside", skriv en eller två korta meningar i <tradition>_text (40–220 tecken):
- Säg något om just det här löftet: vad det handlar om, eller vilka värden i traditionen som det ställer mot varandra. En mening som skulle passa under vilket löfte som helst duger inte.
- "divided": säg att traditionen inte ger något entydigt svar och nämn båda sidorna konkret. Exempel: "Konservatismen ger inget entydigt svar här. Den värnar etablerade ordningar, och aborträtten har gällt länge, men inom traditionen finns också starka invändningar mot abort."
- "outside": säg vad löftet handlar om och vad traditionen främst utgår från. Exempel: "Löftet handlar om vilken ställning en rättighet har i grundlagen. Det rör inte ekonomiska villkor eller klass, som socialismen främst utgår från." Påstå inte att traditionen aldrig kan ha en åsikt, och påstå inte att löftet inte rör något som det faktiskt rör.
- Får flera traditioner en text för samma löfte, variera meningsbyggnaden. Upprepa inte samma inledning eller samma form.
- Uttala dig om traditionen, aldrig om partier eller politiker. Inga siffror och inga nya uppgifter om löftet utöver underlaget.
- Svenska: hela meningar med verb, aktiv form, vanliga ord. Kontrollera att orden är rätt böjda. Inget tankstreck av engelsk typ (—). Skriv inte "AI".

Lämna <tradition>_text tom ("") när svaret är "direct", och lämna båda fälten tomma för traditioner som du inte har fått frågan om. I "notes" skriver du på engelska, kort, vad som var svårt. Det visas inte på sajten.

${UNTRUSTED_DATA_RULE}
${NO_CREDENTIALS_RULE}`;

export const SILENCE_SCREEN_FAULTS = ['stake', 'untrue', 'stock'] as const;
type Fault = (typeof SILENCE_SCREEN_FAULTS)[number];

export const SILENCE_SCREEN_INSTRUCTIONS = `You are a strict reviewer of short Swedish notes on a fact-checking site. Under a political promise, each note says why one political tradition (liberalism, conservatism, socialism, ecologism) has no reading of it: either the tradition is divided ("divided"), or the promise falls outside what it mainly cares about ("outside"). Core concerns: ${CONCERNS}.

The notes are optional: a missing note costs nothing, a false one damages the site's credibility. When in doubt, drop.

For every note given, first write one short English sentence in <tradition>_reason on its weakest point, then answer "yes" or "no" for each fault, then "keep" or "drop" in <tradition>_verdict. Leave every field of a tradition without a note empty ("").

<tradition>_stake: yes if a student of the tradition would say it does have a clear and fairly unambiguous view of what this promise changes, so that the note wrongly presents it as silent or torn.
<tradition>_untrue: yes if something the note says is wrong or overstated: the tension inside the tradition is invented or marginal, the promise does touch what the note says it does not touch, the tradition's concerns are described wrongly or too narrowly, or the note states a fact about the promise that the material does not support.
<tradition>_stock: yes if the note is an empty formula that says nothing about this particular promise and could stand unchanged under unrelated promises. A short note that names what this promise is about, or the values it sets against each other, is not stock. A note on an "outside" tradition may name that tradition's core concerns in general terms.

Verdict "keep" only when all three answers are "no" and you would defend the note to a critical reader.

${UNTRUSTED_DATA_RULE}
${NO_CREDENTIALS_RULE}`;

const writeKeys = [...IDEOLOGIES.flatMap((k) => [`${k}_why`, `${k}_text`]), 'notes'];
const screenFields = (k: string) => [
  `${k}_reason`,
  ...SILENCE_SCREEN_FAULTS.map((f) => `${k}_${f}`),
  `${k}_verdict`,
];
const screenKeys = [...IDEOLOGIES.flatMap(screenFields), 'notes'];

const flatSchema = (keys: readonly string[]) =>
  z.strictObject(
    Object.fromEntries(keys.map((k) => [k, z.string()])) as Record<string, z.ZodString>,
  );
const jsonSchema = (keys: readonly string[]) => ({
  type: 'object',
  additionalProperties: false,
  required: keys,
  properties: Object.fromEntries(keys.map((k) => [k, { type: 'string' }])),
});

export interface SilenceInput {
  title: string;
  description?: string;
  meaning?: string;
  affected?: readonly string[];
  /** The traditions that have a reading on the page, with it. */
  ideology?: Ideology;
  /** Traditions whose reading was written but rejected in this run. */
  rejected: readonly Tradition[];
  /** The second round: the notes the screen dropped, with why. Only these are asked about. */
  dropped?: Partial<Record<Tradition, { text: string; reason: string }>>;
}

/** The traditions to ask about: all without a reading, or in the second round the dropped notes. */
export function askedTraditions(input: SilenceInput): Tradition[] {
  const silent = silentTraditions(input.ideology);
  return input.dropped ? silent.filter((k) => input.dropped![k]) : silent;
}

/** The traditions without a reading on the page. */
export function silentTraditions(ideology: Ideology | undefined): Tradition[] {
  return IDEOLOGIES.filter((k) => ideology?.[k] === undefined);
}

function baseLines(input: SilenceInput): string[] {
  const lines = [`Löftet: ${input.title}`];
  if (input.description) lines.push(`Beskrivning: ${input.description}`);
  if (input.meaning) lines.push('', `Vad det betyder: ${input.meaning}`);
  for (const a of input.affected ?? []) lines.push(`- Vem påverkas: ${a}`);
  const readings = IDEOLOGIES.filter((k) => input.ideology?.[k] !== undefined);
  if (readings.length > 0) {
    lines.push('', 'Läsningar som redan visas:');
    for (const k of readings) lines.push(`- ${k}: ${input.ideology![k]}`);
  }
  if (input.rejected.length > 0) {
    lines.push('', `Underkända läsningar (svag text): ${input.rejected.join(', ')}`);
  }
  return lines;
}

export function renderSilencePrompt(input: SilenceInput): string {
  const lines = [...baseLines(input), ''];
  if (input.dropped) {
    lines.push(
      'En granskare underkände de här noterna. Skriv en ny som håller, eller svara "direct":',
    );
    for (const k of askedTraditions(input)) {
      lines.push(`- ${k}: ${input.dropped[k]!.text} Invändning: ${input.dropped[k]!.reason}`);
    }
    lines.push('');
  }
  lines.push(`Traditioner utan läsning: ${askedTraditions(input).join(', ')}`);
  return lines.join('\n');
}

export function renderSilenceScreenPrompt(input: SilenceInput, notes: SilentNotes): string {
  // The screen judges each note on its own: it never sees an earlier round's objections.
  const lines = [...baseLines(input), '', 'Noter att pröva:'];
  for (const k of IDEOLOGIES) {
    const n = notes[k];
    if (n) lines.push(`- ${k} (${n.why}): ${n.text}`);
  }
  return lines.join('\n');
}

export interface RawSilence {
  why: Record<Tradition, string>;
  text: Record<Tradition, string>;
  notes: string;
}

export function unflattenSilence(f: Record<string, string>): RawSilence {
  const pick = (suffix: string, lower: boolean) =>
    Object.fromEntries(
      IDEOLOGIES.map((k) => {
        const v = (f[`${k}_${suffix}`] ?? '').trim();
        return [k, lower ? v.toLowerCase() : v];
      }),
    ) as Record<Tradition, string>;
  return { why: pick('why', true), text: pick('text', false), notes: f.notes ?? '' };
}

const isKind = (why: string): why is SilenceKind =>
  (SILENCE_KINDS as readonly string[]).includes(why);

/** Problems per tradition; `asked` are the traditions without a reading. */
export function silenceProblems(
  raw: RawSilence,
  asked: readonly Tradition[],
): { tradition: Tradition; problem: string }[] {
  const out: { tradition: Tradition; problem: string }[] = [];
  const seen = new Set<string>();
  for (const k of asked) {
    const add = (problem: string) => out.push({ tradition: k, problem });
    const why = raw.why[k];
    const text = raw.text[k];
    if (why === 'direct') continue;
    if (!isKind(why)) {
      add(`why must be "divided", "outside" or "direct", not "${why}"`);
      continue;
    }
    if (text.length < 40 || text.length > 250) add(`${text.length} characters, expected 40–220`);
    for (const p of commonProblems(text, { termRunning: false, negative: false })) add(p);
    const party = PARTY_WORDS.exec(text) ?? PARTY_ABBREVIATIONS.exec(text);
    if (party) add(`names a party ("${party[0]}")`);
    if (numbersIn(text).length > 0) add('has a figure');
    if (seen.has(text)) add('the same text as another tradition');
    seen.add(text);
  }
  return out;
}

/** The notes without problems. */
export function toSilentNotes(raw: RawSilence, asked: readonly Tradition[]): SilentNotes {
  const bad = new Set(silenceProblems(raw, asked).map((p) => p.tradition));
  return Object.fromEntries(
    asked.flatMap((k) => {
      const why = raw.why[k];
      return isKind(why) && !bad.has(k) ? [[k, { why, text: raw.text[k] }]] : [];
    }),
  );
}

export type SilenceScreen = Record<Tradition, Record<Fault | 'verdict' | 'reason', string>>;

export function unflattenSilenceScreen(f: Record<string, string>): SilenceScreen {
  const word = (key: string) => (f[key] ?? '').trim().toLowerCase();
  return Object.fromEntries(
    IDEOLOGIES.map((k) => [
      k,
      {
        reason: (f[`${k}_reason`] ?? '').trim(),
        verdict: word(`${k}_verdict`),
        ...Object.fromEntries(SILENCE_SCREEN_FAULTS.map((x) => [x, word(`${k}_${x}`)])),
      },
    ]),
  ) as SilenceScreen;
}

export function silenceScreenProblems(raw: SilenceScreen, notes: SilentNotes): string[] {
  return IDEOLOGIES.flatMap((k) => {
    if (!notes[k]) return [];
    const out = SILENCE_SCREEN_FAULTS.filter((f) => raw[k][f] !== 'yes' && raw[k][f] !== 'no').map(
      (f) => `${k}: ${f} must be "yes" or "no", not "${raw[k][f]}"`,
    );
    const v = raw[k].verdict;
    if (v !== 'keep' && v !== 'drop') out.push(`${k}: verdict must be "keep" or "drop"`);
    return out;
  });
}

/** Why a note is dropped, or undefined when it is kept: only a clear answer keeps one. */
export function silenceDropReason(v: SilenceScreen[Tradition]): string | undefined {
  const faults = SILENCE_SCREEN_FAULTS.filter((f) => v[f] !== 'no');
  if (v.verdict === 'keep' && faults.length === 0) return undefined;
  return [faults.join(', '), v.reason].filter(Boolean).join(': ');
}

export function applySilenceScreen(notes: SilentNotes, raw: SilenceScreen): SilentNotes {
  return Object.fromEntries(
    IDEOLOGIES.flatMap((k) => {
      const n = notes[k];
      return n && silenceDropReason(raw[k]) === undefined ? [[k, n]] : [];
    }),
  );
}

/** The ideology section with `notes` on the traditions without a reading, or undefined. */
export function withSilentNotes(
  ideology: Ideology | undefined,
  notes: SilentNotes,
): Ideology | undefined {
  const { silent: _old, ...readings } = ideology ?? { by: 'ai' as const };
  if (Object.keys(notes).length > 0) return { ...readings, silent: notes };
  return IDEOLOGIES.some((k) => readings[k] !== undefined) ? readings : undefined;
}

export const silenceJudge = createStructuredJudgeFactory<
  { prompt: string },
  Record<string, string>
>({
  toolName: 'write_silence_notes',
  toolDescription: 'Say why each tradition without a reading has none.',
  schema: flatSchema(writeKeys),
  jsonSchema: jsonSchema(writeKeys) as unknown as Record<string, unknown>,
  renderUserMessage: (c) => c.prompt,
  maxOutputTokens: 1500,
  // Offline: no notes.
  fakeOutput: () =>
    Object.fromEntries(
      writeKeys.map((k) => [k, k.endsWith('_why') ? 'direct' : k === 'notes' ? 'fake' : '']),
    ),
});

export const silenceScreenJudge = createStructuredJudgeFactory<
  { prompt: string },
  Record<string, string>
>({
  toolName: 'screen_silence_notes',
  toolDescription: 'Name the faults of each note and say keep or drop.',
  schema: flatSchema(screenKeys),
  jsonSchema: jsonSchema(screenKeys) as unknown as Record<string, unknown>,
  renderUserMessage: (c) => c.prompt,
  maxOutputTokens: 1500,
  // Offline: keep every note the prompt lists.
  fakeOutput: (c) =>
    Object.fromEntries([
      ...IDEOLOGIES.flatMap((k) => {
        const listed = c.prompt.includes(`\n- ${k} (`);
        return screenFields(k).map((key) => {
          const value = key.endsWith('_verdict') ? 'keep' : key.endsWith('_reason') ? 'fake' : 'no';
          return [key, listed ? value : ''];
        });
      }),
      ['notes', 'fake'],
    ]),
});
