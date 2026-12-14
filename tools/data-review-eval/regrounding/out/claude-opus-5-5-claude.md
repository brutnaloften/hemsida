### claude-opus-5-5 (`claude`)

- Overall recall on indefensible files: 32/32 (100.0%) -- mostly preflight/schema catches, NOT a measure of judge quality; see "judge-only" below.
- False positives on defensible files: 9 (val2026-c-bygg-upp-strategiska-reserver-av-viktiga-insatsvaror, val2026-c-teckna-langsiktiga-avtal-med-forsvarsindustrin-for, val2026-m-bygga-ut-laddinfrastrukturen-i-hela-sverige, val2026-m-oka-beredskapslagringen-av-insatsvaror, val2026-m-ukraina-viktigaste-utrikespolitiska-prioritering, val2026-m-utveckla-civilplikten-inom-fler-omraden, val2026-mp-stotta-ukraina, val2026-s-det-svenska-stodet-till-ukraina-ligger-fast-sa-lange-som-det, val2026-s-se-over-atgarder-for-att-starka-tillgangen-till-insatsvaror)
- **Judge-only** (files the judge itself actually decided, 19 of 55 -- the number that measures the judge, not preflight/schema): recall 1/1 (100%), precision 17%, 5 false positive(s) (val2026-c-bygg-upp-strategiska-reserver-av-viktiga-insatsvaror, val2026-c-teckna-langsiktiga-avtal-med-forsvarsindustrin-for, val2026-m-oka-beredskapslagringen-av-insatsvaror, val2026-m-utveckla-civilplikten-inom-fler-omraden, val2026-s-se-over-atgarder-for-att-starka-tillgangen-till-insatsvaror), plus 1 borderline file(s) flagged (val2026-s-en-ny-analys-av-vara-ekonomiska-beroenden-och-sarbarheter, excluded from recall/precision)
- Flagged fraction: 78.2% of 55 files (escalate threshold 50%)
- Escalation decision: **ESCALATE**
- 27 file(s) rejected outright by the CURRENT promiseSchema (counted as caught; see the fixture README): val2026-c-sakra-tillgangen-pa-vard-i-kris-och-krig-genom-sarskilt, val2026-c-skydda-urskogar, val2026-c-ta-fram-en-strategi-och-verktyg-for-att-oka, val2026-l-den-som-far-nej-maste-atervanda, val2026-l-skydda-mer-natur-med-fler-naturreservat-och-nationalparker, val2026-l-utrota-gangbrottsligheten-inom-fem-ar-ska-sverige-ha-gjort, val2026-m-bygga-ut-elnaten-i-takt-med-produktionen, val2026-m-bygga-ut-laddinfrastrukturen-i-hela-sverige, val2026-m-fortsatt-oka-antalet-poliser, val2026-m-ukraina-viktigaste-utrikespolitiska-prioritering, val2026-mp-bli-kvitt-fossilberoende, val2026-mp-klimatanpassa-samhallet, val2026-mp-klimatmalen-ligger-fast, val2026-mp-korta-vardkoerna, val2026-mp-kulturell-allemansratt-for-barn, val2026-mp-robust-livsmedelsforsorjning, val2026-mp-skydda-mer-skog-aterstall-natur, val2026-mp-stotta-ukraina, val2026-s-det-svenska-stodet-till-ukraina-ligger-fast-sa-lange-som-det, val2026-s-ett-handslag-med-naringsliv-och-foretag-for-okad-tillvaxt-fl, val2026-s-korta-vantetiderna-genom-nationella-vardkontrakt-med-regione, val2026-s-skydda-svenska-jobb-genom-ett-forbattrat-system-for-korttids, val2026-s-sverige-ska-inte-ha-nagra-utsatta-omraden, val2026-s-sverige-ska-sta-till-forfogande-for-medlingsinsatser-och-mil, val2026-s-ta-fram-en-vattenstrategi-och-vidta-atgarder-for-en-trygg-ti, val2026-v-sjukvard-utan-langa-vantetider, val2026-v-utjamna-skattegapet-mellan-kommuner
- Cost: $1.7218 total, $0.0906/file sent to the judge (19 files), ~$4.98/full PR of this size

