/**
 * The short notes on traditions that are divided on a promise (bead hemsida-mu5g), under
 * "Ideologiska perspektiv". Written after the ideology screen, for the traditions left without a
 * reading. A second, independent call screens each note and can only drop it. A tradition with no
 * reading and no note gets no text of its own: the page names them all in one line it computes.
 */
import { z } from 'zod';
import { IDEOLOGIES, type DividedNotes, type Ideology } from '../schema.ts';
import { createStructuredJudgeFactory } from '../submission/structured-judge.ts';
import { NO_CREDENTIALS_RULE, UNTRUSTED_DATA_RULE } from '../submission/untrusted.ts';
import { commonProblems, numbersIn } from './checks.ts';
import { PARTY_ABBREVIATIONS, PARTY_WORDS } from './overview.ts';

type Tradition = (typeof IDEOLOGIES)[number];

const CONCERNS = `liberalism: individens frihet och rättigheter, marknaden, statens gränser; konservatism: tradition, familj, gemenskap, ordning, nedärvda institutioner, försiktig förändring; socialism: jämlikhet, fördelning, klass, arbete, gemensamma lösningar; ekologism: natur, klimat, resursanvändning, ekologiska gränser`;

export const DIVIDED_INSTRUCTIONS = `Du skriver för en svensk sajt som granskar politiska löften. Under "Ideologiska perspektiv" står fyra idétraditioner. Vissa har en läsning av löftet. Du får de traditioner som saknar en, och ska för var och en säga om den är kluven i just den här frågan.

Traditionernas kärnfrågor: ${CONCERNS}.

En tradition är kluven när den har något att säga om just det löftet gäller, men inte ger något entydigt svar, eftersom värden eller riktningar inom traditionen drar åt olika håll. Det ska vara en verklig och välkänd spänning, inte att man alltid kan tänka sig för och emot.

Är traditionen kluven, skriv en eller två korta meningar i <tradition>_text (40–220 tecken):
- Säg att traditionen inte ger något entydigt svar och nämn båda sidorna konkret, om just det här löftet. Exempel: "Konservatismen ger inget entydigt svar här. Den värnar etablerade ordningar, och aborträtten har gällt länge, men inom traditionen finns också starka invändningar mot abort."
- Uttala dig om traditionen, aldrig om partier eller politiker. Inga siffror och inga nya uppgifter om löftet utöver underlaget.
- Svenska: hela meningar med verb, aktiv form, vanliga ord. Kontrollera att orden är rätt böjda. Inget tankstreck av engelsk typ (—). Skriv inte "AI".

Lämna <tradition>_text tom ("") annars: när traditionen har ett rimligt entydigt sätt att se på löftet, när löftet inte rör det den bryr sig om, när du är osäker, och för traditioner som du inte har fått frågan om. I "notes" skriver du på engelska, kort, vad som var svårt. Det visas inte på sajten.

${UNTRUSTED_DATA_RULE}
${NO_CREDENTIALS_RULE}`;

export const DIVIDED_SCREEN_FAULTS = ['stake', 'untrue', 'stock'] as const;
type Fault = (typeof DIVIDED_SCREEN_FAULTS)[number];

