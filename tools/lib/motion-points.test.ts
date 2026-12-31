import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { motionVote } from '../../src/lib/motion-vote.ts';
import { ANNEX, MJU5, point, report, reservation } from './motion-points.fixtures.ts';
import {
  citations,
  isCurrentText,
  matchMotion,
  parseReportText,
  type Report,
} from './motion-points.ts';
import { normalizeAnswers } from './motions.ts';
import { decisionSchema, motionSchema, type Motion } from './schema.ts';

const data = <T>(path: string): T =>
  JSON.parse(readFileSync(new URL(`../../src/data/2022-2026/${path}`, import.meta.url), 'utf8'));
const decision = decisionSchema.parse(data('decisions/2023-24-mju5.json'));
const HB022761 = motionSchema.parse(data('motions/2023-24-2761.json'));

const match = (motion: Motion, xml: string, over: Partial<Report> = {}) =>
  matchMotion(motion, () => ({ decision, text: parseReportText(xml), ...over }));

/** A motion of one or more yrkanden, all answered `Avslag` by 2023/24:MJU5. */
const motion = (numbers: string[], over: Partial<Motion> = {}, answer = 'Avslag'): Motion => ({
  ...HB022761,
  yrkanden: numbers.map((number) => ({
    number,
    text: 'Riksdagen ...',
    committee: answer,
    chamber: answer,
    report: '2023/24:MJU5',
  })),
  ...over,
});

const points = (m: Motion) => m.yrkanden.map((y) => y.points);

describe('matchMotion on HB022761', () => {
  const found = match(HB022761, MJU5);

  it('ties each yrkande to its point', () => {
    expect(points(found)).toEqual([
      [{ punkt: 1, proposed: 'avslag', support: 'nej' }],
      [{ punkt: 2, proposed: 'avslag', support: 'nej' }],
      [{ punkt: 2, proposed: 'avslag', support: 'nej' }],
      [{ punkt: 2, proposed: 'avslag', support: 'nej' }],
      [{ punkt: 4, proposed: 'avslag' }],
    ]);
  });

  it('counts the vote from the side of the motion, and not at all without a vote', () => {
    const totals = found.yrkanden.map((y) => {
      const p = y.points![0]!;
      const vote = decision.points.find((d) => d.punkt === p.punkt)!.vote;
      return vote ? motionVote(p, vote)!.totals.slice(0, 3) : null;
    });
    expect(totals[0]).toEqual([147, 148, expect.any(Number)]);
    expect(totals[1]).toEqual([92, 183, 20]);
    expect(totals[4]).toBeNull();
  });

  it('claims no support when the reservation is another party’s', () => {
    const v = { ...HB022761, signers: [{ name: 'A', party: 'SD' as const }] };
    expect(points(match(v, MJU5))[1]).toEqual([{ punkt: 2, proposed: 'avslag' }]);
    expect(motionVote({}, decision.points[0]!.vote!)).toBeNull();
  });

  it('claims no support when the reservation does not take up the yrkande', () => {
    const xml = MJU5.replace('yrkandena 2–4 och', 'yrkandena 2 och 4 och');
    expect(points(match(HB022761, xml))[2]).toEqual([{ punkt: 2, proposed: 'avslag' }]);
  });

  it('leaves a yrkande unmatched when the Riksdag’s answer says otherwise', () => {
    expect(points(match(motion(['1'], {}, 'Bifall'), MJU5))).toEqual([undefined]);
  });

  it('keeps what the file says when the text is not at hand, drops it when undecided', () => {
    expect(matchMotion(found, () => undefined)).toEqual(found);
    expect(points(matchMotion(found, () => null))).toEqual(Array(5).fill(undefined));
  });
});

describe('citations', () => {
  const read = (text: string) =>
    citations(text).map((c) => [c.motion, c.verb, c.yrkanden && [...c.yrkanden]]);

  it('reads ranges, lists, sub-yrkanden and i denna del', () => {
    expect(
      read(
        'Riksdagen avslår motionerna 2023/24:1 av A (S) yrkandena 2–4, 6.1 och 9 i denna del ' +
          'och 2023/24:2 av B m.fl. (V) yrkandena 7 och 8, båda i denna del.',
      ),
    ).toEqual([
      [
        '2023/24:1',
        'avslag',
        [
          ['2', false],
          ['3', false],
          ['4', false],
          ['6.1', false],
          ['9', true],
        ],
      ],
      [
        '2023/24:2',
        'avslag',
        [
          ['7', true],
          ['8', true],
        ],
      ],
    ]);
  });

  it('follows the verb', () => {
    expect(
      read(
        'Därmed bifaller riksdagen motion 2023/24:1 av A (S), bifaller delvis motion ' +
          '2023/24:2 av B (V) och avslår motion 2023/24:3 av C (C) och proposition 2023/24:4.',
      ),
    ).toEqual([
      ['2023/24:1', 'bifall', null],
      ['2023/24:2', 'delvis', null],
      ['2023/24:3', 'avslag', null],
    ]);
  });

  it('leaves out what it cannot read', () => {
    expect(read('Riksdagen avslår motion 2023/24:1 av A (S) utom yrkande 2.')).toEqual([]);
    expect(read('med anledning av motion 2023/24:1 av A (S) yrkande 2.')).toEqual([]);
  });
});

