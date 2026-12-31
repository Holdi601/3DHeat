import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { person } from '../../damage/testRows';
import { CUBE_STRIDE } from '../../data/tracks';
import { INSTANCE_STRIDE, type FigureBatch } from '../../figures/instances';
import { stanceParts } from '../../figures/personRig';
import { FigureReplay, teamRingMesh } from '../../figures/replay';
import { DRIVES, drives, PASSENGERS, noVehicles, vehicles } from './testRiders';
import { emptyPose, evaluateTrack } from './evaluate';
import { trackRuns } from './gpuLayout';
import { LooksBuilder } from './looks';
import { nearFigures } from './near';
import { coreTrackTable, PERSON_U32, type CoreKeys } from './coreKeys';
import { gpuTrackStore, FLAG_AIR, FLAG_PERSON, FLAG_WEAPON, TRACK_U32, type GpuTrackStore } from './store';

const view = Float32Array.of(1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1);
const FRAME = { viewProj: view, camera: [0, 100, 0], focalPx: 0, orthoPx: 0.002, minPixels: 0, stale: Infinity, scale: 1, fullPx: 40, dartPx: 5, visible: null, noWeapons: false, farMode: 0 };
/** What is drawn, as where, how long and whether it is a person: the same whoever built the mesh. */
const drawn = (list: readonly FigureBatch[]) => {
  const out: { x: number; z: number; verts: number; person: boolean; sits: boolean }[] = [];
  for (const b of list) {
    if (b.mesh === teamRingMesh(1) || b.mesh === teamRingMesh(2)) continue;
    for (let i = 0; i < b.count; i++) {
      const o = i * INSTANCE_STRIDE;
      out.push({ x: b.data[o], z: b.data[o + 2], verts: b.mesh.count, person: !!b.mesh.person, sits: !!b.mesh.person && stanceParts(b.data[o + 8]).sit >= 0 });
    }
  }
  return out.sort((a, b) => a.x - b.x || a.z - b.z);
};
const near = (s: GpuTrackStore, t: number, more: object = {}) => drawn(nearFigures(s, { ...FRAME, t, ...more }));

const steps = <T>(g: Generator<unknown, T, unknown>): T => {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
};

