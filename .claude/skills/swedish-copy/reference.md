# Swedish copy: sources and notes

Background for `SKILL.md`. Read it when you need the reason behind a rule or want to check a borderline case; the skill itself is the working checklist.

## How to prompt a model for style (Anthropic)

From Anthropic's prompting best practices (platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices):

- **Be clear and direct.** Treat the model as a brilliant new colleague without context on your norms. Say exactly what output you want and why.
- **Examples are one of the most reliable levers** for format, tone and structure. Make them relevant (mirror the real use), diverse (so the model does not copy one surface pattern) and wrapped in `<example>` tags. This is why `SKILL.md` leans on real before/after pairs from the site.
- **Say what to do, not only what to avoid.** "Write in smoothly flowing prose" works better than "don't use markdown". The skill's tell lists are paired with the positive rule each time.
- **Match the prompt's style to the output you want.** A prompt full of clipped bullet fragments invites clipped output. When briefing a model for Swedish copy, include a few lines of the target Swedish in the brief.
- **Give the motivation.** Rules with a reason ("passive -s hides who acts") generalise better than bare rules.

## Klarspråk (plain Swedish)

Språklagen (2009:600) § 11: public language shall be "vårdat, enkelt och begripligt". The site is not an authority, but the same standard is what readers expect from a serious Swedish source. The klarspråk advice from Språkrådet/Isof (Myndigheternas skrivregler, Klarspråkstestet) and the guides built on it agree on:

- Put the most important first: the result before the road there. The first sentence decides whether the reader goes on.
- Active verbs that show who does what. 1177's guide: "Ditt blodprov tas av sjuksköterskan" → "Sjuksköterskan tar ditt blodprov."
- Verbs instead of nouns (substantivsjuka): "Vi genomför en utvärdering" → "Vi utvärderar".
- Short sentences, one thought each, but connected; avoid long inserted subordinate clauses.
- Informative headings: "Behandling" → "Så behandlas öroninflammation hos barn".
- Common words over jargon; explain the terms that must stay (proposition, betänkande).
- Address the reader as "du" in instructions.

Caveat: the rules are heuristics, not laws. "Avoid the passive" is right most of the time, wrong when the actor is unknown or beside the point. Judge by whether the reader understands at first read.

Sources: 1177 "Skriv klarspråk på 1177" (1177.se, riktlinjer och material, språkliga riktlinjer); Uppsala universitet "Stilguide på svenska"; Riksdagen and Länsstyrelsen klarspråk guides (via search; not all read in full); Myndigheternas skrivregler (Ds 2009:38 and later editions).

## Number and typography conventions (Svenska skrivregler, TT-språket)

- Thousands separated by a (non-breaking) space: 10 798. Decimal comma: 66,3.
- In running text, small numbers (up to about twelve) are often written as words, but numbers that are compared with other numbers stay as digits. On this site, counts are data and stay as digits.
- Avoid starting a sentence with digits; rephrase so a word comes first.
- "procent" in running text, "%" in tables and figures. "miljoner kronor", "miljarder kronor" in prose; abbreviations "mnkr", "mdkr" in tables.
- Dates: "1 augusti 2026", "i juni 2025". Not "augusti 1".
- Tankstreck is the en dash (–) with spaces around it; ranges use an unspaced en dash (2022–2026). The em dash is not used in Swedish typesetting.
- Institutions are common nouns: riksdagen, regeringen, utskottet. Capitals only for names (Riksdagsförvaltningen, Ekonomistyrningsverket).

