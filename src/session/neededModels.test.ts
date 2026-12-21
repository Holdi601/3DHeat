/**
 * A session shares only the unit models its data needs (synthetic packs of several games, never extracted models):
 * the units drawn as a pack model, by game and id; the units drawn as stand-ins, by name; a page without packs
 * finds them by the pack's own list of names; sizes count each model file once.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ALIASES, CATALOG, FIGURES } from '../figures/catalog';
import { installFigurePackIndex, installModelPackIndex, removeFigurePack } from '../figures/figurepack';
import type { ModelPackIndex } from '../figures/modelpack';
import type { Dataset } from '../state/types';
import type { PackListing } from './assets';
import type { CarPack } from '../race/carPack';
import type { LapTrace } from '../race/lap';
import { carNeedsOf, dataUnitNames, downloadSeconds, knownUnits, modelNeedsOf, modelOfKind, neededByNames, unitsBytes } from './neededModels';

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

  /** Two rounds of two players: what a player is may change from one to the next. */
  const rounds = (cols: Record<string, string[]>): Dataset => {
    const d = table(cols);
    const n = d.count;
    return Object.assign(d, { time: Float32Array.from({ length: n }, (_, i) => Math.floor(i / 2)), personId: Uint32Array.from({ length: n }, (_, i) => i % 2), personLabels: ['p0', 'p1'] });
  };
  const people = (game: string, ids: string[], kind: string): ModelPackIndex => ({
    version: 1,
    packs: [{ game, units: Object.fromEntries(ids.map((id) => [id, { tag: id, domain: 'person', kind, name: id }])) }],
  });

  it('cs2: the agents of every round, not only the first; one the pack lacks is a stand-in by name', () => {
    installModelPackIndex(CATALOG, people('cs2', ['ctm_sas', 'tm_phoenix', 'ctm_swat', 'tm_unused'], 'agent'), FIGURES, ALIASES);
    const d = rounds({ agent: ['ctm_sas', 'tm_phoenix', 'tm_phoenix', 'ctm_swat', '', 'tm_nobody_has'], weapon: ['AK-47', 'M4A4', 'AWP', 'Glock-18', 'AK-47', 'AWP'], side: ['CT', 'T', 'T', 'CT', 'CT', 'T'] });
    const needs = modelNeedsOf(d);
    expect([...needs.byGame.get('cs2')!].sort()).toEqual(['ctm_sas', 'ctm_swat', 'tm_phoenix']);
    expect(needs.standIns).toEqual(['tm_nobody_has']);
  });

  it('r6siege: the operators of every round, in any stance and with any gun', () => {
    installModelPackIndex(CATALOG, people('r6siege', ['ash', 'thermite', 'mute', 'smoke'], 'operator'), FIGURES, ALIASES);
    const d = rounds({
      operator: ['Ash', 'Mute', 'Thermite', 'Mute', 'Sledge', 'Mute'],
      side: ['attack', 'defense', 'attack', 'defense', 'attack', 'defense'],
      primaryClass: ['rifle', 'smg', 'rifle', 'shotgun', 'smg', 'smg'],
      stance: ['stand', 'crouch', 'prone', 'stand', 'stand', 'stand'],
      pawn: ['operator', 'operator', 'operator', 'operator', 'operator', 'operator'],
    });
    const needs = modelNeedsOf(d);
    expect([...needs.byGame.get('r6siege')!].sort()).toEqual(['ash', 'mute', 'thermite']);
    expect(needs.standIns).toEqual(['Sledge']);
  });

  it('dota: a hero of a later match', () => {
    installModelPackIndex(CATALOG, people('dota', ['npc_dota_hero_axe', 'npc_dota_hero_lina', 'npc_dota_hero_pudge'], 'hero'), FIGURES, ALIASES);
    const d = rounds({ unit: ['npc_dota_hero_axe', 'npc_dota_hero_axe', 'npc_dota_hero_lina', 'npc_dota_hero_axe'] });
    expect([...modelNeedsOf(d).byGame.get('dota')!].sort()).toEqual(['npc_dota_hero_axe', 'npc_dota_hero_lina']);
  });

  it("the figure pack's figures: the ones drawn, a swing wing in each of its sweeps, no stand-in", () => {
    // Pack figures of names the viewer has too, one of them only for the wings swept back.
    installFigurePackIndex(CATALOG, { version: 1, figures: { 'tiger-i-e': 'a', 't-72b3': 'b', 'mig-23mld': 'c', 'mig-23mld@swept': 'd', 'mig-23mld@synth other': 'e' }, units: { synth_tank: 't-72b3' } }, FIGURES, ALIASES);
    const d = rounds({ vehicle: ['tiger-i-e', 'jeep', 'synth_tank', 'mig-23mld'] });
    const needs = modelNeedsOf(d);
    expect([...needs.figures].sort()).toEqual(['mig-23mld', 'mig-23mld@swept', 't-72b3', 'tiger-i-e']);
    expect(needs.byGame.size).toBe(0);
    expect(needs.standIns).toEqual(['jeep']);
  });

  it("the laps' cars: the ones the race replay picks from the car files, by game", () => {
    const car = (key: string, ordinal: number, make: string, model: string, year: number) => ({ key, ordinals: [ordinal], make, model, year, height: 1.4, length: 4, wheels: [], lights: [] });
    const packs = [
      { game: 'synth-a', source: '', cars: [car('VOL_Golf_15', 1, 'Volkswagen', 'Golf', 2015), car('VOL_Polo_18', 2, 'Volkswagen', 'Polo', 2018), car('BMW_M3_05', 3, 'BMW', 'M3', 2005)], data: new ArrayBuffer(0) },
      { game: 'synth-b', source: '', cars: [car('gt3_one', 7, 'Synthetic', 'GT3 One', 2020)], data: new ArrayBuffer(0) },
    ] as CarPack[];
    const lap = (game: string, c: object) => ({ game, car: c }) as LapTrace;
    const laps = [lap('synth-a', { ordinal: 1 }), lap('synth-a', { ordinal: 1 }), lap('synth-a', { name: "BMW M3 '04" }), lap('synth-b', { id: 'gt3_one' }), lap('synth-a', { name: 'Formula 3' })];
    const needs = carNeedsOf(laps, packs);
    expect([...needs.byGame].map(([g, k]) => [g, [...k].sort()])).toEqual([
      ['synth-a', ['bmw_m3_05', 'vol_golf_15']],
      ['synth-b', ['gt3_one']],
    ]);
    expect(needs.standIns).toEqual(['Formula 3']);
    // A shared car that is not here yet: wanted, and a stand-in until then.
    packs[1].cars[0].absent = true;
    const later = carNeedsOf(laps, [...packs]);
    expect(later.byGame.get('synth-b')).toEqual(new Set(['gt3_one']));
    expect(later.standIns).toHaveLength(2);
    expect(carNeedsOf([], packs).byGame.size).toBe(0);
  });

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
