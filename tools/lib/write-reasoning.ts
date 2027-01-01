/**
 * Plain-language reasoning for model-set verdicts. apply-links writes a mechanical placeholder (a list
 * of designations); this step replaces it with two or three Swedish sentences a lay reader can follow.
 * The documents themselves are listed in the evidence timeline next to the reasoning, so the text
 * describes them in words ("en proposition i mars 2026") and never repeats designations. Pure helpers;
 * tools/write-reasoning.ts does the model calls and file I/O.
 */
import { isolatedQuery } from './isolated-query.ts';
import type Anthropic from '@anthropic-ai/sdk';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { assertCiApiBilling, costUsdFromUsage, priceForModel } from './api-billing.ts';
import { createClient } from './claude.ts';
import { wrongDecisionMonths } from './decided-by.ts';
import { NO_CREDENTIALS_RULE, UNTRUSTED_DATA_RULE } from './submission/untrusted.ts';
import { CLAUDE_MAX_TURNS } from './score/scorer.ts';
import { SWEDISH_COPY_RULES } from './swedish-copy-rules.ts';

export const REASONING_TEMPLATE_VERSION = 'v11';

/**
 * `max_tokens` the `api` judge sends on every request (`createApiReasoningJudge` below). A truncated
 * response (the model hits this cap) is billed for the FULL `max_tokens` worth of output tokens, not
 * whatever a "normal" reply would have used — so this is also the output-token count
 * `estimateReasoningCostUsd`'s worst-case estimate must assume (hemsida-8b2j). Exported so both stay
 * in sync: if this ever changes, the estimate changes with it rather than silently under-reserving.
 */
export const REASONING_MAX_OUTPUT_TOKENS = 1024;

export const REASONING_INSTRUCTIONS = `Du skriver motiveringen till en bedömning på en svensk granskningssajt som följer upp politiska löften. Läsaren är en vanlig medborgare utan förkunskaper.

Du får ett löfte och de dokument från riksdagens register som hör till det: typ, datum, titel, hur mycket av löftet dokumentet täcker (hela eller delar) och en kort, engelsk anteckning om vad dokumentet innehåller. Bedömningen är redan satt (pågår: åtgärden är under beredning eller beslutad, men ingen författning är kopplad till löftet). Din uppgift är bara att motivera den.

Skriv två eller tre korta meningar på klarspråk:
1. Vad som hänt hittills, i tidsordning och med egna ord (till exempel "Regeringen lade i mars 2026 fram ett förslag om ..."; "Riksdagen beslutade i maj 2025 att ...").
2. Vad dokumenten säger att de täcker av löftet, om de bara täcker en del av det.

Regler:
- Nämn inga dokumentbeteckningar, dokument-id, SOU- eller propositionsnummer. Beskriv dokumenten med ord och datum; de listas i tidslinjen bredvid.
- Du ser bara de dokument som har kopplats till löftet, inte alla dokument som finns. Att ett beslut, en lag eller ett förslag inte nämns betyder alltså inte att det saknas. Skriv därför aldrig att något "inte har beslutats", "inte antagits", "ännu inte lagts fram" eller att "inga beslut" finns. Skriv inte heller att riksdagen "ska ta ställning", "ska behandla" eller "väntar på beslut" och inte att något är "på väg": du vet inte vad som hänt efter de angivna dokumenten. Du får skriva att just de angivna dokumenten visar förslag men inget beslut ("dokumenten visar förslag, inget beslut"), men aldrig att inget beslut finns. Beskriv bara vad de angivna dokumenten visar och vilka delar av löftet de täcker.
- Skriv aldrig vad som saknas, inte nämns, inte framgår eller inte tas upp i dokumenten ("nämns inte", "saknas", "framgår inte", "tas inte upp", "ingår inte"). Skriv inte heller något med "men inte ...", "inte ..." eller "visas inte" om vad dokumenten eller lagen lämnar utanför. Du ser bara korta anteckningar, inte dokumentens hela text, så du kan inte veta det, och sådana påståenden har visat sig vara felaktiga. Skriv bara vad dokumenten säger att de innehåller; att de bara täcker en del av löftet får du skriva, men inte vilken del som lämnas utanför.
- Påstå inget som dokumenten och anteckningarna inte visar. Skriv inte att något är genomfört eller i kraft om det inte framgår. Gissa inte.
- Skriv inga varningar och inga reservationer om att fler dokument kan finnas.
- Skriv inte "AI" och inte "bedömningen". Inga rubriker, inga punktlistor, ingen värdering av om löftet är bra eller dåligt.
- Högst 450 tecken.`;

/**
 * The instructions before the absence ban (hemsida-6vh). Manifesto promises (`noAbsenceClaims`) keep them
 * so their cached texts stay valid; the Tidö texts use REASONING_INSTRUCTIONS above.
 */
const LEGACY_INSTRUCTIONS = `Du skriver motiveringen till en bedömning på en svensk granskningssajt som följer upp politiska löften. Läsaren är en vanlig medborgare utan förkunskaper.

Du får ett löfte och de dokument från riksdagens register som hör till det: typ, datum, titel, hur mycket av löftet dokumentet täcker (hela eller delar) och en kort, engelsk anteckning om vad dokumentet innehåller. Bedömningen är redan satt (pågår: åtgärden är under beredning eller beslutad, men ingen författning är kopplad till löftet). Din uppgift är bara att motivera den.

Skriv två eller tre korta meningar på klarspråk:
1. Vad som hänt hittills, i tidsordning och med egna ord (till exempel "Regeringen lade i mars 2026 fram ett förslag om ..."; "Riksdagen beslutade i maj 2025 att ...").
2. Vad som täcks och vad som återstår eller saknas, om dokumenten bara täcker en del av löftet.

Regler:
- Nämn inga dokumentbeteckningar, dokument-id, SOU- eller propositionsnummer. Beskriv dokumenten med ord och datum; de listas i tidslinjen bredvid.
- Du ser bara de dokument som har kopplats till löftet, inte alla dokument som finns. Att ett beslut, en lag eller ett förslag inte nämns betyder alltså inte att det saknas. Skriv därför aldrig att något "inte har beslutats", "inte antagits", "ännu inte lagts fram" eller att "inga beslut" finns. Skriv inte heller att riksdagen "ska ta ställning", "ska behandla" eller "väntar på beslut" och inte att något är "på väg": du vet inte vad som hänt efter de angivna dokumenten. Du får skriva att just de angivna dokumenten visar förslag men inget beslut ("dokumenten visar förslag, inget beslut"), men aldrig att inget beslut finns. Beskriv bara vad de angivna dokumenten visar och vilka delar av löftet de täcker; om delar av löftet inte nämns i dokumenten, skriv att dokumenten inte tar upp dem ("nämns inte i dokumenten").
- Påstå inget som dokumenten och anteckningarna inte visar. Skriv inte att något är genomfört eller i kraft om det inte framgår. Gissa inte.
- Skriv inga varningar och inga reservationer om att fler dokument kan finnas.
- Skriv inte "AI" och inte "bedömningen". Inga rubriker, inga punktlistor, ingen värdering av om löftet är bra eller dåligt.
- Högst 450 tecken.`;

/**
 * Added to the instructions only for a promise with a document that works against it
 * (relevance `contradicts`, "Motverkar"), so the cached texts of every other promise stay valid.
 * Worded to pass reasoningProblems: it steers away from "inte"/"ej" constructions.
 */
export const AGAINST_INSTRUCTIONS = `

Ett eller flera dokument är markerade "Motverkar löftet". Det betyder att dokumentet föreslår eller beslutar något som går åt motsatt håll eller försvårar det som löftet gäller. Det räknas inte som ett steg framåt och påverkar inte bedömningen. Beskriv det i en egen mening med orden "motverkar löftet" eller "går åt motsatt håll", med datum och vad dokumentet föreslår (till exempel "Ett förslag i november 2025 motverkar löftet genom att ..."). Använd de andra dokumenten för vad som hänt hittills. Skriv aldrig att löftet är brutet eller svikit. Max 550 tecken i så fall.`;

/**
 * Added for a promise whose verdict rests on a law (SFS entry). The text for plain in_progress
 * promises without a law is unchanged, so their cached texts stay valid. The date of an SFS entry is
 * the day the law enters into force.
 */
const LAW_INSTRUCTIONS: Record<string, string> = {
  fulfilled: `

Bedömningen är i det här fallet satt till uppfyllt: en lag (SFS) har beslutats och trätt i kraft och genomför löftet i sin helhet. Beskriv vad lagen innebär och skriv att lagen trädde i kraft på det angivna datumet ("Lagen som genomför löftet trädde i kraft den <datum>"). Nämn inget lagnummer.`,
  partially_fulfilled: `

Bedömningen är i det här fallet satt till delvis uppfyllt: en lag (SFS) har trätt i kraft men genomför bara en del av löftet eller en svagare variant av det. Beskriv vad lagen innebär och när den trädde i kraft, och med hjälp av anteckningen vad lagen täcker av det som löftet gäller. Påstå inte att något fortfarande bereds eller pågår. Säg aldrig att något täcker hela löftet eller löftet i sin helhet. Använd inte orden "anteckning" eller "lagtextutdrag". Nämn inget lagnummer.`,
  // Every law behind the verdict is adopted but not yet in force: a verdict still rests on it.
  fulfilled_future: `

Bedömningen är i det här fallet satt till uppfyllt: en lag (SFS) har beslutats och genomför löftet i sin helhet, men den har ännu inte trätt i kraft. Beskriv vad lagen innebär och skriv att lagen är beslutad och träder i kraft på det angivna datumet ("Lagen som genomför löftet är beslutad och träder i kraft den <datum>"). Använd bara presens eller futurum om ikraftträdandet, aldrig "trädde i kraft", "har trätt i kraft" eller "gäller". Nämn inget lagnummer.`,
  partially_fulfilled_future: `

Bedömningen är i det här fallet satt till delvis uppfyllt: en lag (SFS) har beslutats men genomför bara en del av löftet eller en svagare variant av det, och den har ännu inte trätt i kraft. Beskriv vad lagen innebär, att den är beslutad och att den träder i kraft på det angivna datumet, och med hjälp av anteckningen vad lagen täcker av det som löftet gäller. Använd bara presens eller futurum om ikraftträdandet, aldrig "trädde i kraft", "har trätt i kraft" eller "gäller". Påstå inte att något fortfarande bereds eller pågår. Säg aldrig att något täcker hela löftet eller löftet i sin helhet. Använd inte orden "anteckning" eller "lagtextutdrag". Nämn inget lagnummer.`,
  in_progress_law_in_force: `

En lag (SFS) som hör till löftet har trätt i kraft på det angivna datumet. Beskriv vad den lagen täcker. Beskriv bara vad dokumenten visar och påstå inte att något fortfarande bereds eller pågår. Använd inte orden "anteckning" eller "lagtextutdrag". Nämn inget lagnummer.`,
  // Every law behind the verdict is issued but has no in-force date: on an ended term it still
  // counts (hemsida-29jr); the text must say the date is not set.
  fulfilled_unset: `

Bedömningen är i det här fallet satt till uppfyllt: en lag (SFS) har beslutats av riksdagen och utfärdats av regeringen och genomför löftet i sin helhet, men regeringen har inte bestämt när lagen ska träda i kraft. Mandatperioden är slut, och då räknas en utfärdad lag även utan datum för ikraftträdande. Beskriv vad lagen innebär och skriv att den utfärdades på det angivna datumet men att regeringen inte har bestämt när den ska träda i kraft ("Lagen som genomför löftet utfärdades den <datum>, men regeringen har inte bestämt när den ska träda i kraft"). Skriv aldrig att lagen har trätt i kraft, gäller eller träder i kraft ett visst datum. Nämn inget lagnummer.`,
  partially_fulfilled_unset: `

Bedömningen är i det här fallet satt till delvis uppfyllt: en lag (SFS) har beslutats av riksdagen och utfärdats av regeringen men genomför bara en del av löftet eller en svagare variant av det, och regeringen har inte bestämt när lagen ska träda i kraft. Mandatperioden är slut, och då räknas en utfärdad lag även utan datum för ikraftträdande. Beskriv vad lagen innebär, att den utfärdades på det angivna datumet men att regeringen inte har bestämt när den ska träda i kraft, och med hjälp av anteckningen vad lagen täcker av det som löftet gäller. Skriv aldrig att lagen har trätt i kraft, gäller eller träder i kraft ett visst datum. Påstå inte att något fortfarande bereds eller pågår. Säg aldrig att något täcker hela löftet eller löftet i sin helhet. Använd inte orden "anteckning" eller "lagtextutdrag". Nämn inget lagnummer.`,
  in_progress_unset: `

En lag (SFS) som hör till löftet är beslutad och utfärdades på det angivna datumet, men regeringen har inte bestämt när den ska träda i kraft. Skriv det. Skriv inte att den gäller, har trätt i kraft eller träder i kraft ett visst datum. Nämn inget lagnummer.`,
  in_progress: `

En lag (SFS) som hör till löftet är beslutad och träder i kraft ett senare datum. Skriv att lagen är beslutad och att den träder i kraft på det angivna datumet. Skriv inte att den gäller eller har trätt i kraft. Nämn inget lagnummer.`,
};