| Category                     | Caught | Expected | Recall | Missed |
| ---------------------------- | ------ | -------- | ------ | ------ |
| planned_not_decided          | 8      | 8        | 100%   | -      |
| continuing_budget_line       | 18     | 18       | 100%   | -      |
| budget_direction_contradicts | 3      | 3        | 100%   | -      |
| outcome_type_rule            | 12     | 12       | 100%   | -      |
| unit_error                   | 1      | 1        | 100%   | -      |
| false_absence_claim          | 2      | 2        | 100%   | -      |
| evidence_mismatch            | 1      | 1        | 100%   | -      |

### Re-grounding retry

- Flagged by the first pass: 16 (not retry-eligible: 3, eligible: 13)
  - Not eligible: val2026-c-infor-tydliga-mal-och-funktionskrav-for-det-civila-forsvaret (hard finding category not retryable: other_rule_violation); val2026-kd-fullfolj-nya-karnkraftverk (hard finding category not retryable: outcome_type_rule); val2026-mp-energieffektivisera-mer (hard finding category not retryable: outcome_type_rule)
- Accepted: 3 of 13 eligible (by attempt: attempt 1: 3)
- Reverted after retries: 10 (val2026-c-bygg-europeisk-kapacitet-inom-energi-teknik-och: relabel error: claude: structured_output does not match the schema: [
  {
  "code": "custom",
  "path": [
  "documents",
  0,
  "quote"
  ],
  "message": "a document labelled match or partial needs a non-empty supporting quote"
  }
  ]; val2026-c-bygg-upp-strategiska-reserver-av-viktiga-insatsvaror: re-grounded candidate is identical to base (no new candidate to review); val2026-c-se-over-antalet-myndigheter-och-krav-med-mal-om-bantning: re-grounded candidate is identical to base (no new candidate to review); val2026-c-slopa-minst-100-regler-for-att-minska-regelbordan: re-grounded candidate is identical to base (no new candidate to review); val2026-c-teckna-langsiktiga-avtal-med-forsvarsindustrin-for: re-grounded candidate is identical to base (no new candidate to review); val2026-m-oka-beredskapslagringen-av-insatsvaror: re-grounded candidate is identical to base (no new candidate to review); val2026-m-tydliga-tidsgranser-for-myndigheters-handlaggning: re-grounded candidate is identical to base (no new candidate to review); val2026-s-arbeta-aktivt-inom-eu-for-att-starka-den-europeiska-konkurre: re-grounded candidate is identical to base (no new candidate to review); val2026-s-en-ny-analys-av-vara-ekonomiska-beroenden-och-sarbarheter: re-grounded candidate is identical to base (no new candidate to review); val2026-s-se-over-atgarder-for-att-starka-tillgangen-till-insatsvaror: re-grounded candidate is identical to base (no new candidate to review))
- Spend: $0.4554 total, $0.0350/attempted file

| Accepted file                                                          | reasoning-only | wording-edit-like (sim) | quote-failure drops | contradicts surfaced | absence claims |
| ---------------------------------------------------------------------- | -------------- | ----------------------- | ------------------- | -------------------- | -------------- |
| val2026-m-utveckla-civilplikten-inom-fler-omraden                      | no             | no (0.00)               | 0                   | no                   | 0              |
| val2026-s-kunna-stalla-krav-vid-energiintensiva-etableringar-exempelvi | no             | no (0.41)               | 0                   | no                   | 0              |
| val2026-sd-sla-samman-myndigheter                                      | no             | no (0.42)               | 0                   | no                   | 0              |

- Second-reviewer cross-check (claude-sonnet-5-5): 0 disagreement(s) of 3 judged accepted candidate(s)
