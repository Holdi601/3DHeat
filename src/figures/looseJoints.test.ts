import { describe, expect, it } from 'vitest';
import { bakePoses, clipMesh, hangsOn, POSE_WORDS, type ModelSkeleton } from './clipFigure';
import type { Clip } from './clips';
import { MESH_STRIDE } from './instances';
import { halfValue } from './modelSkin';

const at = (x: number, y: number, z: number) => Float64Array.of(1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z);
const still = () => at(0, 0, 0);
const NAMES = ['root', 'hip', 'chest', 'cloth0', 'cloth1', 'cloth2', 'charm', 'spare'];
const PLACES = [[0, 0, 0], [0, 1, 0], [0, 1.5, 0], [0.2, 0.9, 0], [0.2, 0.6, 0], [0.2, 0.3, 0], [0.1, 1.6, 0], [5, 5, 5]];

/** A body of hip and chest, a coat of three joints beside the skeleton sewn to the hip, a charm sewn to nothing, a joint nothing hangs on. */
function dressed(): ModelSkeleton {
  const sewn: [number, number][][] = [[[1, 1]], [[2, 1]], [[1, 0.5], [3, 0.5]], [[3, 0.5], [4, 0.5]], [[4, 0.5], [5, 0.5]], [[5, 1]], [[6, 1]]];
  const j = new Uint16Array(sewn.length * 4);
  const w = new Float32Array(sewn.length * 4);
  sewn.forEach((v, i) => v.forEach(([joint, f], c) => { j[i * 4 + c] = joint; w[i * 4 + c] = f; }));
  const p = Float32Array.from([[0, 1, 0], [0, 1.5, 0], [0.1, 0.95, 0], [0.2, 0.75, 0], [0.2, 0.45, 0], [0.2, 0.3, 0], [0.1, 1.6, 0]].flat());
  const parent = [-1, 0, 1, 0, 0, 0, 0, 0];
  return {
    scale: 1,
    points: { n: sewn.length, p, j, w },
    skeleton: {
      names: NAMES, parent,
      rest: PLACES.map((t, i) => ({ q: [0, 0, 0, 1], t: t.map((x, k) => x - (parent[i] >= 0 ? PLACES[parent[i]][k] : 0)), s: [1, 1, 1] })),
      inverseBind: PLACES.map(([x, y, z]) => at(-x, -y, -z)), bindToIdle: PLACES.map(still),
    },
  };
}
/** The hip walks off 2 m and the chest with it. */
const walk: Clip = { name: 'run', seconds: 1, keys: 2, joints: ['hip'], data: Float32Array.of(0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 2, 1, 0) } as Clip;

describe('joints no clip moves', () => {
  it('hang on the body their vertices are sewn to, the nearest where they are sewn to nothing', () => {
    expect(hangsOn(dressed(), [walk])).toEqual([-1, 0, 1, 1, 1, 1, 2, 0]);
  });

  it('a piece sewn to nothing hangs in one from where its top is, whatever its hem is near', () => {
    const m = dressed();
    // The seam undone: the coat's first joint alone, its hem beside the chest.
    m.points.j.set([3, 0], 2 * 4);
    m.points.w.set([1, 0], 2 * 4);
    m.skeleton.inverseBind[5] = at(0, -1.45, 0);
    m.skeleton.inverseBind[3] = at(0, -1.46, -0.2);
    expect(hangsOn(m, [walk]).slice(3, 6)).toEqual([2, 2, 2]);
    m.skeleton.inverseBind[5] = at(0, -0.1, 0);
    m.skeleton.inverseBind[3] = at(-0.2, -0.9, 0);
    expect(hangsOn(m, [walk]).slice(3, 6)).toEqual([1, 1, 1]);
  });

  it('go with the body: the coat is not left standing where the figure was', () => {
    const set = bakePoses(dressed(), [walk], { run: { seconds: 1, loop: true, speed: 2 } })!;
    const last = set.joints * POSE_WORDS;
    for (const i of [1, 2, 3, 4, 5, 6]) expect(halfValue(set.data[last + i * POSE_WORDS + 3])).toBeCloseTo(2, 3);
    expect(halfValue(set.data[last + 7 * POSE_WORDS + 3])).toBe(0);
  });

  it('a vertex its joints press flat hangs on the heaviest of them, and the figure still moves', () => {
    const m = dressed();
    // Turned half way round against each other, two even weights leave nothing of the plane between them.
    m.skeleton.bindToIdle[4] = Float64Array.of(-1, 0, 0, 0.4, 0, 1, 0, 0, 0, 0, -1, 0);
    m.points.w.set([0.5, 0.5], 3 * 4);
    const data = new Float32Array(MESH_STRIDE);
    data.set([0.2, 0.75, 0], 0);
    const mesh = clipMesh(data, 1, m)!;
    expect(mesh).not.toBeNull();
    expect(Array.from(mesh.subarray(16, 20))).toEqual([1, 0, 0, 0]);
    expect(Array.from(mesh.subarray(0, 3)).map((x) => +x.toFixed(4))).toEqual([0.2, 0.75, 0]);
  });
});
