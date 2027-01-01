/** The writer and screen prompts of the decision Analys, and the offline stand-in for the model. */
import { z } from 'zod';
import type { Ask, Request } from '../match/model.ts';
import { NO_CREDENTIALS_RULE, UNTRUSTED_DATA_RULE } from '../submission/untrusted.ts';
import type { DecisionMaterial } from './material.ts';

export const WRITE_INSTRUCTIONS = `Du skriver avsnittet Analys om ett riksdagsbeslut, på en svensk sajt som följer partiernas vallöften. Ingen människa läser texten före publicering. Analysen är sajtens egna slutsatser ur dokumenten och omröstningen: det läsaren inte redan ser på sidan. Sidan visar redan rubriken, hur omröstningen gick, röstetabellen, riksdagens egen sammanfattning och listan över löftena med partiernas röster.

Avsnitten:
- meaning_1 och meaning_2 ("Vad beslutet betyder", sikta på 300–400 tecken var, aldrig över 600): börja med vad som faktiskt ändras för människor, företag eller myndigheter, och vad det kostar eller ger enligt propositionens konsekvensanalys, med dess siffror. Från vilken nivå, till vilken och från när, när dokumenten säger det. meaning_2 är ett andra stycke bara om det behövs.
- votes ("Löftena och rösterna", sikta på 250–400 tecken, aldrig över 550): slutsatsen av att ställa partiernas egna löften mot hur de röstar, till exempel att ett parti röstar för något som motverkar dess eget löfte, att ett löfte bara uppfylls delvis och på vilket sätt, eller att beslutet hänger på en enda röst. Lämna tomt om allt du kan säga är att partierna med löften åt samma håll röstar ja: det syns redan.
- opposition ("Vad oppositionen vill i stället", sikta på 300–450 tecken, aldrig över 600): vad oppositionspartiernas reservationer och motförslag vill i stället för det beslutade, och hur de skiljer sig åt. Nämn aldrig ett regeringsparti här, inte ens när det har reserverat sig. Bara sakliga alternativ till det som beslutas här, inte tillkännagivanden om andra frågor. Lämna tomt om ingen föreslår ett alternativ.

Regler:
- Hellre ett tomt avsnitt ("") än ett uttänjt. Det är bra att utelämna.
- Varje regel, rätt, skyldighet eller möjlighet du nämner tar du med sina villkor och undantag ("om", "bara", "inte om det är särskilt allvarligt", "utom för utländska medborgare", "även utan bemyndigande"). Får villkoren inte plats, nämn inte regeln.
- Jämför du en nivå, ett tak eller ett anslag med en tidigare, räkna med ALLT som gällde då, också andra beslut för samma tid. Går det inte att jämföra lika med lika, jämför inte.
- Att en satsning upphör eller ett anslag ändras skriver du bara när anslagstabellen visar det. En sammanfattande prognosmening räcker inte när tabellen eller en annan mening säger något annat.
- Nämner du att ett parti säger nej, säg vad i beslutet partiet ändå stöder och varför det ändå säger nej, när reservationen eller det särskilda yttrandet säger det (till exempel att paketet bara kan antas eller förkastas i sin helhet).
- Ett partis förslag återger du så att huvudinnehållet kommer med, inte bara det som står först eller sist. Får det inte plats, säg de största delarna och skriv "bland annat".
- Skriv i presens om vad riksdagen, regeringen, utskottet och partierna gör i det här beslutet ("riksdagen sänker", "Liberalerna röstar ja", "Socialdemokraterna vill"). Bakgrund från före beslutet får stå i förfluten tid och ska då ha ett årtal eller ordet "tidigare".
- Inga tankeexperiment om hur det hade blivit annars, och säg inte att ett partis röster avgör utgången när varje parti i majoriteten avgör den lika mycket. Det är värt att säga bara om partiet röstar mot sitt eget löfte.
- Det som sägs i en annan handling än propositionen, till exempel en färdplan eller en utredning som betänkandet återger, är inte utskottets eller regeringens ståndpunkt om texten inte säger det.
- Dra slutsatsen rakt. Ingen gardering (kanske, troligen, möjligen), inga reservationer om vad något inte betyder, inget som alla redan vet (att en mandatperiod är slut, att riksdagen har röstat).
- Texten står kvar i åratal: skriv inte "i dag", "i år", "nu" eller "nyligen", utan årtalet.
- I votes: säg hur BESLUTET går i löftets riktning eller emot det (”löftet uppfylls bara delvis” blir ”beslutet genomför bara en del av löftet”), inte vad löftet gäller. Lämna hellre tomt än att räkna upp detaljer ur lagen.
- Varje mening säger något nytt. Upprepa inte samma förslag två gånger och skriv inte vad någon inte föreslår.
- Det som underlaget bara aviserar, planerar eller utreder skriver du som just det ("regeringen har aviserat"), aldrig som något som redan gäller eller ingår i beslutet.
- En reservation visar under "Förslag till beslut" vad partierna vill att riksdagen beslutar. Antar den en del av förslaget så vill de partierna ha den delen, även när de röstar nej på punkten: säg då aldrig att de går emot den eller mot ett löfte som den delen uppfyller. Står det [… förkortat …] har du inte hela reservationen: dra inga slutsatser av det som saknas, och säg inte att ett parti ensamt vill något.
- En risk eller farhåga återger du som en risk, inte som något som händer.
- När en tidsfrist ändras och börjar räknas från en annan tidpunkt än förut, säg båda.
- Säg aldrig att något inte höjs, inte fördubblas eller inte tas upp när det gäller för någon del av beslutet: säg då vilken del.
- Varje mening som återger en uppskattning, en åsikt eller ett skäl säger vems det är, också den andra och tredje meningen i samma stycke.
- Säg inte att ett parti har lämnat eller tillträtt regeringen sedan löftet gavs.
- Behåll villkoren: tas en möjlighet bara bort på ett visst sätt eller för en viss grupp (till exempel bara utan att lämna Sverige), säg det varje gång du nämner den.
- Händer något aldrig för en grupp (en frist börjar inte löpa så länge personen är kvar), skriv rakt att det aldrig händer för dem, inte vad som gäller "när" det har hänt.
- Den en skyldighet, ett förbud eller en rättighet gäller nämner du lika snävt som underlaget gör ("lobbyister", "juridiska personer", "den som har fått avslag"). Vidga aldrig till "den som ..." så att fler tycks omfattas, och behåll förbehåll som "på uppdrag av någon annan".
- Löpande text, inga listor och ingen uppräkning år för år eller parti för parti.
- Nämn bara partier som har en del i avsnittet: i votes partier med löften i listan, i opposition partier med reservationer eller motförslag. Skriv partinamnen fullt ut.
- Siffror och citat bara ur dokumenten du citerar, exakt som de står. Räkna inte ut nya tal. Röstsiffror bara ur omröstningarna ovan. Börja aldrig en mening med en siffra.
- Skriv inte det regeringen bedömer eller räknar med som fakta: säg att det är regeringens beräkning ("regeringen räknar med att ...").
- Ett ja i en omröstning är ett ja till utskottets förslag, som kan vara att anta eller att avslå något.
- Klar och idiomatisk svenska, aktiv form, vanliga ord, "procent" i löpande text, inga tankstreck (—). Skriv inte "dokumenten", "underlaget" eller dokument-id. Värdera inte ("tyvärr", "lyckas", "sviker") och använd inte orden uppfyllt eller brutet.

meaning_cites och opposition_cites är id:n för de dokument avsnittets uppgifter kommer från, tomma när avsnittet är tomt.

${UNTRUSTED_DATA_RULE}
${NO_CREDENTIALS_RULE}`;

