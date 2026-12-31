import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dataset, person, type Row } from '../../damage/testRows';
import { CUBE_STRIDE } from '../../data/tracks';
import { INSTANCE_STRIDE } from '../../figures/instances';
import { poseParts, SEAT, stanceParts } from '../../figures/personRig';
import { FigureReplay } from '../../figures/replay';
import { match, noVehicles, RIDERS, vehicles } from './testRiders';
import { emptyPose, evaluateTrack } from './evaluate';
import { nearFigures } from './near';
import { personWordsNow } from './people';
import { pickedTrack, pickRange, pickScan } from './pick';
import { ridersInsideAt, seatRides, type ShapeOfTrack } from './rides';
import { shapeOf } from '../../figures/cabin';
import { CATALOG } from '../../figures/catalog';
import { gpuTrackStore, TRACK_U32, type GpuTrackStore } from './store';

const view = Float32Array.of(1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1);
const FRAME = { viewProj: view, camera: [0, 100, 0], focalPx: 0, orthoPx: 0.002, minPixels: 0, stale: Infinity, scale: 1, fullPx: 40, dartPx: 5, visible: null, noWeapons: false, farMode: 0 };
const people = (s: GpuTrackStore, t: number, more: object = {}) => {
  const out: number[][] = [];
  for (const b of nearFigures(s, { ...FRAME, t, ...more })) if (b.mesh.person) for (let i = 0; i < b.count; i++) out.push([...b.data.slice(i * INSTANCE_STRIDE, (i + 1) * INSTANCE_STRIDE)]);
  return out;
};
const sitting = (l: number[][]) => l.filter((x) => stanceParts(x[8]).sit >= 0);

