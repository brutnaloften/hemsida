---
name: swedish-copy
description: Write or rewrite Swedish text shown on the site (UI labels, page intros, stats lines, empty states, meta descriptions, explanations, analyses, verdict reasoning) so it reads like a careful Swedish editor wrote it, not a model. Use for any new or changed Swedish copy, for copy reviews, and for the site-wide copy sweep.
---

# Swedish copy for Brutna Löften

The goal is the voice of a good Swedish news desk: plain, exact, written for someone who has not seen our data. A reader should never have to ask "who?", "which one?" or "what does that mean?".

The hard limits and the general rules apply to all Swedish on the site. After them come the rules for each text type; read the one you are writing. Sources and longer notes are in `reference.md`.

## Hard limits (style never overrides these)

1. **Meaning stays put.** A rewrite may not add, drop or soften a claim. Every number, date, party, document and verdict keeps its value. Never round or recompute a number for style.
2. **Verdict honesty.** Never make a verdict sound stronger or weaker than its label (`docs/data-model.md`, "Rules for setting a verdict from evidence"). "Inte bedömt" is not "inget har hänt"; "Löpt ut" is not "brutet"; a law that covers part of a promise is "en del av löftet".
3. **No hardcoded agreement or term names in UI copy and templates.** Names come from the `sources` data (`{name}`, `agreementName(source)`); the generic words are "överenskommelsen", "avtalet", "uppgörelser". A text written about one promise names its agreement.
4. **No grading of parties.** No "sviker", "lyckas", "lever upp till sina ord", "tyvärr". The site says what happens; the reader judges.
5. **Who did the work.** "Vi" is the site's voice, but never imply that a human read, checked or approved a verdict. The model did.

## General rules for Swedish text

### Make it possible to follow

- **Start with the point.** The first sentence says what the reader came for. Background and reservations come after.
- **Introduce everything you mention.** Say what a thing is the first time it appears. "Det nya avtalet", "den regeringen" and "förslaget" only work once the text has named them. Explain a technical term in the same sentence.
- **Make every reference clear.** If "den", "det" or "partiet" could point to two things, repeat the noun.
- **Keep to the subject.** A party, person or event is there because of what it does to the thing the text is about, and the sentence says what that is.
- **Show how sentences connect.** Use "därför", "men", "av dem", "i stället" when the relation is real. A row of clipped statements makes the reader do that work.
- **A party's claim about itself is the party's.** Write "Vänsterpartiet räknar det som sin seger", not that the party did it.

<example>
Before: … och Vänsterpartiet uppger att det är partiet som stoppar den.
After: Vänsterpartiet räknar det som sin seger att ha stoppat marknadshyrorna.
Why: "partiet" and "den" can each mean two things. Name what is stopped, and let the party take the credit.
</example>
<example>
Before: … och i det nya regeringsavtalet som L har skrivit under nämns inte hyrorna alls.
After: När L går in i en ny regering 2026, med M, C och KD, finns hyrorna inte med i avtalet.
Why: the reader has not heard of a new agreement. The government comes first, then its agreement.
</example>

### Write sentences people say

- **Full sentences with a verb**, and each sentence carries its own. Do not let a second clause borrow from the first ("30 av inget").
- **Name who acts.** "Riksdagen beslutar", "vi samlar in". Use the passive only when the actor is unknown or beside the point.
- **Verbs over nouns, plain words over official ones.** "Så följer vi", not "Spårning". "Om", "visar", "den här", not "huruvida", "redovisas", "denna".
- **Present tense for decisions and events**, also with a date: "I juni 2022 beslutar riksdagen om hårdare krav." What is decided is in the present when it is decided. Keep one tense through a text; go back in time with "har" ("avtalet som L har skrivit under"). Quotes keep their tense.
- **One idea per sentence**, short and long mixed.

<example>
Before: Löften för perioden samlas in.
After: Vi håller på att samla in löftena för den här perioden.
Why: the passive hides who does it and reads like a status code.
</example>

### Say it once, then stop

