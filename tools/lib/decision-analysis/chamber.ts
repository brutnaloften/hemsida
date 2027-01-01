/**
 * The Analys of a chamber vote (hemsida-w7hx). There is no betänkande and no bill: the writer gets
 * the item of the day's protocol, the party votes and the linked promises.
 */
import { partyStance } from '../../../src/lib/decision-page.ts';
import { PARTIES, type Decision } from '../schema.ts';
import { renderUntrusted } from '../submission/untrusted.ts';
import type { LinkedPromise } from './data.ts';
import type { DecisionMaterial } from './material.ts';

const RULES = {
  prime_minister:
    'Riksdagen prövar talmannens förslag till statsminister. Förslaget faller bara om minst 175 ledamöter röstar nej. Den som avstår röstar inte emot.',
  prime_minister_support:
    'Riksdagen prövar efter valet om statsministern har tillräckligt stöd. Statsministern måste avgå bara om minst 175 ledamöter röstar nej. Den som avstår röstar inte emot.',
  no_confidence:
    'Riksdagen prövar ett yrkande om misstroendeförklaring. Den går igenom bara om minst 175 ledamöter röstar ja. Att avstå har samma verkan som att rösta nej.',
} as const;

const OUTCOMES = {
  prime_minister: ['riksdagen säger ja till förslaget', 'riksdagen förkastar förslaget'],
  prime_minister_support: ['statsministern sitter kvar', 'statsministern måste avgå'],
  no_confidence: ['misstroendeförklaringen går igenom', 'misstroendeförklaringen går inte igenom'],
} as const;

export function chamberMaterial(
  d: Decision,
  linked: LinkedPromise[],
  paragraphs: readonly string[],
): DecisionMaterial {
  const vote = d.points[0]!.vote!;
  const kind = d.chamber_vote!.kind;
  const [ja, nej, avstar, borta] = vote.totals;
  const side = (value: string) =>
    PARTIES.filter((party) => partyStance(vote.parties[party]) === value).join(', ') || '-';
  const rows = PARTIES.flatMap((party) => {
    const row = vote.parties[party];
    return row ? [`${party} ${row[0]}/${row[1]}/${row[2]}`] : [];
  }).join(', ');
  const label = `Protokoll ${d.chamber_vote!.protocol}`;
  const heading = `${label}, id ${d.dok_id}`;
  const fullText = paragraphs.join('\n');
  const prompt = [
    `Omröstning i kammaren: ${d.title}, ${d.date}. Utfall: ${OUTCOMES[kind][d.outcome === 'adopted' ? 0 : 1]}.`,
    `Regeln: ${RULES[kind]}`,
    `Rösterna (tabellen visas redan på sidan): ${ja} ja, ${nej} nej, ${avstar} avstår, ${borta} frånvarande. Ja: ${side('yes')}. Nej: ${side('no')}. Avstår: ${side('abstain')}. Ja/nej/avstår per parti: ${rows}.`,
    '',
    'Löften som omröstningen rör (listan visas redan på sidan, med varje partis röst):',
    ...(linked.length > 0
      ? linked.map(
          (p) =>
            `- ${p.parties.join(', ')}: "${p.title}". ${p.description} [${p.against ? 'omröstningen MOTVERKAR löftet' : 'omröstningen går i löftets riktning (en del av löftet)'}]`,
        )
      : ['(inga)']),
    '',
    'Dokument:',
    `${heading} (kammarens protokoll: ärendet, debatten och beslutet):`,
    renderUntrusted(heading, fullText),
  ].join('\n');
  return {
    decision: d,
    linked,
    documents: [{ id: d.dok_id, kind: 'prot', label, fullText }],
    opposing: [],
    prompt,
    checkText: '(The protocol item is given in full above.)',
  };
}
