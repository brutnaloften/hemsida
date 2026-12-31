import { describe, expect, it } from 'vitest';
import {
  addDecisions,
  betDecisionDate,
  hasVilandeDecision,
  isAbandonedUndecidedBet,
  INCOMPLETE_DECIDED_BET_DAYS,
  isBetDecided,
  isIncompleteDecidedBet,
  isUndecidedBet,
  MAX_UNDECIDED_BET_AGE_DAYS,
  shouldRefetchBet,
  propsHandledBy,
  wrongDecisionMonths,
} from './decided-by.ts';

const ref = (type: string, docType: string, id: string) =>
  `<referens><referenstyp>${type}</referenstyp><ref_dok_id>${id}</ref_dok_id><ref_dok_typ>${docType}</ref_dok_typ></referens>`;
const bet = (refs: string, uppgifter = '') =>
  `<dokumentstatus><dokument><dok_id>B1</dok_id><doktyp>bet</doktyp></dokument><dokreferens>${refs}</dokreferens><dokuppgift>${uppgifter}</dokuppgift></dokumentstatus>`;
const uppgift = (kod: string, text: string) =>
  `<uppgift><kod>${kod}</kod><text>${text}</text></uppgift>`;

describe('decided-by', () => {
  it('returns the propositions a betänkande handles', () => {
    const xml = bet(
      ref('behandlar', 'mot', 'M1') + ref('behandlar', 'prop', 'P1') + ref('rskr', 'prop', 'P9'),
    );
    expect(propsHandledBy(xml)).toEqual(['P1']);
  });

  it('does not let a later reference lend its type to an earlier one', () => {
    const xml = bet(ref('behandlar', 'mot', 'M1') + ref('annat', 'prop', 'P2'));
    expect(propsHandledBy(xml)).toEqual([]);
  });

  it('ignores documents that are not betänkanden', () => {
    expect(
      propsHandledBy(bet(ref('behandlar', 'prop', 'P1')).replace('<doktyp>bet', '<doktyp>mot')),
    ).toEqual([]);
  });

  it('collects deciding bets per proposition', () => {
    const map = new Map<string, string[]>();
    addDecisions(map, 'B1', bet(ref('behandlar', 'prop', 'P1')));
    addDecisions(map, 'B2', bet(ref('behandlar', 'prop', 'P1')));
    expect(map.get('P1')).toEqual(['B1', 'B2']);
  });
});

describe('isBetDecided', () => {
  it('is false for a bet with no decision fields yet (e.g. still "planerat")', () => {
    expect(isBetDecided(bet(''))).toBe(false);
  });

  it('is false when the decision fields are present but empty', () => {
    expect(isBetDecided(bet('', uppgift('beslutdatumtid', '') + uppgift('rdbeslut', '')))).toBe(
      false,
    );
  });

  it('is false even once beslutdatumtid is recorded: it can precede the actual vote', () => {
    // Seen live (hemsida-itie review round 2): HA01AU10 records beslutdatumtid 5 days before the
    // vote, and 14 of 1443 cached bets showed the same pattern. Only rdbeslut is trusted.
    expect(isBetDecided(bet('', uppgift('beslutdatumtid', '2026-12-16 09:00')))).toBe(false);
  });

  it('is true once rdbeslut is recorded', () => {
    expect(isBetDecided(bet('', uppgift('rdbeslut', 'Kammaren biföll utskottets förslag.')))).toBe(
      true,
    );
  });

  it('is false for a non-bet document even with a decision-shaped field', () => {
    const notBet = bet('', uppgift('rdbeslut', 'Kammaren biföll utskottets förslag.')).replace(
      '<doktyp>bet',
      '<doktyp>prop',
    );
    expect(isBetDecided(notBet)).toBe(false);
  });

  it('is false when the document has no </dokument> closing tag to scope the doktyp check', () => {
    expect(isBetDecided('<dokumentstatus><dokument><doktyp>bet</doktyp>')).toBe(false);
  });
});

describe('isUndecidedBet', () => {
  it('is true for a bet with no recorded decision yet (the fetch-riksdag-text refetch target)', () => {
    expect(isUndecidedBet(bet(''))).toBe(true);
  });

  it('is false once rdbeslut is recorded: the cached copy is good forever', () => {
    expect(
      isUndecidedBet(bet('', uppgift('rdbeslut', 'Kammaren biföll utskottets förslag.'))),
    ).toBe(false);
  });

  it('is false for a non-bet document, decided or not', () => {
    expect(isUndecidedBet(bet('').replace('<doktyp>bet', '<doktyp>prop'))).toBe(false);
  });
});