- **No hedging.** Do not follow a statement with what it does not mean ("Det betyder inte att …", "Det säger inget om …"). Not sure of a claim? Check it or leave it out; do not wrap it in "möjligen" or "verkar".
- **Nothing obvious.** The reader knows that the last term is over, that an election has been held and what "inte bedömt" means.
- **No repeats.** Cut a sentence that restates the heading, the label or the sentence before it, and any closing summary.
- **A caveat stays only if a careful reader would otherwise misread a verdict.** Then say it once, as a fact, where the misreading would happen. "Uppfyllt" for an opposition party's money promise means that the party proposed it: that stays. The AI caveat lives in the AI tag and the AI notice.

<example>
Before: Nämns inte betyder att ordet kärnkraft eller reaktor inte finns någonstans i manifestet. Det betyder inte att partiet saknar en linje i frågan.
After: Nämns inte: orden kärnkraft och reaktor finns inte i manifestet.
Why: the second sentence defends the first against a reading nobody makes.
</example>
<example>
Before: Att inga dokument är kopplade betyder inte säkert att inget gjordes. Vissa löften gäller sådant som inte syns i riksdagens dokument, till exempel regeringsbeslut eller uppdrag till myndigheter.
After: Vissa löften gäller sådant som inte syns i riksdagens dokument, till exempel regeringsbeslut eller uppdrag till myndigheter.
Why: the positive fact carries the warning on its own.
</example>

### Swedish conventions

- **Never open a sentence with a digit.**
- **Numbers:** space between thousands, decimal comma. In prose "procent", "miljoner kronor", "miljarder kronor"; "%", "mnkr" and "mdkr" only in tables and charts. Never "mn kr".
- **Dashes:** en dash with spaces ( – ), unspaced in ranges (2022–2026). Never an em dash.
- **Lowercase** "riksdagen", "regeringen", "utskottet" mid-sentence. Sentence case in headings.
- **No calques:** "spåra" → "följa", "adressera" → "ta upp", "var vi står" → "läget", "ta plats" → "äga rum", "matcha" → "motsvara" ("Inga löften matchar sökningen" is fine).
- **No AI tics:** "inte bara X utan också Y", "det är viktigt att notera", "spelar en avgörande roll", tidy triads, colon reveals ("Resultatet: …").

## Rules per text type

### UI labels, headings and short messages

- A label, button or table header may be a fragment. A sentence on the page may not.
- A heading says what the section tells ("Så följer vi löftena genom riksdagens dokument"), not its category ("Spårning mot riksdagens dokument").
- A label answers a question the visitor has. If it only makes sense to someone who knows the database, remove the row.
- Empty states say what is missing and, if it helps, when or why. Errors say what went wrong and what to do. Address the reader as "du" in instructions.
- Meta descriptions stay under about 155 characters.

<example>
Before: Modellversion: Inte registrerad för enskilda bedömningar
After: (the row is removed)
Why: it reports an empty field in our data. No visitor can use it.
</example>

### Stats lines

- Write a sentence with a subject: who has how many of what. Give the remainder its own sentence with its own verb.
- Say only what the count shows. The site counts a point as unmatched when no vallöfte in its data points at it, so "finns inget motsvarande vallöfte" is right and "inget parti har lovat dem" is not.
- Say that numbers will change only where they will, and why. Dot lists ("57 med · 67 urvattnade") are for badges.
- Measured changes keep the past tense ("sjönk från … till …").

<example>
Before: 106 punkter. 76 motsvaras av minst ett vallöfte, 30 av inget.
After: Avtalet har 106 punkter. Av dem motsvarar 76 minst ett vallöfte. För de övriga 30 finns inget motsvarande vallöfte.
Why: nobody talks like the first one: no verb, a digit first, and "30 av inget" leans on the sentence before.
</example>
<example>
Before: Anslaget gick från ett utfall på 32 000 mn kr 2022 till 10 798 mn kr 2025 (−66,3 procent)
After: Utfallet på anslaget sjönk från 32 000 miljoner kronor 2022 till 10 798 miljoner kronor 2025, en minskning med 66,3 procent.
Why: units are spelled out and the parenthesis becomes part of the sentence. The figures are untouched.
</example>

