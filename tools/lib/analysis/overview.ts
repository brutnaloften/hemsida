/**
 * The descriptive sections of the Analys page in one model call (bead hemsida-jpgr,
 * docs/design/analys-page.md): "Vad betyder det?" (`meaning`, with an optional "Vem påverkas?"
 * list), "Kostnad och effekter" (`effects`, only from an attached prop/sou/ds impact assessment)
 * and "Ideologiska perspektiv" (`ideology`, only the traditions with a direct stake in the promise,
 * no facts of its own; tools/lib/analysis/ideology-screen.ts drops stretched readings afterwards).
 *
 * Problems are tracked per section: after the retry, a section that still fails is dropped and the
 * others are kept. Ideology may only use facts already on the page, so it falls with `meaning`.
 */
import { z } from 'zod';
import { quoteFoundInText } from '../data-review/retry-judge.ts';
import {
  effectsSchema,
  IDEOLOGIES,
  ideologySchema,
  meaningSchema,
  type Effects,
  type Ideology,
  type Meaning,
} from '../schema.ts';
import { createStructuredJudgeFactory } from '../submission/structured-judge.ts';
import { NO_CREDENTIALS_RULE, UNTRUSTED_DATA_RULE } from '../submission/untrusted.ts';
import {
  citedTexts,
  commonProblems,
  conclusionFirstProblems,
  containsNumber,
  mergeNetChange,
  numbersIn,
  startingPointProblems,
  unsupportedNumbers,
  words,
} from './checks.ts';
import {
  NET_CHANGE_RULE,
  ORDER_RULE,
  renderMaterial,
  STARTING_POINT_RULE,
  type AnalysisContext,
} from './material.ts';

export const OVERVIEW_TEMPLATE_VERSION = 'v6';

