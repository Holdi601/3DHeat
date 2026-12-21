import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import type { Plate } from './plates';
import { DEFAULT_POSITIVE_RAMP } from '../state/types';
import { useVehicleStore } from '../state/vehicleStore';

/**
 * The frames of the Vehicles tab with nothing changed make nothing again, whichever game's hits lie on a turret: a
 * list made anew each frame once had the whole heat made each frame, a second and more of it (2026-12-21).
 */

const fake = vi.hoisted(() => ({ list: null as unknown }));
vi.mock('./plates', async (orig) => {
  const real = await orig<typeof import('./plates')>();
  return { ...real, platesOf: () => fake.list, packUnitOf: () => ({ game: 'test', unit: 'unit' }), namesOf: () => null };
});

import { VehicleStage } from './stage';
import { sameHits, vehicleView } from './view';
import { sliceBudget } from '../data/slices';
import { templateOfFigure } from './scene';

type Row = Record<string, string | number | undefined>;

/** A dataset of rows given as objects; `who` is the track. */
function dataset(rows: Row[]): Dataset {
  const own = new Set(['time', 'x', 'y', 'z', 'yaw', 'who']);
  const names = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((n) => !own.has(n));
  const words = (of: (r: Row) => string, cats: string[]) =>
    new Uint32Array(
      rows.map((r) => {
        const i = cats.indexOf(of(r));
        return i >= 0 ? i : cats.push(of(r)) - 1;
      }),
    );
  const attrs = names.map((name): AttributeColumn => {
    if (rows.some((r) => typeof r[name] === 'string')) {
      const categories = [''];
      const data = words((r) => String(r[name] ?? ''), categories);
      return { name, kind: 'category', data, min: 0, max: categories.length - 1, categories };
    }
    return { name, kind: 'number', data: new Float32Array(rows.map((r) => Number(r[name] ?? NaN))), min: 0, max: 0 };
  });
  const col = (n: string, none: number) => new Float32Array(rows.map((r) => Number(r[n] ?? none)));
  const personLabels: string[] = [];
  const personId = words((r) => String(r.who), personLabels);
  return { id: 't', name: 't', count: rows.length, attrs, px: col('x', 0), py: col('y', 0), pz: col('z', 0), time: col('time', 0), timeSorted: true, yaw: col('yaw', 0), pitch: null, personId, personLabels, personTeam: null, sessionId: null, sessionLabels: [] } as unknown as Dataset;
}

const RAMP = { positive: DEFAULT_POSITIVE_RAMP, negative: DEFAULT_POSITIVE_RAMP };
const DEG = Math.PI / 180;

/** A box's six faces as a plate that rides on `part`. */
function box(name: string, part: string, lo: number[], hi: number[]): Plate {
  const tris: number[] = [];
  for (let a = 0; a < 3; a++)
    for (const at of [lo[a], hi[a]]) {
      const [u, v] = [0, 1, 2].filter((k) => k !== a);
      const c = (s: number, t: number) => {
        const p = [0, 0, 0];
        p[a] = at;
        p[u] = s ? hi[u] : lo[u];
        p[v] = t ? hi[v] : lo[v];
        return p;
      };
      for (const p of [c(0, 0), c(1, 0), c(1, 1), c(0, 0), c(1, 1), c(0, 1)]) tris.push(...p);
    }
  return { name, part, mm: 100, cls: '', group: '', zone: '', hp: null, tris: Float32Array.from(tris), min: lo as Plate['min'], max: hi as Plate['max'] };
}

/** The tank of the made-up matches: the page's own figure for it, its turret's pivot, a hull and a turret plate on it. */
const tank = templateOfFigure('mbt')!;
const pivot = tank.joints!.find((j) => j.kind === 'yaw' && j.parent < 0)!.pivot;
const top = tank.max[1];
const plates = () => [
  box('hull', 'hull', [tank.min[0], 0.4, tank.min[2]], [tank.max[0], pivot[1] - 0.1, tank.max[2]]),
  box('turret_front', 'turret', [pivot[0] - 1, pivot[1], pivot[2] - 1], [pivot[0] + 1, top, pivot[2] + 1]),
];