### Explanations (method page, definitions, help text)

- Define the term, give an example if it helps, and stop.
- Steps, rules and cases that the reader looks up one by one may be a list. Shape the items alike.
- Facts come from how the site works (code, `docs/data-model.md`), not from what is likely.

<example>
Before: Inte bedömt säger ingenting om huruvida ett löfte hålls. Det betyder bara att ingen har bedömt det ännu.
After: Löftet har inte bedömts ännu.
Why: a definition, without the defence.
</example>

### Analysis (sections marked "Analys")

An analysis argues one point: what the record adds up to, how far a demand gets, what stands in its way, what has changed.

- **Decide the conclusion first.** If you cannot say it in one sentence, you have a summary. Leave out whatever does not support it.
- **Running text, not a logbook.** No sentence or heading per year, term, party or verdict. Give a date or a term where the point needs it. Documents, verdicts and the full list go behind the fold; a timeline or list there may go item by item.
- **Use what you know.** Political context, why something stalls and who a government depends on may come from your own knowledge when you are certain of it. If you are not certain, leave it out.
- **Check what can be checked.** Quotes, figures, verdicts and claims that something is missing ("finns inte med i avtalet") come from the material. For a missing thing, search the whole document, not a summary of it.
- **A conclusion about events, not a grade.** "Någon lag blir det inte" is analysis; "L sviker sina väljare" breaks hard limit 4.

<example>
Before: 2018–2022, stödparti. Löftet tas in i januariavtalet 2019. En utredning föreslår 2021 … Det blir ingen lag. 2022–2026, i regeringen. … Motståndet finns i båda blocken. Inför 2026 säger S, SD och MP nej. KD vill …
After: L får in fri hyressättning i januariavtalet, överenskommelsen som gör att S kan regera, men någon lag blir det inte. Vänsterpartiet, som regeringen också är beroende av, räknar det som sin seger att ha stoppat marknadshyrorna. I nästa regering räcker det till en mer flexibel presumtionshyra, där hyran fortfarande förhandlas. SD, som den regeringen behöver, säger nu nej till marknadshyror. När L går in i en ny regering 2026, med M, C och KD, finns hyrorna inte med i avtalet.
Why: approved by the owner. One line of argument, each party there for its effect on the demand, januariavtalet explained in passing, present tense throughout.
</example>

### Decision texts (verdict reasoning, review notes)

- Say what was decided, by whom and when, then what it means for the promise: all of it, or which part.
- Only the cited documents count. Your own knowledge does not belong here, and neither does a reason the documents do not give.
- Name the document and the decision. Use our internal words ("belägg", "koppling") only if the sentence is clear without knowing the system.

<example>
Before: Ett dokument användes som belägg för ett beslut, men riksdagen hade ännu inte fattat det.
After: Bedömningen byggde på ett betänkande som riksdagen ännu inte hade röstat om.
Why: which document, which decision, and what does "det" point to? Past tense is right here: the note is about an earlier, corrected verdict.
</example>

## Leave good copy alone

If a string is already clear, idiomatic and correct, keep it. In a blind test a reader preferred the original "Ett ja är ett ja till utskottets förslag, vilket kan vara att anta eller att avslå något." over the rewrite.

## Procedure

1. **Read the context:** where the text renders, its variables and its singular and plural branches. Note the text type.
2. **List the facts** it must carry: numbers, names, verdict, needed caveats. For an analysis, write the conclusion in one sentence.
3. **Write it in Swedish from the start**, the way you would say it to an interested friend. Do not translate from an English draft.
4. **Read it as a stranger**, sentence by sentence. Who? Which one? Did I know that already? Would I miss it? Fix or delete.
5. **Check the facts** against step 2. In a rewrite, nothing is new and nothing is gone.
6. **Read it aloud.** If it would sound odd on Swedish radio, rewrite it.
7. **Fit the slot:** render it with 0, 1 and large numbers, and at mobile width.

Use one word per concept across the site (vallöfte, utfästelse, punkt, belägg, bedömning, mandatperiod), as in `src/lib/promise-labels.ts`.