export const OVERVIEW_INSTRUCTIONS = `Du skriver tre beskrivande avsnitt om ett politiskt löfte för en svensk granskningssajt. Läsaren är en vanlig medborgare utan förkunskaper. Sajten har redan en bedömning av löftet; dina texter beskriver, de värderar inte.

1. meaning ("Vad betyder det?"): 60–700 tecken som med vanliga ord förklarar vad löftet och, om det finns, förslaget eller lagen betyder i praktiken. Beskriv, värdera inte. Ange i meaning_cites de dokument-id (och källans id) som texten bygger på, minst ett. Valfritt "Vem påverkas?": två till fem grupper (affected_N_group, kort namn som "Hushåll"), var och en med en mening (affected_N_text) och de dokument den bygger på (affected_N_cites). Hitta inte på grupper ur allmän kunskap; varje grupp ska nämnas i ett dokument den citerar. Lämna alla affected-fält tomma om dokumenten inte nämner minst två grupper. Så länge mandatperioden pågår beskriver meaning och affected förslaget eller beslutet, inte hur långt arbetet har kommit: skriv inte "hittills", "än så länge", "ännu", "fortfarande" eller "återstår".

2. effects ("Kostnad och effekter"): bara ur konsekvensanalysen i en proposition, en SOU eller en Ds nedan (de avsnitt som är märkta "Konsekvensanalys i ..."). Ange dokumentets id i effects_doc. Upp till tre siffror (effects_N_value som dokumentet skriver den, till exempel "0,15"; effects_N_unit, till exempel "mdkr" eller "kr per år"; effects_N_text, en mening om vad siffran gäller; effects_N_quote, ett ordagrant citat på 20–400 tecken ur konsekvensanalysen som innehåller siffran precis som i value). Upp till fyra meningar om andra effekter som analysen beskriver (effects_note_N). Räkna inte, lägg inte ihop och räkna inte om siffror. Varje siffra och mening ska vara en kostnad eller effekt av just den del som gör det löftet säger. Ta inte med siffror för andra förslag i samma dokument, utredningens totalsumma när den mest gäller annat, nuläget eller andra bakgrundsuppgifter, eller jämförelser med andra kostnader. Säger konsekvensanalysen inget om det löftet gäller, eller finns ingen sådan analys, lämna alla effects-fält tomma.

3. ideology ("Ideologiska perspektiv"): hur politiska idétraditioner kan se på löftet. Fyra traditioner kan tas med: liberalism, konservatism, socialism och ekologism. Ta bara med en tradition som har en direkt koppling till det löftet gör, byggd på traditionens egna kärnfrågor: för liberalism individens frihet och rättigheter, marknaden och statens gränser; för konservatism tradition, familj, gemenskap, ordning och försiktig förändring; för socialism jämlikhet, fördelning, arbete och gemensamma lösningar; för ekologism natur, klimat, resursanvändning och ekologiska gränser. Hellre ingen text än en tänjd. Bygg aldrig en läsning genom att ta ett allmänt argument för eller emot löftet, till exempel att reglerna kan kringgås, att effekten är liten eller att det kostar, och sätta traditionens namn på det. Lägg inte till "samtidigt kan ..." eller "spänningen är ..." för balansens skull: en läsning får nämna både det traditionen kan värdera och det den kan ifrågasätta, men bara när båda följer av traditionens egna värden. En läsning ska säga något som bara den traditionen skulle säga: vilken av dess kärnfrågor som berörs av det löftet ändrar, och hur den traditionen då ser på ändringen. Återge inte vad en utredning, ett direktiv, en proposition, ett utskott eller ett valprogram säger, väger, bedömer eller vill uppnå, och bygg inte läsningen på en detalj ur ett förslag. Väg inte två värden mot varandra och sluta inte med att en fråga "blir central" eller återstår. Säg inte bara om löftet med traditionens ord. Lämna fältet tomt ("") för varje tradition som saknar en sådan koppling; ofta har bara en eller två traditioner något att säga, och har ingen det, lämna alla fyra tomma. En eller två meningar per tradition, 120–350 tecken, ungefär lika långa. Beskriv tankesätt, aldrig en slutsats: skriv "En liberal läsning lägger vikt vid ..." eller "Den som utgår från ... kan ...", aldrig "Liberaler är emot ...". Inga egna fakta: använd bara det som står i dina texter i meaning och effects, inga nya siffror och inga nya åtgärder. Nämn inga partier, politiker eller "partiet".

Regler för alla tre:
- Använd bara fakta som finns i dokumenten nedan. Varje siffra i meaning och affected ska stå i ett dokument som texten citerar; varje siffra i effects ska stå i konsekvensanalysen. Gissa inte. Knyt en siffra eller ett datum bara till det som dokumentet själv knyter den till: en straffskala som redan gäller är inte en nyhet från ett senare datum.
- ${STARTING_POINT_RULE} Det gäller alla tre avsnitten, också "Vem påverkas?" och ideology: skriv aldrig att en grupp får lägre eller högre kostnader utan att säga jämfört med vad. ${NET_CHANGE_RULE}
- ${ORDER_RULE} Det gäller meaning och varje text i "Vem påverkas?".
- Mandatperioden pågår om underlaget säger det. Kritisera då inte tiden och skriv aldrig att något "bara är ett förslag".
- Påstå aldrig att något saknas eller inte nämns, om inte ett dokument som texten citerar självt visar det.
- Skriv inte orden "uppfyllt", "brutet" eller "AI", och hänvisa inte till sajtens bedömning. Nämn inga dokument-id i texterna. Skriv inte om underlaget, utdragen eller anteckningarna och inte "dokumenten visar"; läsaren ser dem inte. Säg vilket dokument det gäller ("propositionen", "utredningen").
- Svenska: hela meningar med verb, aktiv form med namngiven aktör, vanliga ord. Små bokstäver för riksdagen och regeringen mitt i en mening. Inget tankstreck av engelsk typ (—), inga ord som "sviker", "lyckas", "misslyckas", "tyvärr", "äntligen". Inled inte en mening med en siffra. Inga rubriker eller punktlistor.
- Id-listor (cites) är kommaseparerade, med id som de står efter "id" nedan.
- I "notes" skriver du på engelska, kort, vad som var svårt eller osäkert. Det visas inte på sajten.

Lämna oanvända fält tomma ("").

${UNTRUSTED_DATA_RULE}
${NO_CREDENTIALS_RULE}`;