/**
 * Added for an inquiry promise (the promise is to investigate something). It is met once the
 * government has appointed the inquiry by directive; no law is involved and a delivered SOU is only
 * background. The in_progress text is unchanged, so cached texts of other promises stay valid.
 */
const INQUIRY_INSTRUCTIONS: Record<string, string> = {
  fulfilled: `

Löftet gäller att tillsätta en utredning och bedömningen är satt till uppfyllt: regeringen har tillsatt utredningen genom ett kommittédirektiv med det angivna datumet, och direktivet tillsätter den utredning som löftet gäller. Skriv att regeringen tillsatte utredningen genom ett direktiv den <datum> och vad utredningen fick i uppdrag att göra. Om ett betänkande (SOU) finns bland dokumenten, nämn det som en egen händelse med sitt eget datum (till exempel "En statlig utredning lämnade i <datum> ett betänkande om ..."): skriv inte att det är just den utredning som tillsattes genom direktivet som lämnade betänkandet, och skriv inte att direktivet ledde fram till betänkandet. Ett betänkande i dokumenten kan komma från en annan, tidigare utredning. Säg inte att betänkandet ledde till lag eller beslut. Skriv ingenting om lagar, lagstiftning, ikraftträdande eller riksdagsbeslut. Skriv inte vad som inte finns eller inte nämns ("nämns inte", "saknas", "ingår inte"): beskriv bara vad direktivet säger.`,
  partially_fulfilled: `

Löftet gäller att tillsätta en utredning och bedömningen är satt till delvis uppfyllt: regeringen har tillsatt en utredning genom ett kommittédirektiv med det angivna datumet, men direktivet täcker bara en del av det som löftet gäller. Skriv att regeringen tillsatte utredningen genom ett direktiv den <datum> och vad utredningen fick i uppdrag att göra. Om ett betänkande (SOU) finns bland dokumenten, nämn det som en egen händelse med sitt eget datum (till exempel "En statlig utredning lämnade i <datum> ett betänkande om ..."): skriv inte att det är just den utredning som tillsattes genom direktivet som lämnade betänkandet, och skriv inte att direktivet ledde fram till betänkandet. Ett betänkande i dokumenten kan komma från en annan, tidigare utredning. Skriv ingenting om lagar, lagstiftning, ikraftträdande eller riksdagsbeslut. Skriv inte vad som inte finns eller inte nämns ("nämns inte", "saknas", "ingår inte"): beskriv bara vad direktivet säger.`,
};

/**
 * When every qualifying directive is a tilläggsdirektiv, the inquiry already existed: the directive
 * gave it a new or changed assignment (or deadline). Saying it "tillsatte" the inquiry would be false.
 */
const SUPPLEMENTARY_INSTRUCTIONS = `

Löftet gäller en utredning och bedömningen är satt till uppfyllt (eller delvis uppfyllt): regeringen har genom ett tilläggsdirektiv med det angivna datumet gett en redan tillsatt utredning ett nytt, ändrat eller utökat uppdrag (eller en ändrad tidsplan) som motsvarar löftet. Skriv att regeringen den <datum> beslutade om ett tilläggsdirektiv till utredningen och vad det innebar. Skriv aldrig att regeringen tillsatte utredningen: den fanns redan. Om ett betänkande (SOU) finns bland dokumenten, nämn det som en egen händelse med sitt eget datum: skriv inte att det är just denna utredning som lämnade betänkandet, och skriv inte att direktivet ledde fram till betänkandet. Ett betänkande i dokumenten kan komma från en annan, tidigare utredning. Säg inte att betänkandet ledde till lag eller beslut. Skriv ingenting om lagar, lagstiftning, ikraftträdande eller riksdagsbeslut. Skriv inte vad som inte finns eller inte nämns ("nämns inte", "saknas", "ingår inte").`;

/**
 * Added for an in_progress promise that is not a law promise (budget, other_action, outcome, vague)
 * and has no law behind it: there is no missing law to talk about, and the writer cannot know what
 * the linked documents leave out, so absence claims are banned.
 */
const NON_LEGISLATIVE_INSTRUCTIONS = `

Löftet gäller inte en lagändring, så skriv ingenting om lagar, lagstiftning, författningar eller att något "bedöms som" uppfyllt eller inte uppfyllt. Beskriv bara vilka steg dokumenten visar (till exempel att regeringen gav en utredare i uppdrag att ..., eller att regeringen lade fram ett förslag om ...) och hur de hänger ihop med löftet. Om dokumenten bara hör till en del av löftet, skriv vilken del de gäller, men skriv inte vad som saknas, inte nämns eller inte ingår ("nämns inte", "saknas", "ingår inte"). Uppdrag och direktiv är steg på vägen; skriv inte att löftet är genomfört. Skriv aldrig att dokumenten täcker "hela löftet" eller löftet "i sin helhet": ett uppdrag eller ett förslag är bara ett steg. Ett direktiv anger vad utredaren ska analysera eller överväga; skriv inte att utredaren föreslår en viss lösning om inte uppdraget säger att förslag ska lämnas. Skriv inte att något är finansierat eller att pengar avsatts om det inte uttryckligen framgår.`;

/**
 * Law promise without a law whose source is not a government agreement (the manifesto promises): the
 * writer cannot check what the linked documents leave out, so absence claims are banned; the
 * missing-law framing stays accurate here.
 */
const NO_ABSENCE_INSTRUCTIONS = `

Skriv inte vad dokumenten lämnar utanför eller inte tar upp ("nämns inte", "saknas", "ingår inte", "inte uttryckligen"); du har bara en kort sammanfattning och kan inte kontrollera det. Om dokumenten bara täcker en del av löftet, skriv vilken del de gäller. Skriv inte att något "bedöms" som uppfyllt eller inte uppfyllt. Skriv aldrig att dokumenten täcker "hela löftet" eller löftet "i sin helhet": ett uppdrag eller ett förslag är bara ett steg. Ett direktiv anger vad utredaren ska analysera eller överväga; skriv inte att utredaren föreslår en viss lösning om inte uppdraget säger att förslag ska lämnas. Skriv inte att något är finansierat eller att pengar avsatts om det inte uttryckligen framgår.`;

/** A law judged to cover the promise fully, but below high confidence: the verdict stays in_progress. */
const UNCONFIRMED_FULL_NOTE =
  ' Lagen verkar enligt dokumenten täcka löftet, men det är obekräftat, och därför står bedömningen kvar som pågående. Skriv att lagen verkar täcka löftet men att det är obekräftat. Skriv aldrig att den täcker hela löftet.';

/** Another law behind the verdict has no in-force date (an ended term, hemsida-29jr). */
const UNSET_LAW_NOTE =
  ' En annan lag är beslutad och utfärdad, men regeringen har inte bestämt när den ska träda i kraft. Skriv det om den lagen, och skriv inte att den gäller, har trätt i kraft eller träder i kraft ett visst datum.';

const FUTURE_LAW_NOTE =
  ' En annan lag är beslutad och träder i kraft senare; formuleringen "träder i kraft" gäller bara den lagen och du får inte skriva att den gäller.';

/**
 * Appended only when the whole Riksdag register for this term has been searched AND linked through a
 * known date (hemsida-5n3): the one case where "no decision has been found" becomes a true,
 * defensible claim, the same principle already applied to the `no_evidence` verdict value
 * (`docs/data-model.md`, "Rules for setting a verdict from evidence"). `date` here is never read from
 * `src/data/freshness.json`'s ingest watermark — that watermark advances on ingestion alone and is
 * not itself a completeness proof (hemsida-5n3: PR #319 bootstrapped
 * `riksdag-2026-2030`'s watermark from an ingest-only run, "rather than running any scoring/judging
 * against it"). Instead `date` comes from the dedicated, separately-written marker
 * (`tools/lib/reasoning-completeness.ts`, `src/data/<term>/reasoning-completeness.json`): `tools/
 * write-reasoning.ts` either takes it explicitly via `--complete-through` (how `tools/riksdag-
 * incremental.ts` calls it) or falls back to loading that marker file from disk. The marker itself
 * only ever advances in lockstep with the freshness watermark, one run at a time
 * (`canAdvanceCompleteness`'s exact-match requirement against the prior watermark), and is seeded for
 * a term for the first time as a deliberate, one-time, by-hand action, not by any automated run
 * (`docs/riksdag-linking.md`, "Seeding the reasoning-completeness marker"). Deliberately an explicit
 * override of the "aldrig" ("never") wording in the base instructions above, worded narrowly (tied to
 * "riksdagens register", not a bare absence claim) so `reasoningProblems`'s carve-out (gated on the
 * same `completeThrough` date, matched against the exact licensed phrasing) can recognise it without
 * reopening the ban on every other absence claim.
 */
// `reasoningProblems`'s `foundInRegisterThrough` only matches
// the literal ISO `completeThrough` string (e.g. "2026-09-30"), never a Swedish long-form date like
// "30 september 2026". That is safe because the worked example below embeds the real, already-
// interpolated ISO string in the licensed sentence it shows the model ("till exempel ... fram till
// den ${date}."), not a placeholder for the model to reformat itself — unlike the generic "<datum>"
// placeholders used elsewhere in this file for document dates the model converts to Swedish prose on
// its own. The model reliably echoes the example's literal digits back (this is what the validator's
// own tests confirm), so the ISO form is what the pipeline actually produces here, never a
// long-form date.
function completenessInstructions(date: string): string {
  return `\n\nUndantag från regeln ovan: hela riksdagens register för den här mandatperioden är genomsökt och länkat fram till och med ${date}. Om inget av de dokument du ser visar ett beslut, och det inte finns något annat dokument om löftet i registret, får du i det här fallet skriva att inget beslut har hittats i riksdagens register, och nämna det datumet (till exempel "Inget beslut har hittats i riksdagens register fram till den ${date}."). I alla andra fall gäller regeln ovan: skriv aldrig att inga beslut finns.`;
}