/** `n` hits on the turret's front as each game's converter writes them, the turret turning all the while. */
const HITS = 40;
const yawAt = (t: number) => t * 7;
const struck = (i: number) => {
  const a = yawAt(10 + i) * DEG;
  return [pivot[0] + Math.cos(a), (pivot[1] + top) / 2, pivot[2] + Math.sin(a)];
};
const at = (i: number) => ({ hitLocalX: struck(i)[0], hitLocalY: struck(i)[1], hitLocalZ: struck(i)[2] });
const each = (f: (i: number) => Row[]) => Array.from({ length: HITS }, (_, i) => f(i)).flat();
const GAMES: Record<string, Row[]> = {
  // A shooter's row, the vehicle hit in it; the target's own rows carry its turret, in degrees.
  'War Thunder': each((i) => [
    { time: 10 + i, who: 'b', event: 'position', player: 'b', Vehicle: 'tank_b', life: '2#1', kind: 'tank', turretYaw: yawAt(10 + i), gunPitch: 0 },
    { time: 10 + i, who: 'a', event: 'shot', player: 'a', Vehicle: 'tank_a', other: 'b', otherVehicle: 'tank_b', otherLife: '2#1', hitOutcome: 'penetration', calibre: 88, ...at(i) },
  ]),
  // The victim's own rows, a point on them, its turret beside it.
  'a victim row with its point (Arma, GHPC, Battlefield)': each((i) => [
    { time: 10 + i, who: 'b', event: 'hit', player: 'b', Vehicle: 'tank_b', kind: 'tank', other: 'a', turretYaw: yawAt(10 + i), ...at(i) },
  ]),
  // A ship's turrets each have rows of their own, by gun, in radians.
  'World of Warships': each((i) => [
    { time: 10 + i, who: 'b', event: 'turret', player: 'b', Vehicle: 'tank_b', weapon: 'main_gun', gunId: 0, turretYaw: yawAt(10 + i) * DEG, turretPitch: 0 },
    { time: 10 + i, who: 'b', event: 'turret', player: 'b', Vehicle: 'tank_b', weapon: 'main_gun', gunId: 1, turretYaw: -yawAt(10 + i) * DEG, turretPitch: 0 },
    { time: 10 + i, who: 'a', event: 'impact', player: 'a', other: 'b', otherVehicle: 'tank_b', reason: '96', damageKind: 'penetration', damagePart: 'midship', matchedBy: 'exact', value: 900, ...at(i) },
  ]),
  // No turret in the data: it is taken from where the player looks.
  'a turret taken from the view': each((i) => [
    { time: 10 + i, who: 'b', event: 'position', player: 'b', Vehicle: 'tank_b', life: '2#1', kind: 'tank', viewYaw: yawAt(10 + i) },
    { time: 10 + i, who: 'a', event: 'shot', player: 'a', Vehicle: 'tank_a', other: 'b', otherVehicle: 'tank_b', otherLife: '2#1', hitOutcome: 'penetration', ...at(i) },
  ]),
};

beforeEach(() => {
  fake.list = plates();
  useVehicleStore.getState().patch({ plates: true, showHeat: true, vehicle: 'tank_b', matches: null, shooters: null, weapons: null, outcomes: null, layer: 'all' });
});

