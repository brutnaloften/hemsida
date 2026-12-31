---
name: swedish-copy
description: Write or rewrite Swedish text shown on the site (UI labels, page intros, stats lines, empty states, meta descriptions, verdict reasoning) so it reads like a careful Swedish editor wrote it, not a model. Use for any new or changed Swedish copy, for copy reviews, and for the site-wide copy sweep.
---

# Swedish copy for Brutna Löften

The site's Swedish is written by models, and it shows: telegraphic fragments, passive -s verbs, nouns where verbs belong, numbers that open sentences. The goal is the voice of a good Swedish news desk or a careful public-sector web team: plain, warm enough, exact. A reader should never stop and think "a machine wrote this".

Background, sources and longer notes: `reference.md` in this folder.

## Hard limits (style never overrides these)

1. **Meaning stays put.** A rewrite may not add, drop or soften a claim. Every number, date, party, document and verdict in the original is in the rewrite, with the same value.
2. **Verdict honesty.** Never make a verdict sound stronger or weaker than its label (`docs/data-model.md`, "Rules for setting a verdict from evidence"). "Inte bedömt" is not "inget har hänt"; "Löpt ut" is not "brutet"; a law that covers part of a promise is "en del av löftet", not "löftet". Keep the caveats a reader needs (AI-made, not reviewed by a human, can be wrong), said once in the place built for it (the AI tag, the AI notice, the method page), not repeated in every paragraph. Which other caveats count as needed is the next section.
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

## Analysis texts

Rules for running text in an "Analys" section, from the owner's feedback on drafts of the "Lovat förut" card.

- **An analysis draws a conclusion.** A list of earlier promises and verdicts, or a summary of each year or term, is not one. Say what the record adds up to: how far the demand has got, what has stood in its way, what has changed.
- **Lead with the point, then argue it in running text.** No heading or sentence per year. Bring in a year or a term only where the argument needs it; dates, verdicts and documents belong behind the fold.
- **Only parties that are part of this promise's story.** A party appears because of something it did to or with the promise (governed with the party, was needed for a majority, blocked, counter-promised to a partner), and the sentence says which. A list of who else has a view on the subject is left out.
- **Introduce everything you mention.** No "det nya avtalet", "den regeringen" or "förslaget" that the text has not named: give the agreement's year and parties. A verb says what it acts on ("stoppar förslaget", not "stoppar den").
- **Attribute a party's own claim.** When the only source for who caused something is the party saying so, write that the party counts it as its win ("räknar det som sin seger"), not that it did it.
- **Reasons come from sources.** Say why something happened only when a document, a vote, an agreement or a party's own text shows it, never from what the writer knows about the period.
- **Every claim is checked.** Including a claim that something is missing ("nämns inte"): search the whole document first.
- Present tense, no hedging, nothing obvious (below).

<example>
Before: 2018–2022, stödparti. Löftet tas in i januariavtalet 2019. En utredning föreslår 2021 … Det blir ingen lag. 2022–2026, i regeringen. …
After: L får in fri hyressättning i januariavtalet, överenskommelsen som gör att S kan regera, men någon lag blir det inte. Vänsterpartiet, som regeringen också är beroende av, räknar det som sin seger att ha stoppat marknadshyrorna. …
Why: one argument about how far the demand gets and who is in the way, instead of a logbook.
</example>

## No hedging, no stating the obvious

The owner's rule, after too many drafts that defended themselves sentence by sentence: say what is true, once, and trust the reader. A reader of a political site knows what "not assessed" means, knows which term is the current one and knows that the last one has ended.

- **No defensive disclaimers.** Do not follow a statement or a label with a sentence about what it does not mean ("Det betyder inte att …", "Det säger inget om …", "… betyder inte säkert att …", "Detta är ingen dom över …"). If a label needs a definition, give the definition and stop. The test: would a careful reader actually draw the wrong conclusion, and would that change how they read a verdict? Only then keep the warning, once, where the wrong conclusion would be drawn, and prefer a positive fact to a denial ("Vissa löften gäller sådant som inte syns i riksdagens dokument" rather than "Att inga dokument är kopplade betyder inte att inget gjordes").
- **One caveat per point.** Two sentences that both say "this is not a verdict" become one. The AI caveat lives in the AI tag and the AI notice; a paragraph next to them does not add "och den kan vara fel".
- **No obvious context.** Do not tell the reader that a past term has ended, that the current one is under way, that an election has been held, or which year it is. A heading that already says "Regeringen är inte bildad" needs no sentence saying no government has been formed. Keep time context only when it changes what the numbers mean, and then say what it changes ("Siffrorna ändras när nya dokument kommer in"), not the date on the calendar.
- **No restating.** A sentence that repeats the heading, the label or the sentence before it ("Många förslag var alltså fel") goes.

