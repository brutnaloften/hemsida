import { describe, expect, it } from 'vitest';
import {
  chamberDecisionFile,
  chamberSections,
  chamberVoteDate,
  protocolParagraphs,
  type MemberRow,
} from './chamber-votes.ts';
import { decisionId } from './decisions.ts';

const p = (lines: string[]) => lines.map((l) => `<p>${l}</p>`).join('\n');

/** `ja, nej, avstår, frånvarande` member rows of party S. */
const rows = (...counts: number[]): MemberRow[] =>
  counts.flatMap((n, i) =>
    Array.from({ length: n }, () => ({
      votering_id: 'ID-1',
      parti: 'S',
      rost: ['Ja', 'Nej', 'Avstår', 'Frånvarande'][i]!,
    })),
  );

const protocol = (heading: string, tally: string[], result: string, rule: string) => ({
  dok_id: 'HX099',
  number: '9',
  html: p([
    heading,
    'Anf. 1 TALMANNEN:',
    'Beslut',
    rule,
    'Votering:',
    ...tally,
    result,
    '§ 2 Justering av protokoll',
  ]),
});

const pm = (tally: string[], result: string) =>
  protocol(
    '§ 1 Prövning av förslaget till statsminister',
    tally,
    result,
    'Om minst 175 av riksdagens ledamöter röstar nej har riksdagen förkastat förslaget.',
  );

describe('chamberVoteDate', () => {
  it('puts the autumn in the first year and the spring in the second', () => {
    expect(chamberVoteDate('2022/23', '1017-1')).toBe('2022-10-17');
    expect(chamberVoteDate('2023/24', '0117-1')).toBe('2024-01-17');
    expect(chamberVoteDate('2022/23', 'KU10')).toBeUndefined();
  });
});

describe('chamberDecisionFile', () => {
  it('lets a proposed prime minister through when fewer than 175 vote no', () => {
    const decision = chamberDecisionFile({
      rm: '2022/23',
      beteckning: '1017-1',
      rows: rows(40, 150, 159),
      protocol: pm(
        ['40 för godkännande', '150 för avslag', '159 avstod'],
        'Mindre än hälften av riksdagens ledamöter hade röstat mot förslaget. Riksdagen hade alltså utsett Anna Testsson (S) till statsminister.',
      ),
    })!;
    expect(decision.id).toBe('2022-23-statsminister1017');
    expect(decision.outcome).toBe('adopted');
    expect(decision.chamber_vote).toEqual({
      kind: 'prime_minister',
      person: 'Anna Testsson',
      party: 'S',
      protocol: '2022/23:9',
    });
    expect(decision.points[0]!.vote!.totals).toEqual([40, 150, 159, 0]);
  });

  it('carries a declaration of no confidence only with 175 for it', () => {
    const decision = chamberDecisionFile({
      rm: '2018/19',
      beteckning: '0528-1',
      rows: rows(172, 113, 59, 5),
      protocol: protocol(
        '§ 1 Prövning av yrkande om misstroendeförklaring mot statsrådet Anna Testsson (S)',
        ['172 för bifall', '113 för avslag', '59 avstod', '5 frånvarande'],
        'Talmannen konstaterade att mindre än hälften av riksdagens ledamöter hade röstat ja, och kammaren hade således avslagit yrkandet om misstroendeförklaring mot statsrådet Anna Testsson.',
        'För bifall till yrkandet om misstroendeförklaring krävdes att mer än hälften av riksdagens ledamöter röstade ja.',
      ),
    })!;
    expect(decision.outcome).toBe('rejected');
    expect(decision.title).toBe('Omröstning om misstroendeförklaring mot Anna Testsson (S)');
  });

  it('skips a vote whose tally no item of the protocol prints', () => {
    const input = {
      rm: '2022/23',
      beteckning: '1017-1',
      rows: rows(3, 2),
      protocol: pm(['40 för godkännande', '150 för avslag'], 'x'),
    };
    expect(chamberDecisionFile(input)).toBeUndefined();
  });

  it('throws when the protocol and the 175 rule disagree', () => {
    expect(() =>
      chamberDecisionFile({
        rm: '2022/23',
        beteckning: '1017-1',
        rows: rows(150, 180),
        protocol: pm(
          ['150 för godkännande', '180 för avslag'],
          'Mindre än hälften av riksdagens ledamöter hade röstat mot förslaget. Riksdagen hade alltså utsett Anna Testsson till statsminister.',
        ),
      }),
    ).toThrow(/disagree/);
  });
});

describe('chamberSections', () => {
  it('ignores the same heading without a vote, as in the table of contents', () => {
    const paragraphs = protocolParagraphs(p(['§ 1 Statsministeromröstning', '§ 2 Annat']));
    expect(chamberSections(paragraphs)).toEqual([]);
  });
});

describe('two votes on one day', () => {
  const vote = (beteckning: string, html: string) =>
    chamberDecisionFile({
      rm: '2022/23',
      beteckning,
      rows: rows(40, 150, 159),
      protocol: { dok_id: 'HX099', number: '9', html },
    });
  const one = pm(
    ['40 för godkännande', '150 för avslag', '159 avstod'],
    'Mindre än hälften av riksdagens ledamöter hade röstat mot förslaget. Riksdagen hade alltså utsett Anna Testsson (S) till statsminister.',
  ).html;

  it('names the later one by its number', () => {
    expect(vote('1017-1', one)!.id).toBe('2022-23-statsminister1017');
    const second = vote('1017-2', one)!;
    expect(second.id).toBe(decisionId(second.rm, second.beteckning));
    expect(second.id).toBe('2022-23-statsminister1017n2');
  });

  it('refuses a tally that fits two items of the protocol', () => {
    expect(() => vote('1017-1', one + one)).toThrow('2 protocol items');
  });
});
