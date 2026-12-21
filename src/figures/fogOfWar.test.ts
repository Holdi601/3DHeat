import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { CUBE_STRIDE } from '../data/tracks';
import { VertexBuffer } from '../race/geometry';
import { MotionModel, MotionRefiner } from './motion';
import { FigureReplay } from './replay';
import { LastKnownLayer, LAST_KNOWN_FLOOR, LAST_KNOWN_PERSON_M, type LastKnownView } from './lastKnown';
import { gpuTrackStore } from '../render/gpuTracks/store';
import { emptyPose, evaluateTrack } from '../render/gpuTracks/evaluate';

/**
 * Fog of war in Match replay, every game (user test 2026-12-20: a New York seen and unseen flipped about the scene).
 * A unit out of sight - a gap in its samples, or only heard of after its last position (firing, being hit) - fades out
 * where it was last seen and is drawn again where it is seen next, at once: never slid over from the old place along a
 * curve the data does not have, never turned round on the way. "Keep" (fog off) draws it through as before; "Last
 * known" leaves a mark where it was last seen (`lastKnown.ts`).
 */

interface Row {
  p: number;
  t: number;
  x: number;
  z: number;
  yaw: number;
  ev: string;
}

/** Unit 0: seen 0-10 s going +x at 5 units/s, unseen 10-30 s, seen again 30-40 s 400 units on going -z. */
function gapped(): Row[] {
  const rows: Row[] = [];
  for (let t = 0; t <= 10 + 1e-9; t += 0.5) rows.push({ p: 0, t, x: 5 * t, z: 0, yaw: Math.PI / 2, ev: 'position' });
  for (let t = 30; t <= 40 + 1e-9; t += 0.5) rows.push({ p: 0, t, x: 450, z: -5 * (t - 30), yaw: Math.PI, ev: 'position' });
  return rows;
}

/** Unit 1: seen 0-10 s at z = 100, then only its shots (from out of view) until 60 s. */
function heardOnly(): Row[] {
  const rows: Row[] = [];
  for (let t = 0; t <= 10 + 1e-9; t += 0.5) rows.push({ p: 1, t, x: 3 * t, z: 100, yaw: Math.PI / 2, ev: 'position' });
  for (let t = 12; t <= 60 + 1e-9; t += 4) rows.push({ p: 1, t, x: 3 * t + 200, z: 300, yaw: Math.PI / 2, ev: 'shot' });
  return rows;
}

function dataset(rows: Row[], persons: number): Dataset {
  rows.sort((a, b) => a.t - b.t || a.p - b.p);
  const n = rows.length;
  const cat = (name: string, values: string[]): AttributeColumn => {
    const labels = [...new Set(values)];
    return { name, kind: 'category', data: Uint32Array.from(values.map((v) => labels.indexOf(v))), min: 0, max: labels.length - 1, categories: labels };
  };
  return {
    id: `fog-${n}`,
    name: 'fog',
    count: n,
    px: Float32Array.from(rows, (r) => r.x),
    py: new Float32Array(n),
    pz: Float32Array.from(rows, (r) => r.z),
    time: Float64Array.from(rows, (r) => r.t),
    personId: Uint32Array.from(rows, (r) => r.p),
    personLabels: Array.from({ length: persons }, (_, p) => `u${p}`),
    personShared: null,
    personTeam: Uint16Array.from({ length: persons }, (_, p) => p % 2),
    personSlot: null,
    teamSizes: null,
    sessionId: null,
    lifetime: null,
    yaw: Float32Array.from(rows, (r) => r.yaw),
    pitch: new Float32Array(n),
    metresPerUnit: 1,
    bounds: { minX: -1e4, minY: -1, minZ: -1e4, maxX: 1e4, maxY: 1, maxZ: 1e4 },
    timeRange: [rows[0].t, rows[n - 1].t],
    attrs: [cat('event', rows.map((r) => r.ev)), cat('type', rows.map(() => 'cruiser'))],
  } as unknown as Dataset;
}

/** The CPU figure's place at `t` ([x, z]), null where it is not drawn. */
function cpuPath(d: Dataset, p: number, fogOff: boolean): (t: number) => [number, number] | null {
  const ref = new MotionRefiner();
  const fr = new FigureReplay();
  const cubes = new Float32Array(CUBE_STRIDE);
  const rows = new Int32Array(1);
  return (t) => {
    let row = -1;
    for (let r = 0; r < d.count && d.time![r] <= t; r++) if (d.personId![r] === p) row = r;
    if (row < 0) return null;
    rows[0] = row;
    cubes.set([d.px[row], d.py[row], d.pz[row]]);
    cubes[6] = d.yaw![row];
    ref.refine(d, cubes, CUBE_STRIDE, 1, rows, t, -1, (r) => fr.noseOn(d, r), fogOff);
    if (ref.count === 0) return null;
    return [ref.exact[0], ref.exact[2]];
  };
}

