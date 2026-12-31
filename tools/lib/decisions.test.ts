import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  decisionId,
  disposition,
  htmlParagraphs,
  parseDecision,
  termOfRm,
  outcomeChange,
} from './decisions.ts';
import type { SfsLaw } from './sfs-register.ts';

/** Trimmed real dokumentstatus payloads: body html, attachments and some points and motions removed. */
const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/decisions/${name}.xml`, import.meta.url), 'utf8');

function parse(name: string, laws?: SfsLaw[]) {
  const d = parseDecision(fixture(name), laws);
  if (!d) throw new Error(`${name} parsed as undecided`);
  return d;
}

const point = (d: ReturnType<typeof parse>, punkt: number) =>
  d.points.find((p) => p.punkt === punkt);

const law = (sfs: string, bets: string[]): SfsLaw => ({
  sfs,
  title: `Lag (${sfs})`,
  base_sfs: '2017:1201',
  omfattning: null,
  ikraft: '2024-01-01',
  props: [],
  bets,
  rskr: [],
  url: 'https://example.org',
});

describe('parseDecision', () => {
  it('parses a bill adopted by one vote', () => {
    const d = parse('hb01mju5', [
      law('2023:738', ['2023/24:MJU5']),
      law('2023:1', ['2023/24:MJU6']),
    ]);
    expect(d).toMatchObject({
      id: '2023-24-mju5',
      term: '2022-2026',
      dok_id: 'HB01MJU5',
      rm: '2023/24',
      beteckning: 'MJU5',
      committee: 'MJU',
      date: '2023-11-30',
      published: '2023-11-23',
      outcome: 'adopted',
      main_point: 1,
    });
    expect(d.laws).toEqual([
      { sfs: '2023:738', title: 'Lag (2023:738)', base_sfs: '2017:1201', in_force: '2024-01-01' },
    ]);
    expect(d.proposals).toEqual([
      {
        dok_id: 'HB0328',
        designation: '2023/24:28',
        title: 'Sänkning av reduktionsplikten för bensin och diesel',
        kind: 'proposition',
      },
    ]);
    expect(point(d, 1)).toMatchObject({
      kind: 'proposal',
      winner: 'committee',
      method: 'vote',
      vote: {
        id: '21e8b615-c235-489f-8189-d26cabd56f24',
        about: 'decision',
        against: ['S', 'V', 'C', 'MP'],
        other: [1, 0, 0, 0],
        totals: [148, 147, 0, 54],
      },
    });
    expect(point(d, 1)?.vote?.parties.S).toEqual([0, 92, 0, 15]);
    expect(point(d, 3)).toMatchObject({ kind: 'motions', method: 'acclamation' });
    expect(d.summary).toHaveLength(4);
    expect(d.summary[1]).toContain('sänks till sex procent');
    expect(d.motions.find((m) => m.designation === '2023/24:2761')).toEqual({
      dok_id: 'HB022761',
      designation: '2023/24:2761',
      by: 'Anna-Caren Sätherberg',
      party: 'S',
      points: [1, 2, 4],
      follow_up: true,
    });
    // A motion from the general motion time answers no proposal.
    expect(d.motions.find((m) => m.designation === '2023/24:893')?.follow_up).toBeUndefined();
  });

  it('keeps a vote with no table as a vote, never as acclamation', () => {
    const d = parse('hb01ufou1');
    expect(d.id).toBe('2023-24-ufou1');
    expect(d.outcome).toBe('adopted');
    expect(d.main_point).toBe(1);
    expect(point(d, 1)).toMatchObject({ method: 'vote' });
    expect(point(d, 1)?.vote).toBeUndefined();
    expect(point(d, 3)?.vote?.totals).toEqual([266, 20, 16, 47]);
  });

  it('records a point a reservation won', () => {
    const d = parse('hc01mju10');
    expect(point(d, 12)).toMatchObject({ winner: 'reservation', reservation: 16 });
    // The bill itself passed, so a reservation on a motions point does not make it `partly`.
    expect(d.outcome).toBe('adopted');
    expect(d.main_point).toBe(1);
  });

  it('keeps the vote table of an acklamation point, and reads a bill sent back as other', () => {
    const d = parse('hd01sfu31');
    expect(point(d, 1)).toMatchObject({ method: 'vote', winner: 'rejected' });
    expect(point(d, 1)?.vote?.totals).toEqual([175, 172, 0, 2]);
    expect(d.outcome).toBe('other');
    expect(d.motions.find((m) => m.designation === '2025/26:4167')?.party).toBeNull();
  });

  it('takes the sakfråga when a point also has a motivfråga table', () => {
    const d = parse('ha01tu11');
    expect(point(d, 4)?.vote).toMatchObject({ about: 'decision', totals: [126, 94, 83, 46] });
    // Never the closest vote: the adopting point had none.
    expect(d.main_point).toBe(1);
    expect(point(d, 1)?.method).toBe('acclamation');
  });

  it('reads a motions-only betänkande', () => {
    const d = parse('hb01sou26');
    expect(d).toMatchObject({ outcome: 'motions_rejected', main_point: null, proposals: [] });
  });

  it('reads a skrivelse laid to the handlingar as filed', () => {
    const d = parse('hc01fiu6');
    expect(d).toMatchObject({ outcome: 'filed', main_point: null });
    expect(d.proposals[0]?.kind).toBe('skrivelse');
  });

  it('flags a first reading of a constitutional amendment', () => {
    const d = parse('hd01ku32');
    expect(d.outcome).toBe('adopted');
    expect(point(d, d.main_point!)).toMatchObject({ vilande: true });
    expect(point(parse('hb01mju5'), 1)?.vilande).toBeUndefined();
  });

  it('leaves the law of an amendment to its second betänkande', () => {
    const d = parse('hd01ku32', [
      law('2026:1', ['2025/26:KU32', '2026/27:KU9']),
      law('2026:2', ['2025/26:KU32']),
    ]);
    expect(d.laws.map((l) => l.sfs)).toEqual(['2026:2']);
  });

  it('does not guess when a budget point grants and rejects the same proposal', () => {
    const d = parse('hd01tu1');
    expect(d).toMatchObject({ outcome: 'other', main_point: 2 });
  });

  it('marks a motivfråga vote as about the reasoning, not the bill', () => {
    const d = parse('ha01sku22');
    expect(point(d, 1)).toMatchObject({ method: 'vote', vote: { about: 'reasoning' } });
  });

  it('reads the proposer from the text when no proposal is listed', () => {
    // A decided betänkande without its `behandlar` references and with the given body text.
    const proposer = (body: string, rubrik?: string) => {
      let xml = fixture('hb01mju5')
        .replaceAll('<referenstyp>behandlar<', '<referenstyp>other<')
        .replace(/<html>[\s\S]*<\/html>/, '')
        .replace('</dokument>', `<html>&lt;p&gt;${body}&lt;/p&gt;</html></dokument>`);
      if (rubrik) xml = xml.replace(/<rubrik>[^<]*</, `<rubrik>${rubrik}<`);
      return parseDecision(xml)?.proposer;
    };
    const first =
      'lade regeringen fram förslag till en ändring i regeringsformen (prop. 2025/26:78).';
    expect(proposer(first, 'Vilande förslag')).toBe('government');
    // Outside a vilande decision the sentence is only background.
    expect(proposer(first)).toBeUndefined();
    expect(
      proposer('I sitt betänkande lade utskottet på eget initiativ fram ett förslag', 'Vilande'),
    ).toBe('committee');
    expect(proposer('Behandlade förslag Utskottet lägger på eget initiativ fram förslag.')).toBe(
      'committee',
    );
    expect(proposer('Utskottet har tidigare på eget initiativ föreslagit det.')).toBeUndefined();
  });

  it('returns null for an undecided betänkande', () => {
    expect(parseDecision(fixture('hb01ku20d3'))).toBeNull();
  });

  it('throws with dok_id and point when the totals do not match the rows', () => {
    // The table is escaped inside the XML field.
    const xml = fixture('hb01mju5');
    const broken = xml.replace(/summa_ja("|&quot;)(>|&gt;)148/, 'summa_ja$1$2149');
    expect(broken).not.toBe(xml);
    expect(() => parseDecision(broken)).toThrow(/HB01MJU5 point 1: vote totals 149/);
  });
});

describe('disposition', () => {
  it.each([
    ['Därmed bifaller riksdagen proposition 2023/24:28 och avslår motionerna', 'adopt'],
    ['Därmed bifaller riksdagen delvis proposition 2022/23:1', 'partly'],
    ['Riksdagen avslår regeringens förslag. Därmed avslår riksdagen proposition 1', 'reject'],
    ['Riksdagen antar slutligt de vilande förslagen i bilaga 2 till lag', 'adopt'],
    [
      'Riksdagen anvisar anslagen enligt regeringens förslag. Därmed avslår riksdagen proposition 2025/26:1',
      'unclear',
    ],
    ['Riksdagen lägger skrivelsen till handlingarna.', 'file'],
    ['Riksdagen avslår motionerna 2023/24:1 av X (V).', null],
  ])('%s -> %s', (text, expected) => {
    expect(disposition(text)).toBe(expected);
  });
});

describe('helpers', () => {
  it('builds ids without diacritics', () => {
    expect(decisionId('2023/24', 'UFöU1')).toBe('2023-24-ufou1');
  });

  it('puts a riksmöte in the term it starts in', () => {
    expect(termOfRm('2021/22')).toBe('2018-2022');
    expect(termOfRm('2022/23')).toBe('2022-2026');
    expect(termOfRm('2025/26')).toBe('2022-2026');
    expect(termOfRm('2026/27')).toBe('2026-2030');
  });

  it('turns escaped HTML with entities into paragraphs', () => {
    expect(htmlParagraphs('&lt;p&gt;F&amp;ouml;rsta.&lt;/p&gt;&lt;p&gt;Andra&lt;/p&gt;')).toEqual([
      'Första.',
      'Andra',
    ]);
  });
});

describe('outcomeChange', () => {
  const of = (outcome: string) => ({ outcome }) as Parameters<typeof outcomeChange>[0];

  it('reports a definite outcome turning into another only', () => {
    expect(outcomeChange(of('rejected'), of('adopted'))).toBe('adopted -> rejected');
    expect(outcomeChange(of('adopted'), of('adopted'))).toBeNull();
    expect(outcomeChange(of('adopted'), of('other'))).toBeNull();
    expect(outcomeChange(of('other'), of('adopted'))).toBeNull();
  });
});
