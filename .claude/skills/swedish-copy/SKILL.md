---
name: swedish-copy
description: Write or rewrite Swedish text shown on the site (UI labels, page intros, stats lines, empty states, meta descriptions, verdict reasoning) so it reads like a careful Swedish editor wrote it, not a model. Use for any new or changed Swedish copy, for copy reviews, and for the site-wide copy sweep.
---

# Swedish copy for Brutna Löften

The site's Swedish is written by models, and it shows: telegraphic fragments, passive -s verbs, nouns where verbs belong, numbers that open sentences. The goal is the voice of a good Swedish news desk or a careful public-sector web team: plain, warm enough, exact. A reader should never stop and think "a machine wrote this".

Background, sources and longer notes: `reference.md` in this folder.

## Hard limits (style never overrides these)

1. **Meaning stays put.** A rewrite may not add, drop or soften a claim. Every number, date, party, document and verdict in the original is in the rewrite, with the same value.
2. **Verdict honesty.** Never make a verdict sound stronger or weaker than its label (`docs/data-model.md`, "Rules for setting a verdict from evidence"). "Inte bedömt" is not "inget har hänt"; "Löpt ut" is not "brutet"; a law that covers part of a promise is "en del av löftet", not "löftet". Keep the caveats the original carries (AI-made, not reviewed by a human, can be wrong).
3. **No hardcoded agreement or term names.** Names come from the `sources` data (`{name}`, `agreementName(source)`); generic wording is "överenskommelsen", "avtalet", "uppgörelser". Keep template variables and their order of meaning intact.
4. **No editorialising.** No "lever upp till sina ord", "sviker", "lyckas", "tyvärr". The site describes; the reader judges.
5. **Who did the work.** "Vi" is the site's voice, but do not write anything that implies a human read, checked or approved a verdict. The model did.

## How the site should sound

- **Full sentences with a verb.** "Partiet har 120 vallöften." not "120 vallöften." A label, button or table header can be a fragment; a sentence on a page cannot.
- **Active voice, named actor.** "Riksdagen beslutade", "vi samlar in", "regeringen lade fram". Passive -s forms ("samlas in", "redovisas", "motsvaras av", "hålls isär") hide who acts and read as officialese. Use them only when the actor is truly unknown or irrelevant.
- **Verbs over nouns.** "Så följer vi löftena genom riksdagens dokument", not "Spårning mot riksdagens dokument". Watch for -ning, -else, -het, -tion doing a verb's job.
- **Most important first.** Lead with the answer, then the reservation. One idea per sentence, but link sentences so they read as prose ("Av dem", "Resten", "Det betyder"), not as a list of clipped statements.
- **Plain words.** "om" not "huruvida", "när det finns" not "i förekommande fall", "visar" not "redovisas", "den här" not "denna/detta" in running text.
- **Talk to the reader where it helps.** "Du kan föreslå ett löfte." Instructions and help text address "du".
- **Vary rhythm.** Mix a short sentence with a longer one. Three equally long sentences in a row, or three parallel clauses, read as generated.

## Swedish conventions that models get wrong

- **Don't open a sentence with a digit.** "Av dem motsvarar 76 …", "Överenskommelsen har 106 punkter." not "106 punkter. 76 motsvaras …".
- **No elliptical second clause.** A clause that drops its verb or noun and leans on the previous one ("76 motsvaras av minst ett vallöfte, 30 av inget", "För 76 av dem finns minst ett motsvarande vallöfte, för de övriga 30 inget.") reads as a ledger, even when the first half is fine. Give the remainder its own full sentence with its own verb: "Av dem motsvarar 76 minst ett vallöfte. För de övriga 30 finns inget motsvarande vallöfte." Check that the new sentence makes the same claim as the data: the site counts a point as unmatched when no vallöfte in its data points at it, so "finns inget motsvarande vallöfte" is right, while "De övriga 30 finns inte bland vallöftena" or "inget parti har lovat dem" claims more than the data shows.
- **Numbers:** space as thousands separator (`num()`/`toLocaleString('sv-SE')` already does it), decimal comma, "procent" in running text (% is fine in tables and charts). Write "miljoner kronor"/"miljarder kronor" in prose; "mnkr"/"mdkr" only in tables. Never "mn kr".
- **Dashes:** Swedish uses the en dash with spaces ("Löften – Brutna Löften") as tankstreck, and an unspaced en dash in ranges ("2022–2026"). The em dash (—) is an English habit; avoid it.
- **Lowercase institutions:** "riksdagen", "regeringen", "riksdagens dokument" mid-sentence. Capital only at a sentence start or in a proper name. The site currently mixes "Riksdagens dokument" and "riksdagens dokument"; lowercase is right.
- **Headings in sentence case**, no colon tricks ("Bevis och bedömning", not "Bevis & Bedömning: Så funkar det"). Prefer headings that say something ("Så följer vi löftena genom riksdagens dokument").
- **No calques from English:** "spåra" (track) → "följa"; "adressera" → "ta upp"; "var vi står" → "läget"; "ta plats" → "äga rum/hållas"; "import" (of data) → "inläsning"; "matcha" → "stämma med/motsvara" (UI "Inga löften matchar sökningen" is accepted usage, leave it).
- **No AI tics translated into Swedish:** "inte bara X utan också Y", "det är viktigt att notera", "spelar en avgörande roll", "i takt med att", tidy triads, a closing summary sentence that restates the paragraph, colon-led reveals ("Resultatet: …").

