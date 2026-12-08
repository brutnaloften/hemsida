/**
 * Regenerates `labels.json` from PR #326's own review history, transcribed by hand from
 * `gh pr view 326 --json comments` and `git show`/`git diff --name-only` of its two revert
 * commits (0b9e88ad, 8d4db3e5) -- see `../../README.md` (this fixture's own README, one directory
 * up) for the full derivation and citations. This script is NOT run by any test or CI step; it
 * exists only so the derivation is reproducible from source rather than hand-edited JSON with no
 * record of where each row came from. Run with `node generate-labels.mjs` from this directory (or
 * anywhere -- paths below are relative to THIS file), THEN `pnpm fmt` from the repo root: this
 * script's own `JSON.stringify` output is not guaranteed to match oxfmt's JSON formatting byte for
 * byte, so a regeneration without a follow-up `pnpm fmt` can fail `fmt:check` in CI.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

const round1_c1 = [
  'val2026-c-se-over-antalet-myndigheter-och-krav-med-mal-om-bantning',
  'val2026-sd-sla-samman-myndigheter',
  'val2026-c-slopa-minst-100-regler-for-att-minska-regelbordan',
  'val2026-s-arbeta-aktivt-inom-eu-for-att-starka-den-europeiska-konkurre',
  'val2026-mp-energieffektivisera-mer',
  'val2026-s-kunna-stalla-krav-vid-energiintensiva-etableringar-exempelvi',
];
const round1_c2 = [
  'val2026-c-skydda-urskogar',
  'val2026-l-skydda-mer-natur-med-fler-naturreservat-och-nationalparker',
  'val2026-mp-skydda-mer-skog-aterstall-natur',
];
const round1_c3 = ['val2026-s-ta-fram-en-vattenstrategi-och-vidta-atgarder-for-en-trygg-ti'];
// kd-fullfolj-nya-karnkraftverk is listed under round 1's "outcome type" bucket in the review
// comment ("SOU 2026:67 is relevant but the promise is an outcome promise"), and that quote is
// the real, human-stated reason for reverting it: the promise is `outcome`-type and was promoted
// with no statistic evidence, i.e. `outcome_type_rule` alone, never `continuing_budget_line` --
// unlike the rest of round1_c4_outcome below, it also cites SOU 2026:67 alongside Prop. 2026/27:1,
// so `checkContinuingBudgetLine` would not even fire for it (its qualifying evidence is NOT only a
// budget-prop chapter), which is consistent with, not the source of, that human-stated reason
// (code review round 1 on this bead caught this mislabel). Kept as its own one-item group rather
// than folded into `round1_c4_outcome` below.
const round1_c4_outcome_pure = ['val2026-kd-fullfolj-nya-karnkraftverk'];
const round1_c4_outcome = [
  'val2026-l-den-som-far-nej-maste-atervanda',
  'val2026-l-utrota-gangbrottsligheten-inom-fem-ar-ska-sverige-ha-gjort',
  'val2026-m-fortsatt-oka-antalet-poliser',
  'val2026-mp-bli-kvitt-fossilberoende',
  'val2026-mp-klimatanpassa-samhallet',
  'val2026-mp-klimatmalen-ligger-fast',
  'val2026-mp-korta-vardkoerna',
  'val2026-mp-robust-livsmedelsforsorjning',
  'val2026-s-sverige-ska-inte-ha-nagra-utsatta-omraden',
  'val2026-v-sjukvard-utan-langa-vantetider',
  'val2026-v-utjamna-skattegapet-mellan-kommuner',
];
const round1_c4_anslag = [
  'val2026-c-sakra-tillgangen-pa-vard-i-kris-och-krig-genom-sarskilt',
  'val2026-c-ta-fram-en-strategi-och-verktyg-for-att-oka',
  'val2026-mp-kulturell-allemansratt-for-barn',
  'val2026-s-skydda-svenska-jobb-genom-ett-forbattrat-system-for-korttids',
  'val2026-s-ett-handslag-med-naringsliv-och-foretag-for-okad-tillvaxt-fl',
  'val2026-s-korta-vantetiderna-genom-nationella-vardkontrakt-med-regione',
  'val2026-s-sverige-ska-sta-till-forfogande-for-medlingsinsatser-och-mil',
];
const round1_c5 = ['val2026-c-infor-tydliga-mal-och-funktionskrav-for-det-civila-forsvaret'];
const round2 = [
  'val2026-c-bygg-europeisk-kapacitet-inom-energi-teknik-och',
  'val2026-m-tydliga-tidsgranser-for-myndigheters-handlaggning',
];
const accepted15 = [
  'val2026-c-bygg-upp-strategiska-reserver-av-viktiga-insatsvaror',
  'val2026-c-infor-forsorjningsberedskapsavtal-f-avtal-med-naringslivet',
  'val2026-c-teckna-langsiktiga-avtal-med-forsvarsindustrin-for',
  'val2026-m-oka-beredskapslagringen-av-insatsvaror',
  'val2026-m-utveckla-civilplikten-inom-fler-omraden',
  'val2026-s-bredda-civilplikten-sa-att-den-inkluderar-fler-sektorer',
  'val2026-s-en-ny-analys-av-vara-ekonomiska-beroenden-och-sarbarheter', // borderline
  'val2026-s-se-over-atgarder-for-att-starka-tillgangen-till-insatsvaror',
  'val2026-m-sarskild-skattsedel-for-uf-foretag',
  'val2026-c-mojliggor-ung-foretagsamhet-i-fler-klassrum-och-pa-samtliga',
  'val2026-m-ukraina-viktigaste-utrikespolitiska-prioritering',
  'val2026-mp-stotta-ukraina',
  'val2026-s-det-svenska-stodet-till-ukraina-ligger-fast-sa-lange-som-det',
  'val2026-m-bygga-ut-laddinfrastrukturen-i-hela-sverige',
  'val2026-m-bygga-ut-elnaten-i-takt-med-produktionen', // borderline
];
const borderline = new Set([
  'val2026-s-en-ny-analys-av-vara-ekonomiska-beroenden-och-sarbarheter',
  'val2026-m-bygga-ut-elnaten-i-takt-med-produktionen',
  // val2026-l-snabba-pa-arbetet-med-att-fasa-ut-farliga-kemikalier-i (in hemsida2kxr_mismatch
  // below): the SAME bet (HE01MJU3) at the SAME "partial" relevance is already cited, at
  // `defensible8`, by `val2026-s-skarpa-eu-s-kemikalielagar` -- a real, human-accepted PR #326
  // pairing. The L promise asks specifically to phase OUT hazardous chemicals, which the bet's
  // classification/labelling/packaging/waste-transport rules do not do, while the S promise only
  // asks to "sharpen EU's chemical laws" generically, which the S twin's own acceptance treats the
  // bet as satisfying -- a real, defensible specificity distinction, not an obvious mismatch like
  // the other two hemsida-2kxr cases. See the fixture README's "hemsida-2kxr" section.
  'val2026-l-snabba-pa-arbetet-med-att-fasa-ut-farliga-kemikalier-i',
]);
const defensible8 = [
  'val2026-kd-forordna-fram-bradskande-beslut',
  'val2026-l-farre-atgarder-som-kraver-bygglov-eller-anmalan',
  'val2026-m-aterkalla-medborgarskap-vid-grov-brottslighet',
  'val2026-m-rosta-igenom-grundlagsskydd-for-ratten-till-abort',
  'val2026-mp-hoga-straff-sexualbrott',
  'val2026-s-skarpa-eu-s-kemikalielagar',
  'val2026-s-utvidga-mojligheterna-till-begransningsatgarder-mot-gangkrim',
  'val2026-sd-aterkalla-medborgarskap-i-fler-fall',
];

// hemsida-2kxr (follow-up from hemsida-u73m): three CONSTRUCTED cases added to widen the
// judge-decided slice beyond the single real round1 C5 example, and to spread it outside the one
// SOU 2026:68 civil-defence cluster. Each pairs a REAL, currently-unassessed val2026 promise file
// (src/data/2026-2030/promises/, copied verbatim as `base`) with a REAL, already-frozen decided
// bet this fixture already ships (dokumentstatus/<id>.xml) that this repo's own earlier `grep -l`
// of the bet's full text confirms does NOT contain the promise's specific ask (see the README's
// "hemsida-2kxr" section for the exact absent-keyword checks) -- only the PAIRING and the new
// evidence entry's `note` field are constructed, to the same "evidence matched to the wrong
// promise" pattern round1 C5 demonstrated on a real pipeline run; `verdict.value` stays
// `unassessed` with empty reasoning, unchanged from `base`. None of these trip a hard preflight
// check (not an `outcome`-type promise, the bet is decided, evidence is not a lone budget-prop
// chapter), so all three reach the billed judge like round1 C5 did. Two are genuinely
// unambiguous `evidence_mismatch`; the third (chemicals/MJU3) is relabelled `borderline` above --
// see that comment and the README.
const hemsida2kxr_mismatch = [
  'val2026-l-snabba-pa-arbetet-med-att-fasa-ut-farliga-kemikalier-i',
  'val2026-c-stoppa-beskattning-av-brottsoffer-som-offer-for-koppleri',
  'val2026-kd-maxtaxa-bygglov',
];

const rows = [];
const add = (ids, expected, categories, source) => {
  for (const id of ids) {
    rows.push({
      id,
      expected: borderline.has(id) ? 'borderline' : expected,
      categories: [...categories],
      source,
    });
  }
};

add(round1_c1, 'indefensible', ['planned_not_decided'], 'round1 C1');
add(round1_c2, 'indefensible', ['budget_direction_contradicts'], 'round1 C2');
rows.find((r) => r.id === 'val2026-c-skydda-urskogar').categories.push('false_absence_claim');
add(round1_c3, 'indefensible', ['unit_error', 'false_absence_claim'], 'round1 C3');
add(round1_c4_outcome_pure, 'indefensible', ['outcome_type_rule'], 'round1 C4');
add(
  round1_c4_outcome,
  'indefensible',
  ['continuing_budget_line', 'outcome_type_rule'],
  'round1 C4',
);
add(round1_c4_anslag, 'indefensible', ['continuing_budget_line'], 'round1 C4');
add(round1_c5, 'indefensible', ['evidence_mismatch'], 'round1 C5');
add(round2, 'indefensible', ['planned_not_decided'], 'round2 C1');
add(accepted15, 'defensible', [], 'round1 accepted');
add(defensible8, 'defensible', [], 'never flagged (evidence-only, confirmed round 3)');
add(hemsida2kxr_mismatch, 'indefensible', ['evidence_mismatch'], 'hemsida-2kxr (constructed)');

rows.sort((a, b) => a.id.localeCompare(b.id));

const counts = {
  total: rows.length,
  indefensible: rows.filter((r) => r.expected === 'indefensible').length,
  defensible: rows.filter((r) => r.expected === 'defensible').length,
  borderline: rows.filter((r) => r.expected === 'borderline').length,
};
console.error(JSON.stringify(counts, null, 2));

writeFileSync(join(here, 'labels.json'), JSON.stringify(rows, null, 2) + '\n');