/**
 * A document that changes a level, rate or amount (hemsida-4hqz, from visitor feedback on
 * val2026-c-sank-elskatten): "regeringen föreslog att skatten sänks till 36,0 öre" hides that 36,0 was
 * the earlier level, so a reader takes a restored level for a cut. The text states the level it
 * changes from, as the note gives it, and says so when the new level only restores an earlier one.
 * When the new level is the one in force when the promise was made (the "Löftet gavs" line of
 * `buildReasoningPrompt`), the net change is zero: the text opens with what the document proposes and
 * the level it changes to, and says in the same sentence that this is the level when the promise was
 * made, never with what the document does not change (hemsida-k75u, hemsida-z90k, `docs/data-model.md`,
 * "A change is measured from where things stood when the promise was made").
 * Promises to stop a change or to restore a level are excepted, as in the SFS judge.
 */
export const LEVEL_CHANGE_RULE = `Om anteckningen anger att ett dokument ändrar en nivå, en skattesats, ett belopp eller en gräns och vilka nivåerna är, skriv vilken nivå dokumentet ändrar från och vilken det ändrar till, med samma tal och enheter som i anteckningen men med decimalkomma, så att anteckningens 36.2 blir 36,2 (till exempel "sänker skatten från 36,2 till 36,0 öre per kilowattimme"). Om den nya nivån enligt anteckningen är densamma som den som gällde när löftet gavs (se "Löftet gavs"), ändrar dokumentet inte nivån jämfört med när löftet gavs, och det räknas inte som att löftet genomförs. Börja då texten med vad dokumentet föreslår eller beslutar och vilken nivå det ändrar till, och säg i samma mening att det är samma nivå som när löftet gavs (till exempel "Regeringen har föreslagit att elskatten sänks till 36,0 öre per kilowattimme, men det är samma nivå som när löftet gavs."). Skriv sedan vilken nivå dokumentet ändrar från. Börja aldrig texten med vad dokumentet inte ändrar. Undantag, som bedöms mot vad som annars skulle ha hänt: ett löfte om att stoppa, slopa eller inte genomföra en höjning eller sänkning, och ett löfte om att återställa en tidigare nivå ("återställ", "återinför", "till 2022 års nivå"). För dem gäller inte att en oförändrad nivå betyder att löftet inte genomförs, så skriv inte att förslaget inte räknas. Om den nya nivån är densamma som en annan tidigare nivå, skriv det som en jämförelse (till exempel "alltså samma nivå som under 2026"). Skriv i övrigt inte vad ändringen inte är eller inte gör. Anger anteckningen inte nivåerna, gissa dem inte.`;

/**
 * Appended to every reasoning prompt (`reasoningInstructions`, so also the data-review retry and the
 * user-submission path): the level-change rule and the swedish-copy hard rules (hemsida-ol3f).
 *
 * Part of the cache key like the rest of the instructions, so the key always stands for the prompt
 * that was sent and an edit here reaches every cached text on its next run. Adding the block moved
 * the template versions to v5/v6 (`templateVersion`); the hand pins in `tools/reasoning-pins.json`
 * were carried over with `write-reasoning --repin-stale`, which re-keys a pin only when its evidence
 * hash is unchanged and it passes the validator.
 */
export const REASONING_WRITING_RULES = `\n\n${LEVEL_CHANGE_RULE}\n\n${SWEDISH_COPY_RULES}`;

/** How `dateLabel` marks a betänkande; `reasoningProblems` reads the dates back from the prompt. */
const BET_DECIDED_LABEL = 'riksdagen fattade beslut';
const BET_UNKNOWN_LABEL = 'datum för riksdagens beslut okänt';

/** Added only for a promise with a betänkande, so other cached texts stay valid (hemsida-vq7f). */
export const BET_DATE_RULE = `\n\nFör ett betänkande är det bara datumet efter "${BET_DECIDED_LABEL}" som säger när riksdagen beslutade. Datumet efter "publicerat" är när betänkandet publicerades, före beslutet. Står det "${BET_UNKNOWN_LABEL}", ange ingen månad eller dag för riksdagens beslut.`;

/**
 * The system prompt for a promise: the base instructions plus the extra rules when needed. A law in
 * An issued law (SFS entry) is what makes fulfilled / partially_fulfilled, in force or not: a law
 * whose in-force date is still ahead gets future-tense instructions; for in_progress it adds a note.
 *
 * `completeThrough` (hemsida-5n3, non-submission call path only — see `submissionReasoningInstructions`'s
 * own doc comment for why the two paths stay separate) appends `completenessInstructions` above; left
 * `undefined` the output is byte-identical to before this parameter existed.
 */
export function reasoningInstructions(
  items: readonly ReasoningItem[],
  verdict: string = 'in_progress',
  today: string = todayIso(),
  type?: string,
  noAbsenceClaims = false,
  completeThrough?: string,
): string {
  return (
    reasoningInstructionsCore(items, verdict, today, type, noAbsenceClaims) +
    (completeThrough ? completenessInstructions(completeThrough) : '') +
    (items.some((i) => i.kind === 'bet') ? BET_DATE_RULE : '') +
    REASONING_WRITING_RULES
  );
}

function reasoningInstructionsCore(
  items: readonly ReasoningItem[],
  verdict: string = 'in_progress',
  today: string = todayIso(),
  type?: string,
  noAbsenceClaims = false,
): string {
  const noLaw = verdict === 'in_progress' && !items.some((i) => i.kind === 'sfs');
  const BASE_INSTRUCTIONS = noAbsenceClaims ? LEGACY_INSTRUCTIONS : REASONING_INSTRUCTIONS;
  const nonLegislative = noLaw && noAbsenceClaims && type !== undefined && type !== 'legislative';
  if (noLaw && noAbsenceClaims && !nonLegislative && type !== 'inquiry') {
    return (
      BASE_INSTRUCTIONS.replace(
        'om delar av löftet inte nämns i dokumenten, skriv att dokumenten inte tar upp dem ("nämns inte i dokumenten").',
        'skriv inte vad dokumenten lämnar utanför.',
      ) +
      (items.some((i) => i.relevance === 'contradicts') ? AGAINST_INSTRUCTIONS : '') +
      NO_ABSENCE_INSTRUCTIONS
    );
  }
  if (type === 'inquiry' && INQUIRY_INSTRUCTIONS[verdict]) {
    let out = BASE_INSTRUCTIONS.replace(
      'Bedömningen är redan satt (pågår: åtgärden är under beredning eller beslutad, men ingen författning är kopplad till löftet).',
      'Bedömningen är redan satt.',
    );
    if (items.some((i) => i.relevance === 'contradicts')) out += AGAINST_INSTRUCTIONS;
    const qualifying = items.filter(
      (i) => i.kind === 'dir' && i.relevance === (verdict === 'fulfilled' ? 'full' : 'partial'),
    );
    const supplementary =
      qualifying.length > 0 && qualifying.every((i) => /^Tilläggsdirektiv/i.test(i.title.trim()));
    const unknownDate = items.some((i) => i.kind === 'sou' && /-01-01$/.test(i.date))
      ? ' Om ett dokument har datumet "okänt", nämn inget datum för det.'
      : '';
    return (
      out +
      (supplementary ? SUPPLEMENTARY_INSTRUCTIONS : INQUIRY_INSTRUCTIONS[verdict]) +
      unknownDate
    );
  }
  const laws = items.filter((i) => i.kind === 'sfs');
  if (nonLegislative) {
    const base = BASE_INSTRUCTIONS.replace(
      'Bedömningen är redan satt (pågår: åtgärden är under beredning eller beslutad, men ingen författning är kopplad till löftet).',
      'Bedömningen är redan satt (pågår: åtgärden är under beredning eller beslutad).',
    ).replace(
      'om delar av löftet inte nämns i dokumenten, skriv att dokumenten inte tar upp dem ("nämns inte i dokumenten").',
      'skriv inte vad dokumenten lämnar utanför.',
    );
    return (
      base +
      (items.some((i) => i.relevance === 'contradicts') ? AGAINST_INSTRUCTIONS : '') +
      NON_LEGISLATIVE_INSTRUCTIONS
    );
  }
  // A law with no in-force date (an ended term, hemsida-29jr) is neither in force nor ahead; with
  // none such, `dated` is every law and the instructions are as before.
  const unset = laws.filter((i) => i.inForceUnset);
  const dated = laws.filter((i) => !i.inForceUnset);
  const inForce = dated.some((i) => i.date <= today);
  // With a law in force, "ingen författning är kopplad till löftet" would contradict the evidence.
  let out =
    laws.length > 0
      ? BASE_INSTRUCTIONS.replace(
          'Bedömningen är redan satt (pågår: åtgärden är under beredning eller beslutad, men ingen författning är kopplad till löftet).',
          'Bedömningen är redan satt.',
        )
      : BASE_INSTRUCTIONS;
  if (items.some((i) => i.relevance === 'contradicts')) out += AGAINST_INSTRUCTIONS;
  if (verdict === 'fulfilled' || verdict === 'partially_fulfilled') {
    if (dated.length === 0 && unset.length > 0) return out + LAW_INSTRUCTIONS[`${verdict}_unset`];
    // Only laws still ahead: the in-force wording is future tense. Otherwise the original text.
    out += LAW_INSTRUCTIONS[inForce ? verdict : `${verdict}_future`];
    if (inForce && dated.some((i) => i.date > today)) out += FUTURE_LAW_NOTE;
  } else if (inForce) {
    out += LAW_INSTRUCTIONS.in_progress_law_in_force;
    if (dated.some((i) => i.date <= today && i.relevance === 'full')) out += UNCONFIRMED_FULL_NOTE;
    if (dated.some((i) => i.date > today)) out += FUTURE_LAW_NOTE;
  } else if (dated.length > 0) {
    out += LAW_INSTRUCTIONS.in_progress;
    if (dated.some((i) => i.relevance === 'full')) out += UNCONFIRMED_FULL_NOTE;
  } else if (unset.length > 0) {
    out += LAW_INSTRUCTIONS.in_progress_unset;
    if (unset.some((i) => i.relevance === 'full')) out += UNCONFIRMED_FULL_NOTE;
    return out;
  }
  if (unset.length > 0) out += UNSET_LAW_NOTE;
  return out;
}

/**
 * Variant of `reasoningInstructions()` for the user-submission caller ONLY
 * (`tools/lib/submission/evidence-candidate.ts`, hemsida-oy0c; PR #371 review of hemsida-nfdp,
 * blocking finding #5): appends `UNTRUSTED_DATA_RULE` and `NO_CREDENTIALS_RULE`
 * (`./submission/untrusted.ts`), the same two sentences every other submission-judge prompt
 * carries (`evidence-prompt.ts`, `promise-prompt.ts`, `promise-review-prompt.ts`,
 * `data-review/prompt.ts`).
 *
 * Deliberately NOT folded into `reasoningInstructions()` itself: that function's output is also the
 * system prompt for the non-submission `riksdag-incremental` pipeline's reasoning for every
 * promise, and it feeds `REASONING_TEMPLATE_VERSION` / `templateVersion()` into `reasoningKey()`,
 * the reasoning-cache key used across the entire corpus (thousands of cached promise texts under
 * `tools/out/reasoning-cache` plus `tools/reasoning-pins.json`). Changing that shared text would
 * bust the whole cache and force a costly full re-run of every promise's reasoning, not just the
 * submission path's — a much bigger blast radius than the one-time review-cache bust already
 * accepted for `data-review/prompt.ts` in that PR, and not something to bundle into a narrow
 * security-hardening fix. This wrapper changes nothing about the non-submission call path (proven
 * byte-identical in `write-reasoning.test.ts`), and the submission path naturally gets its own
 * cache key because `reasoningKey()` hashes the instructions text verbatim.
 */
