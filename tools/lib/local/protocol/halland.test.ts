/** The shapes of Region Halland's minutes, with invented members. */
import { describe, expect, it } from 'vitest';
import { parseMinutes } from './parse.ts';
import { minutesProfile } from './profile.ts';

const parse = (...lines: string[]) =>
  parseMinutes({ pages: [lines.join('\n')] }, minutesProfile('region/halland'));

const item = (title: string, ...rest: string[]) =>
  parse('§1', '', title, 'RS260001', '', 'Beslut', ...rest).items[0]!;

const both = (
  points: string[],
  lead = 'Regionstyrelsen föreslår regionfullmäktige besluta följande:',
) => item('Beslut om reglemente', ...points, 'Förslag till beslut', lead, ...points);

describe('Region Halland', () => {
  it('reads points that are word for word the proposal, whatever leads into it', () => {
    const points = [
      '1. Regionfullmäktige fastställer reglementet.',
      '2. Regionfullmäktige antecknar att styrdokument gällande kris inkl. reglementet behandlas',
      'under tidig vår 2027.',
    ];
    expect(both(points).outcome).toBe('approved');
    expect(
      both(points, 'Regionstyrelsen att föreslår regionfullmäktige besluta följande:').outcome,
    ).toBe('approved');
  });

  it('does not read points that differ from the proposal, or say more than a known sentence', () => {
    const differing = item(
      'Beslut om reglemente',
      '1. Regionfullmäktige uppdrar åt styrelsen att återkomma.',
      'Förslag till beslut',
      'Regionstyrelsen föreslår regionfullmäktige besluta följande:',
      '1. Regionfullmäktige fastställer reglementet.',
    );
    expect(differing.outcome).toBe('not_stated');
    expect(
      item(
        'Beslut om taxa',
        '1. Regionfullmäktige medger Driftnämnden Resor en genomsnittlig taxeförändring för resor på',
        '2,5 procent men inte för barn.',
      ).outcome,
    ).toBe('not_stated');
  });

  it('reads a report laid to the records, though it names motions that were approved', () => {
    expect(
      item(
        'Redovisning av uppdrag',
        '1. Regionfullmäktige lägger redovisningen av uppdrag och bifallna motioner till handlingarna.',
      ).outcome,
    ).toBe('other');
  });

  it('takes a case number from its own line only', () => {
    const read = parse(
      '§1',
      'Svar på interpellationer',
      'Beslut',
      'Interpellationen besvaras.',
      'Anteckning',
      'Testa Testsson (S) besvarar en interpellation (RS261041).',
    ).items[0]!;
    expect(read.diarienummer).toBeUndefined();
  });

  it('gives the party of a reservation for a proposal, also where a member has no mark', () => {
    const read = item(
      'Beslut om budget',
      '1. Regionfullmäktige fastställer budgeten.',
      'Reservationer',
      'Mot beslutet reserverar sig Testa Testsson (S) och Prova Provsson (S).',
      'Till förmån för Centerpartiets förslag reserverar sig Mock Mocksson (C), Fejk Fejksson och',
      'Lova Lovsson (C).',
    );
    expect(read.reservations).toEqual(['C', 'S']);
  });

  it('names informational items as procedure', () => {
    for (const title of ['Information till ledamöter', 'Presentation av nya ledamöter']) {
      expect(parse('§1', title, '', 'Ärendet', 'Något.').items[0]!.kind).toBe('procedural');
    }
  });

  const noMeaning = (proposal: string) =>
    item(
      'Beslut om vårdval',
      '1. Regionfullmäktige fastställer underlaget.',
      'Omröstning',
      'Ordförande ställer följande omröstningsproposition och får den godkänd. Den röstar',
      `ja som vill bifalla regionstyrelsens förslag. Den röstar nej som vill bifalla ${proposal}`,
      'Halland.',
      'Vid omröstning lämnas 45 JA-röster och 26 NEJ-röster.',
    ).votes[0]!.meaning?.no;

  it('keeps the name of a care choice in what a no stood for', () => {
    expect(
      noMeaning(
        'Testas Testssons (S) med fleras förslag att avveckla Vårdval Specialiserad öppenvård',
      ),
    ).toBe('bifalla S med fleras förslag att avveckla Vårdval Specialiserad öppenvård Halland');
  });

  it('gives no wording where a name without a party stands beside it', () => {
    expect(
      noMeaning('Testa Testssons förslag att avveckla Vårdval Specialiserad öppenvård'),
    ).toBeNull();
  });

  it('keeps the title of a nomination that names nobody', () => {
    const title =
      'Valärende: Nominering av ledamöter till Viltförvaltningsdelegationen för perioden 2027-2030';
    expect(parse('§1', title, 'RS260001').items[0]!.title).toBe(title);
  });
});
