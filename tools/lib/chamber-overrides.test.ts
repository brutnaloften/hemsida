import { describe, expect, it } from 'vitest';
import { pairsForRejudging, screenChamberOverrides } from './chamber-overrides.ts';
import { evalFileSchema } from '../../src/schema/eval.ts';
import { promiseSchema } from './schema.ts';

const bet = (dok_id: string, relevance: 'full' | 'partial' | 'contradicts') => ({
  kind: 'bet',
  dok_id,
  designation: `Bet. ${dok_id}`,
  title: `T ${dok_id}`,
  date: '2022-03-01',
  url: `https://data.riksdagen.se/dokument/${dok_id}.html`,
  relevance,
  note: null,
});
const promise = promiseSchema.parse({
  id: 'val2018-m-x',
  term: '2018-2022',
  title: 'X',
  description: 'Beskrivning',
  source: { id: 'valmanifest-2018-m', quote: 'citat' },
  parties: ['M'],
  roles: { M: 'opposition' },
  type: 'other_action',
  area: 'Skola och utbildning',
  evidence: [
    bet('OVR', 'full'),
    bet('PLAIN', 'full'),
    bet('OVR2', 'contradicts'),
    bet('NONE', 'partial'),
  ],
  verdict: { value: 'unassessed', reasoning: '', date: '2022-10-14' },
});

const rdbeslut = (t: string) =>
  `<uppgift><kod>rdbeslut</kod><namn>Riksdagens beslut</namn><text>${t}</text></uppgift>`;
const xml: Record<string, string> = {
  OVR:
    rdbeslut(
      'Kammaren biföll dels reservation 2 under punkt 3, dels i övrigt utskottets förslag.',
    ) +
    '<utskottsforslag><punkt>3</punkt><rubrik>Prov</rubrik><vinnare>reservation 2</vinnare></utskottsforslag>',
  OVR2: rdbeslut('Kammaren biföll reservationen.'),
  PLAIN:
    rdbeslut('Kammaren biföll utskottets förslag.') +
    '<utskottsforslag><punkt>1</punkt><rubrik>A</rubrik><vinnare>utskottet</vinnare></utskottsforslag>',
};

describe('screenChamberOverrides (hemsida-x1oh)', () => {
  it('reports full/partial bet evidence on bets where the chamber departed, and uncached bets', () => {
    const { hits, missing } = screenChamberOverrides([promise], (id) => xml[id] ?? null);
    expect(hits.map((h) => [h.dok_id, h.relevance])).toEqual([['OVR', 'full']]);
    expect(hits[0]!.chamber.overrides).toEqual([
      { punkt: '3', rubrik: 'Prov', winner: 'reservation 2' },
    ]);
    expect(missing).toEqual(['NONE']);
  });

  it('writes the hits as a valid unlabelled eval-pairs file', () => {
    const { hits } = screenChamberOverrides([promise], (id) => xml[id] ?? null);
    const file = evalFileSchema.parse(
      pairsForRejudging('2018-2022', hits, new Map([[promise.id, promise]])),
    );
    expect(file.pairs).toHaveLength(1);
    expect(file.pairs[0]).toMatchObject({
      id: 'val2018-m-x::OVR',
      promise_title: 'X',
      promise_quote: 'citat',
      document_type: 'bet',
      label: null,
    });
  });
});