export const DIVIDED_SCREEN_INSTRUCTIONS = `You are a strict reviewer of short Swedish notes on a fact-checking site. Under a political promise, each note says that one political tradition (liberalism, conservatism, socialism, ecologism) is divided on it and gives no single answer. Core concerns: ${CONCERNS}.

The notes are optional: a missing note costs nothing, a false one damages the site's credibility. When in doubt, drop.

For every note given, first write one short English sentence in <tradition>_reason on its weakest point, then answer "yes" or "no" for each fault, then "keep" or "drop" in <tradition>_verdict. Leave every field of a tradition without a note empty ("").

<tradition>_stake: yes if a student of the tradition would say it does have a clear and fairly unambiguous view of what this promise changes, so that the note wrongly presents it as torn.
<tradition>_untrue: yes if something the note says is wrong or overstated: the tension inside the tradition is invented or marginal, the tradition's concerns are described wrongly, or the note states a fact about the promise that the material does not support.
<tradition>_stock: yes if the note is an empty formula that says nothing about this particular promise and could stand unchanged under unrelated promises. A note that follows a common pattern but names what this promise is about, or the values it sets against each other, is not stock.

Calibration: the site's owner approved this note, under a promise to give the right to abortion constitutional protection. It has none of the three faults, although one could argue about how strong each side is; keep notes of this quality: "Konservatismen ger inget entydigt svar här. Den värnar etablerade ordningar, och aborträtten har gällt länge, men inom traditionen finns också starka invändningar mot abort."

Verdict "keep" only when all three answers are "no" and you would defend the note to a critical reader.

${UNTRUSTED_DATA_RULE}
${NO_CREDENTIALS_RULE}`;