describe('frames of the Vehicles tab with hits on a turret', () => {
  it('shows the heat first, not plates of one colour each', () => {
    expect(useVehicleStore.getInitialState().plates).toBe(false);
  });

  for (const [game, rows, shown] of Object.entries(GAMES).flatMap(([g, r]) => [[g, r, false], [g, r, true]] as const))
    it(`makes nothing again while nothing changes: ${game}, ${shown ? 'plates' : 'heat'}`, () => {
      useVehicleStore.getState().patch({ plates: shown });
      const stage = new VehicleStage();
      const d = dataset(rows);
      stage.build(d, RAMP);
      const first = stage.scene.result!;
      expect(first.marks.length).toBeGreaterThan(HITS / 2);
      // The turned turret's hits come back to one place, the turret at rest: the case that made the heat anew.
      const forward = first.marks.filter((m) => m.hit.local![0] > pivot[0] + 0.9 && Math.abs(m.hit.local![2] - pivot[2]) < 0.1).length;
      expect(forward).toBeGreaterThan(HITS * 0.9);
      for (let f = 0; f < 5; f++) expect(stage.build(d, RAMP)[1]).toBe(false);
      expect(stage.scene.result).toBe(first);
      expect(first.heat.some((h) => h > 0)).toBe(!shown);
    });

  it("makes nothing again while nothing changes: World of Tanks, a point in its parts' boxes", () => {
    const stage = new VehicleStage();
    const d = dataset(each((i) => [
      { time: 10 + i, who: 'b', event: 'position', player: 'b', Vehicle: 'tank_b', turretYaw: yawAt(10 + i) * DEG, gunStep: 30 },
      { time: 10 + i, who: 'b', event: 'struck', player: 'b', Vehicle: 'tank_b', other: 'a', hitComponent: 1 + (i % 4), hitU: (i * 0.37) % 1, hitV: (i * 0.61) % 1, hitW: 0.9, turretYaw: yawAt(10 + i) * DEG },
    ]));
    stage.build(d, RAMP);
    const first = stage.scene.result!;
    expect(first.marks.length).toBeGreaterThan(HITS / 2);
    for (let f = 0; f < 5; f++) expect(stage.build(d, RAMP)[1]).toBe(false);
    expect(stage.scene.result).toBe(first);
  });

  it('shows several vehicles one after the other, each made once a visit', () => {
    const stage = new VehicleStage();
    const wt: Row[] = GAMES['War Thunder'];
    const d = dataset([...wt, ...wt.map((r): Row => ({ ...r, who: `${r.who}2`, player: `${r.player}2`, ...(r.other ? { other: 'b2', otherVehicle: 'tank_c' } : { Vehicle: 'tank_c' }) }))].sort((a, b) => Number(a.time) - Number(b.time)));
    const seen: unknown[] = [];
    for (const vehicle of ['tank_b', 'tank_c', 'tank_b']) {
      useVehicleStore.getState().patch({ vehicle });
      stage.build(d, RAMP);
      const made = stage.scene.result;
      expect(made!.marks).toHaveLength(HITS);
      for (let f = 0; f < 3; f++) stage.build(d, RAMP);
      expect(stage.scene.result).toBe(made);
      seen.push(made);
    }
    expect(new Set(seen).size).toBe(3);
  });

  it('keeps the heat when settings come in as new arrays of the same (a session), and makes it anew for other hits', () => {
    const stage = new VehicleStage();
    const d = dataset(GAMES['War Thunder']);
    useVehicleStore.getState().patch({ shooters: ['a'] });
    stage.build(d, RAMP);
    const made = stage.scene.result;
    useVehicleStore.getState().patch({ shooters: ['a'], outcomes: ['damage'] });
    stage.build(d, RAMP);
    expect(stage.scene.result).toBe(made);
    useVehicleStore.getState().patch({ shooters: ['nobody'] });
    stage.build(d, RAMP);
    expect(stage.scene.result).not.toBe(made);
    expect(vehicleView(d, useVehicleStore.getState()).hits).toHaveLength(0);
  });
});

describe('the heat worked out over several frames', () => {
  it('keeps the vehicle and its last heat on show meanwhile, and comes to what it makes at once', () => {
    const stage = new VehicleStage();
    const d = dataset(GAMES['War Thunder']);
    useVehicleStore.getState().patch({ plates: false });
    stage.build(d, RAMP);
    const whole = stage.scene.result!;
    expect(whole.heat.some((h) => h > 0)).toBe(true);
    const own = new VehicleStage();
    sliceBudget.ms = 0;
    try {
      const frame = () => own.build(d, RAMP);
      // The camera has its box from the first frame, then the vehicle comes, cold, before its heat.
      frame();
      expect(own.takeFrameRequest()).toBe(true);
      for (let f = 0; f < 5000 && !own.scene.surfaceMesh.shown; f++) frame();
      expect(own.scene.surfaceMesh.shown).not.toBeNull();
      expect(own.scene.result!.marks).toHaveLength(0);
      let frames = 0;
      while (!own.scene.result!.marks.length && frames < 5000) (own.build(d, RAMP), frames++);
      expect(frames).toBeGreaterThan(5);
      expect(own.scene.result!.heat).toEqual(whole.heat);
      expect(own.scene.result!.auto).toBe(whole.auto);
      // A wider spread: the heat before is on show until it is there.
      const before = own.scene.result;
      useVehicleStore.getState().patch({ radius: 0.4 });
      own.build(d, RAMP);
      expect(own.scene.result).toBe(before);
      for (let f = 0; f < 5000 && own.scene.result === before; f++) own.build(d, RAMP);
      const warm = (h: Float32Array) => h.reduce((n, v) => n + Number(v > 0), 0);
      expect(warm(own.scene.result!.heat)).toBeGreaterThan(warm(before!.heat));
    } finally {
      useVehicleStore.getState().patch({ radius: 0 });
      sliceBudget.ms = Infinity;
    }
  });

  it('works out no heat where the plates are shown: their colours are their own', () => {
    const stage = new VehicleStage();
    stage.build(dataset(GAMES['War Thunder']), RAMP);
    expect(stage.scene.result!.marks.length).toBeGreaterThan(0);
    expect(stage.scene.result!.heat.every((h) => h === 0)).toBe(true);
  });
});

describe('the list of hits kept between views', () => {
  it('is the last one where it holds the same hits in the same order', () => {
    const [a, b] = [{}, {}] as never[];
    const was = [a, b];
    expect(sameHits(was, [a, b])).toBe(was);
    const other = [b, a];
    expect(sameHits(was, other)).toBe(other);
    expect(sameHits(undefined, other)).toBe(other);
  });
});