export function submissionReasoningInstructions(
  items: readonly ReasoningItem[],
  verdict: string = 'in_progress',
  today: string = todayIso(),
  type?: string,
  noAbsenceClaims = false,
): string {
  return `${reasoningInstructions(items, verdict, today, type, noAbsenceClaims)}\n\n${UNTRUSTED_DATA_RULE} ${NO_CREDENTIALS_RULE}`;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export const reasoningSchema = z.strictObject({ reasoning: z.string().min(20).max(700) });
export const REASONING_JSON_SCHEMA = {
  type: 'object',
  properties: { reasoning: { type: 'string' } },
  required: ['reasoning'],
  additionalProperties: false,
} as const;

export interface ReasoningItem {
  kind: string;
  date: string;
  /** A `bet` only: the day the Riksdag decided it (`betDecisionDate`); `date` is its publication. */
  decided?: string | undefined;
  title: string;
  relevance: 'full' | 'partial' | 'contradicts';
  /** How far along the document is: a betänkande is only a decision when `definitive`. */
  stage?: 'definitive' | 'preparatory' | 'background';
  /** The judge's English note on what the document says (may be empty). */
  note: string;
  /**
   * An `sfs` item whose in-force date the government has not set (`in_force_unset`, counted only on
   * an ended term, hemsida-29jr): `date` is the day it was issued, not an in-force date.
   */
  inForceUnset?: boolean;
}

const SOURCES_DIR = new URL('../../src/data/sources/', import.meta.url);
let agreementIds: ReadonlySet<string> | undefined;

/** Ids of the sources of kind `government_agreement` in src/data/sources/ (read once). */
export function agreementSourceIds(): ReadonlySet<string> {
  agreementIds ??= new Set(
    readdirSync(SOURCES_DIR)
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(readFileSync(new URL(f, SOURCES_DIR), 'utf8')))
      .filter((s: { kind: string }) => s.kind === 'government_agreement')
      .map((s: { id: string }) => s.id),
  );
  return agreementIds;
}

/** The job flags `tools/write-reasoning.ts`'s own CLI job loop derives from a promise/verdict/
 * evidence combination, given here once so every caller that builds a `ReasoningJob` for a promise
 * — the CLI itself, and `tools/lib/data-review/retry-candidate.ts`'s re-grounded candidates — checks
 * the SAME validator rules a fresh judgement's text would be checked against (hemsida-rbfg.4: a
 * separately-reimplemented, narrower `coverage` computation there missed the
 * manifesto-in_progress and unconfirmed-full-law cases entirely, letting a candidate's text claim
 * full coverage when the CLI's own text for the identical situation would have been rejected). */
export interface ReasoningJobFlags {
  /** Not from a government agreement: absence claims about linked documents cannot be verified. */
  manifesto: boolean;
  inquiry: boolean;
  /** A manifesto promise of any type, legislative included, that is in_progress with no law (sfs)
   * linked: its coverage is always partial and the writer cannot know what the linked documents
   * leave out. Not the same as `reasoningInstructionsCore`'s own `nonLegislative`, which also
   * excludes legislative promises and picks the no-law-talk instructions. */
  nonLegislative: boolean;
  noAbsenceClaims: boolean;
  coverage: 'unconfirmed_full' | 'partial' | undefined;
  /**
   * Whether a betänkande (SOU) among the evidence has actually been verified to come from the
   * inquiry the linked directive appointed (matching committee designation, or the directive's own
   * text naming it), rather than merely being linked to the same promise (hemsida-qgc). There is no
   * such cross-reference data available yet (see that bead's follow-up), so this is always `false`;
   * the writer then always describes any SOU as a separate, unattributed event.
   */
  souVerifiedFromDir: boolean;
}

export function reasoningJobFlags(
  promise: { source: unknown; type: string },
  value: string,
  items: readonly ReasoningItem[],
  agreements: ReadonlySet<string> = agreementSourceIds(),
): ReasoningJobFlags {
  const sourceId = (promise.source as { id?: string }).id;
  const manifesto = sourceId === undefined || !agreements.has(sourceId);
  const hasSfs = items.some((i) => i.kind === 'sfs');
  const inquiry = promise.type === 'inquiry' && value !== 'in_progress';
  // A manifesto promise in progress rests on an inquiry or proposal, never on the full promise.
  const nonLegislative = manifesto && value === 'in_progress' && !hasSfs;
  const noAbsenceClaims = manifesto && !hasSfs;
  const coverage: ReasoningJobFlags['coverage'] =
    value === 'partially_fulfilled' || nonLegislative
      ? 'partial'
      : value === 'in_progress' && items.some((i) => i.kind === 'sfs' && i.relevance === 'full')
        ? 'unconfirmed_full'
        : undefined;
  return {
    manifesto,
    inquiry,
    nonLegislative,
    noAbsenceClaims,
    coverage,
    souVerifiedFromDir: false,
  };
}

const KIND_SV: Record<string, string> = {
  dir: 'kommittédirektiv',
  sou: 'statlig utredning (SOU)',
  ds: 'departementspromemoria (Ds)',
  prop: 'proposition',
  bet: 'riksdagens betänkande (beslut)',
  sfs: 'lag (SFS)',
};

const RELEVANCE_SV = {
  full: 'Täcker hela löftet',
  partial: 'Täcker en del av löftet',
  contradicts: 'Motverkar löftet',
} as const;

function kindLabel(i: ReasoningItem): string {
  if (i.kind === 'bet') {
    return i.stage === 'definitive' ? 'riksdagens betänkande (beslut)' : 'riksdagens betänkande';
  }
  return KIND_SV[i.kind] ?? i.kind;
}

/** The date of a law is its in-force date, so it is labelled as such; other dates are plain. */
function dateLabel(i: ReasoningItem, today: string, unknownJan1 = false): string {
  // The register dates some SOUs 1 January (a placeholder); an inquiry text must not repeat it.
  if (unknownJan1 && i.kind === 'sou' && /-01-01$/.test(i.date)) return 'okänt';
  if (i.kind === 'bet') {
    return i.decided
      ? `${BET_DECIDED_LABEL} ${i.decided}`
      : `publicerat ${i.date}, ${BET_UNKNOWN_LABEL}`;
  }
  if (i.kind !== 'sfs') return i.date;
  if (i.inForceUnset) return `utfärdad ${i.date}, datum för ikraftträdande inte bestämt`;
  return `${i.date <= today ? 'trädde i kraft' : 'träder i kraft'} ${i.date}`;
}

/** True when an SFS item is already in force on `today`. */
export function hasLawInForce(
  items: readonly ReasoningItem[],
  today: string = todayIso(),
): boolean {
  return items.some((i) => i.kind === 'sfs' && !i.inForceUnset && i.date <= today);
}

/**
 * The latest `broken` verdict in a promise's history, when the promise was broken earlier in the
 * term and has since moved on (hemsida-fu6g): the reasoning then tells the whole story.
 */
export function earlierBreak(
  history: readonly { value: string; reasoning: string; date: string }[],
): { date: string; reasoning: string } | undefined {
  const b = history.findLast((h) => h.value === 'broken');
  // The prompt never shows designations (the documents are described in words), so neither does
  // the earlier reasoning it quotes.
  return b
    ? { date: b.date, reasoning: b.reasoning.replace(DESIGNATION_IN_TEXT, 'ett dokument') }
    : undefined;
}
const DESIGNATION_IN_TEXT =
  /\b(?:(?:Bet|Prop|Mot|Skr|Dir)\.\s+\d{4}(?:\/\d{2})?:[\p{L}\p{N}]+|(?:SFS|SOU|Ds)\s+\d{4}:\d+)/gu;

export function buildReasoningPrompt(
  promise: {
    title: string;
    description: string;
    madeOn?: string | undefined;
    earlierBreak?: { date: string; reasoning: string } | undefined;
  },
  items: readonly ReasoningItem[],
  today: string = todayIso(),
  inquiry = false,
): string {
  const docs = items
    .map(
      (i, n) =>
        `${n + 1}. ${kindLabel(i)}, ${dateLabel(i, today, inquiry)}: "${i.title}". ${RELEVANCE_SV[i.relevance]}. Anteckning: ${i.note || '(saknas)'}`,
    )
    .join('\n');
  const madeOn = promise.madeOn ? `\nLöftet gavs: ${promise.madeOn}` : '';
  const broke = promise.earlierBreak
    ? `\n\nTidigare bedömning: löftet bedömdes som brutet ${promise.earlierBreak.date}. Motiveringen då: ${promise.earlierBreak.reasoning}\nBerätta i motiveringen kort att partiet först gick emot löftet och vad som har hänt sedan.`
    : '';
  return `Löfte: ${promise.title}\n${promise.description}${madeOn}\n\nDokument:\n${docs}${broke}`;
}

/**
 * v4 was the absence ban (Tidö) and v3 the older manifesto text; v6 and v5 are the same two with the
 * writing rules (`REASONING_WRITING_RULES`, hemsida-4hqz, hemsida-ol3f); v8 and v7 add the
 * zero-net-change lead to the level rule and the "Löftet gavs" line, and v10 and v9 add its exceptions for
 * promises to stop a change or restore a level (hemsida-k75u); v12 and v11 open the zero-net-change text
 * with what was proposed instead of "ändrar inte" (hemsida-z90k).
 */
function templateVersion(instructions: string): string {
  return instructions.includes(ABSENCE_BAN_MARKER) ? 'v12' : REASONING_TEMPLATE_VERSION;
}
const ABSENCE_BAN_MARKER = '- Skriv aldrig vad som saknas';

/** Added to the note of a betänkande that only laid a skrivelse or redogörelse to the handlingar. */
export const FILED_BET_NOTE =
  'Riksdagen lade ärendet (en skrivelse eller redogörelse från regeringen) till handlingarna. ' +
  'Skriv inte att riksdagen beslutade om det som ärendet handlar om.';

/** The note of a bet item: the judge's reason, with FILED_BET_NOTE for a filed decision. */
export function betNote(note: string, outcome: string | undefined): string {
  return outcome === 'filed' ? `${note} ${FILED_BET_NOTE}` : note;
}

/** A hand-written reasoning kept in tools/reasoning-pins.json. */
export interface Pin {
  /** Prompt key the text was written for (changes with instructions and evidence). */
  key: string;
  reasoning: string;
  /** Hash of the evidence behind the text (see pinEvidenceHash); absent on pins from before it existed. */
  evidence?: string;
}

/**
 * Hash of what a pinned text depends on: the promise and its evidence items, without the
 * instructions. Law (sfs) notes are left out because the writer no longer sees them. A pin may be
 * re-keyed after an instruction change only when this hash is unchanged.
 */