describe('a motion as a whole and a split yrkande', () => {
  const whole = (lines: string) =>
    report([point(1, 'x', [`Riksdagen avslår motion 2023/24:2761 av A (S)${lines}`])]);

  it('takes a motion without numbered yrkanden', () => {
    expect(points(match(motion(['1']), whole('.')))).toEqual([[{ punkt: 1, proposed: 'avslag' }]]);
  });

  it('lists every point of a yrkande split over several', () => {
    const xml = report(
      [1, 2].map((n) =>
        point(n, 'x', ['Riksdagen avslår motion 2023/24:2761 av A (S) yrkande 1 i denna del.']),
      ),
    );
    const split = motion(['1'], {}, 'Avslag,Avslag');
    expect(points(match(split, xml))).toEqual([
      [
        { punkt: 1, proposed: 'avslag', part: true },
        { punkt: 2, proposed: 'avslag', part: true },
      ],
    ]);
  });

  it('leaves it unmatched when a point of a split yrkande is missing', () => {
    const split = motion(['1'], {}, 'Avslag,Avslag');
    expect(points(match(split, whole(' yrkande 1 i denna del.')))).toEqual([undefined]);
  });
});

describe('a motion the committee supports', () => {
  const text = (against: string) =>
    report(
      [point(1, 'x', ['Riksdagen bifaller motion 2023/24:2761 av A (S) yrkande 1.'], 1)],
      [
        reservation(1, 'x, punkt 1 (S, V, C, MP)', [
          `Riksdagen ${against} motion 2023/24:2761 av A (S) yrkande 1.`,
        ]),
      ],
    );
  const sd = motion(['1'], { signers: [{ name: 'B', party: 'SD' }] }, 'Bifall');

  it('is for the committee when the reservation rejects it', () => {
    expect(points(match(sd, text('avslår')))).toEqual([
      [{ punkt: 1, proposed: 'bifall', support: 'ja' }],
    ]);
  });
});

describe('the reservation voted on', () => {
  const xml = (number: number | null, heading: string, takes = 'bifaller') =>
    report(
      [point(2, 'x', ['Riksdagen avslår motion 2023/24:2761 av A (S) yrkandena 2-4.'], 1)],
      [
        reservation(number, heading, [
          `Därmed ${takes} riksdagen motion 2023/24:2761 av A (S) yrkandena 2-4.`,
        ]),
      ],
    );
  const one = motion(['2']);
  const s = { ...decision, points: decision.points.filter((p) => p.punkt === 2) };
  const found = (text: string, m = one, d = s) =>
    match(m, text, { decision: d }).yrkanden[0]!.points![0]!.support;

  it('reads a sole reservation without a number, and a heading without a point', () => {
    expect(found(xml(null, 'x, punkt 2 (S)'))).toBe('nej');
    expect(found(xml(null, 'x (S)'))).toBe('nej');
    expect(found(xml(1, 'x (S)'))).toBe('nej');
    expect(parseReportText(xml(null, 'x (mnkr)')).reservations.size).toBe(0);
  });

  it('claims no support when only some of the signers’ parties are behind it', () => {
    const joint = motion(['2'], {
      signers: [
        { name: 'A', party: 'S' },
        { name: 'B', party: 'SD' },
      ],
    });
    expect(found(xml(null, 'x, punkt 2 (S)'), joint)).toBeUndefined();
  });

  it('claims no support when the reservation takes the yrkande up only delvis', () => {
    expect(found(xml(null, 'x, punkt 2 (S)', 'bifaller delvis'))).toBeUndefined();
  });
});

describe('isCurrentText', () => {
  it('rejects a copy saved before the vote', () => {
    const voted = { ...decision, points: decision.points.filter((p) => p.vote && p.punkt <= 2) };
    expect(isCurrentText(parseReportText(MJU5), voted)).toBe(true);
    const before = MJU5.replaceAll('caption', 'div');
    expect(isCurrentText(parseReportText(before), voted)).toBe(false);
  });
});

describe('the annex', () => {
  const read = parseReportText(ANNEX).points[0]!.citations;

  it('reads motion, yrkanden and a motion as a whole; an unreadable row is left out', () => {
    expect(read.map((c) => [c.motion, c.yrkanden?.size ?? null])).toEqual([
      ['2023/24:404', 12],
      ['2023/24:743', null],
      ['2023/24:1628', 2],
    ]);
  });

  it('is only used under the point with the same heading', () => {
    const other = ANNEX.replace('4. Motioner som', '4. Andra motioner som');
    expect(parseReportText(other).points[0]!.citations).toEqual([]);
  });
});

describe('normalizeAnswers', () => {
  const of = (committee: string) => normalizeAnswers({ committee, chamber: committee });

  it('has one spelling and counts joined answers once', () => {
    expect(of('BifallDelvis')).toEqual({ committee: 'Bifall delvis', chamber: 'Bifall delvis' });
    expect(of('Avslag,Avslag')).toEqual({ committee: 'Avslag', chamber: 'Avslag', split: 2 });
    expect(of('Avslag,Bifall')).toEqual({
      committee: 'Avslag, Bifall',
      chamber: 'Avslag, Bifall',
      split: 2,
    });
    expect(normalizeAnswers(of('Avslag,Bifall'))).toEqual(of('Avslag,Bifall'));
  });
});
