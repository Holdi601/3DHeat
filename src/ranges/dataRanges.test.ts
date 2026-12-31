import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { DataRangeReader, activeRanges, dataRangeSteps, kindOfRange, parseApplied, rangesOf, unitOf, type DataRangeSet } from './dataRanges';
import { RangeLayer, useRangeInfo, type RangeContext, type RangeTrack } from './layer';
import { DEFAULT_RANGES, readRanges, type RangeSettings } from './settings';
import { RING_FLAG, SHELL_FLOATS } from './shells';
import { gameUnitsPerMetreOf, unitsPerMetreOf, WOWS_GAME_METRES_PER_UNIT, WOWS_METRES_PER_UNIT } from '../data/worldUnits';

// Synthetic rows in the shape heat3d-wows 0.11.0 writes (contract section 8): two ships (persons 0 and 1, person 0 the
// recording player's), a fitting each at first sight, a radar used for 20 s, a smoke screen for 10 s.
interface Row {
  p: number;
  t: number;
  ev: string;
  name?: string;
  value?: number;
  inner?: number;
  assumed?: string;
  applied?: string;
  seconds?: number;
  reason?: string;
  own?: number;
}

const ROWS: Row[] = [
  { p: 0, t: 0, ev: 'position', own: 1 },
  { p: 0, t: 0, ev: 'range', name: 'concealSurface', value: 9810, applied: "('skill DetectionVisibilityRange x0.9',)", own: 1 },
  { p: 0, t: 0, ev: 'range', name: 'concealBurning', value: 11810, assumed: "burning adds the fire's km unchanged by modifiers (the game's rule)", own: 1 },
  { p: 0, t: 0, ev: 'range', name: 'mainBattery', value: 15000, own: 1 },
  { p: 0, t: 0, ev: 'range', name: 'aaFar', value: 4800, inner: 100, own: 1 },
  { p: 0, t: 0, ev: 'range', name: 'radar', value: 9000, seconds: 25, own: 1 },
  { p: 0, t: 0, ev: 'range', name: 'smoke', value: 450, seconds: 30, own: 1 },
  { p: 1, t: 5, ev: 'position', own: 0 },
  { p: 1, t: 5, ev: 'range', name: 'concealSurface', value: 6630, own: 0 },
  { p: 1, t: 5, ev: 'range', name: 'torpedo:PXPT001_TEST', value: 7999.8, own: 0 },
  { p: 1, t: 5, ev: 'range', name: 'torpedo:PXPT002_TEST', value: 12510, own: 0 },
  { p: 0, t: 100, ev: 'range_on', name: 'radar', value: 9000, seconds: 20, own: 1 },
  { p: 0, t: 200, ev: 'consumable', reason: 'smokeGenerator', seconds: 10, own: 1 },
  { p: 0, t: 300, ev: 'consumable', reason: 'crashCrew', seconds: 15, own: 1 },
];

function category(name: string, values: string[]): AttributeColumn {
  const cats = [...new Set(['', ...values])];
  return { name, kind: 'category', data: Uint32Array.from(values.map((v) => cats.indexOf(v))), categories: cats, min: 0, max: cats.length - 1 };
}
function number(name: string, values: number[]): AttributeColumn {
  return { name, kind: 'number', data: Float32Array.from(values), min: 0, max: 1 };
}

function table(rows: Row[] = ROWS): Dataset {
  return {
    count: rows.length,
    time: Float32Array.from(rows.map((r) => r.t)),
    personId: Int32Array.from(rows.map((r) => r.p)),
    personLabels: ['me', 'them'],
    metresPerUnit: WOWS_METRES_PER_UNIT,
    attrs: [
      category('event', rows.map((r) => r.ev)),
      category('rangeName', rows.map((r) => r.name ?? '')),
      number('value', rows.map((r) => r.value ?? NaN)),
      number('inner', rows.map((r) => r.inner ?? NaN)),
      category('assumed', rows.map((r) => r.assumed ?? '')),
      category('source', rows.map(() => 'A_Hull.visibilityFactor km')),
      category('applied', rows.map((r) => r.applied ?? '')),
      number('seconds', rows.map((r) => r.seconds ?? NaN)),
      category('reason', rows.map((r) => r.reason ?? '')),
      number('own', rows.map((r) => r.own ?? 0)),
      number('battleTime', rows.map((r) => r.t)),
    ],
  } as unknown as Dataset;
}

