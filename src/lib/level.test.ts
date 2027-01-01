import { describe, expect, it } from 'vitest';
import {
  activeLevels,
  isLocal,
  levelHref,
  localNavLinks,
  localPeriodPath,
  locatePath,
  showLevelTabs,
} from './level';
import { LOCAL_LEVELS_ENABLED, localLevelsConfig } from './local-levels-config.mjs';

const DEFAULT = '2026-2030';
const periodFrom = (path: string, term: string) => {
  const location = locatePath(path);
  if (!isLocal(location)) throw new Error(`${path} is not local`);
  return localPeriodPath(location, term, DEFAULT);
};

describe('locatePath', () => {
  it('reads national paths', () => {
    expect(locatePath('')).toEqual({ level: 'nation' });
    expect(locatePath('2022-2026/partier/m/')).toEqual({ level: 'nation', term: '2022-2026' });
    expect(locatePath('lofte/x/')).toEqual({ level: 'nation' });
    expect(locatePath('om-metoden/')).toEqual({ level: 'nation' });
  });

  it('reads region and kommun paths', () => {
    expect(locatePath('region/skane/')).toEqual({ level: 'region', place: 'skane' });
    expect(locatePath('kommun/boras/2026-2030/beslut/')).toEqual({
      level: 'kommun',
      place: 'boras',
      term: '2026-2030',
    });
    expect(locatePath('kommun/boras/mote/2026-12-14/')).toEqual({
      level: 'kommun',
      place: 'boras',
    });
  });

  it('reads an older term on a local path', () => {
    expect(locatePath('/kommun/boras/2022-2026/')).toEqual({
      level: 'kommun',
      place: 'boras',
      term: '2022-2026',
    });
  });

  it('reads the pickers, with and without a term', () => {
    expect(locatePath('region/')).toEqual({ level: 'region' });
    expect(locatePath('kommun/')).toEqual({ level: 'kommun' });
    expect(locatePath('kommun/2022-2026/')).toEqual({ level: 'kommun', term: '2022-2026' });
  });
});

describe('activeLevels', () => {
  it('is the level of the path', () => {
    expect(activeLevels(locatePath(''))).toEqual(['nation']);
    expect(activeLevels(locatePath('region/skane/'))).toEqual(['region']);
    expect(activeLevels(locatePath('kommun/boras/'))).toEqual(['kommun']);
  });

  it('is both region and kommun on Gotland', () => {
    expect(activeLevels(locatePath('region/gotland/'))).toEqual(['region', 'kommun']);
    expect(activeLevels(locatePath('region/gotland/2022-2026/'))).toEqual(['region', 'kommun']);
  });
});

describe('showLevelTabs', () => {
  it('leaves out national pages of older terms', () => {
    expect(showLevelTabs('nation', '2026-2030', DEFAULT)).toBe(true);
    expect(showLevelTabs('nation', '2022-2026', DEFAULT)).toBe(false);
    expect(showLevelTabs('nation', '2018-2022', DEFAULT)).toBe(false);
  });

  it('keeps them on local pages of every term', () => {
    expect(showLevelTabs('kommun', '2022-2026', DEFAULT)).toBe(true);
    expect(showLevelTabs('region', '2026-2030', DEFAULT)).toBe(true);
  });
});

describe('links', () => {
  it('sends the tabs to the start page and the pickers', () => {
    expect(levelHref('/', 'nation')).toBe('/');
    expect(levelHref('/', 'region')).toBe('/region/');
    expect(levelHref('/hemsida/', 'kommun')).toBe('/hemsida/kommun/');
  });

  it("links periods to the place's own pages", () => {
    expect(periodFrom('kommun/boras/', '2022-2026')).toBe('kommun/boras/2022-2026/');
    expect(periodFrom('kommun/boras/2026-2030/beslut/', '2018-2022')).toBe(
      'kommun/boras/2018-2022/',
    );
    expect(periodFrom('kommun/boras/2022-2026/', DEFAULT)).toBe('kommun/boras/');
    expect(periodFrom('region/gotland/', '2022-2026')).toBe('region/gotland/2022-2026/');
  });

  it('links periods on a picker to the picker', () => {
    expect(periodFrom('region/', '2022-2026')).toBe('region/2022-2026/');
    expect(periodFrom('kommun/2022-2026/', DEFAULT)).toBe('kommun/');
  });

  it('gives a place the sections it has, in order', () => {
    const boras = locatePath('kommun/boras/');
    expect(localNavLinks('/', boras, DEFAULT, ['motioner', 'beslut'])).toEqual([
      { href: '/kommun/boras/2026-2030/beslut/', label: 'Beslut', section: 'beslut' },
      { href: '/kommun/boras/2026-2030/motioner/', label: 'Motioner', section: 'motioner' },
    ]);
    expect(localNavLinks('/', boras, DEFAULT, [])).toEqual([]);
  });

  it('gives the pickers none', () => {
    expect(localNavLinks('/', locatePath('kommun/'), DEFAULT, ['beslut'])).toEqual([]);
  });
});

describe('localLevelsConfig', () => {
  it('follows the constant, with an environment override both ways', () => {
    expect(localLevelsConfig({})).toEqual({ enabled: LOCAL_LEVELS_ENABLED });
    expect(localLevelsConfig({ PUBLIC_LOCAL_LEVELS: 'true' })).toEqual({ enabled: true });
    expect(localLevelsConfig({ PUBLIC_LOCAL_LEVELS: 'false' })).toEqual({ enabled: false });
  });
});