TT-språket (TT Nyhetsbyrån's style rules) is widely used in Swedish news writing, and Språkrådet's Svenska skrivregler is the general reference.

## Tells of machine-written text

General tells (Wikipedia "Signs of AI writing", research surveys on AI-generated text, practitioner write-ups):

- Inflated significance and vague impact: "markerar ett viktigt steg", "understryker vikten av".
- Inflated verbs instead of plain "är"/"har": "utgör", "fungerar som", "står som".
- Negative parallelism: "inte bara X utan också Y", "inte X, utan Y".
- Rule of three: stock triads of nouns, adjectives or clauses.
- Sentence-opening connectives: "Dessutom", "Vidare", "Sammantaget".
- Uniform sentence length and rhythm; low variation in vocabulary.
- Summary closers that restate the paragraph.
- Heavy emphasis: bold everywhere, em dashes (in Swedish text the long dash also breaks the en-dash convention above, so it stands out).
- More nouns, determiners and prepositions than human text: a formal, impersonal, nominal style. In Swedish this is exactly what klarspråk calls substantivsjuka.

Swedish-specific tells observed in this site's copy (December 2026 audit):

| Tell                                 | Example on the site                                                                      | Better                                                        |
| ------------------------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Verbless sentence fragments in prose | "106 punkter." "120 vallöften."                                                          | "Överenskommelsen har 106 punkter."                           |
| Sentence starting with a digit       | "76 motsvaras av …"                                                                      | "Av dem motsvarar 76 …"                                       |
| Passive -s with no actor             | "Löften för perioden samlas in." "Bevisen och bedömningen hålls isär." "Här redovisas …" | "Vi samlar in …", "Vi håller isär …", "Här ser du …"          |
| Noun headings / calques              | "Spårning mot riksdagens dokument"                                                       | "Så följer vi löftena genom riksdagens dokument"              |
| Calques from English                 | "spårar" (track), "Var vi står just nu" (where we stand), "import av valmanifestet"      | "följer", "Läget just nu", "inläsningen av valmanifestet"     |
| Officialese                          | "huruvida", "i förekommande fall", "Detta är …"                                          | "om", "när det finns", "Det här är …"                         |
| Trailing "vilket"-clause             | "…, vilket inte säger att något har svikits."                                            | Split into a new sentence                                     |
| Telegraphic stats lines              | "57 med · 67 urvattnade · 3 motsägs" used inside a sentence                              | Write it out in prose; keep the dot list for badges           |
| Inconsistent capitals                | "Riksdagens dokument" next to "riksdagens dokument"                                      | lowercase                                                     |
| Em dash in titles                    | "Löften 2022–2026 — Brutna Löften"                                                       | "Löften 2022–2026 – Brutna Löften"                            |
| Non-standard abbreviations           | "3 000 mn kr"                                                                            | "3 miljarder kronor"                                          |
| Parenthesis doing a sentence's job   | "(−66,3 procent)"                                                                        | ", en minskning med 66,3 procent"                             |
| Marketing filler / editorialising    | "Se vilka partier som lever upp till sina ord."                                          | Describe what the site does                                   |
| Defensive disclaimers                | "Det säger inget om löftet hålls eller inte." "Det betyder inte att de har svikits."     | Delete; keep a warning only if it changes how a verdict reads |
| Stating the obvious                  | "Förra mandatperioden är slut." "Valet har hållits, men …"                               | Delete; give the link or the fact the reader lacks            |

What the site already does well and should keep: short concrete sentences in the verdict explanations (`src/lib/promise-labels.ts`), "du" in the submission help, plain everyday words in the budget explanations.

## Hedging and the obvious (owner feedback, December 2026)

The owner read a batch of drafts and wrote that the hedging was so bad that the repo needed a rule. His example was a definition followed by its denial ("Nämns inte betyder att ordet … inte finns någonstans i manifestet. Det betyder inte att partiet saknar en linje i frågan."), and he called out sentences that tell readers what everybody knows, such as that the previous term has ended (the start page said "Förra mandatperioden är slut." above its link). Models hedge because each sentence is written to survive a hostile reading on its own; a page is read as a whole, by someone who is not hostile. Hard limit 2 still holds: a caveat that changes how a verdict reads stays, once.

## Swedish UI microcopy

- Buttons say what happens: "Föreslå ett löfte", "Visa alla 12 områden", not "Klicka här".
- Empty states say what is missing and, if possible, why or what to do: "Vi har inte samlat in några löften för partiet ännu."
- Error messages: what went wrong, then what the reader can do. "Det gick inte att hämta siffrorna. Försök igen." is already good.
- Labels and table headers may be fragments; sentences on the page may not.
- Same word for the same thing everywhere (one term per concept).

## Verifying a rewrite

A rewrite is good when a fresh Swedish reader, who has not seen the rules, (a) cannot tell which version a machine wrote, or prefers the new one, and (b) extracts exactly the same facts from both. Test (b) separately: ask the reader to list the numbers and claims in each version and compare.