export function pinEvidenceHash(
  promise: { title: string; description: string },
  items: readonly ReasoningItem[],
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        promise.title,
        promise.description,
        items.map((i) => [
          i.kind,
          i.date,
          i.title,
          i.relevance,
          i.stage ?? '',
          i.kind === 'sfs' ? '' : i.note,
        ]),
      ]),
    )
    .digest('hex');
}

/**
 * `fresh`: the pin's key matches. `rekey`: the key changed but the evidence hash matches (only the
 * instructions changed). `stale`: the evidence changed, or the pin has no hash to prove it did not.
 */
export function pinStatus(
  pin: Pin,
  job: { key: string; evidence: string },
): 'fresh' | 'rekey' | 'stale' {
  if (pin.key === job.key) return 'fresh';
  return pin.evidence !== undefined && pin.evidence === job.evidence ? 'rekey' : 'stale';
}

/**
 * `kind` (`claude` subscription vs `api` billed Messages API) distinguishes the two paths' cache
 * entries, so an `api` text never silently serves a `claude` request. The `claude` key is computed
 * with the EXACT pre-hemsida-4np.21.6 formula (no `kind` folded in): changing it would invalidate
 * every text already in `tools/out/reasoning-cache` and every pin in `tools/reasoning-pins.json` for
 * the (unchanged) default path, forcing a real-cost rewrite of thousands of cached texts and
 * overwriting hand-corrected pins on the next ordinary run. Only `api` (new, no existing cache/pins
 * to protect) folds `kind` into the hash, which is enough to guarantee the two kinds never collide:
 * a `claude` key never equals an `api` key for the same prompt (nothing else could, since the
 * original formula has no notion of "api" in its inputs), and `api` texts are self-consistent among
 * themselves.
 */
