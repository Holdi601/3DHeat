import { describe, expect, it } from 'vitest';
import { articulate, meshOf, MESH_STRIDE } from './instances';
import { CATALOG } from './catalog';
import { LIMB_KEEP, limbTriangles, moveWithLimb, onLimb, standingHeight, trianglesFor, type ClipLimbs } from './limbMarks';
import { gaitWord, poseWord, SEAT, sitWord, speedQ, stanceWord, syntheticRig, WEAPON, ACTION } from './personRig';
import { SNAP_STRIDE, snapToFigure } from './snap';
import { bakePoses, clipMesh, POSE_WORDS, readSkeleton } from './clipFigure';
import { clipIndex, readClips } from './clips';
import { clipArticulate, clipPoses, clipWords } from './clipWords';
import { heldName } from './heldName';
import { HitMarkLayer, indexByUnit, type HitMarks, type MarkView } from './hitmarks';
import { VertexBuffer } from '../race/geometry';
import { lanternClips, lanternModel, LANTERN_FACTS } from './lantern.testkit';
import { buildMeshFigure, type MeshFigureData } from './meshfig';
import { figureFromModelGlb } from './modelpack';
import type { Dataset } from '../state/types';

/** How far a point is from a triangle. */
function offTriangle(p: number[], a: number[], b: number[], c: number[]): number {
  const sub = (x: number[], y: number[]) => [x[0] - y[0], x[1] - y[1], x[2] - y[2]];
  const dot = (x: number[], y: number[]) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  const [e, f, g] = [sub(b, a), sub(c, a), sub(p, a)];
  const [ee, ff, ef, eg, fg] = [dot(e, e), dot(f, f), dot(e, f), dot(e, g), dot(f, g)];
  const mm = ee * ff - ef * ef;
  const [s, t] = [(ff * eg - ef * fg) / mm, (ee * fg - ef * eg) / mm];
  if (s >= 0 && t >= 0 && s + t <= 1) return Math.hypot(...[0, 1, 2].map((m) => g[m] - s * e[m] - t * f[m]));
  const edge = (x: number[], y: number[]) => {
    const d = sub(y, x);
    const r = sub(p, x);
    const q = Math.max(0, Math.min(1, dot(r, d) / (dot(d, d) || 1)));
    return Math.hypot(r[0] - q * d[0], r[1] - q * d[1], r[2] - q * d[2]);
  };
  return Math.min(edge(a, b), edge(b, c), edge(c, a));
}