describe('what a player is drawn as changes with the time, placed by the graphics card', () => {
  beforeAll(vehicles);
  afterAll(noVehicles);

  it('as in a small match: on foot, their helicopter, on foot, their truck', () => {
    const d = drives();
    const s = gpuTrackStore(d, { maxKeys: 1 << 20 })!;
    const i = s.trackOf[person(d, 'Ann')];
    const n = PASSENGERS + 2;
    const seen: string[] = [];
    for (let k = 0; k <= 24; k++) {
      // Just past each row: a key's second and a ride's end are its row's to two milliseconds.
      const t = k / 2 + (k < 24 ? 0.003 : 0);
      const rows = Int32Array.from({ length: n }, (_, j) => k * n + j);
      const cubes = new Float32Array(n * CUBE_STRIDE);
      for (let j = 0; j < n; j++) cubes.set([d.px[rows[j]], d.py[rows[j]], d.pz[rows[j]], 1, 1, 1, d.yaw![rows[j]], 0], j * CUBE_STRIDE);
      const fr = new FigureReplay();
      for (let r = 0; r < 40 && (r < 3 || !fr.kindsDrawn[0]); r++) fr.build(d, cubes, n, rows, { scale: 1, unknown: 'box', time: t });
      const cpu = drawn(fr.batches.list);
      const gpu = near(s, t);
      expect(gpu.map((x) => [x.person, x.sits]), `at ${t}`).toEqual(cpu.map((x) => [x.person, x.sits]));
      gpu.forEach((x, j) => {
        expect(Math.abs(x.x - cpu[j].x), `at ${t}`).toBeLessThan(0.2);
        if (!x.person) expect(x.verts, `at ${t}`).toBe(cpu[j].verts);
      });
      const pose = emptyPose();
      evaluateTrack(s, i, t, Infinity, pose);
      const flags = s.trackData[pose.look + 5];
      seen.push(flags & FLAG_PERSON ? 'soldier' : flags & FLAG_AIR ? 'madeup-heli' : 'madeup-open-truck');
      expect(flags & FLAG_WEAPON).toBe(0);
    }
    expect(seen).toEqual(Array.from({ length: 25 }, (_, k) => DRIVES.filter(([from]) => from <= k / 2).pop()![1]));
  });

  it('gets in at the row that says so and not before, and is a person until then', () => {
    const d = drives();
    const s = gpuTrackStore(d, { maxKeys: 1 << 20 })!;
    expect(near(s, 2.99).filter((x) => x.person)).toHaveLength(PASSENGERS + 2);
    expect(near(s, 3.01).filter((x) => x.person)).toHaveLength(PASSENGERS + 1);
    expect(near(s, 5.99).filter((x) => x.person)).toHaveLength(PASSENGERS + 1);
    expect(near(s, 6.01).filter((x) => x.person)).toHaveLength(PASSENGERS + 2);
    // Between the last key on foot and the first in the helicopter they stand as the last one says.
    const pose = emptyPose();
    evaluateTrack(s, s.trackOf[person(d, 'Ann')], 2.8, Infinity, pose);
    expect(pose.next).toBe(false);
    evaluateTrack(s, s.trackOf[person(d, 'Ann')], 1.2, Infinity, pose);
    expect(pose.next).toBe(true);
  });

  it('who rides with them sits on the truck, not on the person who drove it', () => {
    const s = gpuTrackStore(drives(), { maxKeys: 1 << 20 })!;
    expect(near(s, 9).filter((x) => x.sits)).toHaveLength(2);
    expect(near(s, 7).filter((x) => x.sits)).toHaveLength(0);
    expect(near(s, 10.6).filter((x) => x.sits)).toHaveLength(0);
  });

  it('has room for every figure it is, and leaves every other track as it was', () => {
    const d = drives();
    const s = gpuTrackStore(d, { maxKeys: 1 << 20 })!;
    const runs = trackRuns(s, 1e9);
    for (const w of s.looks!.words) expect(runs.runRoom[s.trackData[w + 3] & 0xffff]).toBe(1);
    const more = Array.from({ length: s.tracks }, (_, i) => s.trackData[i * TRACK_U32 + 2] >>> 24);
    expect(more[s.trackOf[person(d, 'Walker')]]).toBe(255);
    expect(more[s.trackOf[person(d, 'Ann')]]).toBe(254);
  });

  it('goes with a table of the native core, whose tracks are more than the page has', () => {
    const d = drives();
    // Somebody whose every row was left out of the page's copy.
    d.personLabels = [...d.personLabels, 'Ghost'];
    const s = gpuTrackStore(d, { maxKeys: 1 << 20 })!;
    const T = s.trackData;
    const F = new Float32Array(T.buffer);
    // The core's answer (`coreKeys.ts`): here the page's own keys, the ghost with the walker's.
    const chunks = T.subarray(T[7], s.looks!.words[0]);
    const persons = new Uint32Array(d.personLabels.length * PERSON_U32);
    const times = new Float32Array(persons.buffer);
    const walker = s.trackOf[person(d, 'Walker')];
    for (let p = 0; p < d.personLabels.length; p++) {
      const o = (s.trackOf[p] >= 0 ? s.trackOf[p] : walker) * TRACK_U32;
      const q = p * PERSON_U32;
      persons.set([T[o], T[o + 1], T[o + 7] - T[7]], q);
      persons.set(T.subarray(o + 8, o + 14), q + 3);
      times.set([F[o + 12], F[o + 12] + F[o + 13] * 65535], q + 9);
    }
    const k: CoreKeys = { keys: s.keys, chunkU32: chunks.length, tolerance: 0, samples: s.samples, buildMs: 0, aim: true, persons };
    const ct = coreTrackTable(s, k);
    expect(ct.extra).toBe(1);
    expect(ct.table.length % 8).toBe(0);
    const all = new Uint32Array(ct.table.length + chunks.length);
    all.set(ct.table);
    all.set(chunks, ct.table.length);
    const core: GpuTrackStore = { ...s, tracks: ct.tracks, trackData: all };
    const a = emptyPose();
    const b = emptyPose();
    const words = (T_: Uint32Array, o: number) => [3, 4, 5, 6, 15].map((w) => T_[o + w]);
    let rode = 0;
    for (let t = 0; t <= 12; t += 0.17)
      for (let i = 0; i < s.tracks; i++) {
        expect(evaluateTrack(s, i, t, Infinity, a)).toBe(true);
        expect(evaluateTrack(core, i, t, Infinity, b)).toBe(true);
        expect([b.x, b.y, b.z, b.key, b.next, b.inside]).toEqual([a.x, a.y, a.z, a.key, a.next, a.inside]);
        expect(b.ride > 0).toBe(a.ride > 0);
        const [wa, wb] = [words(s.trackData, a.look), words(all, b.look)];
        // A person's keys say their legs all the way in the core's answer, no turret (`people.rs`).
        if (s.trackData[i * TRACK_U32 + 5] & FLAG_PERSON) for (const w of [wa, wb]) w[2] &= ~8;
        expect(wb).toEqual(wa);
        if (a.ride) rode++;
      }
    expect(rode).toBeGreaterThan(20);
    expect(evaluateTrack(core, s.tracks, 5, Infinity, b)).toBe(true);
  });

  it('is not put together from rows that name nothing, clothes that change or a recording that flickers', () => {
    const names = ['soldier', '', 'medic', 'tank', 'tank', '', 'soldier', 'tank'];
    const b = new LooksBuilder({ same: (x, y) => names[x] === names[y], kind: (r) => names[r] || null, person: (k) => k !== 'tank' });
    const rows = Int32Array.from(names, (_, i) => i);
    expect(steps(b.add(0, 0, 3, rows))).toBe(-1);
    expect(b.size).toBe(0);
    expect(steps(b.add(1, 0, 8, rows))).toBe(-1);
    // The tank first: the person's words are the track's own all the same.
    expect(steps(b.add(2, 3, 8, rows))).toBe(6);
    const l = b.done(3, 100)!;
    expect([...l.changeTrack]).toEqual([1, 1, 1, 1, 2, 2, 2]);
    expect([...l.changeKey]).toEqual([0, 3, 6, 7, 3, 6, 7]);
    expect([...l.changeLook]).toEqual([-1, 0, -1, 0, 1, -1, 1]);
    expect([...l.baseRow]).toEqual([-1, -1, 6]);
    expect([...l.words]).toEqual([100, 116]);
    const many = new LooksBuilder({ same: (x, y) => x === y, kind: (r) => `k${r % 100}`, person: () => false });
    steps(many.add(0, 0, 20000, Int32Array.from({ length: 20000 }, (_, i) => i)));
    expect(many.size / TRACK_U32).toBeLessThanOrEqual(64);
  });
});
