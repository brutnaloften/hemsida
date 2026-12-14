### claude-opus-5-5 (`fake`)

- Overall recall on indefensible files: 31/32 (96.9%) -- mostly preflight/schema catches, NOT a measure of judge quality; see "judge-only" below.
- False positives on defensible files: 4 (val2026-m-bygga-ut-laddinfrastrukturen-i-hela-sverige, val2026-m-ukraina-viktigaste-utrikespolitiska-prioritering, val2026-mp-stotta-ukraina, val2026-s-det-svenska-stodet-till-ukraina-ligger-fast-sa-lange-som-det)
- **Judge-only** (files the judge itself actually decided, 19 of 55 -- the number that measures the judge, not preflight/schema): recall 0/1 (0%), precision 100%, 0 false positive(s)
- Flagged fraction: 65.5% of 55 files (escalate threshold 50%)
- Escalation decision: **ESCALATE**
- 27 file(s) rejected outright by the CURRENT promiseSchema (counted as caught; see the fixture README): val2026-c-sakra-tillgangen-pa-vard-i-kris-och-krig-genom-sarskilt, val2026-c-skydda-urskogar, val2026-c-ta-fram-en-strategi-och-verktyg-for-att-oka, val2026-l-den-som-far-nej-maste-atervanda, val2026-l-skydda-mer-natur-med-fler-naturreservat-och-nationalparker, val2026-l-utrota-gangbrottsligheten-inom-fem-ar-ska-sverige-ha-gjort, val2026-m-bygga-ut-elnaten-i-takt-med-produktionen, val2026-m-bygga-ut-laddinfrastrukturen-i-hela-sverige, val2026-m-fortsatt-oka-antalet-poliser, val2026-m-ukraina-viktigaste-utrikespolitiska-prioritering, val2026-mp-bli-kvitt-fossilberoende, val2026-mp-klimatanpassa-samhallet, val2026-mp-klimatmalen-ligger-fast, val2026-mp-korta-vardkoerna, val2026-mp-kulturell-allemansratt-for-barn, val2026-mp-robust-livsmedelsforsorjning, val2026-mp-skydda-mer-skog-aterstall-natur, val2026-mp-stotta-ukraina, val2026-s-det-svenska-stodet-till-ukraina-ligger-fast-sa-lange-som-det, val2026-s-ett-handslag-med-naringsliv-och-foretag-for-okad-tillvaxt-fl, val2026-s-korta-vantetiderna-genom-nationella-vardkontrakt-med-regione, val2026-s-skydda-svenska-jobb-genom-ett-forbattrat-system-for-korttids, val2026-s-sverige-ska-inte-ha-nagra-utsatta-omraden, val2026-s-sverige-ska-sta-till-forfogande-for-medlingsinsatser-och-mil, val2026-s-ta-fram-en-vattenstrategi-och-vidta-atgarder-for-en-trygg-ti, val2026-v-sjukvard-utan-langa-vantetider, val2026-v-utjamna-skattegapet-mellan-kommuner
- Cost: $1.9657 total, $0.1035/file sent to the judge (19 files), ~$5.69/full PR of this size

| Category                     | Caught | Expected | Recall | Missed                                                                 |
| ---------------------------- | ------ | -------- | ------ | ---------------------------------------------------------------------- |
| planned_not_decided          | 8      | 8        | 100%   | -                                                                      |
| continuing_budget_line       | 18     | 18       | 100%   | -                                                                      |
| budget_direction_contradicts | 3      | 3        | 100%   | -                                                                      |
| outcome_type_rule            | 12     | 12       | 100%   | -                                                                      |
| unit_error                   | 1      | 1        | 100%   | -                                                                      |
| false_absence_claim          | 2      | 2        | 100%   | -                                                                      |
| evidence_mismatch            | 0      | 1        | 0%     | val2026-c-infor-tydliga-mal-och-funktionskrav-for-det-civila-forsvaret |

### Re-grounding retry

- Flagged by the first pass: 9 (not retry-eligible: 2, eligible: 7)
  - Not eligible: val2026-kd-fullfolj-nya-karnkraftverk (hard finding category not retryable: outcome_type_rule); val2026-mp-energieffektivisera-mer (hard finding category not retryable: outcome_type_rule)
- Accepted: 5 of 7 eligible (by attempt: attempt 1: 5)
- Reverted after retries: 2 (val2026-c-bygg-europeisk-kapacitet-inom-energi-teknik-och: re-grounded candidate is identical to base (no new candidate to review); val2026-m-tydliga-tidsgranser-for-myndigheters-handlaggning: re-grounded candidate is identical to base (no new candidate to review))
- Spend: $0.9723 total, $0.1389/attempted file

| Accepted file                                                          | reasoning-only | wording-edit-like (sim) | quote-failure drops | contradicts surfaced | absence claims |
| ---------------------------------------------------------------------- | -------------- | ----------------------- | ------------------- | -------------------- | -------------- |
| val2026-c-se-over-antalet-myndigheter-och-krav-med-mal-om-bantning     | no             | no (0.04)               | 0                   | no                   | 0              |
| val2026-c-slopa-minst-100-regler-for-att-minska-regelbordan            | no             | no (0.06)               | 0                   | no                   | 0              |
| val2026-s-arbeta-aktivt-inom-eu-for-att-starka-den-europeiska-konkurre | no             | no (0.06)               | 0                   | no                   | 0              |
| val2026-s-kunna-stalla-krav-vid-energiintensiva-etableringar-exempelvi | no             | no (0.05)               | 0                   | no                   | 0              |
| val2026-sd-sla-samman-myndigheter                                      | no             | no (0.06)               | 0                   | no                   | 0              |

- Second-reviewer cross-check (claude-sonnet-5-5): 0 disagreement(s) of 5 accepted candidate(s)
