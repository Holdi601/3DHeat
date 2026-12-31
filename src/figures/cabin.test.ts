import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { box } from '../race/geometry';
import { dataset, person, type Row } from '../damage/testRows';
import type { Dataset } from '../state/types';
import { CUBE_STRIDE } from '../data/tracks';
import { seatHeight, seatsOf, topsOf } from './cabin';
import { CATALOG } from './catalog';
import { articulate, INSTANCE_STRIDE, meshOf, MESH_STRIDE } from './instances';
import { finish, LOCAL, newKit, type Template } from './kit';
import { ACTION, gaitWord, poseParts, poseWord, SEAT, SITS, sitHeight, sitWord, stanceParts } from './personRig';
import { FigureReplay } from './replay';
import { figureFor } from './match';
import { ridePlace, seatedTracks } from './ridePlace';
import { namesOf } from '../ui/replay/ReplayOverlay';

/** A made-up vehicle from boxes: ahead, right, up (its middle), length, width, height. */
function made(...boxes: [number, number, number, number, number, number][]): Template {
  const k = newKit();
  for (const b of boxes) box(k.team, LOCAL, ...b, [0.5, 0.5, 0.5]);
  return finish(k, 'ground');
}
/** 6 m long, 2.4 m wide: a cab 2 m high, behind it a bed 1 m up with sides to 1.5 m. */
const openTruck = () => made([0, 0, 0.5, 6, 2.4, 1], [2, 0, 1.3, 2, 2.4, 1.6], [-1, -1.15, 1.25, 4, 0.1, 0.5], [-1, 1.15, 1.25, 4, 0.1, 0.5]);
/** The same with a roof over the bed. */
const van = () => made([0, 0, 0.5, 6, 2.4, 1], [0, 0, 1.6, 6, 2.4, 1.2]);
const HIP = sitHeight(SEAT.any, 0.9);
const at = (t: Template) => ({ o: [100, 10, 50], f: [0, 0, 1], r: [-1, 0, 0], min: t.min, max: t.max, scale: 1 });