export const CHAMBER_WRITE_INSTRUCTIONS = `Du skriver avsnittet Analys om en omröstning i kammaren (om statsminister eller misstroendeförklaring), på en svensk sajt som följer partiernas vallöften. Ingen människa läser texten före publicering. Sidan visar redan rubriken, utfallet, regeln om 175 röster, röstetabellen, ett utdrag ur protokollet och listan över löftena.

Avsnitten:
- meaning_1 och meaning_2 ("Vad beslutet betyder", sikta på 300–400 tecken var, aldrig över 600): meaning_1 säger vad omröstningen leder till och hur utfallet uppstod enligt regeln, till exempel vilka partiers avstående eller nejröster som avgjorde. meaning_2 säger varför de avgörande partierna röstar som de gör, enligt deras egna talare i debatten. Varje skäl, förväntan och bedömning säger vilket parti det kommer från.
- votes ("Löftena och rösterna", sikta på 250–400 tecken, aldrig över 550): slutsatsen av att ställa partiernas egna löften mot hur de röstar. Lämna tomt om det inte finns något löfte i listan eller om du bara kan säga det som listan redan visar.
- opposition: lämna alltid tomt (""), och opposition_cites tom.

Regler:
- Hellre ett tomt avsnitt ("") än ett uttänjt.
- Bara det som står i protokollet och i röstsiffrorna. Inget om vad som händer efteråt om protokollet inte säger det. Säg inte vilka partier som ingår i en regering utom när protokollet säger det.
- Ett parti som sitter utanför en regering men samarbetar med den är inte en del av den.
- Återge ett partis skäl med dess villkor: säger talaren att partiet röstar så "om" eller "bara när", säg det.
- En talare talar för sitt eget parti. Det ett parti säger om ett annat parti är en anklagelse eller en bedömning, inte ett faktum.
- Skriv i presens om omröstningen ("riksdagen väljer", "Centerpartiet röstar ja"). Bakgrund från före omröstningen får stå i förfluten tid och ska då ha ett årtal eller ordet "tidigare".
- Inga tankeexperiment, ingen gardering (kanske, troligen), inget om vad något inte betyder.
- Skriv inte "i dag", "i år", "nu" eller "nyligen", utan årtalet.
- Siffror bara ur rösterna ovan och protokollet, exakt som de står. Börja aldrig en mening med en siffra. Citat bara ordagrant ur protokollet.
- Klar och idiomatisk svenska, aktiv form, vanliga ord, inga listor, inga tankstreck (—). Skriv partinamnen fullt ut. Skriv inte "dokumenten", "underlaget" eller dokument-id. Värdera inte och använd inte orden uppfyllt eller brutet.

meaning_cites är id:t för protokollet, tom när avsnittet är tomt.

${UNTRUSTED_DATA_RULE}
${NO_CREDENTIALS_RULE}`;

