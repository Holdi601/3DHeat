/**
 * A forest on a big map (an IL-2 map: 400 km, blocks of 100 m with 40k triangles up to 350 m, patches of kilometres):
 * the plan draws near trees fine and only those, whatever patch they lie in, in few draws and little time.
 */
import { describe, expect, it } from 'vitest';
import { LOD_HYSTERESIS, LOD_REF_FOCAL_PX, PLANT_FLOATS, PLANT_X, PLANT_Z, PlantPlan, buildPlants, type LevelPlants, type PlantShape } from './plants';

const box = (r: number, h: number, triangles: number): PlantShape => ({
  vertices: new Float32Array([-r, 0, 0, 0, 1, 0, r, h, 0, 0, 1, 0, 0, 0, r, 0, 1, 0]),
  colours: new Float32Array(9),
  indices: new Uint32Array(triangles * 3),
});
const DIST = [350, 1600];
const TRIS = [42_500, 15_500, 1000];
/** `n` x `n` forest blocks of 100 m in each corner region of a map `side` wide, `kinds` kinds in turn. */
function forest(n: number, side: number, kinds: number): LevelPlants {
  const trees = new Float32Array(n * n * PLANT_FLOATS + 2 * PLANT_FLOATS);
  const kindOf = new Uint16Array(n * n + 2);
  let i = 0;
  const put = (x: number, z: number, k: number) => {
    const o = i * PLANT_FLOATS;
    trees[o] = trees[o + 5] = trees[o + 10] = 1;
    trees[o + PLANT_X] = x;
    trees[o + PLANT_Z] = z;
    kindOf[i++] = k;
  };
  // The map's corners: the patches are as wide as the map makes them.
  put(-side / 2, -side / 2, 0);
  put(side / 2, side / 2, 0);
  // Across the rows in a scattered order, as a file may have them.
  for (let q = 0; q < n * n; q++) {
    const c = (q * 7919) % (n * n);
    const [a, b] = [c % n, Math.floor(c / n)];
    put((a - n / 2) * 100, (b - n / 2) * 100, (a * 7 + b * 3) % kinds);
  }
  return buildPlants(Array.from({ length: kinds }, (_, k) => ({ name: `k${k}`, height: 30, lods: TRIS.map((t) => box(50, 30, t)), lodDistances: DIST })), trees, kindOf);
}
const view = (x: number, y: number, z: number, bias = 1) => ({ camera: [x, y, z], focalPx: LOD_REF_FOCAL_PX, orthoPx: 0, bias });
/** Every tree's drawn shape, -1 not drawn; each tree at most once. */
const shapes = (p: LevelPlants, plan: PlantPlan): Int8Array => {
  const out = new Int8Array(p.count).fill(-1);
  for (let d = 0; d < plan.draws; d++) {
    const [k, s, first, n] = plan.list.subarray(d * 4, d * 4 + 4);
    for (let i = first; i < first + n; i++) {
      expect(out[i]).toBe(-1);
      out[i] = s;
    }
    let e = p.entries - 1;
    while (p.entryFirst[e] > first) e--;
    expect(p.entryKind[e]).toBe(k);
  }
  return out;
};
/** The distance from the camera to a tree's box (50 round its foot). */
const distance = (p: LevelPlants, i: number, x: number, y: number, z: number) => {
  const o = i * PLANT_FLOATS;
  return Math.hypot(Math.max(0, Math.abs(p.instances[o + PLANT_X] - x) - 50), Math.max(0, y - 30), Math.max(0, Math.abs(p.instances[o + PLANT_Z] - z) - 50));
};

describe('a forest on a 400 km map', () => {
  const p = forest(200, 400_000, 6);

  it('every tree in the shape of its own distance, not of its patch', () => {
    expect(p.cell).toBeGreaterThan(5000);
    const plan = new PlantPlan();
    for (const bias of [1, Infinity]) {
      plan.plan(p, null, view(0, 40, 0, bias));
      const got = shapes(p, plan);
      for (let i = 0; i < p.count; i++) {
        const d = distance(p, i, 0, 40, 0);
        if (d > 12_000) continue;
        expect(got[i]).toBe(d < DIST[0] ? 0 : d < DIST[1] ? 1 : 2);
      }
    }
    // By the patch it was over a billion triangles here.
    const near = Math.PI * 4.5 ** 2 * TRIS[0] + Math.PI * 17 ** 2 * TRIS[1] + p.count * TRIS[2];
    expect(plan.triangles).toBeLessThan(near * 1.1);
  });

  it('neighbours with one answer are one draw', () => {
    const plan = new PlantPlan();
    plan.plan(p, null, view(0, 40, 0));
    // About 900 blocks stand in the two nearer shapes, 6 kinds mixed all over: still under a draw for each.
    expect(plan.draws).toBeLessThan(900);
  });

  it('flying over it never swaps a patch at once', () => {
    const plan = new PlantPlan();
    let was = 0;
    for (let x = -3000; x < 3000; x += 5) {
      plan.plan(p, null, view(x, 40, 13));
      // A step of 5 m: at most a few dozen blocks change shape.
      if (was) expect(Math.abs(plan.triangles - was)).toBeLessThan(40 * TRIS[0]);
      was = plan.triangles;
    }
  });

  it('hovering at a shape\'s edge does not flicker', () => {
    const plan = new PlantPlan();
    const at = (x: number) => (plan.plan(p, null, view(x, 40, 0)), shapes(p, plan));
    const a = at(0);
    const wide = DIST[0] * LOD_HYSTERESIS * 0.4;
    const b = at(wide);
    const c = at(0);
    expect(c).toEqual(b);
    expect(a.length).toBe(c.length);
  });

  it('only what is in view is drawn, tree by tree at the near edge', () => {
    // One plane: x >= 20.
    const plan = new PlantPlan();
    plan.plan(p, new Float32Array([1, 0, 0, -20]), view(0, 40, 0));
    const got = shapes(p, plan);
    for (let i = 0; i < p.count; i++) {
      const x = p.instances[i * PLANT_FLOATS + PLANT_X];
      if (distance(p, i, 0, 40, 0) < 1500) expect(got[i] >= 0).toBe(x + 50 >= 20);
    }
  });

  it('a town of small shapes keeps its patches: nothing gained by looking closer', () => {
    const q = forest(100, 4000, 2);
    for (const k of q.kinds) k.lods = [box(50, 30, 40), box(50, 30, 12)];
    const plan = new PlantPlan();
    plan.plan(q, null, view(0, 40, 0));
    expect(plan.draws).toBeLessThanOrEqual(q.entries);
    expect(plan.trees).toBe(q.count);
  });
});