describe('who in a vehicle can be seen, and where they sit', () => {
  it('on an open bed: one beside the other, inside its sides, the feet on its floor; the first two are in the cab', () => {
    const t = openTruck();
    const s = seatsOf(t, 'truck');
    expect(s.cab).toBe(2);
    expect(s.open.length).toBeGreaterThanOrEqual(4);
    s.open.forEach(([a, r], i) => {
      expect(a).toBeGreaterThan(-3);
      expect(a).toBeLessThan(1);
      expect(Math.abs(r)).toBeLessThan(1.1);
      expect(seatHeight(t, 'truck', a, r, HIP, false)).toBeCloseTo(1, 1);
      for (const [b, q] of s.open.slice(0, i)) expect(Math.hypot(a - b, r - q)).toBeGreaterThan(0.55);
    });
  });

  it('nobody in a closed one, under armour, or below a deck', () => {
    expect(seatsOf(van(), 'van').open).toEqual([]);
    expect(seatHeight(van(), 'van', 0, 0.5, HIP, false)).toBeNull();
    expect(seatsOf(openTruck(), 'apc-wheeled').open).toEqual([]);
    expect(seatHeight(openTruck(), 'apc-wheeled', -1, 0, HIP, false)).toBeNull();
    for (const k of ['truck', 'btr-70', 'm113', 't-72b', 'car-sedan', 'uh-60m']) if (CATALOG[k]) expect(seatsOf(CATALOG[k].build(), CATALOG[k].cls ?? '').open, k).toEqual([]);
    const ship = CATALOG['project-206'].build();
    expect(seatsOf(ship, CATALOG['project-206'].cls ?? '').open).toEqual([]);
  });

  it('who the recording says looks out of the hatch comes out of the roof by the upper body, also of an armoured one', () => {
    const t = van();
    const feet = seatHeight(t, 'apc-wheeled', 0, 0, HIP, true)!;
    // The hips under the rim, the head over it.
    expect(feet + HIP).toBeLessThan(2.2);
    expect(feet + HIP + 0.8).toBeGreaterThan(2.2);
  });

  it('two astride a quad, no third, and nobody on top of a rider the figure has already', () => {
    const quad = made([0, 0, 0.4, 2, 1.1, 0.8]);
    expect(seatsOf(quad, 'quad').open).toHaveLength(2);
    expect(seatHeight(quad, 'quad', 0, 0, HIP, false)! + HIP).toBeCloseTo(0.9, 1);
    expect(seatHeight(CATALOG.motorcycle.build(), 'motorcycle', -0.1, 0, HIP, false)).toBeNull();
  });

  it('on a pickup\'s bed, too short for a second row; a gap between the cab and a box is no bed', () => {
    const pickup = () => made([0, 0, 0.45, 5, 1.9, 0.9], [0.5, 0, 1.3, 3, 1.9, 1], [-1.75, -0.9, 1.1, 1.5, 0.08, 0.5], [-1.75, 0.9, 1.1, 1.5, 0.08, 0.5], [-2.45, 0, 1.1, 0.08, 1.9, 0.5]);
    expect(seatsOf(pickup(), 'civilian-car')).toMatchObject({ cab: 2, open: { length: 3 } });
    // One of a pickup with a gun is at the wheel, the next at the gun.
    expect(seatsOf(pickup(), 'technical').cab).toBe(1);
    const box = made([0, 0, 0.5, 6, 2.4, 1], [2, 0, 1.6, 2, 2.4, 1.2], [-1.4, 0, 1.8, 3.2, 2.4, 1.6]);
    expect(seatsOf(box, 'truck').open).toEqual([]);
  });

  it('at both sides of a wide bed, not only in its middle', () => {
    const t = openTruck();
    const sides = new Set(seatsOf(t, 'truck').open.slice(0, 4).map(([, r]) => Math.sign(r)));
    expect(sides).toEqual(new Set([-1, 1]));
    for (const [, r] of seatsOf(t, 'truck').open.slice(0, 4)) expect(Math.abs(r)).toBeGreaterThan(0.6);
  });

  it('behind a gun on the ground, never on top of it, whatever place the file has', () => {
    const gun = made([0, 0, 0.5, 1.4, 1, 1]);
    const s = seatsOf(gun, 'emplacement-mg');
    const p = ridePlace(at(gun), [100.3, 10, 50.4], 0, s, [0, 0])!;
    expect(p[0]).toBeLessThan(gun.min[0]);
    expect(seatHeight(gun, 'emplacement-mg', p[0], p[1], HIP, false)).toBeCloseTo(0, 5);
  });

  it('open vehicles by name: the cover off, and the gun a pickup\'s name says is on its bed', () => {
    for (const name of ['MTVR Open (Desert)', 'M923A1 (Open)', 'Ural (Open)', 'KamAZ Transport (Open)', 'Land Rover 110 (Open)', 'UAZ-3151 (Open)', 'GAZ-66 (Open)', 'Hilux (Open)']) {
      const k = figureFor([name], ['Car'])!;
      expect(seatsOf(CATALOG[k].build(), CATALOG[k].cls ?? '').open.length, `${name}: ${k}`).toBeGreaterThan(2);
    }
    expect(figureFor(['MTVR (Desert)'], ['Car'])).toBe('mtvr');
    expect(figureFor(['Datsun 620 Pickup (PKM)'], ['Car'])).toBe('technical-hmg');
    expect(figureFor(['Pickup (ZU-23)'], ['Car'])).toBe('technical-zu-23');
    expect(figureFor(['Pickup'], ['Car'])).toBe('pickup');
    expect(figureFor(['M1165A1 GMV'], ['Car'])).toBe('m1043-hmmwv-mg');
    expect(CATALOG[figureFor(['Panther CLV'], ['Car'])!].cls).toBe('mrap');
  });

  it('is worked out once a figure, also of one whose triangles stayed in the pack worker', () => {
    const t = openTruck();
    const tops = topsOf(t)!;
    expect(topsOf(t)).toBe(tops);
    const bare = { ...t, team: new Float32Array(0), fixed: new Float32Array(0), bare: true } as Template;
    expect(topsOf(bare)).toBeNull();
    expect(seatsOf({ ...bare, tops }, 'truck')).toBe(seatsOf(t, 'truck'));
    expect(topsOf(CATALOG.soldier.build())).toBeNull();
  });
});

