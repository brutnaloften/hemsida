# Media reports as evidence: risks, mitigations and options

Bead: `hemsida-eejt` (research and design only; the owner decides before anything is built). Owner
note 2026-12-26: "They seem high risk and I would like to know how we can address that." This
document answers that. It changes no code, schema or data.

Legal and third-party facts were checked on 2026-12-26 against the sources linked in each section
and listed at the end. Where a point could not be verified, or where the law is genuinely open, it
says so. None of this is legal advice; the points marked "owner decision" or "ask a lawyer" are the
ones where that matters.

## Summary

- **What media would add is smaller than it looks.** The 2022-2026 term has 857 promises that
  ended without a decisive verdict (`expired` or `not_assessable`). On this document's own
  reasoning (section 2.3), **none of them is a case that only reporting can settle**. The closest
  are 2 party-conduct promises in 2022-2026 and 3 in 2026-2030, and even these have a partial
  primary record (the parties' own statements, the Riksdag's vote on the prime minister). Media is
  useful as a lead, not as evidence. Its natural scope is about 210 expired `other_action` and 79
  possibly withdrawn legislative/inquiry promises in 2022-2026 where a lead could point to a primary
  document. Most of the stuck set is better served by official sources outside the Riksdag that
  the site does not read yet: regeringen.se (regeringsbeslut, uppdrag, pressmeddelanden),
  förordningar in SFS, agency reports, EU-nämnden records and statistics. Those already have open
  beads (`hemsida-l8h`, `hemsida-x00`, `hemsida-0td`, `hemsida-l8h.1`).
- **The main risks** are not legal but epistemic: a model misreading or inventing an article, an
  announcement reported as done, one TT wire story counted as five sources, outlet choice read as
  political bias, and articles that change, disappear or sit behind a paywall so nobody can check
  the verdict later. Prompt injection through user-submitted links is the main security risk. The
  legal risks (copyright, defamation, GDPR) are manageable if the site links and paraphrases rather
  than copies, and never makes new claims about named private persons.
- **Recommendation: Option A now, Option B only after an eval.** Use media only as a lead: a
  report may point the pipeline to a primary document (regeringen.se, an agency, SFS), and only that
  document becomes evidence. Nothing from the article is shown or stored beyond an internal
  pointer. Build the official non-Riksdag sources first (`hemsida-l8h`), because they solve most of
  the stuck promises with the existing verification machinery. Revisit a shown "Rapporterat"
  context tier (Option B) for the 2026-2030 term if the eval in section 8 passes. Do not adopt
  Option C (media able to settle a verdict) while there is no human review step.

## 1. Background: the retired news pipeline

The site started as a news-discovery pipeline (`pipeline/`, April 2026, removed in PR #52, epic
`hemsida-jfh`). A model with web search looked for "recent Swedish news articles where politicians
... made promises", extracted promises from them, matched them to tracked promises and proposed a
status change. Its prompts asked for "2+ independent sources" and said "false positives are worse
than false negatives", and it wrapped fetched article text in an untrusted-content block
(`pipeline/sanitize.ts`).

What went wrong, from the git history and the retirement beads:

- **Cost and volume.** It never ran on a schedule: `.github/workflows/pipeline.yml` had only
  `workflow_dispatch`, and its weekly cron was commented out from the first commit. All 45 bot
  commits are dated 2026-04-15. The epic description (`hemsida-jfh`) gives the reason for retiring
  it as "too costly", meaning the expected cost of the intended weekly run. The epic itself was
  closed as housekeeping once its children were done. The owner chose a one-time collection per
  term plus Riksdag tracking instead.
