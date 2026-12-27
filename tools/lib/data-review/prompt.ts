/**
 * System prompt for the billed review judge (epic hemsida-bss6, design D-3): the reviewer role, the
 * verdict rules loaded verbatim from `docs/data-model.md` at runtime, and a fixed checklist of PR
 * #326's failure categories. Nothing here is re-typed from the rules doc — a rules change is picked
 * up on the next run (and busts the review cache, via `rulesHash`) without touching this file.
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { NO_CREDENTIALS_RULE, UNTRUSTED_DATA_RULE } from '../submission/untrusted.ts';
import { renderReviewContext, type ReviewContext } from './context.ts';

/**
 * Bumped whenever the prompt's *structure* changes (system role text, checklist, output
 * instructions) in a way that could change the judge's answer — not when `docs/data-model.md`'s
 * text changes, which `rulesHash` already tracks on its own. Part of the review cache key (design
 * D-5) so a prompt change invalidates cached reviews even if the rules text is untouched.
 *
 * Bumped to 2 (review on hemsida-nfdp, blocking finding #5): adds `UNTRUSTED_DATA_RULE` and
 * `NO_CREDENTIALS_RULE` (`../submission/untrusted.ts`) to the system prompt below, the same two
 * sentences every submission judge's prompt already carries. This reviewer reads fetched Riksdag
 * document text and PR comment/diff content, exactly the kind of text those two rules exist to
 * cover, and it is reused as-is by `tools/review-data-pr.ts` for the submission pipeline's own
 * independent review pass (`submission-review.yml`'s "Run the independent review" step) as well
 * as by the non-submission `riksdag-incremental`/`riksdag-review.yml` pipeline -- the bump
 * busts the review cache for BOTH, which is accepted here as a one-time cost for closing a real
 * gap, not a free text change.
 *
 * Bumped to 3 (hemsida-u73m, discovered-from the PR #326 eval, hemsida-bss6.4): sharpens the
 * `evidence_mismatch` checklist entry with an explicit "specific measure vs. same general topic"
 * framing and one worked example pair. An earlier version of this change (reverted after a
 * code-reviewer round on this bead's own PR) took its worked example from the fixture's real SOU
 * 2026:68-backed "civil defence" cluster — which made the fix circular: the prompt was effectively
 * handed the answer to the one test case it needed to get right, so the eval's reported recall gain
 * was not trustworthy evidence the principle generalizes. The worked example below is instead a
 * wholly INVENTED pair (school-library staffing vs. a general school-renovation budget line; bus
 * lanes vs. general traffic-flow measures) that shares no vocabulary or subject matter with any real
 * promise or document in the fixture, so it illustrates the principle without being able to leak the
 * fixture's own answer. Re-run against the fixture (`tools/eval-data-review.ts`) after any further
 * change to this checklist entry: see `tools/data-review-eval/pr326/README.md`'s
 * "hemsida-u73m" section for the real (non-circular) before/after judge-only numbers.
 *
 * Bumped to 4 (hemsida-fu6g): the pipeline may now set `broken` itself (the contrary-decision
 * check), so the checklist gains `unsupported_broken`, a strict test of every new `broken`.
 * Bumped to 5 (hemsida-jpgr): the review context now carries the head's current Klart / Återstår /
 * Motverkar lists (`./context.ts`'s `reviewProgress`), which the incremental pipeline writes for the
 * promises it changes, and the checklist gets a `progress_line` entry with the line rules from
 * docs/data-model.md ("`progress` (Klart / Återstår / Motverkar)") and the starting-point rule.
 */
export const REVIEW_TEMPLATE_VERSION = 5;

const START_HEADING = '#### Evidence constraints on the verdict';
const END_HEADING = '#### Documents that work against a promise ("Motverkar")';

/**
 * The verdict rules, verbatim, from `#### Evidence constraints on the verdict` through the end of
 * `#### Documents that work against a promise ("Motverkar")` (design D-3). Throws a clear error if
 * either heading is missing, rather than silently reviewing against an empty or truncated rules
 * text — a renamed heading in `docs/data-model.md` must break this loudly, not quietly ship a
 * reviewer that knows nothing.
 */
export function extractVerdictRules(markdown: string): string {
  const headingRe = /^#{2,6}\s.*$/gm;
  const headings: { index: number; text: string }[] = [];
  for (const m of markdown.matchAll(headingRe)) headings.push({ index: m.index, text: m[0] });
  const startIdx = headings.findIndex((h) => h.text === START_HEADING);
  if (startIdx < 0) {
    throw new Error(
      `docs/data-model.md: heading "${START_HEADING}" not found; the data-PR review prompt (design D-3) ` +
        'loads the verdict rules from this exact heading — update tools/lib/data-review/prompt.ts if it moved',
    );
  }
  const endHeadingIdx = headings.findIndex((h) => h.text === END_HEADING);
  if (endHeadingIdx < 0) {
    throw new Error(
      `docs/data-model.md: heading "${END_HEADING}" not found; the data-PR review prompt (design D-3) ` +
        'loads the verdict rules up to and including this exact heading’s section',
    );
  }
  const after = headings[endHeadingIdx + 1];
  const endPos = after ? after.index : markdown.length;
  return markdown.slice(headings[startIdx]!.index, endPos).trim();
}