describe('where a rider is drawn', () => {
  const t = openTruck();
  const seats = seatsOf(t, 'truck');
  it('at their own seat where the row has one, in the length and width of the vehicle as figures are built (x ahead, z right)', () => {
    // Facing +z: two metres back and half a metre right of its middle.
    const p = ridePlace(at(t), [99.5, 11, 48.2], 0, seats, [0, 0])!;
    expect(p[0]).toBeCloseTo(-1.8, 5);
    expect(p[1]).toBeCloseTo(0.5, 5);
  });
  it('inside, though their own row lags nine metres behind', () => {
    const p = ridePlace(at(t), [97, 10, 41], 0, seats, [0, 0])!;
    expect(Math.abs(p[0])).toBeLessThan(3);
    expect(Math.abs(p[1])).toBeLessThan(1.2);
  });
  it('without one: the first two in the cab, the next on the bed each on a place of their own, those too many not at all', () => {
    const l = Array.from({ length: seats.open.length + 4 }, (_, n) => ridePlace(at(t), null, n, seats, [0, 0])?.join() ?? null);
    expect(l.slice(0, 2)).toEqual([null, null]);
    expect(new Set(l.slice(2, -2)).size).toBe(seats.open.length);
    expect(l.slice(-2)).toEqual([null, null]);
  });
});

describe('sitting', () => {
  const mesh = meshOf(CATALOG.soldier.build());
  const moved = (stance: number) => {
    const out: number[][] = [];
    for (let p = 0; p < mesh.count * MESH_STRIDE; p += MESH_STRIDE) {
      const v = [0, 0, 0];
      articulate(mesh.data, p, mesh.data[p], mesh.data[p + 1], mesh.data[p + 2], gaitWord(0, 0), poseWord(0, 0, 0, 0, 0), true, v, 0, stance);
      out.push(v);
    }
    return out;
  };
  it('has a word of its own, never one of the stances on foot', () => {
    for (const s of Object.values(SEAT)) expect(stanceParts(sitWord(s)).sit).toBe(s);
    expect(sitWord(SEAT.any) & 255).toBe(SITS);
  });
  it('is lower than standing, the feet before the body and on the floor, in every seat', () => {
    const top = (l: number[][]) => Math.max(...l.map((v) => v[1]));
    const standing = moved(0);
    for (const s of Object.values(SEAT)) {
      const l = moved(sitWord(s));
      expect(top(l)).toBeLessThan(top(standing) - 0.3);
      expect(top(l)).toBeGreaterThan(1);
      const low = Math.min(...l.map((v) => v[1]));
      expect(low).toBeGreaterThan(-0.15);
      const feet = l.filter((v) => v[1] < low + 0.1);
      expect(Math.min(...feet.map((v) => v[0]))).toBeGreaterThan(0.1);
    }
  });
});