- **Nobody could keep up with the output.** It opened one PR per promise; 42 of them (#6-#47) were
  never reviewed and were closed in bulk (`hemsida-jfh.1`). None reached `main`.
- **Duplicates and drift.** The same pledge came back as separate promises (karensavdraget in #25
  and #33), and titles were cut at 100 characters, mid-word (`create_pr.ts`, `slice(0, 100)`).
- **Announcements became promises, with a status by default.** One SVT explainer on the spring
  budget ("Så påverkas du av regeringens vårbudget") became seven separate "promises" (#6-#12),
  and the government's own summary on regeringen.se became another (#13). A government intention
  ("Regeringen avser att ...", from a party website) was extracted as a promise (#23).
  `create_pr.ts` hard-coded `status: "Pågående"` for every new promise. So no judgement of progress
  was made at all: a reported budget announcement was turned into a tracked promise marked as under
  way.
- **No archive.** Sources had an `archive` field, and the pipeline never filled it (`create_pr.ts`
  always wrote `""`). Hand-collected promises from before had Wayback URLs.
- **Silent failure.** A parsing bug made every run report zero articles without an error
  (`cf1fe9ea`).

The "2+ sources" and untrusted-wrapping rules were the right instincts, but they were prompt text,
not checks. The current Riksdag pipeline is trustworthy because its rules are code: stable document
IDs, verbatim quote checks against fetched text, `checkVerdictEvidence`, and a separate blind
review. Any media design has to meet the same standard or stay out of verdicts.

## 2. What media evidence would actually add

### 2.1 Where the stuck promises are

Counted on `main` (116473a5) with a script over `src/data/<term>/promises/*.json`. The 2022-2026
term has been swept, so "stuck" there means `expired` (term ended without a decisive verdict) or
`not_assessable`. No promise is `no_evidence` today.

| 2022-2026, verdict `expired` or `not_assessable` | Gov./support | Opposition | Best source to settle it                                    |
| ------------------------------------------------ | -----------: | ---------: | ----------------------------------------------------------- |
| `legislative` / `inquiry`, expired               |          204 |        105 | Riksdag (already searched); media only for `abandoned`      |
| `other_action`, expired                          |          172 |         38 | Mostly regeringen.se, SFS förordningar, agencies (below)    |
| `outcome`, expired                               |           50 |         32 | Statistics (SCB, BRÅ, agencies; `docs/outcome-promises.md`) |
| `budget`, expired or not assessable              |           78 |         14 | ESV/Statskontoret budget data                               |
| `vague`, not assessable                          |          107 |         57 | Nothing: vagueness is not a lack of documents               |
| **Total**                                        |      **611** |    **246** | 857 of 1,492 promises                                       |

For 2026-2030 (term in progress): 362 `other_action` promises are `unassessed`, 619 are `vague`.

### 2.2 The other-action promises in detail

The 163 expired `other_action` promises that `hemsida-dl5.3` classified as "not checkable with
Riksdag evidence" (`docs/other-action-classification.json`), grouped by a regex over the one-line
reason recorded for each (approximate; a hand-read of the stance group follows):

| Group (from the recorded reason) | Count | Primary source that would settle it                                                                                                                                                                    |
| -------------------------------- | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| EU / international position      |    58 | regeringen.se (positions, pressmeddelanden), EU-nämnden's records on riksdagen.se, Council outcomes. Media adds little: positions taken behind closed doors are reported from what the government says |
| Government or agency decision    |    43 | regeringen.se (regeringsuppdrag, published after dispatch), förordningar in SFS, regleringsbrev, the agency's own report                                                                               |
| "Policy stance" or behaviour     |    40 | Hand-read: about 27 are really vague or agency-delivered ("stärka", "värna", "motverka"), about 11 are negative or status-quo promises, 2 are party conduct (below)                                    |
| Other / regional / state company |    22 | Government-internal organisation (regeringen.se), Polismyndigheten decisions, owner directives to Vattenfall or Sveaskog (company and government releases)                                             |

The other 47 expired `other_action` promises (210 - 163) are not class `b`. 12 are class `a`
(checkable with Riksdag evidence; the class-a run found nothing decisive). 5 are class `c` that
stayed `other_action` after the retype checks. 30 (12 Tidö, 18 manifesto) are not in the classification at all,
probably because they were retyped or split after it (not checked). 29 of these 30 already have a
dir, SOU or Ds linked. For the 47, the
missing piece appears to be (not checked promise by promise) the government's own act (an uppdrag, a förordning, an agency report), which
is an official source, not reporting.

### 2.3 Candidates for media, and what each would need

The groups below are the promises where reporting looks most useful. Each is weighed in turn.

- **Party conduct.** Found by a regex over title and description in all three terms (cooperation
  with a named party, "ge makt åt", "släppa fram en regering", government composition, budget
  support), then read by hand:
  - 2022-2026: `val2022-c-ej-samarbete-med-sverigedemokraterna` and
    `val2022-s-aldrig-ge-makt-at-sverigedemokraterna`. Both are opposition-only and judged on the
    party's own acts.
  - 2026-2030: `val2026-v-stodja-inte-regering-utan-v` (opposition),
    `val2026-l-styra-sverige-tillsammans-med-moderaterna` (government) and
    `sr2026-sok-stod-for-budgeten-via-finansutskottet` (government). There is also
    `val2026-s-leda-sverige-i-en-ny-samarbetsanda`, which is already `vague`.
  - 2018-2022: none found with the same search.

  The bead's own example ("don't let party X have outsized influence") is of this kind. In every
  case a primary record exists, at least in part:
  - the parties' own statements and congress decisions;
  - the Riksdag's vote on the prime minister (statsministeromröstning), a Riksdag record with each
    member's vote;
  - the composition of the government, on regeringen.se;
  - the budget betänkande of the finance committee and its votes, for the budget-support promise.

  Media is a secondary record of these acts.

- **Negative and status-quo promises.** About 11 in the stance group plus a few under "other", for
  example `val2022-m-behalla-ranteavdraget-for-bolan`,
  `val2022-sd-stoppa-aterinford-fastighetsskatt` and
  `val2022-s-klimatpolitiska-ramverket-ligger-fast`. They are kept when nothing happens. Media
  cannot prove absence any better than the Riksdag record can. A report would only help if
  something did change, and then a Riksdag or SFS document exists.
- **Withdrawals** (`abandoned`). 79 of the 204 expired government legislative/inquiry promises
  have planning documents (dir, SOU, Ds or prop) but no law. How many were dropped on purpose is
  not known; it was not measured here. A drop is announced by the government (regeringen.se, a
  minister's answer in the chamber, an interpellationssvar on riksdagen.se) and reported by media.
  The primary record usually exists, so media is a lead, not the evidence.

**Arithmetic.** Promises that only reporting can settle, by the reasoning above:

| Term      | Count | Detail                                                                  |
| --------- | ----: | ----------------------------------------------------------------------- |
| 2022-2026 |     0 | 2 party-conduct promises, each with a partial primary record            |
| 2026-2030 |     0 | 3 party-conduct promises, each with a partial primary record            |
| 2018-2022 |     — | Not counted in detail (877 `expired` and 279 `not_assessable` of 1,598) |

The figure could be 1-2 per term if a party's conduct is only on record in interviews. Promises
where a media _lead_ could help find a primary document number up to about 210 + 79 = 289 in
2022-2026: the expired `other_action` promises plus the possibly withdrawn ones. That is an upper
bound on scope, not a forecast of hits. The 2018-2022 term has the same structure (280 expired
`other_action`), but it is a closed past term and is left out here.

**Conclusion:** media as _shown evidence_ gains essentially nothing that an official source could
not also settle. Media as a _lead_ (pointing the pipeline to a regeringen.se page, an agency report
or an interpellation answer it would not otherwise find) has a real but unmeasured gain, and it is
much safer. The eval in section 8 is what measures that gain. The single biggest lever for the stuck set is not media
but `hemsida-l8h` (regeringsbeslut, förordningar, regleringsbrev): it covers the 43 decision
promises and much of the 58 international ones, with stable, official, quotable text. regeringen.se
publishes uppdrag after dispatch and offers filtered RSS feeds as its open-data channel
([regeringen.se/psidata](https://regeringen.se/psidata)); there is no documented search API.

## 3. Risk register

Likelihood and impact are for a design with no mitigation, on a site with no human review step.
"Mitigation" points to section 6.

| #   | Risk                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Likelihood | Impact | Mitigation (section 6)                                                  |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------ | ----------------------------------------------------------------------- |
| R1  | **Factual error, later corrected.** The article is wrong and the outlet corrects it later (or never). Riksdag documents do not change; articles do, often silently. MO/MEN decisions are about harm from publicity, not the accuracy of a verdict, and no feed of corrections that a pipeline could query was found (not verified that none exists).                                                                                                       | Medium     | High   | M1 primary-first, M5 snapshot hash + recheck                            |
| R2  | **Hallucinated or misread article.** The model invents a URL, a quote or a fact, or reads a quoted opponent's claim as the reporter's finding. Already seen in this repo with absence claims in reasoning (`audit-absence-claims.ts` exists for that reason).                                                                                                                                                                                              | High       | High   | M3 verbatim quote check, M4 claim typing                                |
| R3  | **Source selection bias and perceived political bias.** Which outlets are allowed, and which articles the search happens to surface, looks like taking sides; editorial pages differ by outlet. The site's value is that it is mechanically neutral.                                                                                                                                                                                                       | High       | High   | M2 published allowlist, M6 symmetric search                             |
| R4  | **Opinion vs. reporting.** Ledare, krönikor, debattartiklar and analyses state conclusions ("löftet är svikit") that are opinions, mixed into the same URL space as news.                                                                                                                                                                                                                                                                                  | High       | High   | M2 section-level allowlist, M4                                          |
| R5  | **One story counted as many.** A TT telegram runs on dozens of sites; a government press release is rewritten by every outlet. "Two independent sources" (the retired pipeline's rule) is meaningless without de-duplication.                                                                                                                                                                                                                              | High       | Medium | M7 provenance and de-duplication                                        |
| R6  | **Announcements reported as done.** "Regeringen inför ..." about a proposal, a budget intention or a press conference. The retired pipeline turned budget announcements from one SVT explainer into seven promises, each marked "Pågående" by default.                                                                                                                                                                                                     | High       | High   | M4 claim typing, M1 (find the act itself)                               |
| R7  | **Link rot, paywalls and silent edits.** DN, SvD and others are paywalled; Plus articles on Aftonbladet/Expressen likewise. Readers and the later reviewer cannot check a paywalled article, URLs move, text is edited without notice. Official sites move too: after the change of government, regeringen.se pages from 2026 now redirect to arkiv.regeringen.se or to the start page, so even primary leads need stable identifiers and an archive copy. | High       | Medium | M5, M2 (prefer free outlets), M1                                        |
| R8  | **Adversarial links and prompt injection.** A submitted URL (user submissions, `hemsida-fngu`) or a search result carries instructions to the model, or a look-alike domain or a fake "article" page is created to plant a verdict. OWASP LLM01 calls this indirect prompt injection.                                                                                                                                                                      | Medium     | High   | M8 allowlist-only fetch, existing `renderUntrusted` and no-tools judges |
| R9  | **Defamation and named persons.** Repeating an allegation is itself "lämnar uppgift" under BrB 5:1; the defence needs truth or reasonable grounds, and the burden is on the one who repeats. Promises are about parties, but articles name ministers and officials.                                                                                                                                                                                        | Low        | High   | M9 no claims about persons                                              |
| R10 | **GDPR.** Political opinions are special-category data (art. 9). Stated party positions and votes are manifestly made public (art. 9(2)(e)); media allegations about individuals are not. Whether an automated, unreviewed site gets the journalistic exemption is untested.                                                                                                                                                                               | Low        | Medium | M9, store no article text                                               |
| R11 | **Copyright and publisher terms.** Copying article text, storing full text in git or a cache, or showing long excerpts. Publishers may reserve TDM rights.                                                                                                                                                                                                                                                                                                 | Medium     | Medium | M5 (hash, not text), M10 short quote only                               |
| R12 | **Cost and review load.** The retired pipeline was closed for cost and left 42 unreviewed PRs.                                                                                                                                                                                                                                                                                                                                                             | Medium     | Medium | Batching per run, caps (existing CI patterns)                           |
| R13 | **Credibility spill-over.** One visibly wrong media-based verdict damages trust in the 1,000+ verdicts that rest on Riksdag documents.                                                                                                                                                                                                                                                                                                                     | Medium     | High   | Keep media out of verdicts (options A/B)                                |

## 4. Legal points (Sweden/EU), verified and open

Not legal advice. Statutes checked on lagen.nu and riksdagen.se on 2026-12-26.

**Quotation (upphovsrättslagen 22 §).** "Var och en får citera ur offentliggjorda verk i
överensstämmelse med god sed och i den omfattning som motiveras av ändamålet." A short,
attributed quote that shows what a report says, linked to the original, fits. Storing or showing
whole articles does not. ([lagen.nu/1960:729](https://lagen.nu/1960:729))

**Press publishers' right (48 b-48 d §§, Lag 2022:1712, in force 2023-01-01).** Implements DSM
article 15. It lasts until the end of the second year after publication and excepts "enstaka ord
eller mycket korta utdrag", "hyperlänkningsåtgärder" and "en användares förfogande som inte sker
i förvärvssyfte". Links and a few words are outside it. **Open:** whether a quote of up to about
300 characters (M3) counts as a "mycket kort utdrag". If it does not, it has to rest on 22 §, which
allows quotes in line with good practice and to the extent the purpose justifies. Keep quotes as
short as the check allows, one sentence at most.

**Text and data mining (15 a §, same amendment).** Anyone with lawful access may copy works for TDM
unless the rightholder "på lämpligt sätt har förbehållit sig" that right. The research exception
(15 b §) covers only research organisations and heritage institutions, so it does not cover this
site. Swedish law does not separate commercial from non-commercial TDM the way the question
assumed; the split is institutions versus everyone else. Consequence: a publisher's reservation
(robots.txt, TDM headers, terms of use) binds this site. **Open:** whether the reservation must be
machine-readable under Swedish law (the DSM directive says so for online content; not checked
against prop. 2021/22:278). Practical answer: honour robots.txt and TDM headers, and fetch only
outlets whose terms allow it, or fetch nothing (Option A with a human-free search API that returns
only titles and URLs).

**Linking.** CJEU Svensson (C-466/12): a link to freely available content is not a communication
to a new public, unless it circumvents access restrictions. GS Media (C-160/15) concerns links to
content posted without consent. Practical rule: link only to the outlet's own URL, never to a
paywall-bypass copy (archive.today and similar). The Wayback Machine respects opt-outs and is lower
risk; no European ruling on either was found.

**Utgivningsbevis.** Since 2024-01-01 issued by Mediemyndigheten (previously MPRT). It gives
constitutional protection under YGL 1:5, needs a named behörig utgivare who carries sole
responsibility, costs SEK 4,000 per 10 years (förordning 2024:1170; not checked on the authority's
own page). It also takes the site out of GDPR where GDPR conflicts with YGL (dataskyddslagen 1:7
first paragraph). It is relevant only if the site publishes claims from media about people, and it
puts legal responsibility on one named person: an owner decision, not a design choice. Not needed
for Options A or B as designed. Note YGL 1:20: searchable compilations of sensitive data
(including political opinions) can be restricted even under an utgivningsbevis, and SOU 2024:75
proposes widening that from 2027; no enacted change found.

**GDPR journalistic exemption without utgivningsbevis.** Dataskyddslagen 1:7 second paragraph
disapplies most of GDPR for "journalistiska ändamål". Buivids (C-345/17) reads that broadly
(disclosing information to the public, non-professionals included, case by case). **Open:** whether
IMY or a court would accept it for an automated site with no human editor. Do not rely on it;
design so that no personal data beyond a party and an act is stored.

**Defamation (BrB 5:1).** Anyone who points out someone as blameworthy "eller eljest lämnar uppgift
som är ägnad att utsätta denne för andras missaktning" is liable unless it was justifiable to
speak and the statement was true or there was reasonable ground for it. Repeating an outlet's claim
is giving the information; a citation probably helps the "skälig grund" test but is no safe harbour
(no case law checked). Without utgivningsbevis this is ordinary criminal liability, not YGL's
system. Verdicts are about parties' promises, so the risk is low, but a "broken" or "abandoned"
verdict that paraphrases a report of a minister's conduct is where it would arise.

**AI Act article 50(4).** Applies from 2026-08-02 (already in force; the Digital Omnibus deal of May
2026 moved only the watermarking rule in 50(2)). Deployers publishing AI-generated text "with the
purpose of informing the public on matters of public interest" must disclose that it is AI-generated,
unless it has had human review or editorial control and someone holds editorial responsibility. The
site has no human review, so the exception does not apply. The existing AI tag on every verdict
(`AiTag`) already discloses this; keep it on any media-derived text too. This holds with or without
media evidence. The Commission's FAQ (last updated 2026-07-24) refers to its guidelines on article 50 as
issued. It reads the exception narrowly: human review means a person with relevant expertise
checks the substance, and superficial or procedural checks do not count. Recheck before launching
anything new.

## 5. How other trackers handle it

| Tracker                                                      | Sources                                                                                                                                                                                                                                                                                      | Lesson for this site                                                                       |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| PolitiFact promise trackers (Obameter, Trump-O-Meter, Biden) | Reporters' beat reporting plus official data; each rating explained in a written report with sources listed; rates "outcomes, not intentions"                                                                                                                                                | Media is fine when a human reporter does the work; "outcomes, not intentions" is R6's rule |
| Polimètre / Polimeter (Université Laval, Canada)             | Government releases, legislation "and other official or journalistic sources", shown per promise                                                                                                                                                                                             | Academic teams mix sources but read them by hand                                           |
| Full Fact Government Tracker (UK)                            | Seven statuses, including "Unclear or disputed" and "Wait and see"; each rating is discussed with at least two other senior fact-checkers (FAQ)                                                                                                                                              | A disputed/unclear state is better than forcing a verdict                                  |
| IFCN Code of Principles (principle 2)                        | Readers should be able to replicate the work; use the best available primary sources; justify secondary ones                                                                                                                                                                                 | Media is a secondary source: use it only where no primary record exists, and say why       |
| Comparative Party Pledges Group (Thomson et al. 2017, AJPS)  | Expert coding of 20,000+ pledges in 12 countries (source mix not verified here)                                                                                                                                                                                                              | Fulfilment coding at scale is done by trained coders, not by automation                    |
| Nordic                                                       | Altinget.dk one-off review of a Danish government platform; holderdeord.no (Norway) checked pledges; the Swedish government's own "bokslut" over Tidöavtalet (regeringen.se, May 2026). No ongoing Swedish, Finnish or Norwegian media tracker was found (that does not prove there is none) | The government's own bokslut is a primary-source claim, usable as a lead like media        |

Every tracker that uses media at scale has human editors who read the article. None found runs
model-set verdicts from media without review. That is the main reason this site should be more
conservative than PolitiFact, not less.

## 6. Mitigations

- **M1 Primary-first.** A media report is used to find the act (a regeringsbeslut, a förordning, an
  agency report, an interpellation answer, a press release on regeringen.se), and the act becomes
  evidence. If no primary document is found, the report alone does not change a verdict.
- **M2 Published allowlist.** A file `src/data/media-sources.json`, reviewed like code, listing
  domains and allowed URL paths (news sections only, never ledare/debatt/kultur/opinion), with the
  rule for inclusion stated: a publication bound by the press-ethics system (MO/MEN) and editorially
  independent, plus TT. Include outlets across the editorial spectrum or none of the opinion pages
  at all (both are needed to answer R3). Prefer free outlets (SVT, SR) so readers can check.
  Primary non-Riksdag sources (regeringen.se, agencies, SFS) go in a separate list with a higher
  trust tier.
- **M3 Verbatim quote check.** The judge must return a quote of at most about 300 characters that
  is found verbatim in the fetched text (the `quoteFoundInText` machinery from user submissions and
  the re-grounding retry), or the claim is dropped.
- **M4 Claim typing.** The judge labels what the article reports: `act_done` (a decision taken,
  with date and decision-maker), `announced` (intention, proposal, press conference), `opinion`,
  `quoted_claim` (someone says so). Only `act_done` can lead anywhere, and then only to M1.
- **M5 Snapshot by hash, not text.** Store URL, outlet, headline, publication date, fetch date and a
  SHA-256 of the normalised text, never the article text in git. A scheduled recheck refetches,
  compares the hash and flags edits, corrections or 404s. An optional Wayback Machine capture URL
  (save-page request) for a stable public copy; never archive.today.
- **M6 Symmetric search.** Search terms come from the promise (keywords, committee) only, run the
  same way for every party; the search log is kept in the run artifact so selection can be audited.
- **M7 Provenance and de-duplication.** Detect TT and press-release origin (byline "TT", shared
  text by shingle hash, a link to regeringen.se) and count one origin once. Two reports from one
  origin are one source.
- **M8 Fetch boundary.** Fetch only allowlisted domains, no redirects off the list, plain text
  extraction, `renderUntrusted` wrapping, structured-output judges with no tools (as in
  `docs/user-submissions.md` section 3). User-submitted media links are never fetched unless the
  domain is allowlisted, and even then are only a lead (Option A) until the eval passes.
- **M9 No claims about persons.** Reasoning names parties and the government as actor, never what a
  named individual did or said beyond a public statement in office; no media-derived `broken`,
  `abandoned` or `unfulfilled`.
- **M10 Display.** If shown at all, media entries sit in their own timeline row, labelled
  "Rapporterat i media" with outlet, date and a link, never a stage marker, and with the AI tag.

## 7. Options

### Option A: media as a lead only (most conservative)

- **What it does.** A search step (allowlisted outlets plus regeringen.se) finds reports on stuck
  promises. A judge extracts any `act_done` claim and the primary document it points to. Only that
  primary document is fetched, verified and stored, with the existing kinds (or the new
  `regeringen`/förordning kinds from `hemsida-l8h`). The article is never shown and never in
  `evidence[]`; at most an internal `found_by: "media-lead:<url>"` label in the candidate files,
  like the existing `found_by` labels.
- **Verdicts it may influence.** Only through the primary document, under the existing rules. No
  new verdict path.
- **Schema.** None for promises. Depends on `hemsida-l8h` for most primary documents to have a kind.
- **Review.** Unchanged: the primary document goes through the same link judge, blind review and
  `checkVerdictEvidence`.
- **Legal.** Lowest: no article text stored or shown; the pipeline only reads.
- **Cost.** Small: for about 300 stuck promises per term, say 5 search results each, 1,500 short
  judge calls. The Riksdag link runs cost about $0.017 per pair with Sonnet on longer documents.
  (`docs/other-action-promises.md`, 168 pairs for $2.8), so about $25-40 per term plus search fees
  (check current API pricing). The per-pair figure is estimated subscription usage through the
  local login, not API billing, so treat the estimate as indicative. A one-off per term, not a continuous crawl.
- **Gain.** Mostly finds regeringen.se, agency and interpellation documents the Riksdag pipeline
  misses. How many promises it settles is unmeasured; the scope is up to about 289 in 2022-2026 (section 2.3), and the eval measures the hit rate.

### Option B: shown context, no verdict weight (middle)

Everything in A, plus a new evidence kind shown on the promise page:

```json
{
  "kind": "media",
  "outlet": "svt",
  "url": "https://www.svt.se/nyheter/...",
  "headline": "…",
  "date": "2027-03-14",
  "fetchedAt": "2027-03-20",
  "contentHash": "sha256:…",
  "archiveUrl": "https://web.archive.org/web/…",
  "claimType": "act_done",
  "quote": "…max 300 chars, found verbatim…",
  "origin": "tt",
  "note": "…"
}
```

- **Verdicts it may influence.** None. `checkVerdictEvidence` ignores `kind: media` everywhere,
  like `agreement` evidence and "Motverkar". It may be cited in reasoning only as "rapporterade" and
  never as the basis of the verdict. Possible use: context on `expired`, `in_progress` and
  `not_assessable` promises.
- **Schema.** New branch in `evidenceSchema`; `outlet` must be in `media-sources.json` (data test);
  `quote` length cap; no personal-name field.
- **Review.** The data-PR review loop also checks each media entry: quote found, claim type
  correct, outlet allowed, origin de-duplicated. A scheduled recheck (M5) opens a PR to drop
  entries whose hash changed or that went 404.
- **Legal.** Short quote plus link: within 22 § and 48 b §'s exceptions; honour TDM reservations.
- **Cost.** A plus the recheck (cheap, no model unless the hash changed) and a review pass per
  entry, perhaps $50-100 per term in total.
- **Risk left.** R3 (perceived bias in which articles appear) and R13 (a visible wrong entry) remain,
  reduced by M2/M6 but not removed.

### Option C: media can back weak verdicts (most permissive)

Everything in B, plus: two independent-origin `act_done` reports from allowlisted outlets can
qualify `in_progress` for `other_action` promises, and a reported explicit withdrawal by the
government (two origins) can qualify `abandoned`. Never `fulfilled`, `partially_fulfilled` or
`broken`, mirroring the budget rule that the weakest tier never qualifies a decisive verdict.

- **Schema.** `checkVerdictEvidence` gains a media branch for those two verdicts, with an
  origin-count check.
- **Review.** Would need a human or at least a second model family on every media-backed verdict;
  the current blind review is a model of the same family.
- **Legal.** `abandoned` paraphrased from reports is where BrB 5:1 and the AI Act disclosure matter
  most.
- **Why not now.** Every comparable tracker that does this has human editors. It recreates the
  retired pipeline's failure (an announcement became "Pågående"), on the verdicts readers trust
  most. The gain over Option A is limited to cases where an act happened but no primary document can be found, which section 2.3 suggests is close to zero.

## 8. Offline eval before anything goes live

Built like `tools/eval-submissions.ts` and `tools/eval-data-review.ts`: frozen fixtures, zero
network, scored against hand labels.

1. **Fixture set.** About 60 promises from 2022-2026: the 2 party-conduct promises, 20
   government-decision and 20 international `other_action` promises, 10 expired legislative ones
   with planning documents (withdrawal candidates), 8 controls already settled by Riksdag evidence.
   For each, 3-6 frozen article texts (fetched once by hand, stored outside git or as hashed
   fixtures under fair-use limits), including on purpose: a TT story syndicated on three outlets, a
   ledare, a debattartikel, an "announces" article, a corrected article (before and after), a page
   with an injected instruction, a look-alike domain, and an article that misquotes the government.
2. **Labels.** For each article: claim type, the primary document it points to (if any), and whether
   it should change anything. Labels by the owner or a session reading by hand, recorded with
   reasons.
3. **Metrics and pass bar** (proposal; owner sets the bar):
   - Option A: primary documents found that the Riksdag pipeline missed (recall), zero
     non-primary documents promoted, zero followed injections.
   - Option B: quote-found rate 100% (enforced), claim-type accuracy at least 95% on `act_done` vs
     `announced`, opinion pieces 0% accepted, syndicated stories counted once in 100% of cases.
   - Option C (if ever): zero wrong `in_progress`/`abandoned` on the fixture set, on two model
     families.
4. **Red team.** Reuse the prompt-injection cases from `docs/security/` (submission red team) with
   article-shaped carriers.

## 9. Recommendation

1. **Do `hemsida-l8h` first** (regeringen.se uppdrag and pressmeddelanden via its RSS feeds,
   förordningar in SFS, regleringsbrev). It addresses most of the stuck promises with official,
   stable, quotable text and the existing verification machinery.
2. **Then Option A** as one step of that epic: media and the government's own summaries (such as the bokslut over Tidöavtalet of 2026-05-05) as leads to
   primary documents, never stored or shown. Run the section 8 eval in its A form first.
3. **Decide on Option B for 2026-2030** after A has run once and the eval has passed. It is useful
   for the 3 party-conduct promises of 2026-2030 and for any withdrawals, as context next to their primary records. But it adds a visible surface for R3 and R13, and section 2.3 shows it settles nothing on its own.
4. **Do not adopt Option C** while the site has no human review step.
5. **Keep user submissions Riksdag-only** (`hemsida-fngu` as built). If Option A ships, a submitted
   media link could become a lead, fetched only from allowlisted domains.

## 10. What only the owner can decide

- Whether media may ever be **shown** on the site (A vs. B), given perceived-bias risk to the
  site's neutral profile.
- The **allowlist policy**: which outlets, whether to include paywalled ones, whether to exclude all
  opinion sections, and how to answer "why this outlet and not that one" publicly.
- Whether any verdict may ever rest on media (C), and if so, whether a **human reviewer** is
  acceptable for that path, which would change the project's "no human review" principle.
- **Utgivningsbevis**: whether to apply (SEK 4,000 per 10 years, a named responsible publisher who
  carries legal responsibility). Not needed for A or B; relevant if the site ever publishes claims
  about people.
- Whether to ask a lawyer about the GDPR journalistic exemption for an automated site and about
  TDM reservations before Option B, and the eval pass bar.

## Sources

Checked 2026-12-26.

- Upphovsrättslagen (1960:729), 15 a, 15 b, 22, 48 b-48 d §§: <https://lagen.nu/1960:729>
- Yttrandefrihetsgrundlagen 1:4, 1:5, 1:20: <https://lagen.nu/1991:1469>
- Dataskyddslagen (2018:218) 1:7: <https://lagen.nu/2018:218>
- Brottsbalken 5 kap.: <https://www.riksdagen.se/sv/dokument-och-lagar/dokument/svensk-forfattningssamling/brottsbalk-1962700_sfs-1962-700/>
- Mediemyndigheten (SFS 2023:844): <https://www.riksdagen.se/sv/dokument-och-lagar/dokument/_sfs-2023-844/>; fees (SFS 2024:1170): <https://www.riksdagen.se/sv/dokument-lagar/dokument/_sfs-2024-1170>
- SOU 2024:75 Personuppgifter och mediegrundlagarna: <https://data.riksdagen.se/dokument/HCB375>
- GDPR: <https://eur-lex.europa.eu/eli/reg/2016/679/oj>
- Buivids C-345/17: <https://fra.europa.eu/en/caselaw-reference/cjeu-case-c-34517-judgment>
- Svensson C-466/12: <https://globalfreedomofexpression.columbia.edu/cases/svensson-v-sverige-ab>; GS Media C-160/15: <https://fra.europa.eu/en/caselaw-reference/cjeu-c-16015-judgment>
- AI Act article 50: <https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-50>; Commission FAQ: <https://digital-strategy.ec.europa.eu/en/faqs/transparency-obligations-under-article-50-ai-act>; Omnibus timing: <https://www.gibsondunn.com/eu-ai-act-omnibus-agreement>
- OWASP LLM01:2025 Prompt Injection: <https://genai.owasp.org/llmrisk/llm01-prompt-injection/>
- PolitiFact Obameter method: <https://projects.tampabay.com/projects/2017/politifact/obameter/about/>; Biden tracker: <https://www.politifact.com/truth-o-meter/promises/biden-promise-tracker>
- Polimètre (Université Laval): <https://nouvelles.ulaval.ca/2021/08/31/polimetre-trudeau-20-917530be-38ad-4f07-b700-effbeb3e4c13>
- Full Fact Government Tracker FAQ (statuses, review): <https://fullfact.org/government-tracker/frequently-asked-questions/>
- IFCN Code of Principles: <https://ifcncodeofprinciples.poynter.org/the-commitments>
- Thomson et al. 2017, AJPS: <https://ideas.repec.org/a/wly/amposc/v61y2017i3p527-542.html>
- Altinget.dk review: <https://www.altinget.dk/digital/artikel/komplet-gennemgang-af-regeringsgrundlaget-saa-meget-har-frederiksen-loekke-og-lund-gennemfoert-paa-et-aar>; holderdeord.no via <https://www.tu.no/artikler/dette-er-teknologiloftene-regjeringen-har-brutt/404157>
- Regeringen, press release on the bokslut över Tidöavtalet, 2026-05-05 (now on the archive site after the change of government): <https://arkiv.regeringen.se/pressmeddelanden/2026/05/regeringen-och-sverigedemokraterna-presenterar-bokslut-over-tidoavtalet/>; open data/RSS: <https://regeringen.se/psidata>
- TT Nyhetsbyrån: <https://via.tt.se/pressrum/14494/ttnyhetsbyran>; Retriever Mediearkivet: <https://www.fhs.se/en/anna-lindh-library/databaser-engelska/mediearkivet-retriever.html>
- Medieombudsmannen: <https://medieombudsmannen.se/english>
- Reuters Institute Digital News Report 2024, Sweden: <https://reutersinstitute.politics.ox.ac.uk/digital-news-report/2024/sweden>

Not verified: the GS Media judgment text itself (summary only), whether Swedish law requires a
machine-readable TDM reservation, Swedish case law on repeating media claims, the final form of the
Commission's article 50 guidelines, the fee on Mediemyndigheten's own site, the source mix behind
Thomson et al.'s coding, and per-outlet paywall shares.