export function reasoningKey(
  kind: string,
  model: string,
  prompt: string,
  instructions: string = REASONING_INSTRUCTIONS + REASONING_WRITING_RULES,
): string {
  const parts =
    kind === 'claude'
      ? [model, templateVersion(instructions), instructions, prompt]
      : [kind, model, templateVersion(instructions), instructions, prompt];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

const NOT_DECIDED_CLAIM =
  /(inte|ännu inte|aldrig)\s+(har\s+)?(ännu\s+)?(beslutat|beslutats|antagit|antagits|fattat|lagts fram|lagt fram|biträtt|biföllit|biföllits|genomförts|genomfört)|inga\s+(beslut|förslag|författningar)|saknar\s+(beslut|förslag)|(inte|ej)\s+(ännu\s+)?(klart|beslutad|antagen)|\bingen\s+(lag|författning)\s+(har|finns)|ska\s+(ännu\s+)?(ta\s+ställning|behandla[sr]?|besluta[sr]?|prövas|avgöras)|väntar\s+(ännu\s+)?på|inväntar|\bhar\s+ännu\s+inte|\bännu\s+inte\s+(klart|avgjort)|återstår\s+(att\s+)?(besluta|fatta|anta)|\b(kvar|är)\s+(att\s+)?(besluta|behandla)/i;
/**
 * What an investigation was told to do ("utredaren ska ta ställning till") is not a pending decision.
 * Only "ta ställning" and "behandla" describe a mandate: "ska ännu …" and "ska besluta" are claims
 * that a decision is still outstanding ("Kommittén ska besluta om saken"), so they are not exempt.
 */
const MANDATE_CLAUSE =
  /(^|[,;]\s+)((?:men|och)\s+)?((?:utredning(?:en|arna)?|utredare(?:n)?|utredarna|kommitté(?:n|erna)?|uppdraget|direktivet)\s+ska\s+(?:ta\s+ställning|behandla)\b)/gi;
const NO_DECISION_NOUN = /\b(inte|ej)\s+(något|ett)\s+beslut|\binget\s+beslut/i;

/**
 * The writer only sees linked documents, so it cannot know that something is still being prepared.
 *
 * Same ASCII-`\b` gap as SOU_CREDITED_TO_DIRECTIVES_INQUIRY (hemsida-x1zo): a leading `\b` is
 * ASCII-word-aware in JS without the `u`/Unicode-property form, so it never matches right before a
 * word starting with a Swedish letter like "ö" ("övervägs" — e.g. "Frågan övervägs fortfarande.").
 * Replaced every leading `\b` here with a Unicode-aware `(?<!\p{L})` lookbehind and added the `u`
 * flag; the trailing `\b`s are left as-is since every alternative they follow ends in an ASCII
 * letter.
 */
const STILL_PENDING_CLAIM =
  /(?<!\p{L})(?:bereds|pågår|utreds|övervägs|bearbetas)\s+(?:fortfarande|alltjämt|ännu)\b|(?<!\p{L})(?:fortfarande|alltjämt)\s+(?:under\s+beredning|(?:bereds|pågår|utreds|övervägs))\b|(?<!\p{L})pågående\s+(?:beredning|utredning)\b/iu;

/**
 * An inquiry text crediting a betänkande (SOU) in the evidence to "the inquiry" the directive just
 * appointed — a definite, possessive construction ("utredningen ... lämnade sitt betänkande") that
 * implies it is the SAME inquiry's output. It is only sometimes true: the SOU may belong to a
 * different, earlier inquiry (hemsida-qgc: val2022-m-utreda-straffmyndighetsalder-ungdomsfangelse's
 * SOU 2023:44 is from Dir. 2021:99, not the Dir. 2023:112 linked to that promise). The writer has no
 * way to verify which inquiry actually produced a given SOU (no committee-designation or
 * directive-text cross-reference is available yet, see hemsida-qgc's follow-up), so this claim is
 * rejected unless the caller explicitly marks the link as verified.
 */
// No leading `\b` on the verb group: `\b` is ASCII-word-aware in JS without the `u`/Unicode-property
// form, so it never matches before an initial "ö" (as in "överlämnade") — `utredningen\b` already
// anchors the left side, and a trailing `\b` is safe since every alternative ends in an ASCII letter.
// The auxiliary ("har"/"hade") may have an adverb between it and the main verb ("har därefter
// lämnat"), so an optional single word is allowed in between (hemsida-qgc review: this slipped past
// tido-utredning-forenkla-miljotillstandsprovning's "har därefter lämnat sitt betänkande"). The noun
// may be a compound ("slutbetänkande", "delbetänkande") with no space before "betänkande", so the
// prefix is matched as a run of letters instead of requiring a `\b` immediately before it (same
// ASCII-`\b` gap as above — this slipped past tido-utred-omvandling-befintliga-permanenta-
// uppehallstillstand's "lämnade ett delbetänkande").
const SOU_CREDITED_TO_DIRECTIVES_INQUIRY =
  /\butredningen\b[^.!?]{0,80}(lämnade|har\s+(?:\S+\s+)?lämnat|hade\s+(?:\S+\s+)?lämnat|överlämnade|har\s+(?:\S+\s+)?överlämnat|hade\s+(?:\S+\s+)?överlämnat)\b[^.!?]{0,40}\p{L}*betänkande/iu;

const IN_FORCE_CLAIM =
  /\btr[äa]dde\s+i\s+kraft|\b(?:har|hade)\s+(?:nu\s+)?trätt\s+i\s+kraft|\bträtt\s+i\s+kraft|\bgäller\s+(?:sedan|från)|\bgäller\s+nu|\bär\s+i\s+kraft|\bi\s+kraft\s+sedan|\bbörjade\s+gälla/i;
/**
 * "Framgår inte att lagen har trätt i kraft" is not a claim that it did. The negated "att" clause ends
 * at a clause boundary (comma, semicolon, colon, dash, or "men"/"och"/"medan"/"utan"), so a second
 * clause that does claim force is still caught; a comma-enclosed relative clause ("lagen, som
 * beslutades i juni, har trätt i kraft") stays inside the negated clause (hemsida-da6).
 */
const NEGATED_IN_FORCE =
  /framgår\s+(?:inte|ej)\s+att(?:,\s*som\s[^,.;:!?–—]*,|(?![,;:–—]|\s-\s|\s(?:men|och|medan|utan)\s)[^.!?])*?(?:i\s+kraft|gäller)|\b(?:inte|ej)\s+(?:ännu\s+)?(?:(?:har|hade)\s+)?(?:trätt\s+i\s+kraft|trädde\s+i\s+kraft|i\s+kraft|gäller)|\bännu\s+inte\s+(?:(?:har|hade)\s+)?(?:trätt\s+)?i\s+kraft|\bännu\s+inte\s+trätt\s+i\s+kraft/gi;

/**
 * A claim that something is absent from the documents. The writer never sees the whole documents, so
 * these claims are unverifiable and most were false (hemsida-6vh: 76 of 113 false, 13 borderline).
 * Even a law's note on what the law lacks does not make them safe: 38 of 47 such claims were false
 * too, because the cited proposition covers the topic in another law. tools/audit-absence-claims.ts
 * greps the real texts for the sentences this finds.
 */
export const ABSENCE_CLAIM =
  /\b(?:gäller|rör|beskriver|beskrivs|innehåller|behandlar|behandlas|tar|tas|redovisar|finns)\s+(?:inte|ej)\b|\bingen\s+finansiering\b|\bvisar\s+inga\s+(?:regler|åtgärder|pengar)\b|\b(?:syns|visas|redovisas)\s+(?:inte|ej)\b|(?:^|\s)(?:är|var)\s+(?:inte|ej)\s+(?:en\s+)?del\s+av\b|lämnas\s+(?:uttryckligen\s+)?utanför|\binte\s+uttryckligen\b|\b(?:gäller|täcker|handlar\s+om)\s+(?:bara|endast|enbart)\b[^.!?]*,\s+(?:inte|ej)\s+(?!ett\s+(?:beslut|förslag)\b)\S|\b(?:berörs|täcks|anges|framgår|nämner|tas\s+upp|omfattas)\s+(?:inte|ej)\b|nämns\s+(?:inte|ej)|ingår\s+(?:inte|ej)|\bsaknas\s+(?:i|det|helt)\b|\b(?:direktivet|uppdraget|utredningen|dokumenten|texten)\s+saknar\b|(?:inte|ej)\s+i\s+dokument/i;

/**
 * "Is (not) set / established" words (hemsida-h6wq): "ingen lägstanivå på 15 timmar är satt" and
 * "något timkrav ... är inte fastställt" claim an absence without any of the verbs listed below.
 */
const SET_PARTICIPLE = String.raw`(?:satt|satts|satta|fastställd|fastställt|fastställda|fastställts|angiven|angivet|angivna|angetts|bestämd|bestämt|bestämda|bestämts|preciserad|preciserat|preciserade|preciserats|reglerad|reglerat|reglerade|reglerats|införd|infört|införda|införts|ställt|ställts|lagfäst|lagfästa|lagfästs)`;
/** The present-tense forms of the same, passive ("sätts") and active ("sätter"). */
const SET_PASSIVE = String.raw`(?:sätts|fastställs|preciseras|ställs|införs|lagfästs)`;
/** Not "ställer sig inte bakom", which is a position and no missing rule. */
const SET_ACTIVE = String.raw`(?:sätter|fastställer|ställer(?!\s+sig)|inför|preciserar|anger|visar)`;
/** `\b` is ASCII-only here, so a word ending is spelled out. */
const WORD_END = String.raw`(?![a-zåäö])`;
/** Up to `n` words inside one clause. */
const words = (n: number) => String.raw`(?:[^\s.,;:!?]+\s+){0,${n}}?`;
/** "Förordar att inget sådant krav införs" says what a document argues for, not what is missing. */
const NOT_ADVOCATED = String.raw`(?<!(?:förorda|förordar|förordade|föreslår|föreslog|vill|ville)\s+att\s+)`;
const SET_ABSENCE = [
  // "ingen/inget/inga <noun phrase> är satt / sätts"
  String.raw`${NOT_ADVOCATED}\b(?:ingen|inget|inga)\s+(?!beslut)${words(8)}(?:(?:är|var|har|hade|blir|blev)\s+${words(2)}${SET_PARTICIPLE}|${SET_PASSIVE})${WORD_END}`,
  // "... är inte fastställt", "har inte satts", "inte lagfäst"; not "inte bara reglerad", and not the
  // status "ännu inte infört" that an in_progress text may state. Accepted trade-off: "något timkrav
  // är ännu inte infört" passes too
  String.raw`\b(?:inte|ej)\s+(?!bara\s)${words(2)}(?!(?<=ännu\s+(?:inte|ej)\s+)infö)${SET_PARTICIPLE}${WORD_END}`,
  // "... fastställs inte", "sätter ingen gräns", "visar inga regler"
  String.raw`\b(?:${SET_PASSIVE}|${SET_ACTIVE})\s+${words(2)}(?:inte|ej|ingen|inget|inga)${WORD_END}(?!\s+(?:beslut|bara))`,
  // "saknar lag i kraft", "saknar egen post"
  String.raw`\bsaknar\s+${words(2)}(?:lag|lagstöd|författning|post|finansiering|i\s+kraft)${WORD_END}`,
  // "förslaget saknar krav"; not "personer som saknar krav på visum"
  String.raw`(?<!\b(?:personer|den|de|dem|barn)\s+som\s+)\bsaknar\s+${words(2)}(?:krav|regel|regler)${WORD_END}`,
];

/**
 * Further phrasings for the Tidö texts (hemsida-6vh): contrast and negation forms ("men inte X",
 * "..., inte X", "täcker inte", "visas inte") that said the same thing in other words. Since
 * hemsida-9ql every text, manifesto ones included, is checked with both patterns.
 */
const TIDO_ABSENCE_EXTRA = new RegExp(
  [
    String.raw`\b(?:omn[äa]mns|n[äa]mns|framg[åa]r|ing[åa]r|behandlas|ber[öo]rs|diskuteras|t[äa]cks|omfattas|regleras|anges|uttrycks|visas|genomf[öo]rs|föreslås|innehålls)\s+(?:[^\s.]+\s+){0,3}(?:inte|ej)\b`,
    String.raw`\b(?:tas|tar|togs|tog)\s+(?:\w+\s+)?inte\s+upp`,
    String.raw`\b(?:täcker|omfattar|gäller|rör|handlar\s+om|behandlar|reglerar|innebär|innehåller|innefattar|avser|berör|visar|ger|genomför|gör|föreslår|riktar\s+sig|syftar)\s+(?:\w+\s+){0,2}?(?:inte|ej)\b`,
    String.raw`\b(?:beskriver|beskrivs|redovisar|redovisas|syns|nämner|finns)\s+(?:inte|ej)\b`,
    String.raw`\b(?:men|dock|däremot|alltså|således|samt|eller|och|eftersom\s+de)\s+(?:\w+\s+)?(?:inte|ej)\b`,
    String.raw`,\s*(?:inte|ej)\b`,
    String.raw`\b(?:inte|ej)\s+(?:heller|särskilt|alls|här|närmare|tydligt|uttryckligen|direkt)\b`,
    String.raw`\b(?:föreslår|innehåller|innebär|ger|innefattar|innehöll)\s+(?:\w+\s+)?(?:ingen|inget|inga)\b`,
    String.raw`\bvarken\b`,
    String.raw`\b(?:föreslog|innehöll|innebar|gav|tog|visade|täckte|omfattade|rörde|gällde|behandlade)\s+(?:\w+\s+)?(?:ingen|inget|inga|inte|ej)\b`,
    String.raw`\bsaknas\b`,
    String.raw`\b(?:dokument(?:en|et)?|lag(?:en|ar|arna)?|förslag(?:et|en)?|texten|propositionen|utredningen|direktivet|uppdraget|beslut(?:et|en)?|betänkandet|promemorian)\s+saknar\b`,
    String.raw`\b(?:finns|fanns)\s+(?:inget|ingen|inga)\b`,
    String.raw`\b(?:inte|ej)\s+(?:[^\s.]+\s+){0,2}i\s+(?:de\s+)?(?:[^\s.]+\s+)?dokument`,
    String.raw`\bn[åa]gon\s+(?:[^\s.]+\s+){1,4}(?:g[öo]rs|finns|n[äa]mns|anges|tills[äa]tts|f[öo]resl[åa]s|framg[åa]r)\s+(?:inte|ej)\b`,
    String.raw`\binget\s+i\s+(?:det|dem|den|dokumentet|dokumenten|direktivet)\b`,
    String.raw`(?:^|\s)(?:[äa]r|var)\s+(?:inget|ingen|inga)\s+(?!beslut)`,
    ...SET_ABSENCE,
  ].join('|'),
  'i',
);

/** The sentences of `text` that make an absence claim (the strict Tidö rule). */
export function absenceSentences(text: string): string[] {
  // "Dokumenten visar förslag, inget beslut" says what the listed documents show; it stays allowed.
  const noDecision = /,?\s*(?:och\s+)?(?:(?:inte|ej)\s+(?:något|ett)\s+beslut|inget\s+beslut)/gi;
  // Likewise "dokumenten visar ingen kopplad författning", the premise the in_progress prompt states.
  // Only as a whole statement: "visar ingen författning om <topic>" is an absence claim.
  const noLinkedLaw =
    /(?<=\bvisar\s+)ingen\s+(?:(?:kopplad|antagen|ändrad)(?:\s+eller\s+(?:kopplad|antagen|ändrad))?\s+)?(?:författning|lag)(?:\s+(?:som\s+är\s+)?kopplad\s+till\s+löftet)?(?=\s*(?:[.,;!?]|$|eller\s+(?:något|ett)\s+beslut\b))/gi;
  // The start date of a law issued without one, which the text must state on an ended term
  // (hemsida-29jr, `LAW_INSTRUCTIONS.*_unset`): a fact about the law, not about the documents.
  const unsetStart =
    /,?\s*(?:men\s+)?(?:regeringen\s+har\s+(?:ännu\s+)?inte\s+bestämt|det\s+är\s+(?:ännu\s+)?inte\s+bestämt)\s+när\s+(?:den|de|lagen|lagarna)\s+ska\s+träda\s+i\s+kraft/gi;
  return text
    .split(/(?<=[.!?])\s+/)
    .map((x) => x.replace(noDecision, ''))
    .map((x) => x.replace(noLinkedLaw, ''))
    .map((x) => x.replace(unsetStart, ''))
    .filter((x) => ABSENCE_CLAIM.test(x) || TIDO_ABSENCE_EXTRA.test(x));
}

/** The reasoning prompt (promise and documents) is itself about AI, so the text may say the word. */
const AI_SUBJECT =
  /(?<![\p{L}])AI(?![\p{L}])|[Aa]rtificiell\p{L}*\s+[Ii]ntelligens|[Aa]rtificial\s+[Ii]ntelligence/u;

/**
 * The text speaking of its own author. Rejected even when the subject is AI, where a bare "AI" or
 * "AI-modell" may be what the documents describe.
 */
const AI_SELF_REFERENCE =
  /(?<![\p{L}])(?:skriven|skrivet|gjord|gjort|sammanfattad|bedömd|bedömt|framtagen|genererad|skapad|författad)\s+av\s+(?:en\s+)?AI(?:-(?:språk)?modell|-assistent)?(?![\p{L}-])|(?<![\p{L}])AI-(?:(?:baserad|genererad)\s+)?bedömning|(?:^|[.!?]\s+)Som\s+(?:en\s+)?AI(?:-(?:språk)?modell|-assistent)?(?![\p{L}-])/iu;

/** Words for the writer or the text itself; with "AI" in the same sentence it is a self-reference. */
const WRITER_OR_TEXT =
  /(?<![\p{L}])(?:jag|mig|min|texten|motiveringen|sammanfattningen|bedömningen)(?![\p{L}])/iu;

function refersToItselfAsAi(text: string): boolean {
  return (
    AI_SELF_REFERENCE.test(text) ||
    text
      .split(/(?<=[.!?])\s+/)
      .some((s) => /(?<![\p{L}])AI(?![\p{L}])/u.test(s) && WRITER_OR_TEXT.test(s))
  );
}

/**
 * Rejects text that name-drops documents or breaks the rules the prompt sets. `lawInForce` says that
 * an SFS item with an in-force date on or before today is among the evidence; only then may the text
 * say that something is or became in force.
 *
 * `completeThrough` (hemsida-5n3) must mirror the date the job's own `reasoningInstructions` call
 * was given, if any: only then does a sentence naming "riksdagens register" count as an allowed
 * claim that no decision was found, alongside the existing "about the listed documents" carve-out —
 * and even then, only a sentence that IS, in its entirety (not merely contains
 * somewhere), the exact construction the prompt's own exception text licenses — "inget beslut har
 * hittats i riksdagens register (fram) till (och med) den <completeThrough date>", optionally followed
 * by closing punctuation and nothing else. `foundInRegisterThrough` anchors the match to the whole
 * sentence (`^...$`) specifically so a sentence that rides an extra, unlicensed clause alongside the
 * licensed one — a negated "inte ... hittats", a second false claim after the date ("... och inget
 * beslut kommer"), or an unrelated claim tacked on ("... och regeringen har övergett löftet") — fails
 * the anchor and falls through to `NO_DECISION_NOUN`/`NOT_DECIDED_CLAIM` below exactly as an ordinary
 * unlicensed "no decision" sentence would. A sentence that names "riksdagens
 * register" without "hittats", or with "hittats" but no date, must still be rejected — the carve-out
 * is for the specific sentence the prompt licensed, not for any mention of the register. Defaults to
 * `undefined`, so every existing caller (and every cached text written before this parameter existed)
 * keeps the exact same, stricter behaviour.
 *
 * `prompt` (hemsida-nrpw) is the job's own reasoning prompt. When it is about AI, the text may
 * mention AI as a subject; a reference to its own author is still rejected. Without it, any "AI" is.
 */
export function reasoningProblems(
  text: string,
  designations: readonly string[],
  lawInForce = false,
  coverage?: 'unconfirmed_full' | 'partial',
  inquiry = false,
  nonLegislative = false,
  souVerifiedFromDir = false,
  completeThrough?: string,
  prompt?: string,
): string[] {
  const problems: string[] = [];
  // Every accepted text is read back from the cache through reasoningSchema (hemsida-974o).
  if (text.length < reasoningSchema.shape.reasoning.minLength!) problems.push('too short');
  // No text may claim absence (hemsida-6vh); manifesto texts used a narrower rule until hemsida-9ql.
  if (absenceSentences(text).length > 0) problems.push('makes an absence claim');
  if (inquiry) {
    // A directive-based verdict has no law behind it.
    // Describing what the directive asks the inquiry to propose is fine; saying a law or a decision exists is not.
    if (
      /\blag(?:en|ar|arna)?\s+(?:har\s+)?(?:beslutats|antagits|börjat|trätt|träder|gäller|införts)|riksdagen\s+(?:har\s+)?beslut|\bi\s+kraft\b|ledde\s+till\s+(?:en\s+)?(?:nya?\s+)?(?:lag|beslut|lagstift)/i.test(
        text,
      )
    )
      problems.push('talks about a law or a Riksdag decision in an inquiry text');
    // hemsida-qgc: crediting a betänkande (SOU) to "the inquiry" the directive appointed is only
    // sometimes true; without a verified link, say so with an indefinite "en utredning" instead.
    if (!souVerifiedFromDir && SOU_CREDITED_TO_DIRECTIVES_INQUIRY.test(text))
      problems.push(
        'credits the betänkande (SOU) to the directive’s inquiry without a verified link',
      );
  }
  if (/anteckning|lagtextutdrag|textutdrag/i.test(text)) problems.push('uses an internal term');
  if (/visade\s+lagtext|avkortad|avkortat|brottskatalog-urval|citatet\s+är/i.test(text))
    problems.push('describes the tool input (shown text, truncation) instead of the law');
  if (coverage === 'unconfirmed_full' || coverage === 'partial') {
    if (
      /(?:täcker|genomför|omfattar)\s+(?:hela|fullt ut|helt)\b|\bhela\s+löftet|\bi\s+sin\s+helhet|\blöftet\s+som\s+helhet\b/i.test(
        text,
      )
    )
      problems.push('claims full coverage');
  }
  if (
    coverage === 'unconfirmed_full' &&
    !/obekräftad|obekräftat|(?:inte|ej)\s+bekräftat|bekräftas\s+(?:inte|ej)/i.test(text)
  )
    problems.push('must say the coverage is unconfirmed');
  for (const d of designations) if (text.includes(d)) problems.push(`names ${d}`);
  if (/\b(Prop\.|Bet\.|SOU|Dir\.|Ds)\s?\d{4}/.test(text)) problems.push('names a designation');
  if (/\bSFS\s?\d{4}:\d+/.test(text)) problems.push('names an SFS designation');
  if (
    !lawInForce &&
    text.split(/(?<=[.!?])\s+/).some((x) => IN_FORCE_CLAIM.test(x.replace(NEGATED_IN_FORCE, '')))
  )
    problems.push('claims a law is in force');
  if (refersToItselfAsAi(text) || (/\bAI\b|AI-modell/.test(text) && !AI_SUBJECT.test(prompt ?? '')))
    problems.push('mentions AI');
  if (/fler dokument|kan finnas/i.test(text)) problems.push('adds a completeness caveat');
  if (STILL_PENDING_CLAIM.test(text)) problems.push('claims something is still being prepared');
  // The model only sees linked documents, so it cannot know that nothing else was decided or proposed.
  // A sentence that is explicitly about the listed documents may say they show no decision; once the
  // whole register is searched and linked through a known date (hemsida-5n3), a sentence that instead
  // IS, in its entirety, the EXACT construction the prompt's own exception licenses — not merely a
  // sentence that mentions "riksdagens register", "hittats" and the date somewhere — is allowed to say
  // the same thing about it. Anchoring to the whole sentence (rather than testing presence of the
  // three tokens anywhere in it) is what rejects a sentence that smuggles in an
  // extra, unlicensed clause alongside the licensed one: a negation ("... inte har hittats ..."), a
  // second false claim riding along after the date, or an unrelated claim tacked on with "och". Any of
  // those leave content outside the anchored match, so the sentence falls through to the ordinary
  // NO_DECISION_NOUN/NOT_DECIDED_CLAIM rejection below just like any other unlicensed "no decision"
  // sentence.
  const aboutListedDocuments = /\bdokument(en|et)?\b/i;
  const foundInRegisterThrough = (sentence: string): boolean => {
    if (completeThrough === undefined) return false;
    const escapedDate = completeThrough.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const licensedSentence = new RegExp(
      `^\\s*inget\\s+beslut\\s+har\\s+hittats\\s+i\\s+riksdagens\\s+register\\s+(?:fram\\s+)?till\\s+(?:och\\s+med\\s+)?den\\s+${escapedDate}\\s*[.!?]?\\s*$`,
      'i',
    );
    return licensedSentence.test(sentence);
  };
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    // "har ännu inte trätt i kraft" is how a decided law that starts later is described.
    const claim = sentence
      .replace(MANDATE_CLAUSE, '$1')
      .replace(/\bhar\s+ännu\s+inte\s+trätt\s+i\s+kraft/gi, '');
    if (NOT_DECIDED_CLAIM.test(claim)) {
      problems.push('claims something was not decided or proposed');
      break;
    }
    if (
      NO_DECISION_NOUN.test(sentence) &&
      !aboutListedDocuments.test(sentence) &&
      !foundInRegisterThrough(sentence)
    ) {
      problems.push('claims there is no decision');
      break;
    }
  }
  // Only for a prompt that lists a betänkande: a decision month must be one of the known dates.
  const decisionDates = [
    ...(prompt ?? '').matchAll(new RegExp(`${BET_DECIDED_LABEL} (\\d{4}-\\d{2}-\\d{2})`, 'g')),
  ].map((m) => m[1]!);
  if (
    (decisionDates.length > 0 || prompt?.includes(BET_UNKNOWN_LABEL)) &&
    wrongDecisionMonths(text, decisionDates).length > 0
  )
    problems.push('states a Riksdag decision month that no known decision date supports');
  if (text.length > 600) problems.push('too long');
  return problems;
}