describe('isAbandonedUndecidedBet', () => {
  const now = new Date('2026-12-08T00:00:00Z');
  const dayMs = 24 * 60 * 60 * 1000;

  it('is false just under the age cutoff', () => {
    const datum = new Date(now.getTime() - (MAX_UNDECIDED_BET_AGE_DAYS * dayMs - dayMs))
      .toISOString()
      .slice(0, 10);
    expect(isAbandonedUndecidedBet(datum, now)).toBe(false);
  });

  it('is true just over the age cutoff', () => {
    const datum = new Date(now.getTime() - (MAX_UNDECIDED_BET_AGE_DAYS * dayMs + dayMs))
      .toISOString()
      .slice(0, 10);
    expect(isAbandonedUndecidedBet(datum, now)).toBe(true);
  });

  it('pins the cutoff at 730 days', () => {
    expect(MAX_UNDECIDED_BET_AGE_DAYS).toBe(730);
  });

  it('is false at exactly the cutoff and true one millisecond past it', () => {
    // 730 days before `now`.
    expect(isAbandonedUndecidedBet('2024-12-08', now)).toBe(false);
    expect(isAbandonedUndecidedBet('2024-12-08', new Date(now.getTime() + 1))).toBe(true);
  });

  it('is false for a recently published bet', () => {
    expect(isAbandonedUndecidedBet('2026-11-01', now)).toBe(false);
  });

  it('is false for a missing datum rather than risk giving up on a real bet', () => {
    expect(isAbandonedUndecidedBet('', now)).toBe(false);
  });

  it('is false for an unparsable datum', () => {
    expect(isAbandonedUndecidedBet('not-a-date', now)).toBe(false);
  });
});

describe('shouldRefetchBet', () => {
  const now = new Date('2026-12-08T00:00:00Z');

  it('refetches a recent undecided bet', () => {
    expect(shouldRefetchBet(bet(''), '2026-11-01', now)).toBe(true);
  });

  it('leaves an abandoned undecided bet alone', () => {
    expect(shouldRefetchBet(bet(''), '2022-10-01', now)).toBe(false);
  });

  it('leaves a decided bet alone', () => {
    const decided = bet('', uppgift('rdbeslut', 'Kammaren biföll utskottets förslag.'));
    expect(shouldRefetchBet(decided, '2026-11-01', now)).toBe(false);
  });
});

describe('hasVilandeDecision', () => {
  const point = (rubrik: string, forslag: string) =>
    `<utskottsforslag><punkt>1</punkt><rubrik>${rubrik}</rubrik><forslag>${forslag}</forslag></utskottsforslag>`;
  const withPoints = (points: string, body = '') =>
    bet('').replace(
      '</dokumentstatus>',
      `<dokutskottsforslag>${points}</dokutskottsforslag>${body}</dokumentstatus>`,
    );

  it('finds a first reading in a committee point, also split by escaped tags', () => {
    expect(
      hasVilandeDecision(
        withPoints(
          point(
            'Grundlagsförslaget',
            'Riksdagen antar som &lt;/span&gt;&lt;span&gt;vilande regeringens förslag till lag om ändring i regeringsformen.',
          ),
        ),
      ),
    ).toBe(true);
    expect(
      hasVilandeDecision(withPoints(point('Vilandeförklaring', 'Riksdagen beslutar ...'))),
    ).toBe(true);
  });

  it('ignores a final adoption and a first reading mentioned only in the body text', () => {
    const final = point(
      'Regeringens lagförslag',
      'Riksdagen antar regeringens förslag till lag om ändring i abortlagen.',
    );
    expect(
      hasVilandeDecision(
        withPoints(
          final,
          '<text>föreslog att riksdagen antar som vilande regeringens förslag (bet. 2025/26:KU34)</text>',
        ),
      ),
    ).toBe(false);
    const vilande = point('Grundlagsförslaget', 'Riksdagen antar som vilande regeringens förslag.');
    expect(hasVilandeDecision(withPoints(vilande).replace('<doktyp>bet', '<doktyp>prop'))).toBe(
      false,
    );
  });
});