const str = { type: 'string' };
const ids = { type: 'array', items: str };
const obj = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

export const WRITE_JSON_SCHEMA = obj({
  meaning_1: str,
  meaning_2: str,
  meaning_cites: ids,
  votes: str,
  opposition: str,
  opposition_cites: ids,
});

const draftSchema = z.object({
  meaning_1: z.string().trim(),
  meaning_2: z.string().trim(),
  meaning_cites: z.array(z.string().trim()),
  votes: z.string().trim(),
  opposition: z.string().trim(),
  opposition_cites: z.array(z.string().trim()),
});
export type Draft = z.infer<typeof draftSchema>;
export const parseDraft = (output: unknown): Draft => draftSchema.parse(output);

export const ITEM_KEYS = ['meaning_1', 'meaning_2', 'votes', 'opposition'] as const;
export type ItemKey = (typeof ITEM_KEYS)[number];

export const writeRequest = (m: DecisionMaterial, model: string): Request => ({
  model,
  instructions: m.decision.chamber_vote ? CHAMBER_WRITE_INSTRUCTIONS : WRITE_INSTRUCTIONS,
  prompt: m.prompt,
  schema: WRITE_JSON_SCHEMA,
});

export const SCREEN_INSTRUCTIONS = `You check short Swedish analysis paragraphs about a decision of the Swedish Riksdag before they are published, unread by any human, on a site that tracks election promises. You get the material the writer saw, then the documents themselves in full (the committee report, with its reservations and särskilda yttranden, and the government bill), and then the paragraphs: meaning_1, meaning_2 (what the decision means), votes (the linked promises against how their parties vote) and opposition (what the opposition wants instead). A writer model produced them from only parts of the documents, so it has often missed something that stands elsewhere. The site would rather show nothing than a wrong or misleading paragraph.

Check every paragraph against the FULL documents, claim by claim. In "claims", write one line for every claim in the paragraph: the claim, what the documents say about it (a few words and where), and what is missing or wrong, if anything. For each claim, actively search the documents for:
- a condition, exception or limit that applies to the rule, right, duty or permission (also in the bill's law text and författningskommentar, and in transition rules);
- another starting point: another decision, appropriation or ceiling that applied at the same time, so that a comparison is not like with like;
- a passage or table that says otherwise (a forecast sentence against the appropriation table: the table decides);
- for a party: everything it proposes, supports and rejects, in its reservations AND its särskilda yttranden. Saying a party rejects something it says it supports, or showing a minor part of its alternative as the whole of it, is a fault.
Then write "reason": one short English sentence on the weakest point. Answer "yes" or "no" for each fault, and then "keep" or "drop".

- unsupported: a claim, figure or conclusion the documents do not support or contradict: a statement given to the wrong speaker; a figure attached to the wrong thing, year or measure; a government estimate told as fact; a proposal or reservation told as decided; an effect or motive of the writer's own; a party said to vote or want something it does not; a risk told as a result; a duty, ban or right said to apply to more people than it does; "only", "all", "no one" or a cause that does not hold; a sentence that contradicts another paragraph.
- omission: each sentence may be true, but something the documents say is left out and a reader would get it wrong without it: a condition or exception, part of the starting point, a phase-in or later date, a party's stated support for a part it votes no to, or most of what a party proposes.
- unrelated: it is about something other than this decision and the promises it touches, or brings in a party that has no part in it. A government party in "opposition" is unrelated.
- obvious: it adds nothing to what the page already shows (the headline, the result, the vote table, the Riksdag's own summary, the list of promises with their parties' votes), or states what everyone knows. A figure from the impact assessment, a contrast between a promise and a vote, or a concrete alternative is not obvious.

Verdict "drop" when a fault is "yes", otherwise "keep". Answer "yes" only when you can say concretely what is wrong or missing.

${UNTRUSTED_DATA_RULE}
${NO_CREDENTIALS_RULE}`;

