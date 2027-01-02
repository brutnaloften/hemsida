import { describe, expect, it } from 'vitest';
import { namesIn, safeTitle } from './names.ts';
import { minutesProfile } from './profile.ts';
import { documentLines, itemTitle } from './text.ts';
import type { LocalItemKind } from './types.ts';

// All names of people here are made up.
const title = (
  raw: string,
  kind: LocalItemKind = 'decision',
  place = 'kommun/stockholm',
  text = '',
) => safeTitle(raw, kind, namesIn(text), minutesProfile(place)).title;

describe('titles that can be kept', () => {
  it('keeps property designations and the project named after one', () => {
    const raw =
      'Överenskommelse inom fastigheterna Gladan 1:1 och Vipan 4, del av fastigheten Tärnan 2, projekt Vipan';
    expect(title(raw)).toBe(raw);
    expect(title('Detaljplan vid Orren 20:1')).toBe('Detaljplan vid Orren 20:1');
  });

  it('does not take a name before a number for a property', () => {
    expect(title('Gåva till Kalle 2 år')).toBe('Gåva till …');
  });

  it('clears a property\'s name in the designation and after "projekt" only', () => {
    expect(title('Överlåtelse av fastigheten Lindberg 4 till Lindberg')).toBe(
      'Överlåtelse av fastigheten Lindberg 4 till …',
    );
    expect(title('Överlåtelse av fastigheten Anna 4 till Anna Testsson')).toBe(
      'Överlåtelse av fastigheten Anna 4 till …',
    );
    expect(title('Överlåtelse av fastigheten Anna 4, projekt Anna Testsson')).toBe(
      'Överlåtelse av fastigheten Anna 4, projekt …',
    );
  });

  it('cuts at a surname the document writes next to a party, also in a designation', () => {
    const text = 'Lisa Vipan (S)';
    expect(title('Detaljplan för fastigheten Vipan 4', 'decision', 'kommun/stockholm', text)).toBe(
      'Detaljplan för fastigheten …',
    );
  });

  it("keeps a place's districts and organisations", () => {
    expect(title('Beslut för projekt i Tensta')).toBe('Beslut för projekt i Tensta');
    expect(title('Överenskommelse med Folkhem Ceder AB')).toBe(
      'Överenskommelse med Folkhem Ceder AB',
    );
    // The words of a whole name are not cleared one by one.
    expect(title('Överenskommelse med Kim Ceder')).toBe('Överenskommelse med …');
  });

  it('removes movers named in the middle of a title', () => {
    expect(
      title('Återrapportering - bifallen motion av Kim Testsson (M) om mer kultur', 'decision'),
    ).toBe('Återrapportering - bifallen motion om mer kultur');
  });

  it('does not read a listed abbreviation in parentheses as a party', () => {
    const raw = 'Omställningsstöd för förtroendevalda (OPF)';
    expect(title(raw)).toBe(raw);
  });

  it("cuts a motion's subject at an unknown name, and keeps no mover", () => {
    expect(title('Motion om att hedra minnet av Kim Testsson', 'motion_answer')).toBe(
      'Motion om att hedra minnet av …',
    );
    expect(title('Motion om Testsson', 'motion_answer')).toBe('Motion');
    expect(title('Motion av Kim Testsson om skolan', 'motion_answer')).toBe('Motion');
    expect(title('Avsägelse från Kim Testsson', 'election')).toBe('Valärende');
  });
});

describe('a year on its own line', () => {
  const keep = /\b[A-Z]{2}\d{6}\b/;
  const page = (n: number) =>
    ['Protokoll', `${n}`, 'Val för perioden oktober 2026 - oktober', '2030', 'Text'].join('\n');

  it('is kept after a month, and a page number is dropped', () => {
    const lines = documentLines([page(1), page(2), page(3)], keep);
    expect(lines.filter((l) => l === '2030')).toHaveLength(3);
    expect(lines).not.toContain('2');
  });
});

describe('a title over many lines', () => {
  const number = /\bKS \d{4}\/\d+\b/;
  const line = 'och överenskommelse om upplåtelse av mark inom området och';
  const read = (lines: string[]) =>
    itemTitle(
      { paragraph: '1', head: '', start: 0, lines },
      { ...minutesProfile(''), diarienummer: number },
    );

  it('is read whole past five lines', () => {
    const long = [`Beslut om mark ${line}`, line, line, line, `${line} fastigheterna Vipan`];
    expect(read([...long, '10 mfl', '', 'Beslut'])).toMatch(/fastigheterna Vipan 10 mfl$/);
  });

  it('is marked as cut when it runs on past the limit', () => {
    const title = read(Array<string>(14).fill(line));
    expect(title.endsWith(' och …')).toBe(true);
    expect(title.split('överenskommelse')).toHaveLength(11);
  });
});