const writeKeys = [...IDEOLOGIES.map((k) => `${k}_text`), 'notes'];
const screenFields = (k: string) => [
  `${k}_reason`,
  ...DIVIDED_SCREEN_FAULTS.map((f) => `${k}_${f}`),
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

export interface DividedInput {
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
export function askedTraditions(input: DividedInput): Tradition[] {
  const silent = unreadTraditions(input.ideology);
  return input.dropped ? silent.filter((k) => input.dropped![k]) : silent;
}

/** The traditions without a reading on the page. */
export function unreadTraditions(ideology: Ideology | undefined): Tradition[] {
  return IDEOLOGIES.filter((k) => ideology?.[k] === undefined);
}

function baseLines(input: DividedInput): string[] {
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

export function renderDividedPrompt(input: DividedInput): string {
  const lines = [...baseLines(input), ''];
  if (input.dropped) {
    lines.push(
      'En granskare underkände de här noterna. Skriv en ny som håller, eller lämna fältet tomt:',
    );
    for (const k of askedTraditions(input)) {
      lines.push(`- ${k}: ${input.dropped[k]!.text} Invändning: ${input.dropped[k]!.reason}`);
    }
    lines.push('');
  }
  lines.push(`Traditioner utan läsning: ${askedTraditions(input).join(', ')}`);
  return lines.join('\n');
}

export function renderDividedScreenPrompt(input: DividedInput, notes: DividedNotes): string {
  // The screen judges each note on its own: it never sees an earlier round's objections.
  const lines = [...baseLines(input), '', 'Noter att pröva:'];
  for (const k of IDEOLOGIES) {
    const n = notes[k];
    if (n) lines.push(`- ${k}: ${n}`);
  }
  return lines.join('\n');
}

export interface RawDivided {
  text: Record<Tradition, string>;
  notes: string;
}

export function unflattenDivided(f: Record<string, string>): RawDivided {
  const text = Object.fromEntries(
    IDEOLOGIES.map((k) => [k, (f[`${k}_text`] ?? '').trim()]),
  ) as Record<Tradition, string>;
  return { text, notes: f.notes ?? '' };
}

/** Problems per tradition; `asked` are the traditions without a reading. */
export function dividedProblems(
  raw: RawDivided,
  asked: readonly Tradition[],
): { tradition: Tradition; problem: string }[] {
  const out: { tradition: Tradition; problem: string }[] = [];
  const seen = new Set<string>();
  for (const k of asked) {
    const add = (problem: string) => out.push({ tradition: k, problem });
    const text = raw.text[k];
    if (text === '') continue;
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
export function toDividedNotes(raw: RawDivided, asked: readonly Tradition[]): DividedNotes {
  const bad = new Set(dividedProblems(raw, asked).map((p) => p.tradition));
  return Object.fromEntries(
    asked.flatMap((k) => (raw.text[k] !== '' && !bad.has(k) ? [[k, raw.text[k]]] : [])),
  );
}

export type DividedScreen = Record<Tradition, Record<Fault | 'verdict' | 'reason', string>>;

export function unflattenDividedScreen(f: Record<string, string>): DividedScreen {
  const word = (key: string) => (f[key] ?? '').trim().toLowerCase();
  return Object.fromEntries(
    IDEOLOGIES.map((k) => [
      k,
      {
        reason: (f[`${k}_reason`] ?? '').trim(),
        verdict: word(`${k}_verdict`),
        ...Object.fromEntries(DIVIDED_SCREEN_FAULTS.map((x) => [x, word(`${k}_${x}`)])),
      },
    ]),
  ) as DividedScreen;
}

export function dividedScreenProblems(raw: DividedScreen, notes: DividedNotes): string[] {
  return IDEOLOGIES.flatMap((k) => {
    if (!notes[k]) return [];
    const out = DIVIDED_SCREEN_FAULTS.filter((f) => raw[k][f] !== 'yes' && raw[k][f] !== 'no').map(
      (f) => `${k}: ${f} must be "yes" or "no", not "${raw[k][f]}"`,
    );
    const v = raw[k].verdict;
    if (v !== 'keep' && v !== 'drop') out.push(`${k}: verdict must be "keep" or "drop"`);
    return out;
  });
}

/** Why a note is dropped, or undefined when it is kept: only a clear answer keeps one. */
export function dividedDropReason(v: DividedScreen[Tradition]): string | undefined {
  const faults = DIVIDED_SCREEN_FAULTS.filter((f) => v[f] !== 'no');
  if (v.verdict === 'keep' && faults.length === 0) return undefined;
  return [faults.join(', '), v.reason].filter(Boolean).join(': ');
}

export function applyDividedScreen(notes: DividedNotes, raw: DividedScreen): DividedNotes {
  return Object.fromEntries(
    IDEOLOGIES.flatMap((k) => {
      const n = notes[k];
      return n && dividedDropReason(raw[k]) === undefined ? [[k, n]] : [];
    }),
  );
}

/** The ideology section with `notes` on the traditions without a reading, or undefined. */
export function withDividedNotes(
  ideology: Ideology | undefined,
  notes: DividedNotes,
): Ideology | undefined {
  const { divided: _old, ...readings } = ideology ?? { by: 'ai' as const };
  if (Object.keys(notes).length > 0) return { ...readings, divided: notes };
  return IDEOLOGIES.some((k) => readings[k] !== undefined) ? readings : undefined;
}

export const dividedJudge = createStructuredJudgeFactory<
  { prompt: string },
  Record<string, string>
>({
  toolName: 'write_divided_notes',
  toolDescription: 'Say which traditions without a reading are divided, and on what.',
  schema: flatSchema(writeKeys),
  jsonSchema: jsonSchema(writeKeys) as unknown as Record<string, unknown>,
  renderUserMessage: (c) => c.prompt,
  maxOutputTokens: 1500,
  // Offline: no notes.
  fakeOutput: () => Object.fromEntries(writeKeys.map((k) => [k, k === 'notes' ? 'fake' : ''])),
});

export const dividedScreenJudge = createStructuredJudgeFactory<
  { prompt: string },
  Record<string, string>
>({
  toolName: 'screen_divided_notes',
  toolDescription: 'Name the faults of each note and say keep or drop.',
  schema: flatSchema(screenKeys),
  jsonSchema: jsonSchema(screenKeys) as unknown as Record<string, unknown>,
  renderUserMessage: (c) => c.prompt,
  maxOutputTokens: 1500,
  // Offline: keep every note the prompt lists.
  fakeOutput: (c) =>
    Object.fromEntries([
      ...IDEOLOGIES.flatMap((k) => {
        const listed = (c.prompt.split('\nNoter att pröva:')[1] ?? '').includes(`\n- ${k}: `);
        return screenFields(k).map((key) => {
          const value = key.endsWith('_verdict') ? 'keep' : key.endsWith('_reason') ? 'fake' : 'no';
          return [key, listed ? value : ''];
        });
      }),
      ['notes', 'fake'],
    ]),
});