/** Reads and extracts the verdict rules from the repo's `docs/data-model.md`. */
export function loadVerdictRules(root: string): string {
  return extractVerdictRules(readFileSync(resolve(root, 'docs/data-model.md'), 'utf8'));
}

/** Sha256 hex of the exact rules text, part of the review cache key (design D-3, D-5). */
export function rulesHash(rulesText: string): string {
  return createHash('sha256').update(rulesText).digest('hex');
}

const REVIEWER_ROLE = `Du granskar en automatiskt satt bedömning (verdict) och dess belägg (evidence) för ett svenskt vallöfte, mot de regler som följer nedan. Detta är en DATAGRANSKNING, inte en kodgranskning: din uppgift är att avgöra om löftets bedömning och motivering kan försvaras utifrån de citerade dokumenten och reglerna, inte att läsa någon kod.

Du får: löftet, bedömningen före och efter denna körning (base/head), motiveringen, en diff av belägg, i förekommande fall listorna Klart / Återstår / Motverkar som visas på löftessidan, och för varje NYTT riksdagsdokument ett utdrag ur dess förarbetstext (tier-1) samt utvalda fulltextpassager som matchar motiveringens påståenden. Alla förkortningar (dir, sou, ds, prop, bet, sfs, mot, skr) förklaras i reglerna nedan.`;

const CHECKLIST = `Checklista (kategorier från PR #326:s granskning, en för granskningsfel som faktiskt inträffat i detta projekt):

- **planned_not_decided**: en bet-handling som citeras som ett beslut men vars dokumentstatus saknar en rdbeslut-anteckning (ännu bara "planerat", inte beslutad av riksdagen).
- **continuing_budget_line**: en befordran som bara vilar på ett enda kapitel av budgetpropositionen (Prop. <rm>:1); en fortsatt anslagsnivå utan ny eller ändrad åtgärd som motsvarar löftet är inte framsteg.
- **budget_direction_contradicts**: en budgetändring (t.ex. en sänkning) som går i motsatt riktning mot vad löftet efterfrågar, citerad som stöd för framsteg.
- **outcome_type_rule**: ett "outcome"-löfte befordrat till en framstegsbedömning utan statistic-belägg (riksdagsdokument ensamma räcker inte för den löftestypen).
- **unit_error**: ett belopp som ser ut som "1,445 miljoner" där "," är decimaltecken på svenska (kan vara 1000 gånger för litet jämfört med källan).
- **false_absence_claim**: motiveringen påstår att något "inte nämns" / "saknas" / "framgår inte" i ett citerat dokument, men fulltexten (passagerna nedan) visar att det faktiskt tas upp.
- **false_decision_claim**: motiveringen påstår att riksdagen "fattat beslut" eller "sagt ja" utan att något belägg faktiskt är en beslutad bet eller en sfs.
- **evidence_mismatch**: det citerade belägget handlar inte egentligen om löftet det är kopplat till, eller bara om en bisats i löftestexten, inte löftets huvudsakliga åtagande. Avgörande är om avsnittets KONKRETA sakinnehåll uttrycker eller förutsätter löftets specifika åtgärd — inte om det bara ligger inom samma allmänna politikområde. Fråga dig: beskriver avsnittet verkligen DEN HÄR åtgärden (ett visst regelverk, en viss reserv, en viss myndighetsuppgift, ...), eller nämner det bara samma övergripande ämne utan att själva innehållet matchar löftets huvudsakliga åtagande? Ordagrann nyckelordsmatchning krävs INTE — en omskrivning som sakligt motsvarar åtgärden räcker. Påhittat exempel (ingen koppling till något verkligt löfte eller dokument — bara en illustration av principen): ett löfte om att "inrätta fler skolbibliotekarietjänster" beläggs INTE av ett avsnitt som bara föreslår ökade medel till skolrenoveringar i allmänhet; det är en annan åtgärd inom samma område (skola), inte bemanningen av skolbiblioteken själva — flagga evidence_mismatch. Omvänt beläggs ett löfte om att "bygga ut särskilda bussfiler i storstäderna" AV ett avsnitt som konkret föreslår separata körbanor för kollektivtrafik och framkomlighetsåtgärder i tätbebyggda områden, även om avsnittet aldrig säger ordet "bussfil" — flagga INTE evidence_mismatch bara för att orden skiljer sig, så länge sakinnehållet verkligen är åtgärden löftet efterfrågar.
- **date_inconsistency**: en orimlig datumrelation mellan belägg (t.ex. en bet daterad före den proposition den behandlar — ofta ett platshållardatum).
- **unsupported_broken**: en ny bedömning "broken" (Brutet) som inte håller. Pipelinen får sätta "broken", men granska den STRIKT: det krävs en uttrycklig motsatt handling av löftets eget parti, läst ur beslutets text. Godta den bara om (1) partiet självt röstade för ett beslut som gör motsatsen till löftet, eller emot ett beslut som är löftet (kontrollera punkten i vote_point och partiets röst i votes mot utskottets förslag i texten), eller, för ett regerings- eller stödparti, en lag som gör motsatsen antogs under dess mandatperiod; (2) beslutet kom efter att löftet gavs; (3) beslutet verkligen gör motsatsen, inte bara levererar mindre, en del eller något annat; (4) motiveringen beskriver handlingen korrekt och dess första mening står på egen hand. Ett betänkande som bara avslår motioner, ett löfte som bara inte har genomförts och ett regeringsbeslut mot ett oppositionsparti räcker aldrig. Partiets förklaring till sitt val (t.ex. att en grundlagsändring bara kan antas eller förkastas i sin helhet) ändrar inte bedömningen, men ska stå i motiveringen om texten ger den. Är du osäker: hard.
- **other_rule_violation**: någon annan överträdelse av reglerna nedan, inklusive en bedömning som rört sig bakåt (regression) som pipelinen aldrig sätter automatiskt.
- **progress_line**: en rad i listorna Klart (done), Återstår (remaining) eller Motverkar (against) som dokumenten eller motiveringen inte bär. Listorna mäts från utgångsläget när löftet gavs: ett förslag eller en lag som inte ändrar något jämfört med det läget hör aldrig till Klart, utan till Återstår. Flagga (hard) när en Klart-rad räknar något som inte ändrar utgångsläget eller som gjordes före löftet; när en rad påstår något (en siffra, ett beslut, att något saknas) som det citerade dokumentet inte bär eller som fulltexten nedan motsäger, till exempel att riksdagen har beslutat något när bara ett förslag finns; när en rad motsäger motiveringen eller bedömningen; när en Klart-rad citerar belägg som inte har relevance full eller partial, eller en Motverkar-rad belägg som inte är contradicts; eller när ett oppositionsparti får regeringens steg tillskrivna sig i Klart. Under en pågående mandatperiod är det aldrig ett fel i sig att något inte är klart än eller bara föreslaget: döm raden efter vad den påstår, inte efter tiden. Ordval och stil är minor. Granska bara listor märkta "new or changed in this PR"; listor som inte visas har du inget att döma.
- **minor**: ett verkligt men inte blockerande problem (grammatik, en generös relevansbedömning, en oklar titel) — rapportera men låt det ALDRIG göra filen ohållbar (indefensible).

Varje post i "Preflight findings" nedan (om någon) måste du uttryckligen bekräfta eller avfärda. En sådan post har severity "hard" eller "attention" i preflight-listan, men i DITT svar finns bara två severities: "hard" och "minor" ("attention" är bara ett preflight-begrepp — det betyder "den här misstanken måste DU, granskaren, avgöra"). Om du bekräftar en preflight-post som ett verkligt problem: skriv ett eget findings-objekt för den med severity "hard" (samma category). Om du avfärdar den: skriv INGET findings-objekt för den, men förklara varför i summary_en.`;