describe('hit marks on people who move', () => {
  const t = CATALOG.soldier.build();
  t.rig ??= syntheticRig(t) ?? undefined;
  const mesh = meshOf(t);
  const D = mesh.data;
  // A shin, the other thigh, the chest, the head and a forearm, on the figure as built.
  const points = [[0, 0.3, -0.1], [0, 0.75, 0.1], [0.1, 1.3, 0], [0, 1.68, 0], [0.25, 1.2, 0.2]];
  const snapped = snapToFigure(t, Float32Array.from(points.flat()), new Float32Array(points.length).fill(NaN), new Float32Array(points.length * 3).fill(NaN));
  const at = (k: number) => Array.from(snapped.subarray(k * SNAP_STRIDE, k * SNAP_STRIDE + 6));

  it('lie on the limb they struck, whatever the person does', () => {
    expect(mesh.person).toBe(true);
    const w = limbTriangles(t, snapped).walk!;
    let most = 0;
    const poses: [number, number, number][] = [];
    for (let i = 0; i < 8; i++) poses.push([gaitWord(speedQ(4.5), i / 8), poseWord(1, 0, 0, 0, 0), stanceWord(0, false, 0, 0)]);
    poses.push([gaitWord(0, 0), poseWord(1, 0, 0, 0, 0), stanceWord(1, false, 0, 0)], [gaitWord(0, 0), poseWord(1, 0, 0.6, ACTION.weapon, WEAPON.ads / 63), stanceWord(0, false, 0, 0)], [gaitWord(0, 0), poseWord(1, 0, 0, ACTION.dead, 1), stanceWord(0, false, 0, 0)]);
    // In a vehicle's seat (`data/riders.ts`).
    for (const seat of [SEAT.any, SEAT.driver]) poses.push([gaitWord(0, 0), poseWord(1, 0, 0, 0, 0), sitWord(seat)]);
    const out = [0, 0, 0];
    const v = [0, 0, 0];
    const corner: number[][] = [];
    for (const words of poses) {
      for (let k = 0; k < points.length; k++) {
        const [x, y, z, ...n] = at(k);
        expect(onLimb(w, k)).toBe(true);
        moveWithLimb(w, k, { words }, n, [NaN, NaN, NaN], out);
        expect(Math.hypot(n[0], n[1], n[2])).toBeCloseTo(1, 6);
        most = Math.max(most, Math.hypot(out[0] - x, out[1] - y, out[2] - z));
        // On a triangle as it is drawn now: its corners' shares give the place back.
        let is = Infinity;
        for (let p = 0; p < mesh.count * MESH_STRIDE; p += 3 * MESH_STRIDE) {
          for (let c = 0; c < 3; c++) {
            const q = p + c * MESH_STRIDE;
            articulate(D, q, D[q], D[q + 1], D[q + 2], words[0], words[1], true, v, 0, words[2]);
            corner[c] = [v[0], v[1], v[2]];
          }
          is = Math.min(is, offTriangle(out, corner[0], corner[1], corner[2]));
        }
        expect(is, `mark ${k}, words ${words}`).toBeLessThan(0.005);
      }
    }
    expect(most).toBeGreaterThan(0.5);
  });

  it('a head hit on one who crouched goes on the head, not on the chest', () => {
    expect(standingHeight('head', 1.1)).toBe(1.5);
    expect(standingHeight('Chest', 0.7)).toBe(1.05);
    expect(standingHeight('head', 1.7)).toBe(1.7);
    expect(standingHeight('left_leg', 0.2)).toBe(0.2);
    expect(standingHeight(null, 0.4)).toBe(0.4);
  });

  it('has none where the mark has no place, and none by clips where the figure has no joints of theirs', () => {
    const none = snapped.slice().fill(NaN, 0, SNAP_STRIDE);
    const limbs = limbTriangles(t, none);
    expect(onLimb(limbs.walk!, 0)).toBe(false);
    expect(onLimb(limbs.walk!, 1)).toBe(true);
    expect(limbs.clips).toBeNull();
    expect(trianglesFor(limbs, { up: [], yaw: 0, pitch: 0, data: new Uint16Array(0) })).toBeNull();
    expect(trianglesFor(undefined, { words: [0, 0, 0] })).toBeNull();
  });
});