describe('betDecisionDate', () => {
  const xml = (activities: string, decided = true) =>
    `<dokumentstatus><dokument><doktyp>bet</doktyp><datum>2026-05-28 00:00:00</datum></dokument>` +
    `<dokaktivitet>${activities}</dokaktivitet>` +
    (decided
      ? '<dokuppgift><uppgift><kod>rdbeslut</kod><text>Kammaren biföll.</text></uppgift></dokuppgift>'
      : '') +
    '</dokumentstatus>';
  const bes = (date: string, status = 'inträffat') =>
    `<aktivitet><kod>BES</kod><datum>${date} 00:00:00</datum><status>${status}</status></aktivitet>`;

  it('takes the latest decision that has happened, not the publication date', () => {
    expect(betDecisionDate(xml(bes('2026-06-17') + bes('2026-06-15')))).toBe('2026-06-17');
  });

  it('knows no date for a planned decision or one with no recorded decision', () => {
    expect(betDecisionDate(xml(bes('2026-06-17', 'planerat')))).toBeUndefined();
    expect(betDecisionDate(xml(bes('2026-06-17'), false))).toBeUndefined();
  });
});

describe('wrongDecisionMonths', () => {
  const dates = ['2026-06-15'];
  it('flags another month or year', () => {
    expect(wrongDecisionMonths('Riksdagen beslutade i maj 2026 att ...', dates)).toEqual([
      'maj 2026',
    ]);
    expect(wrongDecisionMonths('I maj beslutade riksdagen om det.', dates)).toEqual(['maj']);
    expect(wrongDecisionMonths('Riksdagen har sagt ja i juni 2025.', dates)).toEqual(['juni 2025']);
  });

  it('sees past a short object between the verb and the date', () => {
    for (const text of [
      'Riksdagen beslutade om det i maj.',
      'Riksdagen biföll propositionen i maj.',
      'Riksdagen beslutade om ändringar i skollagen i maj.',
    ])
      expect(wrongDecisionMonths(text, dates)).toEqual(['maj']);
  });

  it('accepts the decision month', () => {
    expect(wrongDecisionMonths('Riksdagen beslutade den 15 juni 2026 om det.', dates)).toEqual([]);
  });

  it('leaves the months of proposals and laws alone', () => {
    const text =
      'Efter ett förslag i mars 2026 beslutade riksdagen att lagen ska börja gälla i juli.';
    expect(wrongDecisionMonths(text, dates)).toEqual([]);
  });

  it('flags any decision month when none is known', () => {
    expect(wrongDecisionMonths('Riksdagen beslutade i juni.', [])).toEqual(['juni']);
  });
});

describe('a decided bet the source is still filling in', () => {
  const now = new Date('2026-12-31');
  const decidedOn = (date: string, notis: string, point = '') =>
    `<dokumentstatus><dokument><doktyp>bet</doktyp></dokument>` +
    `<dokaktivitet><aktivitet><kod>BES</kod><status>inträffat</status><datum>${date}</datum></aktivitet></dokaktivitet>` +
    `<dokuppgift>${uppgift('rdbeslut', 'Bifall.')}${notis}</dokuppgift>${point}</dokumentstatus>`;
  const notis = uppgift('notis', 'Riksdagen sa ja.');
  const point = (punkt: string, table: string) =>
    `<utskottsforslag><punkt>${punkt}</punkt><votering_id>ABC</votering_id>` +
    `<votering_sammanfattning_html>${table}</votering_sammanfattning_html></utskottsforslag>`;

  it('lacks the summary or the table of a point with a votering_id', () => {
    expect(isIncompleteDecidedBet(decidedOn('2026-12-20', ''))).toBe(true);
    expect(isIncompleteDecidedBet(decidedOn('2026-12-20', notis, point('1', '')))).toBe(true);
    expect(
      isIncompleteDecidedBet(decidedOn('2026-12-20', notis, point('1', '&lt;table&gt;'))),
    ).toBe(false);
    expect(isIncompleteDecidedBet(decidedOn('2026-12-20', notis, point('0', '')))).toBe(false);
    expect(isIncompleteDecidedBet(bet(''))).toBe(false);
  });

  it('is refetched only for a limited time after the decision', () => {
    expect(shouldRefetchBet(decidedOn('2026-12-20', ''), '2026-12-01', now)).toBe(true);
    const old = new Date(now.getTime() - (INCOMPLETE_DECIDED_BET_DAYS + 1) * 86_400_000);
    expect(shouldRefetchBet(decidedOn(old.toISOString().slice(0, 10), ''), '2026-11-01', now)).toBe(
      false,
    );
    expect(shouldRefetchBet(decidedOn('2026-12-20', notis), '2026-12-01', now)).toBe(false);
  });
});
