import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { placeSchema } from '../schema/place';
import { kommunGroups } from './place-picker';
import { foldText, searchPlaces } from './place-search';

const dir = fileURLToPath(new URL('../data/places', import.meta.url));
const places = readdirSync(dir).map((file) =>
  placeSchema.parse(JSON.parse(readFileSync(`${dir}/${file}`, 'utf8'))),
);
const entries = kommunGroups(places, '2026-2030')
  .flatMap((g) => g.kommuner.map((k) => ({ name: k.name, region: g.region })))
  .sort((a, b) => a.name.localeCompare(b.name, 'sv'));
const names = (query: string) => searchPlaces(entries, query)?.map((e) => e.name);

describe('searchPlaces', () => {
  it('is no search when the query is empty', () => {
    expect(names('')).toBeUndefined();
    expect(names('  ')).toBeUndefined();
  });

  it('matches the start of a word, not the middle', () => {
    expect(names('sk')).toEqual(
      expect.arrayContaining(['Skara', 'Skellefteå', 'Skinnskatteberg', 'Skurup', 'Skövde']),
    );
    expect(names('sk')).not.toContain('Oskarshamn');
    expect(names('edet')).toEqual(['Lilla Edet']);
    expect(names('bro')).toContain('Upplands-Bro');
    expect(names('upplands bro')).toEqual(['Upplands-Bro']);
  });

  it('ignores case and the marks of å, ä, ö and é', () => {
    expect(foldText('Håbo Älvsbyn Idé')).toBe('habo alvsbyn ide');
    expect(names('goteborg')).toEqual(['Göteborg']);
    expect(names('GÖTEBORG')).toEqual(['Göteborg']);
  });

  it('matches a region name from three letters, after the name matches', () => {
    expect(names('sk')).not.toContain('Malmö');
    const skane = names('skå')!;
    expect(skane).toContain('Malmö');
    expect(skane.indexOf('Skara')).toBeLessThan(skane.indexOf('Malmö'));
    expect(names('skåne')).toHaveLength(33);
    expect(names('län')).not.toContain('Nora');
  });

  it('finds nothing', () => {
    expect(names('xyz')).toEqual([]);
  });

  it('tells Habo and Håbo apart by region', () => {
    expect(searchPlaces(entries, 'habo')).toEqual([
      { name: 'Habo', region: 'Jönköpings län' },
      { name: 'Håbo', region: 'Uppsala' },
    ]);
  });
});