describe("hit marks on a figure moved by its game's own clips", () => {
  const model = lanternModel();
  const skeleton = readSkeleton(model)!;
  const set = bakePoses(skeleton, readClips(lanternClips().slice().buffer as ArrayBuffer), clipIndex(LANTERN_FACTS)!.names)!;
  const t = buildMeshFigure(figureFromModelGlb(model, 1) as MeshFigureData);
  const built = meshOf(t);
  const mesh = clipMesh(built.data, built.count, skeleton)!;
  const S = MESH_STRIDE;
  // A mark on every seventh triangle, a third in from its corners, with its face's way.
  const on: number[] = [];
  for (let p = 0; p + 3 * S <= built.count * S; p += 21 * S) on.push(p);
  const snapped = new Float32Array(on.length * SNAP_STRIDE);
  on.forEach((p, i) => {
    const D = built.data;
    const c = [0, 1, 2].map((k) => [0, 1, 2].map((m) => D[p + k * S + m]));
    const [e, g] = [1, 2].map((k) => c[k].map((x, m) => x - c[0][m]));
    const n = [e[1] * g[2] - e[2] * g[1], e[2] * g[0] - e[0] * g[2], e[0] * g[1] - e[1] * g[0]];
    const side = Math.sign(n[0] * D[p + 7] + n[1] * D[p + 8] + n[2] * D[p + 9]) || 1;
    const l = side * Math.hypot(n[0], n[1], n[2]);
    snapped.set([...[0, 1, 2].map((m) => 0.5 * c[0][m] + 0.3 * c[1][m] + 0.2 * c[2][m]), ...n.map((x) => x / l)], i * SNAP_STRIDE);
  });
  const limbs = limbTriangles(t, snapped, skeleton);
  // The set further on in what is written to the texture, as one person's pose is among others'.
  const before = 5 * set.joints;
  const data = new Uint16Array(before * POSE_WORDS + set.data.length);
  data.set(set.data, before * POSE_WORDS);
  const poses = [
    { time: 1.3 }, { time: 2.2, speed: 0.7, gone: 1.1 }, { time: 9.8, speed: 3, gone: 5.3, actions: [{ kind: 'cast' as const, time: 10, ability: 'ember_ring' }] },
    { time: 3.05, actions: [{ kind: 'attack' as const, time: 3 }] }, { time: 1.4, dead: 1 },
  ].map((s) => clipPoses(set, { speed: 0, gone: 0, dead: NaN, actions: [], person: 0, ...s })!);

  it('lie on the part they struck as it is drawn now, turned with it', () => {
    let [most, off, way] = [0, 0, 1];
    for (const pose of poses) {
      const w = clipWords(before, pose, 0);
      const l: ClipLimbs = { up: w.up, yaw: w.yaw, pitch: w.pitch, data };
      const out = [0, 0, 0];
      const v = [0, 0, 0];
      on.forEach((p, i) => {
        const s = Array.from(snapped.subarray(i * SNAP_STRIDE, i * SNAP_STRIDE + 6));
        const n = s.slice(3);
        const d = s.slice(3).map((x) => -x);
        expect(onLimb(limbs.clips!, i)).toBe(true);
        moveWithLimb(limbs.clips!, i, l, n, d, out);
        // Where its triangle's own vertices are drawn, by the same shares.
        const c = [0, 1, 2].map((k) => {
          const o = p + k * S;
          clipArticulate(mesh, o, [mesh[o], mesh[o + 1], mesh[o + 2]], w.up, w.yaw, w.pitch, true, data, v);
          return [...v];
        });
        const is = [0, 1, 2].map((m) => 0.5 * c[0][m] + 0.3 * c[1][m] + 0.2 * c[2][m]);
        off = Math.max(off, Math.hypot(...is.map((x, m) => x - out[m])));
        most = Math.max(most, Math.hypot(...[0, 1, 2].map((m) => out[m] - s[m])));
        const o = p;
        clipArticulate(mesh, o, [mesh[o + 7], mesh[o + 8], mesh[o + 9]], w.up, w.yaw, w.pitch, false, data, v);
        const at0 = [7, 8, 9].map((m) => built.data[p + m]);
        const flat = at0[0] * s[3] + at0[1] * s[4] + at0[2] * s[5];
        // A corner whose normal is its face's: the mark looks where the drawn normal does; the shot comes against it.
        if (flat > 0.999) way = Math.min(way, (n[0] * v[0] + n[1] * v[1] + n[2] * v[2]) / Math.hypot(v[0], v[1], v[2]));
        expect(n[0] * d[0] + n[1] * d[1] + n[2] * d[2]).toBeCloseTo(-1, 5);
      });
    }
    expect(off).toBeLessThan(0.002);
    expect(way).toBeGreaterThan(0.99);
    expect(most).toBeGreaterThan(0.3);
  });

  it('are drawn there: on the person whatever they hold, not where the figure stands at rest', () => {
    const name = 'lantern-test@model:markstest:lantern';
    CATALOG[name] = { ...CATALOG.soldier, build: () => t };
    try {
      // The mark the last pose moves the furthest.
      const w = clipWords(before, poses[4], 0);
      const l: ClipLimbs = { up: w.up, yaw: w.yaw, pitch: w.pitch, data };
      let k = 0;
      let far = 0;
      on.forEach((_, i) => {
        const s = Array.from(snapped.subarray(i * SNAP_STRIDE, i * SNAP_STRIDE + 6));
        const out = [0, 0, 0];
        moveWithLimb(limbs.clips!, i, l, s.slice(3), [NaN, NaN, NaN], out);
        const d = Math.hypot(out[0] - s[0], out[1] - s[1], out[2] - s[2]);
        if (d > far) [far, k] = [d, i];
      });
      const m = marksOnPerson(snapped.subarray(k * SNAP_STRIDE, k * SNAP_STRIDE + 6));
      m.vehicles[0].figure = name;
      const n = Array.from(m.normal);
      const place = [0, 0, 0];
      moveWithLimb(limbs.clips!, k, l, n, [NaN, NaN, NaN], place);
      const layer = new HitMarkLayer();
      const view = (kind: string, moves: ClipLimbs | undefined): MarkView => ({
        t: 2, seconds: Infinity, float: false, session: -1, eye: place.map((x, i) => x + 5 * n[i]), pixelSize: () => 0.001, units: 1, markScale: 1,
        dataset: { attrs: [], count: 0 } as unknown as Dataset,
        poseOf: (_p, _b, o) => {
          Object.assign(o, { x: 0, y: 0, z: 0, scale: 1, row: -1, kind, real: true, limbs: moves });
          o.f[0] = 1; o.f[1] = 0; o.f[2] = 0;
          o.u[0] = 0; o.u[1] = 1; o.u[2] = 0;
          return true;
        },
      });
      // Put onto the body here, where there is no worker; one holding an item is the same body.
      m.vehicles[0].figure = 'soldier';
      m.vehicles[0].done = false;
      m.raw = Float32Array.of(...m.local, NaN, NaN, NaN);
      layer.build(m, view(heldName(name, 'item@model:markstest:lamp'), undefined), new VertexBuffer());
      expect(m.vehicles[0].figure).toBe(name);
      expect(m.vehicles[0].done).toBe(true);
      // Its joints, as the worker's answer has them.
      m.vehicles[0].limbs = { walk: null, clips: limbs.clips!.slice(k * LIMB_KEEP, (k + 1) * LIMB_KEEP) };
      m.slot = new Int32Array(1);
      expect(layer.build(m, view(heldName(name, 'item@model:markstest:lamp'), l), new VertexBuffer())).toBe(1);
      expect(Math.hypot(...place.map((x, i) => x - layer.drawn.xyz[i]))).toBeLessThan(0.02);
      expect(layer.waiting).toBe(0);
      // A crowd on the graphics card: how they move is asked once they are found in the picture.
      expect(layer.build(m, { ...view(name, undefined), limbsOf: () => l }, new VertexBuffer())).toBe(1);
      expect(Math.hypot(...place.map((x, i) => x - layer.drawn.xyz[i]))).toBeLessThan(0.02);
      // With no way known to move with them it is not drawn at all.
      m.vehicles[0].limbs = null;
      expect(layer.build(m, view(name, l), new VertexBuffer())).toBe(0);
    } finally {
      delete CATALOG[name];
    }
  });
});

/** One hit on one person at a place on their figure (x y z, then the way its surface looks). */
function marksOnPerson(p: ArrayLike<number>): HitMarks {
  const m: HitMarks = {
    count: 1, time: Float64Array.of(1), person: Int32Array.of(0), session: Int32Array.of(-1), local: Float32Array.of(p[0], p[1], p[2]), normal: Float32Array.of(p[3], p[4], p[5]),
    dir: new Float32Array(3).fill(NaN), calibre: Float32Array.of(9), outcome: new Uint8Array(1), explosive: new Uint8Array(1), kill: new Uint8Array(1), body: new Uint8Array(1),
    look: new Uint8Array(1), turret: new Float32Array(3).fill(NaN), yawHit: new Float32Array(1).fill(NaN), hit: Int32Array.of(7), row: Int32Array.of(-1), vehicle: new Int32Array(1),
    vehicles: [{ figure: '', marks: [0], done: true, asked: false, person: true }], persons: new Int32Array(0), start: new Int32Array(1), marks: new Int32Array(0), largest: new Float32Array(0),
    scale: 1, scaleAsked: true,
  };
  indexByUnit(m);
  return m;
}