## Before and after (real site strings)

<examples>
<example>
Before: 106 punkter. 76 motsvaras av minst ett vallöfte, 30 av inget.
After: Överenskommelsen har 106 punkter. Av dem motsvarar 76 minst ett vallöfte. För de övriga 30 finns inget motsvarande vallöfte.
Why: verbless opener, digit-initial sentence, passive, elliptical "30 av inget".
</example>
<example>
Before: Mandatperioden pågår. 120 vallöften. Detta är inget slutresultat.
After: Partiet har 120 vallöften. Mandatperioden pågår, så siffrorna kan fortfarande ändras.
Why: three clipped sentences, one without a verb; "Detta" is stiff; the reservation reads better joined to its reason.
</example>
<example>
Before: Löften för perioden samlas in.
After: Vi håller på att samla in löftena för den här perioden.
Why: passive -s with no actor; reads like a status code.
</example>
<example>
Before: Löpt ut: 41 löften. Mandatperioden tog slut utan avgörande bedömning, vilket inte säger att något har svikits.
After: Löpt ut: 41 löften. Mandatperioden tog slut utan att löftena fick en avgörande bedömning. Det betyder inte att de har svikits.
After (singular branch): Löpt ut: 1 löfte. Mandatperioden tog slut utan att löftet fick en avgörande bedömning. Det betyder inte att det har svikits.
Why: the trailing "vilket"-clause buries the caveat; split it off. Note what is NOT allowed: "tog slut innan löftet kunde bedömas" reads smoother but is false, since many of these promises were assessed (for example as "Pågår") without a decisive verdict.
</example>
<example>
Before: Inte bedömt säger ingenting om huruvida ett löfte hålls. Det betyder bara att ingen har bedömt det ännu.
After: Inte bedömt betyder bara att löftet inte har bedömts ännu. Det säger inget om löftet hålls eller inte.
Why: "huruvida" is officialese; lead with what the label means, then what it doesn't.
</example>
<example>
Before: Spårning mot riksdagens dokument
After: Så följer vi löftena genom riksdagens dokument
Why: noun heading built on a calque ("tracking"); a verb heading says what happens. A blind reader caught an earlier draft, "Så följer vi löftena i riksdagen", for shifting the claim from documents to the parliamentary process: headings drift too.
</example>
<example>
Before: Anslaget gick från ett utfall på 32 000 mn kr 2022 till 10 798 mn kr 2025 (−66,3 procent)
After: Utfallet på anslaget sjönk från 32 000 miljoner kronor 2022 till 10 798 miljoner kronor 2025, en minskning med 66,3 procent.
Why: "mn kr" is not Swedish; the parenthesis does a sentence's job. Spell out the unit but keep every figure exactly as written: never round, convert or recompute a number for style (hard limit 1).
</example>
<example>
Before: En databas som spårar och analyserar politiska löften i Sverige. Se vilka partier som lever upp till sina ord.
After: En databas över svenska partiers politiska löften. Vi följer dem genom riksdagens dokument och ser om de blir av.
Why: the calque "spårar" goes, and "lever upp till sina ord" editorialises (hard limit 4), so it is replaced with a neutral description. Keep the original's facts (a database, Swedish parties) instead of writing a new pitch.
</example>
</examples>

## Leave good copy alone

Not every string needs a rewrite. In the blind test for this skill a reader preferred the original "Ett ja är ett ja till utskottets förslag, vilket kan vara att anta eller att avslå något." over the rewrite. If a string is already clear, idiomatic and correct, keep it; churn is a cost, and a sweep that changes everything changes some things for the worse.

## Procedure

1. **Read the context.** Find where the string renders (component, page, template variables, singular/plural branches) and what it must say. For verdict text, read the verdict rules in `docs/data-model.md`.
2. **List the facts** in the original: numbers, names, verdict, caveats. This is your checklist for step 5.
3. **Write it the way you would say it** to an interested reader at a kitchen table, then tighten. Do not translate from an English draft in your head; write Swedish first.
4. **Check the tells** in the two lists above, one by one.
5. **Check the facts** from step 2 against the rewrite. Everything is still there, nothing new, no verdict drift.
6. **Read it aloud** (or as if aloud). If a sentence would sound odd on Swedish radio, rewrite it.
7. **Fit the slot.** Buttons and labels stay short; meta descriptions under ~155 characters; mobile width matters for headings. Plural and singular branches must both read well (render both in your head with real values, including 0 and 1).

When rewriting many strings, keep terms consistent across the site: one word per concept (vallöfte, utfästelse, punkt, belägg, bedömning, mandatperiod), as already used in `src/lib/promise-labels.ts`.