const AFFECTED = [1, 2, 3, 4, 5] as const;
const FIGURES = [1, 2, 3] as const;
const NOTES = [1, 2, 3, 4] as const;
const FLAT_KEYS = [
  'meaning_text',
  'meaning_cites',
  ...AFFECTED.flatMap((i) => [`affected_${i}_group`, `affected_${i}_text`, `affected_${i}_cites`]),
  'effects_doc',
  ...FIGURES.flatMap((i) => [
    `effects_${i}_value`,
    `effects_${i}_unit`,
    `effects_${i}_text`,
    `effects_${i}_quote`,
  ]),
  ...NOTES.map((i) => `effects_note_${i}`),
  ...IDEOLOGIES.map((k) => `ideology_${k}`),
  'net_change',
  'notes',
];

export const OVERVIEW_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: FLAT_KEYS,
  properties: Object.fromEntries(FLAT_KEYS.map((k) => [k, { type: 'string' }])),
} as const;

export const flatOverviewSchema = z.strictObject(
  Object.fromEntries(FLAT_KEYS.map((k) => [k, z.string()])) as Record<string, z.ZodString>,
);
export type FlatOverview = Record<string, string>;

export interface RawOverview {
  meaning: { text: string; cites: string[] };
  affected: { group: string; text: string; cites: string[] }[];
  effects: {
    doc: string;
    figures: { value: string; unit: string; text: string; quote: string }[];
    notes: string[];
  };
  ideology: Record<(typeof IDEOLOGIES)[number], string>;
  /** none / some / not_applicable (NET_CHANGE_RULE). */
  net_change: string;
  notes: string;
}