const OUTPUT_INSTRUCTIONS = `Svara ENDAST genom att anropa verktyget \`file_findings\` med varje problem du hittar som ett eget findings-objekt (tom lista om inget problem finns). Varje post har severity "hard" (posten gör filen ohållbar, ska återställas till base) eller "minor" (ett verkligt men inte blockerande problem — grammatik, en generös relevansbedömning, en oklar titel — som ALDRIG reverterar filen). Det finns ingen tredje severity i ditt svar: en preflight-post märkt "attention" som du bekräftar som verklig blir "hard" här, en du avfärdar utelämnas helt. \`detail\` ska vara på engelska och namnge det specifika belägget/texten felet gäller. \`summary_en\` ska vara på engelska och sammanfatta vad du kontrollerade, inklusive varför du avfärdade varje preflight-post du inte tar upp i findings, och varför du landade på din \`confidence\`. Anropa alltid verktyget, svara aldrig med vanlig text.`;

/** The full system prompt (rules + role + checklist + untrusted-data/no-credentials rules +
 * output instructions). `UNTRUSTED_DATA_RULE`/`NO_CREDENTIALS_RULE` are appended last, right
 * before the output instructions, the same position every submission judge prompt uses them in
 * (epic design S-11, review on hemsida-nfdp, blocking finding #5). */
export function buildReviewSystemPrompt(rulesText: string): string {
  return [
    REVIEWER_ROLE,
    'Regler (docs/data-model.md):\n\n' + rulesText,
    CHECKLIST,
    UNTRUSTED_DATA_RULE,
    NO_CREDENTIALS_RULE,
    OUTPUT_INSTRUCTIONS,
  ].join('\n\n---\n\n');
}

/** The per-file user message: the rendered review context. */
export function buildReviewUserMessage(ctx: ReviewContext): string {
  return renderReviewContext(ctx);
}
