/**
 * A session shares only the unit models its data needs (synthetic packs of several games, never extracted models):
 * the units drawn as a pack model, by game and id; the units drawn as stand-ins, by name; a page without packs
 * finds them by the pack's own list of names; sizes count each model file once.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ALIASES, CATALOG, FIGURES } from '../figures/catalog';
import { installModelPackIndex, removeFigurePack } from '../figures/figurepack';
import type { ModelPackIndex } from '../figures/modelpack';
import type { Dataset } from '../state/types';
import type { PackListing } from './assets';
import { dataUnitNames, downloadSeconds, knownUnits, modelNeedsOf, modelOfKind, neededByNames, unitsBytes } from './neededModels';

function table(cols: Record<string, string[]>): Dataset {
  const names = Object.keys(cols);
  const n = cols[names[0]].length;
  const attrs = names.map((name) => {
    const cats = [...new Set(cols[name])];
    return { name, kind: 'category', data: Uint32Array.from(cols[name].map((v) => cats.indexOf(v))), min: 0, max: cats.length - 1, categories: cats };
  });
  return { attrs, count: n, teamLabels: [], personId: Uint32Array.from({ length: n }, (_, i) => i), personLabels: cols[names[0]].map((_, i) => `p${i}`) } as unknown as Dataset;
}

/** Synthetic packs: a few units each, of the sides their games have. */
const GAMES: { game: string; col: string; units: Record<string, { domain: string; type: string; name: string }>; data: string[]; stand: string }[] = [
  { game: 'wows', col: 'ship', units: { pasa004: { domain: 'sea', type: 'carrier', name: 'Langley' }, pjsd001: { domain: 'sea', type: 'destroyer', name: 'Umikaze' }, pgsb999: { domain: 'sea', type: 'battleship', name: 'Unused' } }, data: ['pasa004', 'pjsd001', 'pjsd001'], stand: 'patrol-boat' },
  { game: 'warthunder', col: 'vehicle', units: { t_80ud: { domain: 'ground', type: 'mbt', name: 'T-80UD' }, m1a2: { domain: 'ground', type: 'mbt', name: 'M1A2' } }, data: ['t_80ud'], stand: 'light-tank' },
  { game: 'dcs', col: 'name', units: { 'f-16c_50': { domain: 'air', type: 'fighter', name: 'F-16C' }, 'su-27': { domain: 'air', type: 'fighter', name: 'Su-27' } }, data: ['su-27', 'f-16c_50'], stand: 'fighter' },
  { game: 'arma3', col: 'unit', units: { b_mbt_01_cannon_f: { domain: 'ground', type: 'mbt', name: 'Slammer' }, o_heli_light_02_f: { domain: 'heli', type: 'transport', name: 'Orca' } }, data: ['o_heli_light_02_f'], stand: 'jeep' },
];

const index = (only?: string): ModelPackIndex => ({
  version: 1,
  packs: GAMES.filter((g) => !only || g.game === only).map((g) => ({
    game: g.game,
    units: Object.fromEntries(Object.entries(g.units).map(([id, u]) => [id, { tag: id, domain: u.domain, type: u.type, kind: u.type, name: u.name }])),
  })),
});

/** A pack's list of units as the session server gives it to the host: two units share one file. */
const listing = (g: (typeof GAMES)[number]): PackListing => ({
  game: g.game,
  base: 1000,
  total: 0,
  files: 0,
  units: Object.entries(g.units).map(([id, u], i) => ({ id, file: `${id}.glb`, size: 100 * (i + 1), name: u.name, aliases: [`${id}-alias`] })),
});

afterEach(() => removeFigurePack(CATALOG, FIGURES));

describe('the models a session needs', () => {
  it('reads a figure name as its pack model', () => {
    expect(modelOfKind('destroyer@model:wows:PJSD001')).toEqual(['wows', 'pjsd001']);
    expect(modelOfKind('mbt@model:warthunder:t_80ud')).toEqual(['warthunder', 't_80ud']);
    expect(modelOfKind('mbt')).toBeNull();
    expect(modelOfKind(null)).toBeNull();
    expect(modelOfKind('x@model:wows:')).toBeNull();
  });

  for (const g of GAMES) {
    it(`${g.game}: the units drawn as the pack's models, the rest as stand-ins by name`, () => {
      installModelPackIndex(CATALOG, index(), FIGURES, ALIASES);
      const d = table({ [g.col]: [...g.data, g.stand] });
      const needs = modelNeedsOf(d);
      expect([...needs.byGame.keys()]).toEqual([g.game]);
      expect([...needs.byGame.get(g.game)!].sort()).toEqual([...new Set(g.data)].sort());
      expect(needs.standIns).toEqual([g.stand]);
      // Not the pack's other units: only what the data has.
      const unused = Object.keys(g.units).filter((u) => !g.data.includes(u));
      for (const u of unused) expect(needs.byGame.get(g.game)!.has(u)).toBe(false);
    });

    it(`${g.game}: a page without packs finds them by the pack's list of names`, () => {
      const d = table({ [g.col]: [...g.data, g.stand] });
      const l = listing(g);
      expect([...neededByNames(l, dataUnitNames(d))].sort()).toEqual([...new Set(g.data)].sort());
      // By an alias or the vehicle's name too.
      const first = Object.keys(g.units)[0];
      expect([...neededByNames(l, new Set([`${first}-alias`]))]).toEqual([first]);
      expect([...neededByNames(l, new Set([g.units[first].name.toUpperCase()]))]).toEqual([first]);
    });
  }

  it('counts the pack files once and each model file once', () => {
    const l = listing(GAMES[0]);
    l.units.push({ id: 'twin', file: 'pasa004.glb', size: 100 });
    expect(unitsBytes(l, [])).toBe(1000);
    expect(unitsBytes(l, ['pasa004'])).toBe(1100);
    expect(unitsBytes(l, ['pasa004', 'twin'])).toBe(1100);
    expect(unitsBytes(l, ['pasa004', 'pjsd001'])).toBe(1300);
    expect(knownUnits(l, ['pjsd001', 'nope', 'pasa004', 'pjsd001'])).toEqual(['pasa004', 'pjsd001']);
  });

  it('tells the download time at a given speed', () => {
    expect(downloadSeconds(25e6, 20)).toBeCloseTo(10);
    expect(downloadSeconds(14 * 2 ** 30, 20)).toBeGreaterThan(6000);
  });
});