describe('people in vehicles, placed by the graphics card', () => {
  beforeAll(vehicles);
  afterAll(noVehicles);

  it('sit where the small match shows them, the same way', () => {
    const d = match('madeup-open-truck');
    const s = gpuTrackStore(d, { maxKeys: 1 << 20 })!;
    const t = 5;
    const mine = sitting(people(s, t));
    // The CPU's figures of the same moment (`figures/replay.ts`).
    const n = RIDERS + 2;
    const rows = Int32Array.from({ length: n }, (_, i) => t * n + i);
    const cubes = new Float32Array(n * CUBE_STRIDE);
    for (let i = 0; i < n; i++) cubes.set([d.px[rows[i]], d.py[rows[i]], d.pz[rows[i]], 1, 1, 1, d.yaw![rows[i]], 0], i * CUBE_STRIDE);
    const fr = new FigureReplay();
    for (let k = 0; k < 40 && (k < 3 || !fr.kindsDrawn[0]); k++) fr.build(d, cubes, n, rows, { scale: 1, unknown: 'box', time: t });
    const theirs: number[][] = [];
    for (const b of fr.batches.list) if (b.mesh.person) for (let i = 0; i < b.count; i++) theirs.push([...b.data.slice(i * INSTANCE_STRIDE, (i + 1) * INSTANCE_STRIDE)]);
    const cpu = sitting(theirs);
    expect(mine).toHaveLength(3);
    expect(cpu).toHaveLength(3);
    const order = (a: number[], b: number[]) => a[0] - b[0] || a[2] - b[2];
    mine.sort(order);
    cpu.sort(order);
    mine.forEach((x, i) => {
      // Within the hundredth of a turn a key's heading is rounded to.
      for (const k of [0, 1, 2]) expect(Math.abs(x[k] - cpu[i][k]), `${k}`).toBeLessThan(0.03);
      expect(x[8]).toBe(cpu[i][8]);
      expect(poseParts(x[15]).action).toBe(poseParts(cpu[i][15]).action);
      expect(poseParts(x[15]).progress).toBe(poseParts(cpu[i][15]).progress);
    });
  });

  it('carry their hit marks where they sit, as they sit', () => {
    const d = match('madeup-open-truck');
    const s = gpuTrackStore(d, { maxKeys: 1 << 20 })!;
    const drawn = sitting(people(s, 5));
    const pose = emptyPose();
    let marked = 0;
    for (let r = 0; r < RIDERS; r++) {
      const i = s.trackOf[person(d, `P${r}`)];
      evaluateTrack(s, i, 5, Infinity, pose);
      // The two without a place on the bed are inside: not drawn, no marks.
      if (pose.inside) continue;
      const words = [0, 0, 0];
      expect(personWordsNow(s, i, 5, pose, words, 1, false)).toBe(true);
      const x = drawn.find((o) => Math.hypot(o[0] - pose.x, o[2] - pose.z) < 0.01)!;
      expect([x[11], x[8]]).toEqual([Math.fround(words[0]), Math.fround(words[2])]);
      marked++;
    }
    expect(marked).toBe(3);
  });

  // A vehicle is clicked by its length, which reaches over whoever sits on it: every click on them was the vehicle's.
  it('are clicked where they sit, the vehicle everywhere else; somebody on foot from the feet to the head', () => {
    const d = match('madeup-open-truck');
    const s = gpuTrackStore(d, { maxKeys: 1 << 20 })!;
    const p = emptyPose();
    const click = (x: number, y: number, z: number, t: number) => {
      const l = Math.hypot(6, 9, 6);
      const scan = pickScan(s);
      const ray = { origin: { x: x + 6, y: y + 9, z: z + 6 }, dir: { x: -6 / l, y: -9 / l, z: -6 / l } };
      const f = { ...FRAME, focalPx: 1000, orthoPx: 0, t, store: s } as unknown as Parameters<typeof pickRange>[0];
      // A slice at a time, as a pointer that moves asks.
      while (scan.next < s.tracks) pickRange(f, ray, scan, Math.min(s.tracks, scan.next + 2));
      const i = pickedTrack(scan);
      return i < 0 ? '' : d.personLabels[s.personOf[i]];
    };
    let seen = 0;
    for (let r = 0; r < RIDERS; r++) {
      evaluateTrack(s, s.trackOf[person(d, `P${r}`)], 5, Infinity, p);
      if (p.inside) continue;
      seen++;
      expect(click(p.x, p.y + 1.1, p.z, 5)).toMatch(/^P\d$/);
    }
    expect(seen).toBe(3);
    evaluateTrack(s, s.trackOf[person(d, 'Truck #1')], 5, Infinity, p);
    expect(click(p.x + p.f[0] * 2.4, p.y + 0.3, p.z + p.f[2] * 2.4, 5)).toBe('Truck #1');
    evaluateTrack(s, s.trackOf[person(d, 'P0')], 11, Infinity, p);
    for (const up of [0.1, 0.9, 1.65]) expect(click(p.x, p.y + up, p.z, 11)).toMatch(/^P\d$/);
  });

  it('go with the vehicle between the samples, and stay on their place of it', () => {
    const d = match('madeup-open-truck');
    const s = gpuTrackStore(d, { maxKeys: 1 << 20 })!;
    const car = s.trackOf[person(d, 'Truck #1')];
    const v = emptyPose();
    const p = emptyPose();
    const seats = new Map<number, number[]>();
    for (let t = 2.01; t < 8; t += 0.13) {
      evaluateTrack(s, car, t, Infinity, v);
      for (let r = 0; r < RIDERS; r++) {
        const i = s.trackOf[person(d, `P${r}`)];
        expect(evaluateTrack(s, i, t, Infinity, p)).toBe(true);
        if (p.inside) continue;
        const dx = p.x - v.x;
        const dz = p.z - v.z;
        const at = [dx * v.f[0] + dz * v.f[2], dx * -v.f[2] + dz * v.f[0]];
        const was = seats.get(r);
        if (was) at.forEach((x, k) => expect(x, `P${r} at ${t}`).toBeCloseTo(was[k], 3));
        seats.set(r, at);
        // Placed three times life size: on the larger truck.
        evaluateTrack(s, i, t, Infinity, p, undefined, true, false, 3 * s.units);
        expect(Math.hypot(p.x - v.x, p.z - v.z)).toBeCloseTo(3 * Math.hypot(dx, dz), 2);
      }
    }
    expect(seats.size).toBe(3);
  });

  it('are on foot before and after, standing or walking, never in the seat too early', () => {
    const d = match('madeup-open-truck');
    const s = gpuTrackStore(d, { maxKeys: 1 << 20 })!;
    for (const t of [0.5, 1.9, 8.1, 11]) {
      expect(sitting(people(s, t)), `at ${t}`).toHaveLength(0);
      expect(people(s, t), `at ${t}`).toHaveLength(RIDERS + 1);
    }
    for (const t of [2.1, 7.9]) expect(sitting(people(s, t)), `at ${t}`).toHaveLength(3);
  });

  it('have no ring at their feet, and are not drawn on a vehicle made larger than life to be seen', () => {
    const s = gpuTrackStore(match('madeup-open-truck'), { maxKeys: 1 << 20 })!;
    const rings = (t: number) => nearFigures(s, { ...FRAME, t }).reduce((n, b) => n + (s.meshes.indexOf(b.mesh) >= s.meshes.length || b.mesh.person ? 0 : b.mesh.count < 400 && b.data[15] < -1 && s.meshes.indexOf(b.mesh) < 32 ? b.count : 0), 0);
    expect(rings(0.5) - rings(5)).toBe(RIDERS);
    expect(sitting(people(s, 5, { minPixels: 6 / 0.002 + 100 }))).toHaveLength(0);
  });

  it('are gone in a closed one, and named at it; the walker stays', () => {
    const d = match('madeup-van');
    const s = gpuTrackStore(d, { maxKeys: 1 << 20 })!;
    expect(people(s, 5)).toHaveLength(1);
    const v = person(d, 'Truck #1');
    const { inside, insideOf } = ridersInsideAt(s, 5);
    expect(inside.get(v)!.map((p) => d.personLabels[p]).sort()).toEqual(['P0', 'P1', 'P2', 'P3', 'P4']);
    expect(insideOf.get(person(d, 'P2'))).toBe(v);
    expect(ridersInsideAt(s, 1).inside.size).toBe(0);
    // The open one: those in its cab.
    const open = match('madeup-open-truck');
    expect(ridersInsideAt(gpuTrackStore(open, { maxKeys: 1 << 20 })!, 5).inside.get(person(open, 'Truck #1'))).toHaveLength(2);
  });

  it('sit as the file says: a driver at the wheel, one looking out of the hatch at the gun', () => {
    const rows: Row[] = [];
    for (let t = 0; t <= 6; t++) {
      rows.push({ time: t, who: 'Jeep', event: 'vehicle', type: 'Vehicle', vehicle: 'Jeep', Figure: 'madeup-van', entity: 7, vehicleId: 7, seatName: '', states: '' });
      rows.push({ time: t, who: 'Ann', event: 'seated', type: 'Soldier', vehicle: 'Jeep', Figure: 'soldier', entity: 1, vehicleId: 7, seatName: 'Driver', states: 'inVehicle' });
      rows.push({ time: t, who: 'Bo', event: 'seated', type: 'Soldier', vehicle: 'Jeep', Figure: 'soldier', entity: 2, vehicleId: 7, seatName: 'CARGO', states: 'inVehicle+turnedOut' });
    }
    const d = Object.assign(dataset(rows), { timeSorted: true, personShared: null, lifetime: null, yaw: null, pitch: null, timeRange: [0, 6], bounds: { minX: -9, minY: 0, minZ: -9, maxX: 9, maxY: 9, maxZ: 9 } });
    for (let r = 0; r < d.count; r++) if (r % 3 === 2) d.px[r] = 0.5;
    const s = gpuTrackStore(d, { maxKeys: 1 << 20 })!;
    const l = sitting(people(s, 3));
    expect(l).toHaveLength(1);
    expect(stanceParts(l[0][8]).sit).toBe(SEAT.gunner);
    expect(l[0][1]).toBeGreaterThan(0.8);
    expect(l[0][0]).toBeCloseTo(0.5, 1);
  });

  it('whose vehicle nobody shows (hidden with its side) are not left in the air', () => {
    const d = match('madeup-open-truck');
    const s = gpuTrackStore(d, { maxKeys: 1 << 20 })!;
    const visible = new Uint32Array(1).fill(0xffffffff);
    visible[0] &= ~(1 << s.trackOf[person(d, 'Truck #1')]);
    expect(sitting(people(s, 5, { visible }))).toHaveLength(0);
    expect(s.trackData.length).toBeGreaterThan(s.tracks * TRACK_U32);
  });

  it('sit down once the model of their vehicle is here, and are hidden until then', () => {
    const s = gpuTrackStore(match('madeup-open-truck'), { maxKeys: 1 << 20 })!;
    const run = (shape: ReturnType<ShapeOfTrack>) => {
      for (const g = seatRides(s.trackData, s.rides!, () => shape, () => true); !g.next().done; );
      return people(s, 5).length;
    };
    expect(run(null)).toBe(1);
    expect(ridersInsideAt(s, 5).insideOf.size).toBe(RIDERS);
    expect(run({ shape: shapeOf(CATALOG['madeup-open-truck'].build()), cls: 'truck' })).toBe(4);
  });
});