describe('fog of war: units out of sight', () => {
  const d = dataset([...gapped(), ...heardOnly()], 2);

  it('fades a unit out where it was last seen and draws it again where it is seen next, without sliding over', () => {
    const at = cpuPath(d, 0, false);
    expect(at(5)![0]).toBeCloseTo(25, 0);
    for (let t = 10; t < 30; t += 0.25) {
      const c = at(t);
      // Hidden, or (fading out) still where it was last seen: never on the way over to where it shows next.
      if (c) expect(Math.hypot(c[0] - 50, c[1]), `t=${t}`).toBeLessThan(10);
    }
    expect(at(20)).toBeNull();
    // Seen again: where its sample says at once.
    const back = at(30.02)!;
    expect(Math.hypot(back[0] - 450, back[1])).toBeLessThan(2);
    // The GPU tracks (web and native run the same shader as this twin): the same.
    const s = gpuTrackStore(d, { maxKeys: 1e9 })!;
    const i = s.trackOf[0];
    const pose = emptyPose();
    // Hidden in the gap (faded to nothing: not placed at all).
    expect(evaluateTrack(s, i, 20, 1e9, pose, undefined, true, false)).toBe(false);
    expect(pose.alpha).toBe(0);
    expect(evaluateTrack(s, i, 30.02, 1e9, pose, undefined, true, false)).toBe(true);
    expect(pose.alpha).toBe(1);
    expect(Math.hypot(pose.x - 450, pose.z)).toBeLessThan(2);
    // Its heading is the new sample's, not turned through on the way.
    expect(Math.abs(Math.atan2(pose.f[0], -pose.f[2]))).toBeGreaterThan(2.5);
  });

  it('keeps a unit drawn through the gap with the fog off', () => {
    const at = cpuPath(d, 0, true);
    expect(at(20)).not.toBeNull();
    const s = gpuTrackStore(d, { maxKeys: 1e9 })!;
    const pose = emptyPose();
    expect(evaluateTrack(s, s.trackOf[0], 20, 1e9, pose, undefined, true, true)).toBe(true);
    expect(pose.alpha).toBe(1);
  });

  it('fades out a unit only heard of after its last position, and keeps it with the fog off', () => {
    const at = cpuPath(d, 1, false);
    expect(at(9)).not.toBeNull();
    expect(at(30)).toBeNull();
    expect(at(59)).toBeNull();
    expect(cpuPath(d, 1, true)(30)).not.toBeNull();
    expect(MotionModel.of(d)!.fadeAt(1, 30)).toBe(0);
  });

  it('marks where an unseen unit was last seen, with the way it was heading, fainter with time', () => {
    const m = MotionModel.of(d)!;
    const layer = new LastKnownLayer();
    const view: LastKnownView = { t: 5, session: -1, pixelSize: () => 0.01, units: 1, colourOf: () => [0.2, 0.4, 1] };
    const out = new VertexBuffer();
    // All in sight: no marks.
    expect(layer.build(d, m, view, out)).toBe(0);
    expect(out.count).toBe(0);
    // Unit 0 in its gap, unit 1 only heard of.
    expect(layer.build(d, m, { ...view, t: 20 }, out)).toBe(2);
    const [a, b] = layer.marks;
    expect(a.person).toBe(0);
    expect(Math.hypot(a.x - 50, a.z)).toBeLessThan(1);
    expect(a.since).toBeCloseTo(10, 5);
    expect(b.person).toBe(1);
    expect(b.since).toBeCloseTo(10, 5);
    // Its arrow's tip (the last three vertices of unit 1's mark) is ahead of it, along +x.
    const tip = (out.count - 3) * 7;
    expect(out.data[tip]).toBeGreaterThan(b.x + 6);
    expect(Math.abs(out.data[tip + 2] - b.z)).toBeLessThan(0.5);
    // Fainter with time, never gone while unseen.
    const alpha = (t: number) => {
      const o = new VertexBuffer();
      layer.build(d, m, { ...view, t }, o);
      return o.data[6];
    };
    expect(alpha(25)).toBeGreaterThan(alpha(29));
    const late = new VertexBuffer();
    layer.build(d, m, { ...view, t: 200 }, late);
    expect(layer.marks.map((k) => k.person)).toEqual([1]);
    expect(late.data[6]).toBeCloseTo(0.8 * LAST_KNOWN_FLOOR, 3);
    // Seen again: its mark goes.
    layer.build(d, m, { ...view, t: 31 }, out);
    expect(layer.marks.map((k) => k.person)).toEqual([1]);
    // Only who is shown.
    expect(layer.build(d, m, { ...view, t: 20, shown: (p) => p === 1 }, out)).toBe(1);
  });

  it("marks neither the dead nor the last round's people, and a person at a person's size", () => {
    // Rainbow Six: 12 m rings of the attackers of the round before lay over the rooms at the first view.
    const m = MotionModel.of(d)!;
    const layer = new LastKnownLayer();
    const out = new VertexBuffer();
    const view: LastKnownView = { t: 20, session: -1, pixelSize: () => 0.001, units: 1, colourOf: () => [0.2, 0.4, 1] };
    expect(layer.build(d, m, { ...view, over: (p) => p === 1 }, out)).toBe(1);
    expect(layer.marks[0].person).toBe(0);
    // Both were last seen at 10 s; the next round starts at 15 s.
    expect(layer.build(d, m, { ...view, over: (_, at) => at < 15 && view.t >= 15 }, out)).toBe(0);
    const width = (onFoot: boolean) => {
      const o = new VertexBuffer();
      layer.build(d, m, { ...view, shown: (p) => p === 1, onFoot: () => onFoot }, o);
      const z = Array.from({ length: o.count }, (_, i) => o.data[i * 7 + 2]);
      return Math.max(...z) - Math.min(...z);
    };
    expect(width(false)).toBeGreaterThan(10);
    expect(width(true)).toBeLessThan(LAST_KNOWN_PERSON_M * 1.2);
  });
});