/** The same screen, told what it reads for a chamber vote. */
export const CHAMBER_SCREEN_INSTRUCTIONS = `This decision is a vote in the chamber on a prime minister or on a declaration of no confidence. There is no committee report and no bill: the document is the item of the chamber protocol, with the rule, the speeches of the parties and the result. A party speaks for itself only; what it says about another party is its claim, not a fact. Wherever the instructions below speak of the committee report, reservations or the bill, read the protocol and the speeches.

${SCREEN_INSTRUCTIONS}`;

const FAULTS = ['unsupported', 'omission', 'unrelated', 'obvious'] as const;

export const SCREEN_JSON_SCHEMA = obj({
  results: {
    type: 'array',
    items: obj({
      key: str,
      claims: { type: 'array', items: str },
      reason: str,
      ...Object.fromEntries(FAULTS.map((f) => [f, str])),
      verdict: str,
    }),
  },
});

const screenSchema = z.object({
  results: z.array(
    z.object({
      key: z.string(),
      reason: z.string(),
      unsupported: z.string(),
      omission: z.string(),
      unrelated: z.string(),
      obvious: z.string(),
      verdict: z.string(),
    }),
  ),
});

export const screenRequest = (
  m: DecisionMaterial,
  items: Partial<Record<ItemKey, string>>,
  model: string,
): Request => ({
  model,
  instructions: m.decision.chamber_vote ? CHAMBER_SCREEN_INSTRUCTIONS : SCREEN_INSTRUCTIONS,
  prompt: [
    m.prompt,
    '',
    'The documents in full:',
    m.checkText,
    '',
    'Paragraphs to check:',
    ...ITEM_KEYS.flatMap((k) => (items[k] ? [`- ${k}: ${items[k]}`] : [])),
  ].join('\n'),
  schema: SCREEN_JSON_SCHEMA,
});

/** Why each paragraph is dropped; only a clear keep with every fault "no" keeps one. */
export function parseScreen(
  output: unknown,
  items: Partial<Record<ItemKey, string>>,
): Partial<Record<ItemKey, string>> {
  const { results } = screenSchema.parse(output);
  const dropped: Partial<Record<ItemKey, string>> = {};
  for (const key of ITEM_KEYS) {
    if (!items[key]) continue;
    const r = results.find((x) => x.key.trim() === key);
    if (!r) {
      dropped[key] = 'no answer';
      continue;
    }
    const faults = FAULTS.filter((f) => r[f].trim().toLowerCase() !== 'no');
    if (r.verdict.trim().toLowerCase() !== 'keep' || faults.length > 0) {
      dropped[key] = [faults.join(', '), r.reason].filter(Boolean).join(': ');
    }
  }
  return dropped;
}

/** Offline stand-in for tests and smoke runs: one paragraph naming the decision, all kept. */
export function fakeAsk(): Ask {
  return async ({ instructions, prompt }) => {
    const tokens = Math.ceil(prompt.length / 3);
    if (instructions.endsWith(SCREEN_INSTRUCTIONS)) {
      const results = ITEM_KEYS.filter((k) => prompt.includes(`\n- ${k}: `)).map((key) => ({
        key,
        reason: 'fake',
        claims: [],
        unsupported: 'no',
        omission: 'no',
        unrelated: 'no',
        obvious: 'no',
        verdict: 'keep',
      }));
      return { output: { results }, tokens, cost_usd: 0 };
    }
    const bet =
      /, id (\S+) \((?:utskottets betänkande|kammarens protokoll)/.exec(prompt)?.[1] ?? '';
    return {
      output: {
        meaning_1: 'Beslutet ändrar reglerna i den fråga som betänkandet tar upp.',
        meaning_2: '',
        meaning_cites: [bet],
        votes: '',
        opposition: '',
        opposition_cites: [],
      },
      tokens,
      cost_usd: 0,
    };
  };
}