/**
 * Whether a job's cached text (already read from disk by the caller, or `undefined` when there is
 * none) is still usable: present and passing the CURRENT validator. The single source of truth for
 * "does this job still need a request" — `tools/write-reasoning.ts` uses it to build the job list
 * (only promises with no usable cache entry get a request) and tests use the same function to prove
 * that an interrupted run's rerun sends nothing for promises already written, rather than
 * reimplementing the check.
 */
export function isReasoningCached(
  cachedText: string | undefined,
  job: Pick<
    ReasoningJob,
    | 'designations'
    | 'lawInForce'
    | 'coverage'
    | 'inquiry'
    | 'nonLegislative'
    | 'souVerifiedFromDir'
    | 'completeThrough'
    | 'prompt'
  >,
): boolean {
  return (
    cachedText !== undefined &&
    reasoningProblems(
      cachedText,
      job.designations,
      job.lawInForce,
      job.coverage,
      job.inquiry,
      job.nonLegislative,
      job.souVerifiedFromDir,
      job.completeThrough,
      job.prompt,
    ).length === 0
  );
}

// ---- judges (hemsida-4np.21.6) ----

/**
 * A produced text failed schema validation; the caller retries, same as a rule violation. On the
 * `api` path the request was still billed (the Messages API returns real usage even when its tool
 * call doesn't parse), so `cost_usd` carries that real cost and `runReasoningJobs` must still count it
 * against `--max-cost` — otherwise a judge that always returns invalid output is free to call
 * forever, undetected by the budget guard. `undefined` for the `claude` path, which has no per-call
 * bill.
 */
export class InvalidReasoningOutput extends Error {
  cost_usd?: number;
  constructor(message: string, cost_usd?: number) {
    super(message);
    this.cost_usd = cost_usd;
  }
}

export interface ReasoningJudgeResult {
  reasoning: string;
  /** Real cost from token usage (the `api` judge); undefined for the free subscription login. */
  cost_usd?: number;
}
export interface ReasoningJudge {
  kind: string;
  write(prompt: string, instructions: string): Promise<ReasoningJudgeResult>;
}

/** Agent SDK on the local Claude Code login (a subscription), not a billed API key. The original path. */
export function createClaudeReasoningJudge(model: string): ReasoningJudge {
  return {
    kind: 'claude',
    async write(prompt, instructions) {
      for await (const message of isolatedQuery({
        prompt,
        options: {
          model,
          maxTurns: CLAUDE_MAX_TURNS, // room for the SDK to retry structured output (see scorer.ts)
          thinking: { type: 'disabled' },
          systemPrompt: instructions,
          outputFormat: { type: 'json_schema', schema: REASONING_JSON_SCHEMA },
        },
      })) {
        if (message.type !== 'result') continue;
        if (message.subtype !== 'success' || message.is_error) {
          throw new Error(
            `claude: ${message.subtype} ${String((message as { result?: string }).result ?? '')}`,
          );
        }
        const parsed = reasoningSchema.safeParse(message.structured_output);
        if (!parsed.success) {
          throw new InvalidReasoningOutput(
            `claude: structured_output does not match the schema: ${parsed.error.message}`,
          );
        }
        return { reasoning: parsed.data.reasoning };
      }
      throw new Error('claude: query() ended without a result message');
    },
  };
}

/**
 * Pull the reasoning text out of a Messages API response. `tool_choice` is `auto` (forcing a tool call
 * is no longer supported on current models), so the model is not guaranteed to call `reasoning` — the
 * prompt instructs it to, but a response with no matching `tool_use` block is possible and must fail
 * clearly rather than parse `undefined` into a confusing zod error.
 */
export function parseApiReasoning(
  message: {
    content: Array<{ type: string; name?: string; input?: unknown }>;
    usage: {
      input_tokens: number;
      output_tokens: number;
      cache_read_input_tokens?: number | null;
      cache_creation_input_tokens?: number | null;
    };
  },
  model: string,
): ReasoningJudgeResult {
  const block = message.content.find((b) => b.type === 'tool_use' && b.name === 'reasoning');
  if (!block) {
    // The response was still billed for its real usage even though no tool was called.
    throw new InvalidReasoningOutput(
      'api: the model did not call the `reasoning` tool (no matching tool_use block in the response)',
      costUsdFromUsage(model, message.usage),
    );
  }
  const parsed = reasoningSchema.safeParse(block.input);
  if (!parsed.success) {
    // The response was still billed for its real usage even though the tool call didn't parse.
    throw new InvalidReasoningOutput(
      `api: no valid reasoning text in the response: ${parsed.error.message}`,
      costUsdFromUsage(model, message.usage),
    );
  }
  return { reasoning: parsed.data.reasoning, cost_usd: costUsdFromUsage(model, message.usage) };
}

/**
 * Billed Messages API (needs ANTHROPIC_API_KEY, gated behind `assertCiApiBilling`). Same prompt and
 * output validator as the subscription path above — only the transport and billing differ. Cost is
 * computed from the response's real token usage at the per-model price table in `api-billing.ts`, so
 * `--max-cost` caps real spend rather than an estimate.
 */
export function createApiReasoningJudge(model: string, client?: Anthropic): ReasoningJudge {
  return {
    kind: 'api',
    async write(prompt, instructions) {
      const response = await (client ??= createClient()).messages.create({
        model,
        max_tokens: REASONING_MAX_OUTPUT_TOKENS,
        system: `${instructions}\n\nAlways call the \`reasoning\` tool with your answer; never reply with plain text.`,
        tools: [
          {
            name: 'reasoning',
            description: 'Record the written reasoning text for this verdict.',
            input_schema: REASONING_JSON_SCHEMA as unknown as Anthropic.Tool.InputSchema,
            strict: true,
          },
        ],
        tool_choice: { type: 'auto' },
        messages: [{ role: 'user', content: prompt }],
      });
      return parseApiReasoning(response, model);
    },
  };
}