What stays: caveats that change how a verdict reads and that the label alone cannot carry. "Uppfyllt" for an opposition party's money promise means the party proposed it, not that it was carried out; "brutet" needs evidence of a contrary act, so a promise that simply did not happen is not broken. Those are facts about the method, not insurance.

<examples>
<example>
Before: Nämns inte betyder att ordet kärnkraft eller reaktor inte finns någonstans i manifestet. Det betyder inte att partiet saknar en linje i frågan.
After: Nämns inte: orden kärnkraft och reaktor finns inte i manifestet.
Why: the second sentence defends the first against a reading nobody makes. Define the label and stop.
</example>
<example>
Before: Förra mandatperioden är slut. Se facit för 2022–2026
After: Se facit för 2022–2026
Why: everybody knows the previous term has ended; the link is the information.
</example>
<example>
Before: Inte bedömt betyder bara att löftet inte har bedömts ännu. Det säger inget om löftet hålls eller inte.
After: (deleted)
Why: the label says it all, and the second sentence is a disclaimer. On a promise's own page, "Vi har inte bedömt det här löftet ännu. Det gör vi när riksdagsdokument har kopplats till löftet." stays: the second sentence says when it will happen, which the label does not.
</example>
<example>
Before: Att inga dokument är kopplade betyder inte säkert att inget gjordes. Vissa löften gäller sådant som inte syns i riksdagens dokument, till exempel regeringsbeslut eller uppdrag till myndigheter.
After: Vissa löften gäller sådant som inte syns i riksdagens dokument, till exempel regeringsbeslut eller uppdrag till myndigheter.
Why: the positive fact carries the warning on its own.
</example>
</examples>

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
After: Partiet har 120 vallöften. Siffrorna ändras när nya dokument kommer in.
Why: three clipped sentences, one without a verb; "Detta" is stiff. The reader knows the term is under way; what they need is that the numbers will move, and why.
</example>
<example>
Before: Löften för perioden samlas in.
After: Vi håller på att samla in löftena för den här perioden.
Why: passive -s with no actor; reads like a status code.
</example>
<example>
Before: Löpt ut: 41 löften. Mandatperioden tog slut utan avgörande bedömning, vilket inte säger att något har svikits.
After: Löpt ut: 41 löften. Mandatperioden tog slut utan att löftena fick en avgörande bedömning.
After (singular branch): Löpt ut: 1 löfte. Mandatperioden tog slut utan att löftet fick en avgörande bedömning.
Why: the trailing "vilket"-clause is a disclaimer, and the page says what "Brutet" takes in its own paragraph. Note what is NOT allowed: "tog slut innan löftet kunde bedömas" reads smoother but is false, since many of these promises were assessed (for example as "Pågår") without a decisive verdict.
</example>
<example>
Before: Inte bedömt säger ingenting om huruvida ett löfte hålls. Det betyder bara att ingen har bedömt det ännu.
After: Löftet har inte bedömts ännu.
Why: "huruvida" is officialese, and the disclaimer goes (see "No hedging, no stating the obvious"). Where a definition is needed, as in the list of verdicts on the method page, the definition is enough.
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
4. **Check the tells** in the lists above, one by one, and then read each sentence and ask whether the reader would miss it. Delete disclaimers and obvious context (see "No hedging, no stating the obvious").
5. **Check the facts** from step 2 against the rewrite. Everything is still there, nothing new, no verdict drift.
6. **Read it aloud** (or as if aloud). If a sentence would sound odd on Swedish radio, rewrite it.
7. **Fit the slot.** Buttons and labels stay short; meta descriptions under ~155 characters; mobile width matters for headings. Plural and singular branches must both read well (render both in your head with real values, including 0 and 1).

When rewriting many strings, keep terms consistent across the site: one word per concept (vallöfte, utfästelse, punkt, belägg, bedömning, mandatperiod), as already used in `src/lib/promise-labels.ts`.