function read(d: Dataset): DataRangeSet {
  const g = dataRangeSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value!;
  }
}

describe('recorded ranges (World of Warships)', () => {
  it('reads each ship its ranges in metres, with inner radius, modifiers, the assumed note and the consumables', () => {
    const set = read(table());
    expect(set.own).toEqual(new Set([0]));
    const mine = rangesOf(set, 0, 0);
    expect(mine.map((r) => r.name)).toEqual(['concealSurface', 'concealBurning', 'mainBattery', 'aaFar', 'radar', 'smoke']);
    const aa = mine.find((r) => r.kind === 'aaFar')!;
    expect([aa.metres, aa.inner]).toEqual([4800, 100]);
    expect(mine[0].applied).toEqual(['skill DetectionVisibilityRange x0.9']);
    expect(mine[1].assumed).toMatch(/game's rule/);
    expect(mine[0].assumed).toBe('');
    const theirs = rangesOf(set, 1, 50);
    expect(theirs.map((r) => r.kind)).toEqual(['concealSurface', 'torpedo', 'torpedo']);
    expect(theirs[1].metres).toBeCloseTo(7999.8, 1);
    expect([...set.kinds].sort()).toEqual(['aaFar', 'concealBurning', 'concealSurface', 'mainBattery', 'radar', 'smoke', 'torpedo']);
  });

  it("shows a consumable's range only while it works, the rest always", () => {
    const set = read(table());
    const names = (t: number) => activeRanges(set, 0, t).map((a) => a.range.name);
    expect(names(50)).toEqual(['concealSurface', 'concealBurning', 'mainBattery', 'aaFar']);
    expect(names(110)).toContain('radar');
    expect(activeRanges(set, 0, 110).find((a) => a.range.name === 'radar')!.left).toBeCloseTo(10, 5);
    // From its use for `seconds` (the range_on row's 20, not the fitting's 25).
    expect(names(121)).not.toContain('radar');
    // Smoke: from the smoke generator's consumable row; another consumable lights nothing.
    expect(names(205)).toContain('smoke');
    expect(names(211)).not.toContain('smoke');
    expect(names(305)).not.toContain('smoke');
  });

  it('reads the modifiers in either way they are written, and knows its kinds', () => {
    expect(parseApplied("('a x0.9', 'PCM033_Guidance_Mod_I x1.05')")).toEqual(['a x0.9', 'PCM033_Guidance_Mod_I x1.05']);
    expect(parseApplied('a x0.9; b x1.1')).toEqual(['a x0.9', 'b x1.1']);
    expect(parseApplied('()')).toEqual([]);
    expect(kindOfRange('torpedo:PJPT021_610_Type93_model_2')).toBe('torpedo');
    expect(kindOfRange('somethingNew')).toBeNull();
  });

  it("the game's distances: World of Warships 30 m a unit (its models 15 m), Source engine an inch", () => {
    const d = table();
    expect(unitsPerMetreOf(d)).toBeCloseTo(1 / 15, 9);
    // A torpedo of 7,999.8 m runs out after 266.7 units, as the replays show.
    expect(7999.8 * gameUnitsPerMetreOf(d)).toBeCloseTo(266.66, 1);
    expect(WOWS_GAME_METRES_PER_UNIT).toBe(30);
    // A table at twice the scale: both twice as many units.
    expect(gameUnitsPerMetreOf({ ...d, metresPerUnit: 7.5 } as Dataset)).toBeCloseTo(1 / 15, 9);
    // Source engine tables (CS2, Deadlock): an inch a unit, so a weapon's 8,192 units are its 208.1 m again.
    expect(208.1 * gameUnitsPerMetreOf({ entitySize: 32, attrs: [] })).toBeCloseTo(8192.9, 0);
    // Others: the figures' scale (metres without hints).
    expect(gameUnitsPerMetreOf({ attrs: [] })).toBe(1);
    expect(gameUnitsPerMetreOf({ entitySize: 12, attrs: [] })).toBeCloseTo(15, 9);
  });
});

describe('a player of two battles loaded together', () => {
  // Person 0 sails a cruiser with a radar in the first and a destroyer in the second, both from second 0; person 1
  // recorded the second.
  const rows: (Row & { m: number })[] = [
    { m: 0, p: 0, t: 0, ev: 'range', name: 'concealSurface', value: 9810, own: 1 },
    { m: 0, p: 0, t: 0, ev: 'range', name: 'radar', value: 9000, seconds: 25, own: 1 },
    { m: 0, p: 0, t: 100, ev: 'range_on', name: 'radar', value: 9000, seconds: 20, own: 1 },
    { m: 1, p: 0, t: 2, ev: 'range', name: 'concealSurface', value: 5600, own: 0 },
    { m: 1, p: 0, t: 2, ev: 'range', name: 'radar', value: 7500, seconds: 25, own: 0 },
    { m: 1, p: 1, t: 2, ev: 'range', name: 'concealSurface', value: 6630, own: 1 },
  ];
  const d = table(rows);
  d.sessionId = Uint32Array.from(rows.map((r) => r.m));
  d.sessionLabels = ['first', 'second'];

  it('has the ranges, the consumables and the recorder of the battle asked for', () => {
    const set = read(d);
    const at = (p: number, t: number, m: number) => activeRanges(set, p, t, m).map((a) => `${a.range.name} ${a.metres}`);
    expect(at(0, 110, 0)).toEqual(['concealSurface 9810', 'radar 9000']);
    expect(at(0, 110, 1)).toEqual(['concealSurface 5600']);
    expect([set.own.has(unitOf(set, 0, 0)), set.own.has(unitOf(set, 0, 1)), set.own.has(unitOf(set, 1, 1))]).toEqual([true, false, true]);
  });

  it('is drawn with those of the battle its row is of', () => {
    const layer = new RangeLayer();
    while (layer.step(d));
    const c: RangeContext = { settings: { ...DEFAULT_RANGES, groups: { own: true, allies: true, enemies: true, picked: true } }, kindOf: () => 'cruiser', vehicleOf: () => '', selected: new Set([0]), colourOf: () => [1, 0, 0], camera: [0, 100, 0], origin: [0, 0, 0], k: 1 / 30, t: 110, floorY: 0 };
    const shown = (row: number) => {
      layer.build(d, [{ person: 0, row, x: 0, y: 0, z: 0, fwd: [0, 0, -1], team: 0 }], c);
      return useRangeInfo.getState().data!.units[0].ranges.map((r) => [r.range.name, r.metres, r.on]);
    };
    expect(shown(0)).toEqual([['concealSurface', 9810, true], ['radar', 9000, true]]);
    expect(shown(3)).toEqual([['concealSurface', 5600, true], ['radar', 7500, false]]);
  });
});

describe('recorded ranges drawn', () => {
  const k = 1 / 30;
  const track = (person: number, x: number, team: number): RangeTrack => ({ person, row: person, x, y: 0, z: 0, fwd: [0, 0, -1], team });
  const ctx = (settings: RangeSettings, t: number, selected: number[] = []): RangeContext => ({
    settings,
    kindOf: () => 'cruiser',
    vehicleOf: () => '',
    selected: new Set(selected),
    colourOf: () => [1, 0, 0],
    camera: [0, 100, 0],
    origin: [0, 0, 0],
    k,
    t,
    floorY: 0,
  });
  const settings = (over: Partial<RangeSettings> = {}): RangeSettings => ({ ...DEFAULT_RANGES, on: true, ...over });
  const layerFor = (d: Dataset) => {
    const layer = new RangeLayer();
    while (layer.step(d));
    return layer;
  };
  const rings = (draw: ReturnType<RangeLayer['build']>) => {
    const out: { r: number; flag: number; inner: number; band: number; x: number }[] = [];
    if (!draw) return out;
    for (let i = 0; i < draw.count; i++) {
      const o = i * SHELL_FLOATS;
      out.push({ r: draw.shells[o + 3], flag: draw.shells[o + 11], inner: draw.shells[o + 20], band: draw.shells[o + 16], x: draw.shells[o] });
    }
    return out;
  };

  it('draws each range a ring at its true reach in data units, assumed ones dashed', () => {
    const d = table();
    const layer = layerFor(d);
    const all = Object.fromEntries(Object.keys(DEFAULT_RANGES.kinds).map((x) => [x, true])) as RangeSettings['kinds'];
    const draw = layer.build(d, [track(0, 10, 0), track(1, 50, 1)], ctx(settings({ kinds: all }), 50));
    const got = rings(draw);
    // Own ship only (the default groups): surface, burning, main battery, AA; no radar or smoke out of use.
    expect(got.length).toBe(4);
    expect(got.every((g) => g.flag === RING_FLAG && g.x === 10)).toBe(true);
    expect(got.map((g) => g.r)).toEqual([9810 * k, 11810 * k, 15000 * k, 4800 * k].map((v) => Math.fround(v)));
    expect(got[3].inner).toBeCloseTo(100 * k, 6);
    // Dashed (band 1) where the value is assumed.
    expect(got.map((g) => g.band)).toEqual([2, 1, 2, 2]);
    expect(draw!.los).toBe(false);
    expect(draw!.views.every((v) => v === null)).toBe(true);
    // The panel: the own ship, each range with whether it shows.
    const info = useRangeInfo.getState().data!;
    expect(info.total).toBe(1);
    expect(info.units[0].ranges.find((r) => r.range.name === 'radar')!.on).toBe(false);
  });

  it('per kind and per group: toggles and groups pick what is drawn', () => {
    const d = table();
    const layer = layerFor(d);
    const only = (...on: string[]) => Object.fromEntries(Object.keys(DEFAULT_RANGES.kinds).map((x) => [x, on.includes(x)])) as RangeSettings['kinds'];
    const tracks = [track(0, 10, 0), track(1, 50, 1)];
    // Enemies only, torpedoes only: the enemy's two torpedoes.
    let got = rings(layer.build(d, tracks, ctx(settings({ kinds: only('torpedo'), groups: { own: false, allies: false, enemies: true, picked: false } }), 50)));
    expect(got.map((g) => g.x)).toEqual([50, 50]);
    expect(got.map((g) => Math.round(g.r / k))).toEqual([8000, 12510]);
    // Nothing chosen: nothing drawn.
    expect(layer.build(d, tracks, ctx(settings({ kinds: only(), groups: { own: true, allies: true, enemies: true, picked: true } }), 50))).toBeNull();
    // Picked: the selected unit, whatever its side.
    got = rings(layer.build(d, tracks, ctx(settings({ kinds: only('concealSurface'), groups: { own: false, allies: false, enemies: false, picked: true } }), 50, [1])));
    expect(got.map((g) => g.x)).toEqual([50]);
    // Radar on while it works.
    got = rings(layer.build(d, tracks, ctx(settings({ kinds: only('radar') }), 110)));
    expect(got.map((g) => Math.round(g.r / k))).toEqual([9000]);
    // Domes for the air ranges, when asked: a sphere cut at the water.
    got = rings(layer.build(d, tracks, ctx(settings({ kinds: only('aaFar'), domes: true }), 50)));
    expect(got.map((g) => g.flag)).toEqual([-2]);
  });

  it('honest count: at most the units asked for, the total said', () => {
    const d = table();
    const layer = layerFor(d);
    layer.build(d, [track(0, 10, 0), track(1, 50, 1)], ctx(settings({ maxUnits: 1, groups: { own: true, allies: true, enemies: true, picked: true } }), 50));
    const info = useRangeInfo.getState().data!;
    expect(info.total).toBe(2);
    expect(info.units.length).toBe(1);
  });

  it('a table without range rows draws nothing of these, and the settings read back', () => {
    const reader = new DataRangeReader();
    const plain = { count: 1, attrs: [category('event', ['position'])], time: Float32Array.of(0), personId: Int32Array.of(0) } as unknown as Dataset;
    expect(reader.step(plain)).toBe(false);
    expect(reader.set).toBeNull();
    const back = readRanges(JSON.parse(JSON.stringify(settings({ domes: true, groups: { own: false, allies: true, enemies: true, picked: false } }))));
    expect(back.domes).toBe(true);
    expect(back.groups).toEqual({ own: false, allies: true, enemies: true, picked: false });
    expect(readRanges({}).kinds.mainBattery).toBe(true);
    expect(readRanges({}).kinds.aaNear).toBe(false);
  });
});