describe('the match: in the vehicle or in its hull', () => {
  beforeAll(() => {
    CATALOG['madeup-open-truck'] = { domain: 'ground', cls: 'truck', build: openTruck };
    CATALOG['madeup-van'] = { domain: 'ground', cls: 'van', build: van };
  });
  afterAll(() => {
    delete CATALOG['madeup-open-truck'];
    delete CATALOG['madeup-van'];
  });
  it('puts away what they hold where their hands are free; a model with its weapon built in keeps its shape', () => {
    const soldier = CATALOG.soldier;
    try {
      for (const armed of [false, true]) {
        CATALOG.soldier = { ...soldier, build: () => ((t) => ({ ...t, rig: { ...t.rig!, armed } }))(soldier.build()) };
        const sitting = draw('madeup-open-truck', 5).people.filter((x) => stanceParts(x[8]).sit >= 0);
        expect(sitting).toHaveLength(3);
        for (const x of sitting) expect(poseParts(x[15]).action).toBe(armed ? 0 : ACTION.weapon);
      }
    } finally {
      CATALOG.soldier = soldier;
    }
  });
  const match = (vehicle: string, n: number): { d: Dataset; rows: Int32Array; cubes: Float32Array } => {
    const rows: Row[] = [];
    for (let t = 0; t <= 10; t++) {
      rows.push({ time: t, who: 'Truck #1', Figure: vehicle, RidingUnit: '', Riding: '' });
      for (let p = 0; p < n; p++) rows.push({ time: t, who: `P${p}`, Figure: 'soldier', RidingUnit: 'Truck #1', Riding: 'Truck' });
      rows.push({ time: t, who: 'Walker', Figure: 'soldier', RidingUnit: '', Riding: '' });
    }
    const d = Object.assign(dataset(rows), { timeSorted: true, personShared: null, lifetime: null, yaw: null, pitch: null, timeRange: [0, 10], bounds: { minX: -100, minY: 0, minZ: -100, maxX: 100, maxY: 10, maxZ: 100 } });
    const m = n + 2;
    const cubes = new Float32Array(m * CUBE_STRIDE);
    for (let i = 0; i < m; i++) cubes.set([i === m - 1 ? 40 : 10, 2, 20, 1, 1, 1, 0, 0], i * CUBE_STRIDE);
    return { d, rows: Int32Array.from({ length: m }, (_, i) => 5 * m + i), cubes };
  };
  const draw = (vehicle: string, n: number) => {
    const { d, rows, cubes } = match(vehicle, n);
    const fr = new FigureReplay();
    for (let k = 0; k < 40 && (k < 3 || !fr.kindsDrawn[0]); k++) fr.build(d, cubes, rows.length, rows, { scale: 1, unknown: 'box', time: 5 });
    const people: number[][] = [];
    for (const b of fr.batches.list) if (b.mesh.person) for (let i = 0; i < b.count; i++) people.push([...b.data.slice(i * INSTANCE_STRIDE, (i + 1) * INSTANCE_STRIDE)]);
    return { d, fr, people };
  };

  it('a closed one hides who is in it and names them; who walks beside it stays as they are', () => {
    const { d, fr, people } = draw('madeup-van', 3);
    expect(fr.kindsDrawn[0]).toBe('madeup-van');
    expect(people).toHaveLength(1);
    expect(people[0][0]).toBeCloseTo(40);
    expect(stanceParts(people[0][8]).sit).toBe(-1);
    const van = person(d, 'Truck #1');
    expect(fr.inside.get(van)!.map((p) => d.personLabels[p])).toEqual(['P0', 'P1', 'P2']);
    expect([0, 1, 2].map((p) => fr.insideOf.get(person(d, `P${p}`)))).toEqual([van, van, van]);
  });

  it('an open one shows them sitting on its bed, those in the cab are named', () => {
    const { d, fr, people } = draw('madeup-open-truck', 5);
    const sitting = people.filter((x) => stanceParts(x[8]).sit >= 0);
    expect(sitting).toHaveLength(3);
    expect(people).toHaveLength(4);
    // This file does not say who sits where: the neutral way to sit.
    for (const x of sitting) {
      expect(stanceParts(x[8]).sit).toBe(SEAT.any);
      expect(x[1]).toBeCloseTo(3, 1);
      expect(Math.hypot(x[0] - 10, x[2] - 20)).toBeLessThan(3);
    }
    expect(fr.inside.get(person(d, 'Truck #1'))).toHaveLength(2);
  });

  // The vehicle's box reaches over its open bed: every click on somebody there opened the vehicle's card.
  it('a click on somebody on the bed is for them, one on the bonnet or a wheel for the vehicle', () => {
    const { d, fr } = draw('madeup-open-truck', 5);
    const truck = person(d, 'Truck #1');
    const seen = [...fr.aboard].filter(([p]) => !fr.insideOf.has(p));
    expect(seen).toHaveLength(3);
    for (const [p, { by }] of seen) {
      // From a corner high up, to the chest.
      const to = [10 + by[0], 2 + by[1] + 1.1, 20 + by[2]];
      const from: [number, number, number] = [to[0] + 6, to[1] + 9, to[2] + 6];
      const l = Math.hypot(6, 9, 6);
      const hit = fr.hit(from, [-6 / l, -9 / l, -6 / l]);
      expect(fr.aboard.get(p) && hit).toBeGreaterThan(0);
      expect(seen.some(([q]) => `P${hit - 1}` === d.personLabels[q])).toBe(true);
    }
    const low = [10, 2.2, 20];
    expect(fr.hit([low[0] + 20, low[1], low[2]], [-1, 0, 0])).toBe(0);
    expect(fr.hit([low[0], low[1], low[2] + 20], [0, 0, -1])).toBe(0);
    expect(truck).toBe(d.personId![0]);
    // Their eyes are a sitting person's.
    const tracks = [...new Set(d.personId!)].map((q): { person: number; x: number; y: number; z: number; sits?: boolean } => ({ person: q, x: 10, y: 2, z: 20 }));
    seatedTracks(tracks, fr.aboard);
    expect(tracks.filter((x) => x.sits).map((x) => x.person).sort()).toEqual(seen.map(([q]) => q).sort());
  });

  it('nobody stands in the vehicle as a box while their own figure is still being made', () => {
    const { d, rows, cubes } = match('madeup-open-truck', 3);
    const fr = new FigureReplay();
    const soon = (fr as unknown as { templateSoon(k: string): Template | null }).templateSoon.bind(fr);
    (fr as unknown as { templateSoon(k: string): Template | null }).templateSoon = (k) => (k.includes('soldier') ? null : soon(k));
    for (let k = 0; k < 40 && !fr.kindsDrawn[0]; k++) fr.build(d, cubes, rows.length, rows, { scale: 1, unknown: 'box', time: 5 });
    // The one on foot alone is left as a box until then.
    expect(fr.restCount).toBe(1);
  });

  it('their label is at their seat, that of one inside at the vehicle, however far their own row lags', () => {
    const { d, fr } = draw('madeup-open-truck', 5);
    const truck = person(d, 'Truck #1');
    const tracks = d.personLabels.map((_, p) => ({ person: p, x: p === truck ? 10 : 3, y: 2, z: 20 }));
    seatedTracks(tracks, fr.aboard);
    const places = [0, 1, 2, 3, 4].map((n) => tracks[person(d, `P${n}`)]);
    const open = places.filter((x) => x.y > 2.5);
    expect(open).toHaveLength(3);
    for (const x of places) expect(Math.hypot(x.x - 10, x.z - 20)).toBeLessThan(3);
    expect(new Set(open.map((x) => `${x.x},${x.z}`)).size).toBe(3);
    expect(tracks[person(d, 'Walker')].x).toBe(3);
    fr.noFigures();
    expect(fr.aboard.size + fr.inside.size).toBe(0);
  });

  it('the names at the vehicle: three, then how many more', () => {
    expect(namesOf(['Cy', 'Ann', '', 'Bo'])).toBe('Ann, Bo, Cy');
    expect(namesOf(['e', 'd', 'c', 'b', 'a'])).toBe('a, b, c +2');
  });
});