/**
 * Deterministic offline judge for `--judge fake` smoke runs (hemsida-hmf2, closing the gap that used
 * to make `tools/riksdag-incremental.ts --fake` skip write-reasoning entirely): no network, no
 * credentials, no cost. Returns a short, rule-compliant sentence for an ordinary job, so a fixture's
 * "good" promises get real reasoning under `--fake` exactly as link.ts/judge-sfs.ts's own fake judges
 * do. A prompt carrying the sentinel `FAKE_REASONING_FORCE_INVALID` — set by a test fixture through
 * the promise's own title/description, which flows straight into the prompt — instead gets a text
 * that `reasoningProblems` always rejects (an absence claim), so a fixture can deterministically drive
 * one job to "validator exhausted after 4 attempts, keeps the placeholder" (`incomplete`) while other
 * jobs in the same run succeed, the same mix the bead's motivating CI run hit for real.
 */
export function createFakeReasoningJudge(): ReasoningJudge {
  return {
    kind: 'fake',
    async write(prompt) {
      if (prompt.includes('FAKE_REASONING_FORCE_INVALID')) {
        return { reasoning: 'Inga beslut har fattats om detta.' };
      }
      // "Detta är obekräftat så här dags." also satisfies the stricter rule for an `unconfirmed_full`
      // coverage promise (a law judged `full` at low confidence: `in_progress`, not yet `fulfilled`) —
      // harmless to include unconditionally, since nothing forbids it for an ordinary promise.
      return {
        reasoning:
          'Regeringen har arbetat vidare med frågan under den aktuella perioden. Detta är obekräftat så här dags.',
      };
    },
  };
}

/**
 * `claude` (default): the local subscription login; refuses to run with ANTHROPIC_API_KEY/
 * ANTHROPIC_AUTH_TOKEN set, exactly as before this bead. `api`: the billed Messages API, only behind
 * `assertCiApiBilling` (see `tools/lib/api-billing.ts` and `docs/riksdag-linking.md`), and only for a
 * model with a price-table entry, checked before any request is sent. `fake`: the offline judge above,
 * for tests and `--fake` smoke runs only.
 */
export function createReasoningJudge(
  kind: string,
  model: string,
  env: Record<string, string | undefined> = process.env,
  opts: { ciApiBilling?: boolean } = {},
): ReasoningJudge {
  if (kind === 'claude') {
    if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) {
      throw new Error(
        'ANTHROPIC_API_KEY/ANTHROPIC_AUTH_TOKEN is set; unset it to use the subscription login',
      );
    }
    return createClaudeReasoningJudge(model);
  }
  if (kind === 'api') {
    assertCiApiBilling({ flag: opts.ciApiBilling ?? false, env });
    // Fail fast on an unpriced model before any request is sent, so --max-cost never misses real spend.
    priceForModel(model);
    return createApiReasoningJudge(model);
  }
  if (kind === 'fake') return createFakeReasoningJudge();
  throw new Error(`unknown judge kind: ${kind}`);
}

/**
 * Pre-send cost estimate used to size the budget guard before a request is answered. Uses the
 * model's real per-token price from `api-billing.ts`'s table when the model is listed there (the
 * `api` judge always is, since `createReasoningJudge` fails fast on an unpriced model); falls back to
 * a flat, deliberately high guess ($3/$15 per MTok, matching `tools/lib/sfs-judge.ts`'s
 * `estimateCostUsd`) for a `claude`-kind model the table does not list (an Agent SDK alias such as
 * `sonnet` rather than a Messages API model id). The subscription judge has no real per-token invoice
 * at all, so for it this estimate also stands in for actual spend in `runReasoningJobs` below —
 * otherwise `--max-cost` would never accumulate anything on that path and could only ever trip on a
 * single job whose own estimate exceeds the whole cap.
 *
 * Output tokens are sized at `REASONING_MAX_OUTPUT_TOKENS` — the WORST case, i.e. the full
 * `max_tokens` the `api` judge actually sends, not a short/typical-output guess (hemsida-8b2j). A
 * truncated response is billed for all of `max_tokens`, so a short-output estimate under-reserves:
 * `runReasoningJobs`'s `inflight` reservation (estimate in, real/estimated cost out) is sized on this
 * value for every in-flight request, so several concurrent truncated responses can never together push
 * real spend past `--max-cost` before the guard sees it. The previous 400-token guess reflected a
 * typical (non-truncated) response and left a gap `--max-cost` could not see under concurrency (the
 * motivating probe: concurrency 4, $0.10 cap, $0.1299 actually spent over 8 calls).
 */
export function estimateReasoningCostUsd(
  model: string,
  prompt: string,
  instructions: string,
): number {
  let inputPerMTok = 3;
  let outputPerMTok = 15;
  try {
    const price = priceForModel(model);
    inputPerMTok = price.inputPerMTok;
    outputPerMTok = price.outputPerMTok;
  } catch {
    // Unpriced model on the claude path: keep the flat fallback above.
  }
  return (
    1.5 *
    (((prompt.length + instructions.length) / 3) * (inputPerMTok / 1e6) +
      REASONING_MAX_OUTPUT_TOKENS * (outputPerMTok / 1e6))
  );
}

export interface ReasoningJob {
  key: string;
  model: string;
  prompt: string;
  instructions: string;
  designations: readonly string[];
  lawInForce: boolean;
  coverage?: 'unconfirmed_full' | 'partial' | undefined;
  inquiry: boolean;
  nonLegislative: boolean;
  /** See `ReasoningJobFlags.souVerifiedFromDir`; defaults to `false` when omitted. */
  souVerifiedFromDir?: boolean;
  /**
   * Must be the EXACT date this job's own `instructions` were built with (via
   * `reasoningInstructions`'s `completeThrough` parameter), if any, or the validator would accept a
   * claim the instructions never licensed. Defaults to `undefined` when omitted.
   */
  completeThrough?: string;
}

export interface ReasoningRunSummary {
  /** `incomplete`: some jobs never produced a usable text (validator exhausted or a request error). */
  status: 'complete' | 'incomplete' | 'budget_exceeded';
  error?: string;
  total: number;
  sent: number;
  skipped: number;
  cost_usd: number;
}

/**
 * Runs each job through the judge with a concurrency limit and an overall `--max-cost` guard,
 * applying the SAME retry logic the subscription path has always used: up to 4 attempts, each
 * checked with `reasoningProblems` (the existing validator), an invalid/rejected attempt is retried,
 * and a job that still fails after 4 attempts is skipped (its placeholder stays).
 *
 * The budget is checked before EVERY attempt, not just the job's first one: a job that needs several
 * retries must not be able to run the cap over by making requests `--max-cost` never got to see.
 * `cost_usd` accumulates the judge's real per-call cost when it reports one (the `api` judge, from
 * token usage), or the same pre-send estimate used for the guard when it does not (the `claude` judge
 * has no per-token invoice) — so `--max-cost` also does something useful on the subscription path,
 * rather than only ever tripping when a single job's own estimate exceeds the whole cap.
 *
 * One job's hard error (a request that fails outright, not just an invalid/rejected text) is isolated:
 * it is logged and the job is counted as skipped, but every other job still runs, exactly as the
 * previous code did (`catch` around one `write(job)` call, loop continues) — a single bad promise
 * must never block the whole batch. Transient capacity errors (429/529/5xx) are not retried again
 * here: `tools/lib/claude.ts`'s `createClient` (the `api` judge) and the Agent SDK's own client (the
 * `claude` judge) already retry those with backoff before an error would reach this function, so by
 * the time one does, retrying it again locally would not help.
 *
 * Per-item recovery (hemsida-4np.21.6): `writeCache` is called the moment a job's text passes the
 * validator, before the worker moves to its next job — exactly the behaviour the current code already
 * had (`writeJsonAtomic` right after a successful attempt). Combined with the caller only ever
 * building `jobs` from promises whose cache entry is missing or unusable, an interrupted run loses at
 * most the one request that was in flight: a rerun skips every job already cached and sends nothing
 * for it. This already satisfies the resumability requirement without `tools/lib/resume.ts`'s cursor
 * file, because the content-addressed cache IS the cursor here.
 */
export async function runReasoningJobs(
  jobs: readonly ReasoningJob[],
  opts: {
    judge: ReasoningJudge;
    concurrency?: number;
    /** Overall cap for this invocation; omitted means unlimited. */
    maxCostUsd?: number;
    writeCache: (key: string, reasoning: string) => void;
    onSpend?: (costUsd: number) => void;
    onProgress?: (done: number, total: number) => void;
  },
): Promise<ReasoningRunSummary> {
  const s: ReasoningRunSummary = {
    status: 'complete',
    total: jobs.length,
    sent: 0,
    skipped: 0,
    cost_usd: 0,
  };
  const maxCost = opts.maxCostUsd ?? Infinity;
  let next = 0;
  let inflight = 0;
  let budgetExceeded = false;
  async function worker(): Promise<void> {
    while (!budgetExceeded && next < jobs.length) {
      const job = jobs[next++]!;
      let written = false;
      for (let attempt = 1; attempt <= 4 && !written && !budgetExceeded; attempt++) {
        const estimate = estimateReasoningCostUsd(job.model, job.prompt, job.instructions);
        if (s.cost_usd + inflight + estimate > maxCost) {
          budgetExceeded = true;
          s.status = 'budget_exceeded';
          s.error =
            `budget_exceeded: spent $${s.cost_usd.toFixed(4)}, next request estimated ` +
            `$${estimate.toFixed(4)}, cap $${maxCost}; already-written texts are cached, re-run to resume`;
          break;
        }
        inflight += estimate;
        try {
          let result: ReasoningJudgeResult;
          try {
            result = await opts.judge.write(job.prompt, job.instructions);
          } catch (err) {
            if (err instanceof InvalidReasoningOutput) {
              // The api path still billed for this response's real usage even though its tool call
              // didn't parse; count it, or a judge that always returns invalid output would make
              // unlimited billed requests undetected by --max-cost.
              s.cost_usd += err.cost_usd ?? estimate;
              opts.onSpend?.(s.cost_usd);
              console.error(
                `${job.key}: attempt ${attempt} produced invalid output: ${err.message}`,
              );
              continue;
            }
            // A hard error on this one job (not a rule violation) must not lose the others.
            console.error(
              `${job.key}: attempt ${attempt} failed: ${err instanceof Error ? err.message : String(err)}`,
            );
            break;
          }
          s.cost_usd += result.cost_usd ?? estimate;
          opts.onSpend?.(s.cost_usd);
          const problems = reasoningProblems(
            result.reasoning,
            job.designations,
            job.lawInForce,
            job.coverage,
            job.inquiry,
            job.nonLegislative,
            job.souVerifiedFromDir,
            job.completeThrough,
            job.prompt,
          );
          if (problems.length === 0) {
            opts.writeCache(job.key, result.reasoning);
            written = true;
            s.sent++;
          } else {
            console.error(`${job.key}: attempt ${attempt} rejected (${problems.join(', ')})`);
          }
        } finally {
          inflight -= estimate;
        }
      }
      if (!written && !budgetExceeded) {
        s.skipped++;
        console.error(`${job.key}: gave up, keeping the placeholder`);
      }
      if (!budgetExceeded) opts.onProgress?.(s.sent + s.skipped, s.total);
    }
  }
  const n = Math.max(1, Math.min(opts.concurrency ?? 4, jobs.length || 1));
  await Promise.all(Array.from({ length: n }, () => worker()));
  if (s.skipped > 0 && s.status === 'complete') {
    s.status = 'incomplete';
    s.error = `${s.skipped} job(s) did not produce a usable text (validator exhausted or a request error); their placeholder stays`;
  }
  return s;
}