const splitCites = (s: string) =>
  s
    .split(/[,;\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);

export function unflattenOverview(f: FlatOverview): RawOverview {
  const g = (k: string) => (f[k] ?? '').trim();
  return {
    meaning: { text: g('meaning_text'), cites: splitCites(g('meaning_cites')) },
    affected: AFFECTED.map((i) => ({
      group: g(`affected_${i}_group`),
      text: g(`affected_${i}_text`),
      cites: splitCites(g(`affected_${i}_cites`)),
    })).filter((a) => a.group !== '' || a.text !== ''),
    effects: {
      doc: g('effects_doc'),
      figures: FIGURES.map((i) => ({
        value: g(`effects_${i}_value`),
        unit: g(`effects_${i}_unit`),
        text: g(`effects_${i}_text`),
        quote: g(`effects_${i}_quote`),
      })).filter((x) => x.value !== '' || x.text !== ''),
      notes: NOTES.map((i) => g(`effects_note_${i}`)).filter(Boolean),
    },
    ideology: Object.fromEntries(IDEOLOGIES.map((k) => [k, g(`ideology_${k}`)])) as Record<
      (typeof IDEOLOGIES)[number],
      string
    >,
    net_change: g('net_change'),
    notes: f.notes ?? '',
  };
}

export function flattenOverview(r: RawOverview): FlatOverview {
  const out: FlatOverview = {
    meaning_text: r.meaning.text,
    meaning_cites: r.meaning.cites.join(', '),
    effects_doc: r.effects.doc,
    net_change: r.net_change,
    notes: r.notes,
  };
  for (const i of AFFECTED) {
    const a = r.affected[i - 1];
    out[`affected_${i}_group`] = a?.group ?? '';
    out[`affected_${i}_text`] = a?.text ?? '';
    out[`affected_${i}_cites`] = a?.cites.join(', ') ?? '';
  }
  for (const i of FIGURES) {
    const x = r.effects.figures[i - 1];
    out[`effects_${i}_value`] = x?.value ?? '';
    out[`effects_${i}_unit`] = x?.unit ?? '';
    out[`effects_${i}_text`] = x?.text ?? '';
    out[`effects_${i}_quote`] = x?.quote ?? '';
  }
  for (const i of NOTES) out[`effects_note_${i}`] = r.effects.notes[i - 1] ?? '';
  for (const k of IDEOLOGIES) out[`ideology_${k}`] = r.ideology[k];
  return out;
}

export function renderOverviewPrompt(ctx: AnalysisContext): string {
  return renderMaterial(ctx, { impact: true });
}

export type OverviewSection = 'meaning' | 'effects' | 'ideology';
export interface SectionProblem {
  section: OverviewSection;
  problem: string;
}

/** Parties, politicians' roles and "partiet": the ideology texts describe traditions, not parties. */
export const PARTY_WORDS = words([
  String.raw`socialdemokrat\p{L}*|moderaterna\p{L}*|centerpartiet|liberalerna|kristdemokrat\p{L}*|sverigedemokrat\p{L}*|vänsterpartiet|miljöpartiet|partiet|partiets|regeringspartie\p{L}*|oppositionen`,
]);
export const PARTY_ABBREVIATIONS = words(['S|M|C|L|KD|SD|V|MP'], 'u');
/**
 * How far the work has got, which "Vad betyder det?" does not say while the term runs
 * (hemsida-lhcx): "Hittills har regeringen ...", "än så länge gäller det två delar".
 */
const PROGRESS_TIME = words([String.raw`hittills|än så länge|ännu|fortfarande|återstår`]);

/** A conclusion rather than a reading: "liberaler är emot", "konservatismen stöder". */
const IDEOLOGY_VERDICT = words([
  String.raw`är emot|är för|stöder|stödjer|motsätter sig|avvisar|välkomnar|förkastar|säger nej|säger ja`,
]);

const EFFECT_KINDS = new Set(['prop', 'sou', 'ds']);

export function overviewProblems(raw: RawOverview, ctx: AnalysisContext): SectionProblem[] {
  const out: SectionProblem[] = [];
  const add = (section: OverviewSection, problem: string) => out.push({ section, problem });
  const allowed = new Set([
    ...(ctx.source ? [ctx.source.id] : []),
    ...ctx.documents.filter((d) => !['budget', 'statistic'].includes(d.kind)).map((d) => d.id),
  ]);
  // Descriptive texts may say when a measure starts; only "only a proposal" is barred.
  const opts = { termRunning: ctx.termRunning, negative: false };
  const netChange = mergeNetChange(ctx.netChange, raw.net_change);
  // Effects restate the impact assessment's own comparison; the other texts are read on their own
  // and must also state the starting level.
  const timeWords = (where: string, text: string) => {
    const word = ctx.termRunning ? PROGRESS_TIME.exec(text) : null;
    if (word) {
      add(
        'meaning',
        `${where}says how far the work has got ("${word[0]}") during a running term; describe the proposal or decision only`,
      );
    }
  };
  const level = (section: OverviewSection, where: string, text: string) => {
    const statement = section !== 'effects';
    for (const p of startingPointProblems(text, netChange, { statement })) {
      add(section, `${where}${p}`);
    }
  };

  // meaning
  const m = raw.meaning;
  const hasAffected = raw.affected.length > 0;
  if (m.text === '') {
    if (hasAffected) add('meaning', 'affected groups without a meaning text');
  } else {
    if (m.text.length < 60 || m.text.length > 700) {
      add('meaning', `meaning is ${m.text.length} characters, expected 60–700`);
    }
    if (m.cites.length === 0) add('meaning', 'meaning_cites is empty');
    for (const c of m.cites) if (!allowed.has(c)) add('meaning', `cites ${c}, not in the material`);
    for (const p of commonProblems(m.text, opts)) add('meaning', p);
    for (const p of conclusionFirstProblems(m.text)) add('meaning', p);
    timeWords('', m.text);
    level('meaning', '', m.text);
    for (const n of unsupportedNumbers(m.text, citedTexts(ctx, m.cites))) {
      add('meaning', `the figure ${n} is in none of the documents meaning cites`);
    }
    if (hasAffected && (raw.affected.length < 2 || raw.affected.length > 5)) {
      add('meaning', `${raw.affected.length} affected groups, expected 2–5 or none`);
    }
    raw.affected.forEach((a, i) => {
      const where = `affected_${i + 1}`;
      if (a.group.length < 2 || a.group.length > 60) add('meaning', `${where}: group name length`);
      if (a.text.length < 20 || a.text.length > 300) add('meaning', `${where}: text length`);
      if (a.cites.length === 0) add('meaning', `${where}: no cites`);
      for (const c of a.cites) if (!allowed.has(c)) add('meaning', `${where}: cites ${c}`);
      for (const p of commonProblems(a.text, opts)) add('meaning', `${where}: ${p}`);
      level('meaning', `${where}: `, a.text);
      timeWords(`${where}: `, a.text);
      for (const n of unsupportedNumbers(a.text, citedTexts(ctx, a.cites))) {
        add('meaning', `${where}: the figure ${n} is in none of its cited documents`);
      }
    });
  }

  // effects
  const e = raw.effects;
  const effectsGiven = e.doc !== '' || e.figures.length > 0 || e.notes.length > 0;
  if (effectsGiven) {
    const doc = ctx.documents.find((d) => d.id === e.doc);
    const ev = ctx.promise.evidence.find(
      (x) => 'dok_id' in x && (x as { dok_id: string }).dok_id === e.doc,
    ) as { kind: string; relevance: string } | undefined;
    if (!doc || !ev || !EFFECT_KINDS.has(ev.kind) || ev.relevance === 'contradicts') {
      add(
        'effects',
        `effects_doc "${e.doc}" is not an attached prop, sou or ds that supports the promise`,
      );
    } else if (!doc.impact) {
      add('effects', `${e.doc} has no impact assessment in the material`);
    } else {
      if (e.figures.length === 0 && e.notes.length === 0) add('effects', 'no figure and no note');
      e.figures.forEach((f, i) => {
        const where = `effects_${i + 1}`;
        if (!f.value || !f.unit || !f.text || !f.quote)
          add('effects', `${where}: a field is empty`);
        if (!f.quote.includes(f.value))
          add('effects', `${where}: the quote does not contain the value`);
        if (f.quote && !quoteFoundInText(f.quote, doc.fullText)) {
          add('effects', `${where}: the quote is not verbatim in the document`);
        }
        if (f.value && !containsNumber(doc.fullText, f.value.replace(/\s/g, ''))) {
          add('effects', `${where}: the value ${f.value} is not in the document`);
        }
        for (const p of commonProblems(f.text, opts)) add('effects', `${where}: ${p}`);
        level('effects', `${where}: `, f.text);
        for (const n of unsupportedNumbers(f.text, [doc.fullText])) {
          add('effects', `${where}: the figure ${n} is not in the document`);
        }
      });
      e.notes.forEach((note, i) => {
        const where = `effects_note_${i + 1}`;
        if (note.length < 20 || note.length > 300) add('effects', `${where}: length`);
        for (const p of commonProblems(note, opts)) add('effects', `${where}: ${p}`);
        level('effects', `${where}: `, note);
        for (const n of unsupportedNumbers(note, [doc.fullText])) {
          add('effects', `${where}: the figure ${n} is not in the document`);
        }
      });
    }
  }

  // ideology: each reading on its own; lengths are compared only among the readings given.
  const given = IDEOLOGIES.filter((k) => raw.ideology[k] !== '');
  if (given.length > 0) {
    if (m.text === '') add('ideology', 'ideology without a meaning text to draw facts from');
    const lengths = given.map((k) => raw.ideology[k].length);
    const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length;
    if (lengths.some((l) => Math.abs(l - mean) > mean * 0.3)) {
      add('ideology', `lengths ${lengths.join('/')} are not within 30% of their mean`);
    }
    const page = [
      m.text,
      ...raw.affected.map((a) => a.text),
      ...e.figures.flatMap((f) => [f.value, f.text]),
      ...e.notes,
    ].join('\n');
    for (const k of given) {
      const t = raw.ideology[k];
      if (t.length < 80 || t.length > 450) add('ideology', `${k}: ${t.length} characters`);
      for (const p of commonProblems(t, opts)) add('ideology', `${k}: ${p}`);
      level('ideology', `${k}: `, t);
      const party = PARTY_WORDS.exec(t) ?? PARTY_ABBREVIATIONS.exec(t);
      if (party) add('ideology', `${k}: names a party ("${party[0]}")`);
      const verdict = IDEOLOGY_VERDICT.exec(t);
      if (verdict) add('ideology', `${k}: states a conclusion ("${verdict[0]}")`);
      for (const n of numbersIn(t)) {
        if (!containsNumber(page, n)) add('ideology', `${k}: the figure ${n} is not on the page`);
      }
    }
  }
  // Whatever the checks above let through must also fit the stored schema (lengths, counts).
  const built = toOverviewSections(raw, out);
  const schemas = { meaning: meaningSchema, effects: effectsSchema, ideology: ideologySchema };
  for (const key of ['meaning', 'effects', 'ideology'] as const) {
    const section = built[key];
    if (!section) continue;
    const r = schemas[key].safeParse(section);
    if (!r.success) {
      for (const i of r.error.issues) add(key, `${i.path.join('.')}: ${i.message}`);
    }
  }
  return out;
}

/** The sections to store, built from the sections without problems. */
export function toOverviewSections(
  raw: RawOverview,
  problems: readonly SectionProblem[],
): { meaning?: Meaning; effects?: Effects; ideology?: Ideology } {
  const bad = new Set(problems.map((p) => p.section));
  const out: { meaning?: Meaning; effects?: Effects; ideology?: Ideology } = {};
  if (!bad.has('meaning') && raw.meaning.text !== '') {
    out.meaning = {
      by: 'ai',
      text: raw.meaning.text,
      ...(raw.affected.length > 0 ? { affected: raw.affected } : {}),
      cites: raw.meaning.cites,
    };
  }
  if (!bad.has('effects') && raw.effects.doc !== '') {
    out.effects = {
      by: 'ai',
      doc: raw.effects.doc,
      figures: raw.effects.figures,
      notes: raw.effects.notes,
    };
  }
  const readings = IDEOLOGIES.filter((k) => raw.ideology[k] !== '');
  if (!bad.has('ideology') && out.meaning && readings.length > 0) {
    out.ideology = { by: 'ai', ...Object.fromEntries(readings.map((k) => [k, raw.ideology[k]])) };
  }
  return out;
}

const FAKE_MEANING =
  'Löftet betyder att partiet vill ändra reglerna, och regeringen beskriver i ett förslag hur det ska gå till. Texten är en platshållare från den falska modellen.';

export const overviewJudge = createStructuredJudgeFactory<{ prompt: string }, FlatOverview>({
  toolName: 'write_overview',
  toolDescription: 'Write the meaning, effects and ideology sections for the promise.',
  schema: flatOverviewSchema,
  jsonSchema: OVERVIEW_JSON_SCHEMA as unknown as Record<string, unknown>,
  renderUserMessage: (c) => c.prompt,
  maxOutputTokens: 4000,
  fakeOutput: (c) =>
    flattenOverview({
      meaning: { text: FAKE_MEANING, cites: [/Dokument, id (\S+)/.exec(c.prompt)?.[1] ?? 'x'] },
      affected: [],
      effects: { doc: '', figures: [], notes: [] },
      ideology: { liberalism: '', conservatism: '', socialism: '', ecologism: '' },
      net_change: 'not_applicable',
      notes: 'fake',
    }),
});
