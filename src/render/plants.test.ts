import { describe, expect, it } from 'vitest';
import { workMs } from '../../tools/work-ms.mjs';
import { parseGlb } from '../data/modelParse';
import { frustumPlanes } from './worldTiles';
import {
  buildPlants,
  morton,
  PLANT_FLOATS,
  PLANT_X,
  PLANT_Y,
  PLANT_Z,
  plantPlacement,
  PLANT_NEAR_PX,
  PLANT_SKIP_PX,
  PlantPlan,
  plantBytes,
  plantGrid,
  plantPixels,
  plantShapes,
  plantStructures,
  PLANT_SPAN,
  pickShape,
  LOD_HYSTERESIS,
  LOD_REF_FOCAL_PX,
  type PlantKind,
  type PlantShape,
  shapeExtent,
} from './plants';

/** A pyramid `h` tall: a stand-in tree shape. */
function pyramid(h: number, colour: [number, number, number]): PlantShape {
  const p = [
    [-1, 0, -1],
    [1, 0, -1],
    [1, 0, 1],
    [-1, 0, 1],
    [0, h, 0],
  ];
  const vertices = new Float32Array(p.flatMap((v) => [...v, 0, 1, 0]));
  return { vertices, colours: new Float32Array(p.flatMap(() => colour)), indices: new Uint32Array([0, 4, 1, 1, 4, 2, 2, 4, 3, 3, 4, 0]) };
}

function kind(name: string, h = 10): PlantKind {
  const near = pyramid(h, [0.2, 0.5, 0.2]);
  return { name, height: h, lods: [near, pyramid(h, [0.2, 0.4, 0.2])] };
}

/** The trees of kind `k` in patch `code`, from the entries. */
function entryRange(p: ReturnType<typeof buildPlants>, k: number, code: number): [number, number] | null {
  for (let e = 0; e < p.entries; e++) {
    if (p.entryKind[e] !== k) continue;
    const i = p.entryFirst[e];
    const x = p.instances[i * PLANT_FLOATS + PLANT_X];
    const z = p.instances[i * PLANT_FLOATS + PLANT_Z];
    if (morton(Math.floor((x - p.minX) / p.cell), Math.floor((z - p.minZ) / p.cell)) === code) return [i, i + p.entryCount[e]];
  }
  return null;
}

/** `n` trees on a grid over [0, size) in x and z, alternating between `kinds` kinds. */
function forest(n: number, size: number, kinds: number): { trees: Float32Array; kindOf: Uint16Array } {
  const side = Math.ceil(Math.sqrt(n));
  const trees = new Float32Array(n * PLANT_FLOATS);
  const kindOf = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    plantPlacement(trees, i * PLANT_FLOATS, ((i % side) + 0.5) * (size / side), 0, (Math.floor(i / side) + 0.5) * (size / side), 1, i * 0.1);
    kindOf[i] = i % kinds;
  }
  return { trees, kindOf };
}

/** A camera at `eye` looking at `at`, 60 degrees high, 1000 x 1000 pixels: its viewProj, proj and planes. */
function view(eye: [number, number, number], at: [number, number, number]) {
  const f = [at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]];
  const fl = Math.hypot(...f);
  const fw = f.map((x) => x / fl);
  let r = [fw[1] * 0 - fw[2] * 1, fw[2] * 0 - fw[0] * 0, fw[0] * 1 - fw[1] * 0];
  if (Math.hypot(...r) < 1e-6) r = [1, 0, 0];
  const rl = Math.hypot(...r);
  r = r.map((x) => x / rl);
  const up = [r[1] * fw[2] - r[2] * fw[1], r[2] * fw[0] - r[0] * fw[2], r[0] * fw[1] - r[1] * fw[0]];
  const v = new Float32Array([
    r[0], up[0], -fw[0], 0,
    r[1], up[1], -fw[1], 0,
    r[2], up[2], -fw[2], 0,
    -(r[0] * eye[0] + r[1] * eye[1] + r[2] * eye[2]),
    -(up[0] * eye[0] + up[1] * eye[1] + up[2] * eye[2]),
    fw[0] * eye[0] + fw[1] * eye[1] + fw[2] * eye[2],
    1,
  ]);
  const t = 1 / Math.tan(Math.PI / 6);
  const n = 0.1;
  const far = 1e5;
  const p = new Float32Array([t, 0, 0, 0, 0, t, 0, 0, 0, 0, (far + n) / (n - far), -1, 0, 0, (2 * far * n) / (n - far), 0]);
  const vp = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let rr = 0; rr < 4; rr++) for (let k = 0; k < 4; k++) vp[c * 4 + rr] += p[k * 4 + rr] * v[c * 4 + k];
  return { proj: p, viewProj: vp, planes: frustumPlanes(vp), eye };
}

describe('plants: patches', () => {
  it('Z-order interleaves x and z', () => {
    expect(morton(0, 0)).toBe(0);
    expect(morton(1, 0)).toBe(1);
    expect(morton(0, 1)).toBe(2);
    expect(morton(3, 3)).toBe(15);
    expect(morton(2, 1)).toBe(6);
  });

  it('a grid of a few hundred trees a patch, never over 64 a side', () => {
    expect(plantGrid(10)).toBe(1);
    expect(plantGrid(1000)).toBe(2);
    expect(plantGrid(400_000)).toBe(64);
    expect(plantGrid(5_000_000)).toBe(64);
  });

  it('sorts the trees kind by kind, each kind in patch order, keeping every tree', () => {
    const { trees, kindOf } = forest(10_000, 1000, 3);
    const p = buildPlants([kind('a'), kind('b'), kind('c')], trees, kindOf);
    expect(p.count).toBe(10_000);
    const P = p.grid * p.grid;
    // Each kind's entries add up to its trees, follow each other in the buffer, and every tree lies inside its
    // patch's square and its entry's box.
    for (let k = 0; k < 3; k++) {
      let sum = 0;
      let end = -1;
      for (let e = 0; e < p.entries; e++) {
        if (p.entryKind[e] !== k) continue;
        if (end >= 0) expect(p.entryFirst[e]).toBe(end);
        end = p.entryFirst[e] + p.entryCount[e];
        sum += p.entryCount[e];
        let code = -1;
        for (let i = p.entryFirst[e]; i < end; i++) {
          const x = p.instances[i * PLANT_FLOATS + PLANT_X];
          const z = p.instances[i * PLANT_FLOATS + PLANT_Z];
          const c = morton(Math.floor((x - p.minX) / p.cell), Math.floor((z - p.minZ) / p.cell));
          if (code < 0) code = c;
          expect(c).toBe(code);
          expect(c).toBeLessThan(P);
          expect(x).toBeGreaterThanOrEqual(p.entryBox[e * 6]);
          expect(x).toBeLessThanOrEqual(p.entryBox[e * 6 + 3]);
          expect(z).toBeGreaterThanOrEqual(p.entryBox[e * 6 + 2]);
          expect(z).toBeLessThanOrEqual(p.entryBox[e * 6 + 5]);
        }
        expect(entryRange(p, k, code)).toEqual([p.entryFirst[e], end]);
      }
      expect(sum).toBe(kindOf.filter((x) => x === k).length);
    }
    // The same trees as given (sums of their rows' turns are kept whatever the order).
    let a = 0;
    let b = 0;
    for (let i = 0; i < p.count; i++) {
      a += trees[i * PLANT_FLOATS + 2];
      b += p.instances[i * PLANT_FLOATS + 2];
    }
    expect(b).toBeCloseTo(a, 0);
    expect(plantBytes(p)).toBeGreaterThan(p.instances.byteLength);
  });

  it('the shapes share one buffer, each kind pointing at each of its shapes, a shared one held once', () => {
    const { trees, kindOf } = forest(100, 100, 3);
    const k0 = kind('a');
    const one = pyramid(5, [0.1, 0.1, 0.1]);
    const k2 = { name: 'c', height: 5, lods: [one, pyramid(5, [0.2, 0.2, 0.2]), pyramid(5, [0.3, 0.3, 0.3])] };
    const p = buildPlants([k0, { name: 'b', height: 10, lods: [one, one] }, k2], trees, kindOf);
    const s = plantShapes(p);
    expect([...s.kindAt]).toEqual([0, 2, 4]);
    // PLANT_SPAN words a (kind, shape): first index, solid indices, glass indices.
    expect(PLANT_SPAN).toBe(3);
    expect(s.spans.length).toBe(7 * PLANT_SPAN);
    expect([...s.spans.subarray(0, 3)]).toEqual([0, 12, 0]);
    // Kind b's two shapes are the one shape kind c starts with.
    expect(s.spans[2 * 3]).toBe(s.spans[3 * 3]);
    expect(s.spans[4 * 3]).toBe(s.spans[2 * 3]);
    // Indices of a later shape are offset past the vertices before it.
    expect(Math.max(...s.indices.subarray(s.spans[3], s.spans[3] + s.spans[4]))).toBeGreaterThan(4);
    expect(s.indices.length).toBe(12 * 5);
    // No shape has a texture: no UVs or tiles to send.
    expect(s.uvs).toBeNull();
    expect(s.tiles).toBeNull();
  });

  it('a shape with glass: its solid indices, then its glass, apart', () => {
    const { trees, kindOf } = forest(10, 100, 1);
    const sh = { ...pyramid(5, [0.1, 0.1, 0.1]), glass: 3 };
    const s = plantShapes(buildPlants([{ name: 'house', height: 5, lods: [sh], structure: true }], trees, kindOf));
    expect([...s.spans]).toEqual([0, 9, 3]);
  });

  it('textured shapes: their UVs and tiles in one buffer, -1 for a shape without', () => {
    const { trees, kindOf } = forest(10, 100, 2);
    const bare = pyramid(5, [0.1, 0.1, 0.1]);
    const tex = { ...pyramid(5, [0.1, 0.1, 0.1]), uvs: new Float32Array(10).fill(0.25), tiles: new Uint16Array(5).fill(3) };
    const s = plantShapes(buildPlants([{ name: 'a', height: 5, lods: [bare] }, { name: 'b', height: 5, lods: [tex] }], trees, kindOf));
    expect([...s.uvs!.subarray(0, 10)]).toEqual(new Array(10).fill(-1));
    expect([...s.uvs!.subarray(10, 20)]).toEqual(new Array(10).fill(0.25));
    expect([...s.tiles!]).toEqual([0, 0, 0, 0, 0, 3, 3, 3, 3, 3]);
  });

  it('kinds drawn as structures go after the plants, their trees with them', () => {
    const { trees, kindOf } = forest(300, 300, 3);
    const p = buildPlants([{ ...kind('house'), structure: true }, kind('spruce'), { ...kind('barn'), structure: true }], trees, kindOf);
    expect(p.kinds.map((k) => k.name)).toEqual(['spruce', 'house', 'barn']);
    expect(p.firstStructure).toBe(1);
    expect(plantStructures(p)).toBe(true);
    // Every tree kept its kind: the spruces were kind 1 (every third from the second), now kind 0.
    for (let e = 0; e < p.entries; e++) {
      const name = p.kinds[p.entryKind[e]].name;
      for (let i = p.entryFirst[e]; i < p.entryFirst[e] + p.entryCount[e]; i++) {
        const x = p.instances[i * PLANT_FLOATS + PLANT_X];
        const z = p.instances[i * PLANT_FLOATS + PLANT_Z];
        const n = Math.round((z / (300 / 18) - 0.5)) * 18 + Math.round(x / (300 / 18) - 0.5);
        expect(name).toBe(['house', 'spruce', 'barn'][n % 3]);
      }
    }
    expect(plantStructures(buildPlants([kind('spruce')], trees, kindOf))).toBe(false);
  });

  it('a frame: the plants\' draws before `split`, the structures\' after; each left out when not wanted', () => {
    const { trees, kindOf } = forest(2000, 1000, 2);
    const p = buildPlants([{ ...kind('house'), structure: true }, kind('spruce')], trees, kindOf);
    const v = view([500, 300, -400], [500, 0, 500]);
    const plan = new PlantPlan();
    const px = { camera: v.eye, ...plantPixels(v.proj, 1000, true) };
    plan.plan(p, v.planes, px);
    expect(plan.split).toBeGreaterThan(0);
    expect(plan.draws).toBeGreaterThan(plan.split);
    for (let i = 0; i < plan.draws; i++) expect(plan.list[i * 4] < p.firstStructure).toBe(i < plan.split);
    const all = plan.trees;
    plan.plan(p, v.planes, { ...px, structures: false });
    expect(plan.split).toBe(plan.draws);
    const trees0 = plan.trees;
    plan.plan(p, v.planes, { ...px, plants: false });
    expect(plan.split).toBe(0);
    expect(plan.draws).toBeGreaterThan(0);
    expect(trees0 + plan.trees).toBe(all);
  });
});

describe('plants: a frame', () => {
  const { trees, kindOf } = forest(400_000, 4000, 2);
  const plants = buildPlants([kind('spruce', 16), kind('pine', 16)], trees, kindOf);

  it('looks only at patches in view, near ones near, far off left out', () => {
    const v = view([2000, 30, -50], [2000, 0, 2000]);
    const plan = new PlantPlan();
    plan.plan(plants, v.planes, { camera: v.eye, ...plantPixels(v.proj, 1000, true) });
    expect(plan.draws).toBeGreaterThan(0);
    // Well under a draw a patch: runs of patches with the same answer are one draw.
    expect(plan.draws).toBeLessThan(300);
    // Not every tree: the ones behind the camera are out of view.
    expect(plan.trees).toBeLessThan(plants.count);
    let near = 0;
    let far = 0;
    for (let i = 0; i < plan.draws; i++) {
      const [, shape, first, n] = plan.list.subarray(i * 4, i * 4 + 4);
      if (shape === 0) near += n;
      else far += n;
      // Each draw is a run of one kind.
      const k = plan.list[i * 4];
      let lo = Infinity;
      let hi = 0;
      for (let e = 0; e < plants.entries; e++) {
        if (plants.entryKind[e] !== k) continue;
        lo = Math.min(lo, plants.entryFirst[e]);
        hi = Math.max(hi, plants.entryFirst[e] + plants.entryCount[e]);
      }
      expect(first).toBeGreaterThanOrEqual(lo);
      expect(first + n).toBeLessThanOrEqual(hi);
    }
    expect(near).toBeGreaterThan(0);
    expect(far).toBeGreaterThan(0);
  });

  it('draws nothing looking away from the forest', () => {
    const v = view([2000, 30, -50], [2000, 0, -3000]);
    const plan = new PlantPlan();
    plan.plan(plants, v.planes, { camera: v.eye, ...plantPixels(v.proj, 1000, true) });
    expect(plan.trees).toBe(0);
  });

  it('from high up, trees under a couple of pixels are left out', () => {
    // 16 units tall at a focal length of 866 px is under 2 px beyond ~7,000 units.
    const v = view([2000, 20_000, 2000], [2000, 0, 2001]);
    const plan = new PlantPlan();
    plan.plan(plants, v.planes, { camera: v.eye, ...plantPixels(v.proj, 1000, true) });
    expect(plan.trees).toBe(0);
    const low = view([2000, 2500, 2000], [2000, 0, 2001]);
    plan.plan(plants, low.planes, { camera: low.eye, ...plantPixels(low.proj, 1000, true) });
    // 2,500 up: 5+ px, over the skip size and under the near one: all far shapes.
    expect(plan.trees).toBeGreaterThan(0);
    for (let i = 0; i < plan.draws; i++) expect(plan.list[i * 4 + 1]).toBe(1);
    expect(16 * 866 / 2500).toBeGreaterThan(PLANT_SKIP_PX);
    expect(16 * 866 / 2500).toBeLessThan(PLANT_NEAR_PX);
  });

  it('is cheap: a frame looks at patches, not trees', () => {
    const v = view([2000, 30, -50], [2000, 0, 2000]);
    const plan = new PlantPlan();
    const t0 = workMs();
    for (let i = 0; i < 100; i++) plan.plan(plants, v.planes, { camera: v.eye, ...plantPixels(v.proj, 1000, true) });
    expect((workMs() - t0) / 100).toBeLessThan(2);
  });
});


describe('plants: shapes by distance (placed models with the game\'s own levels of detail)', () => {
  const tile = (): PlantKind => ({
    name: 'tile',
    height: 20,
    lods: [pyramid(20, [1, 0, 0]), pyramid(20, [0, 1, 0]), pyramid(20, [0, 0, 1])],
    lodDistances: [50, 200],
  });

  it('takes the first shape whose distance it is within, the last beyond them all', () => {
    const k = tile();
    expect(pickShape(k, 10, 100, -1)).toBe(0);
    expect(pickShape(k, 100, 100, -1)).toBe(1);
    expect(pickShape(k, 5000, 1, -1)).toBe(2);
  });

  it('changes a shape only well past its edge (no flicker at the edge)', () => {
    const k = tile();
    // Just past 50 while finer: stays; well past: changes.
    expect(pickShape(k, 50 * (1 + LOD_HYSTERESIS / 2), 0, 0)).toBe(0);
    expect(pickShape(k, 50 * (1 + LOD_HYSTERESIS * 2), 0, 0)).toBe(1);
    // Just inside 50 while coarser: stays; well inside: changes.
    expect(pickShape(k, 50 / (1 + LOD_HYSTERESIS / 2), 0, 1)).toBe(1);
    expect(pickShape(k, 50 / (1 + LOD_HYSTERESIS * 2), 0, 1)).toBe(0);
  });

  it('a kind without distances keeps the pixel rule: near shape over PLANT_NEAR_PX', () => {
    const k = kind('tree');
    expect(pickShape(k, 1e9, PLANT_NEAR_PX + 1, -1)).toBe(0);
    expect(pickShape(k, 0, PLANT_NEAR_PX - 1, -1)).toBe(1);
  });

  it('a frame: near tiles fine, far ones coarse; Full as the game, Simplified the coarsest', () => {
    // 64 tiles in a row along +z, 40 apart, one kind each, each its own single placement (unique island tiles).
    const kinds: PlantKind[] = [];
    const trees = new Float32Array(64 * PLANT_FLOATS);
    const kindOf = new Uint16Array(64);
    for (let i = 0; i < 64; i++) {
      kinds.push(tile());
      plantPlacement(trees, i * PLANT_FLOATS, 0, 0, i * 40, 1, 0);
      kindOf[i] = i;
    }
    const p = buildPlants(kinds, trees, kindOf);
    expect(p.entries).toBe(64);
    // A 1080-pixel view 60 degrees high sees distances as they are.
    const v = view([0, 25, 20], [0, 0, 2000]);
    const plan = new PlantPlan();
    const px = plantPixels(v.proj, 1080, true);
    expect(px.focalPx).toBeCloseTo(LOD_REF_FOCAL_PX, 3);
    const shapes = (bias: number) => {
      plan.plan(p, v.planes, { camera: v.eye, ...px, bias });
      const out = new Map<number, number>();
      for (let i = 0; i < plan.draws; i++) for (let j = 0; j < plan.list[i * 4 + 3]; j++) out.set(plan.list[i * 4 + 2] + j, plan.list[i * 4 + 1]);
      return out;
    };
    const game = shapes(1);
    expect(game.get(1)).toBe(0); // 20 away
    expect(game.get(3)).toBe(1); // 100 away
    expect(game.get(20)).toBe(2); // 800 away
    expect(plan.triangles).toBeGreaterThan(0);
    // Full: the game's own distances, never shrunk (the finest shape everywhere drew a War Thunder town's 35M
    // triangles in view through every structure pass); a kind without distances its finest.
    const full = shapes(Infinity);
    expect([...full.entries()]).toEqual([...game.entries()]);
    const simple = shapes(0);
    expect([...simple.values()].every((s) => s === 2)).toBe(true);
    expect(simple.size).toBe(full.size);
    // Twice the detail: the edge at 100 rather than 50, tile 2 (60 away) fine now.
    expect(game.get(2)).toBe(1);
    const sharp = shapes(2);
    expect(sharp.get(2)).toBe(0);
  });

  it('Full: a kind the game gives no distances is drawn in its finest shape however far', () => {
    const k = kind('tree', 10);
    const trees = new Float32Array(PLANT_FLOATS);
    plantPlacement(trees, 0, 0, 0, 1500, 1, 0);
    const p = buildPlants([k], trees, new Uint16Array(1));
    const v = view([0, 25, 0], [0, 0, 2000]);
    const plan = new PlantPlan();
    const px = plantPixels(v.proj, 1080, true);
    const shapesAt = (bias: number) => {
      plan.plan(p, v.planes, { camera: v.eye, ...px, bias });
      const s: number[] = [];
      for (let i = 0; i < plan.draws; i++) for (let j = 0; j < plan.list[i * 4 + 3]; j++) s.push(plan.list[i * 4 + 1]);
      return s;
    };
    // 1,500 away it is under PLANT_NEAR_PX: coarse by the game's rule, finest at Full.
    expect(shapesAt(1)).toEqual([1]);
    expect(shapesAt(Infinity)).toEqual([0]);
  });

  it('Full: a kind whose coarser shapes the extractor simplified (lodSource "simplified") is its finest everywhere', () => {
    // A baked level's structures cut into cells (3DHeat-GameFiles lod-steps): the distances are for Auto, Full is the
    // level as baked, triangle for triangle.
    const k: PlantKind = { ...kind('cell', 10), lodDistances: [50, 400], madeLods: true };
    const trees = new Float32Array(PLANT_FLOATS);
    plantPlacement(trees, 0, 0, 0, 1500, 1, 0);
    const p = buildPlants([k], trees, new Uint16Array(1));
    const v = view([0, 25, 0], [0, 0, 2000]);
    const plan = new PlantPlan();
    const px = plantPixels(v.proj, 1080, true);
    const shapesAt = (bias: number) => {
      plan.plan(p, v.planes, { camera: v.eye, ...px, bias });
      const s: number[] = [];
      for (let i = 0; i < plan.draws; i++) for (let j = 0; j < plan.list[i * 4 + 3]; j++) s.push(plan.list[i * 4 + 1]);
      return s;
    };
    expect(shapesAt(1)).toEqual([k.lods.length - 1]);
    expect(shapesAt(Infinity)).toEqual([0]);
    expect(shapesAt(0)).toEqual([k.lods.length - 1]);
  });

  it('a stand-in last shape (War Thunder\'s tree "glyph"): past the game\'s distance only once small on screen', () => {
    // A 30-unit birch: its own shape to 76 (the game's), then the game draws a picture of it; the file's stand-in
    // is an 18-triangle diamond. Seen at 60-130 m in a 1600x900 page it was drawn as that diamond near the camera.
    const k: PlantKind = { name: 'birch', height: 30, lods: [pyramid(30, [0, 1, 0]), pyramid(30, [0.2, 0.2, 0.2])], lodDistances: [76], standIn: true };
    expect(pickShape(k, 50, 500, -1)).toBe(0);
    expect(pickShape(k, 200, 140, -1)).toBe(0);
    expect(pickShape(k, 5000, PLANT_NEAR_PX - 1, -1)).toBe(1);
    // No flicker at the pixel edge either.
    expect(pickShape(k, 5000, PLANT_NEAR_PX * (1 + LOD_HYSTERESIS / 2), 1)).toBe(1);
    expect(pickShape(k, 5000, PLANT_NEAR_PX * (1 + LOD_HYSTERESIS * 2), 1)).toBe(0);
    expect(pickShape(k, 5000, PLANT_NEAR_PX / (1 + LOD_HYSTERESIS / 2), 0)).toBe(0);
    expect(pickShape(k, 5000, PLANT_NEAR_PX / (1 + LOD_HYSTERESIS * 2), 0)).toBe(1);
    // A kind whose last shape is the game's own keeps the game's distances.
    const game: PlantKind = { ...k, standIn: undefined };
    expect(pickShape(game, 200, 140, -1)).toBe(1);

    // A frame: birches 20 apart along +z from the camera, each its own kind (its own entry), in Full, Automatic (the
    // game's distances) and Simplified.
    const n = 200;
    const trees = new Float32Array(n * PLANT_FLOATS);
    const kindOf = new Uint16Array(n);
    for (let i = 0; i < n; i++) {
      plantPlacement(trees, i * PLANT_FLOATS, 0, 0, 20 + i * 20, 1, 0);
      kindOf[i] = i;
    }
    const p = buildPlants(Array.from({ length: n }, () => k), trees, kindOf);
    const v = view([0, 25, 0], [0, 0, 4000]);
    const plan = new PlantPlan();
    const px = plantPixels(v.proj, 900, true);
    const drawn = (bias: number) => {
      plan.plan(p, v.planes, { camera: v.eye, ...px, bias });
      const near = { real: 0, standIn: 0 };
      let far = 0;
      for (let i = 0; i < plan.draws; i++) {
        const o = i * 4;
        for (let j = 0; j < plan.list[o + 3]; j++) {
          const z = p.instances[(plan.list[o + 2] + j) * PLANT_FLOATS + PLANT_Z];
          const tall = (30 * px.focalPx) / z;
          if (plan.list[o + 1] === 1) {
            if (tall >= PLANT_NEAR_PX * 1.5) near.standIn++;
            else far++;
          } else if (tall >= PLANT_NEAR_PX * 1.5) near.real++;
        }
      }
      return { ...near, far };
    };
    for (const bias of [Infinity, 1]) {
      const d = drawn(bias);
      expect(d.standIn).toBe(0);
      expect(d.real).toBeGreaterThan(20);
      // Far off, small: the stand-in.
      expect(d.far).toBeGreaterThan(0);
    }
    expect(drawn(0).real).toBe(0);
  });

  it('a tilted, stretched placement: its entry box holds every corner of its shape as placed', () => {
    const shape = pyramid(4, [1, 1, 1]);
    const k: PlantKind = { name: 'rock', height: 4, lods: [shape] };
    // Turned 30 degrees about x, stretched 3 x 1 x 0.5, at (10, -2, 7).
    const c = Math.cos(Math.PI / 6);
    const sn = Math.sin(Math.PI / 6);
    const rows = [3, 0, 0, 10, 0, c, -sn * 0.5, -2, 0, sn, c * 0.5, 7];
    const p = buildPlants([k], new Float32Array(rows), new Uint16Array([0]));
    const b = p.entryBox;
    for (let v = 0; v < shape.vertices.length; v += 6) {
      const q = [shape.vertices[v], shape.vertices[v + 1], shape.vertices[v + 2]];
      for (let a = 0; a < 3; a++) {
        const w = rows[a * 4] * q[0] + rows[a * 4 + 1] * q[1] + rows[a * 4 + 2] * q[2] + rows[a * 4 + 3];
        expect(w).toBeGreaterThanOrEqual(b[a] - 1e-4);
        expect(w).toBeLessThanOrEqual(b[3 + a] + 1e-4);
      }
    }
    // Its size as placed: 4 tall (the up axis (0, c, sn) unit long), its reach (sqrt 2, a corner) x 2 x 3 wide: the width.
    expect(p.entryTall[0]).toBeCloseTo(2 * Math.SQRT2 * 3, 4);
  });

  it('a house wider than tall seen from far off is drawn while it covers more than PLANT_SKIP_PX (it was left out by its height)', () => {
    // 6 tall, 20 wide (reach 10): from 1,600 up and 3 km off, its height is under 2 px, its width over.
    const house: PlantKind = { name: 'house', height: 6, reach: 10, lods: [pyramid(6, [1, 1, 1]), pyramid(6, [1, 1, 1])], lodDistances: [1300] };
    const trees = new Float32Array(PLANT_FLOATS);
    plantPlacement(trees, 0, 0, 0, 3000, 1, 0);
    const p = buildPlants([house], trees, new Uint16Array(1));
    expect(p.entryTall[0]).toBeCloseTo(20, 4);
    const v = view([0, 1600, 0], [0, 0, 3000]);
    const px = plantPixels(v.proj, 900, true);
    const d = Math.hypot(1600, 3000);
    expect((6 * px.focalPx) / d).toBeLessThan(PLANT_SKIP_PX);
    const plan = new PlantPlan();
    plan.plan(p, v.planes, { camera: v.eye, ...px, bias: Infinity });
    expect(plan.trees).toBe(1);
  });

  it('an entry big on the map is not left out because its foot is off screen', () => {
    // One wide tile (reach 200) whose foot lies behind the camera's side plane but whose body is in view.
    const wide: PlantKind = { name: 'wide', height: 20, reach: 200, lods: [pyramid(20, [1, 1, 1])] };
    const trees = new Float32Array(PLANT_FLOATS);
    plantPlacement(trees, 0, -150, 0, 300, 1, 0);
    const p = buildPlants([wide], trees, new Uint16Array([0]));
    expect(p.entryBox[0]).toBeLessThanOrEqual(-350);
    expect(p.entryBox[3]).toBeGreaterThanOrEqual(50);
    const v = view([60, 30, 0], [60, 0, 300]);
    const plan = new PlantPlan();
    plan.plan(p, v.planes, { camera: v.eye, ...plantPixels(v.proj, 1000, true) });
    expect(plan.trees).toBe(1);
  });
});

/** A glb: a ground square and `kinds` plants nodes with `per` trees each, in the plants contract. */
export function plantsGlb(kinds: number, per: number, rotation: 'short' | 'float' = 'short', rows?: number[], extras?: Record<string, unknown>): ArrayBuffer {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const views: unknown[] = [];
  const accessors: unknown[] = [];
  const add = (data: ArrayBufferView, acc: Record<string, unknown>): number => {
    length += (4 - (length % 4)) % 4;
    const pad = length - chunks.reduce((a, c) => a + c.length, 0);
    if (pad) chunks.push(new Uint8Array(pad));
    chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    views.push({ buffer: 0, byteOffset: length, byteLength: data.byteLength });
    length += data.byteLength;
    accessors.push({ bufferView: views.length - 1, ...acc });
    return accessors.length - 1;
  };
  const ground = add(new Float32Array([0, 0, 0, 100, 0, 0, 100, 0, 100, 0, 0, 100]), { componentType: 5126, count: 4, type: 'VEC3' });
  const gi = add(new Uint16Array([0, 2, 1, 0, 3, 2]), { componentType: 5123, count: 6, type: 'SCALAR' });
  const meshes: unknown[] = [{ name: 'ground', primitives: [{ attributes: { POSITION: ground }, indices: gi }] }];
  const nodes: unknown[] = [{ name: 'ground:test', mesh: 0 }];
  const shape = (h: number) => {
    const s = pyramid(h, [0.1, 0.5, 0.1]);
    const pos = new Float32Array(15);
    const nrm = new Float32Array(15);
    for (let i = 0; i < 5; i++) {
      pos.set(s.vertices.subarray(i * 6, i * 6 + 3), i * 3);
      nrm.set(s.vertices.subarray(i * 6 + 3, i * 6 + 6), i * 3);
    }
    const col = new Uint8Array(20).map((_, i) => [25, 128, 25, 255][i % 4]);
    const P = add(pos, { componentType: 5126, count: 5, type: 'VEC3', min: [-1, 0, -1], max: [1, h, 1] });
    const N = add(nrm, { componentType: 5126, count: 5, type: 'VEC3' });
    const C = add(col, { componentType: 5121, normalized: true, count: 5, type: 'VEC4' });
    const I = add(new Uint16Array(s.indices), { componentType: 5123, count: 12, type: 'SCALAR' });
    meshes.push({ primitives: [{ attributes: { POSITION: P, NORMAL: N, COLOR_0: C }, indices: I, mode: 4 }] });
    return meshes.length - 1;
  };
  for (let k = 0; k < kinds; k++) {
    const near = shape(8);
    const far = shape(8);
    const t = new Float32Array(per * 3);
    const r = rotation === 'short' ? new Int16Array(per * 4) : new Float32Array(per * 4);
    const sc = new Float32Array(per * 3);
    for (let i = 0; i < per; i++) {
      t.set([(i % 10) * 10 + 5, 1, Math.floor(i / 10) * 10 + 5 + k], i * 3);
      const a = (i / per) * Math.PI;
      const q = [0, Math.sin(a / 2), 0, Math.cos(a / 2)];
      for (let c = 0; c < 4; c++) r[i * 4 + c] = rotation === 'short' ? Math.round(q[c] * 32767) : q[c];
      sc.fill(0.5 + k * 0.5, i * 3, i * 3 + 3);
    }
    const T = add(t, { componentType: 5126, count: per, type: 'VEC3' });
    const R = add(r, rotation === 'short' ? { componentType: 5122, normalized: true, count: per, type: 'VEC4' } : { componentType: 5126, count: per, type: 'VEC4' });
    const S = add(sc, { componentType: 5126, count: per, type: 'VEC3' });
    const attributes: Record<string, number> = { TRANSLATION: T, ROTATION: R, SCALE: S };
    // Every placement's exact rows (12 numbers) where asked for.
    if (rows)
      for (let k3 = 0; k3 < 3; k3++) {
        const row = new Float32Array(per * 4);
        for (let i = 0; i < per; i++) row.set(rows.slice(k3 * 4, k3 * 4 + 4), i * 4);
        attributes[`_ROW${k3}`] = add(row, { componentType: 5126, count: per, type: 'VEC4' });
      }
    nodes.push({
      name: `plants:test kind${k}`,
      mesh: near,
      extensions: { EXT_mesh_gpu_instancing: { attributes } },
      extras: { kind: `kind${k}`, lods: [far], height: 8, ...extras },
    });
  }
  length += (4 - (length % 4)) % 4;
  const bin = new Uint8Array(length);
  let o = 0;
  for (const c of chunks) {
    bin.set(c, o);
    o += c.length;
  }
  const json = JSON.stringify({
    asset: { version: '2.0' },
    extensionsUsed: ['EXT_mesh_gpu_instancing'],
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: length }],
  });
  let jb = new TextEncoder().encode(json);
  const jl = Math.ceil(jb.length / 4) * 4;
  const jp = new Uint8Array(jl).fill(0x20);
  jp.set(jb);
  jb = jp;
  const total = 12 + 8 + jl + 8 + length;
  const out = new ArrayBuffer(total);
  const dv = new DataView(out);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jl, true);
  dv.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(out, 20, jl).set(jb);
  dv.setUint32(20 + jl, length, true);
  dv.setUint32(24 + jl, 0x004e4942, true);
  new Uint8Array(out, 28 + jl, length).set(bin);
  return out;
}

describe('plants: the file', () => {
  it('reads EXT_mesh_gpu_instancing nodes as plants, never as triangles', () => {
    const raw = parseGlb(plantsGlb(2, 50));
    // Only the ground's two triangles: no tree at the origin, none melted into the level.
    expect(raw.triangles).toBe(2);
    expect(raw.parts.map((p) => p.name)).toEqual(['ground:test']);
    const p = raw.plants!;
    expect(p.count).toBe(100);
    expect(p.kinds.map((k) => k.name)).toEqual(['kind0', 'kind1']);
    expect(p.kinds[0].height).toBeCloseTo(8);
    expect(p.kinds[0].lods.length).toBe(2);
    expect(p.kinds[0].lods[1]).not.toBe(p.kinds[0].lods[0]);
    expect(p.kinds[0].lodDistances).toBeNull();
    // Colours from COLOR_0 (normalised bytes), sizes and turns from the instance attributes.
    expect(p.kinds[0].lods[0].colours[1]).toBeCloseTo(128 / 255, 2);
    const sizes = new Set<number>();
    let maxTurn = 0;
    for (let i = 0; i < p.count; i++) {
      const o = i * PLANT_FLOATS;
      const size = p.instances[o + 5];
      sizes.add(size);
      maxTurn = Math.max(maxTurn, Math.atan2(p.instances[o + 2], p.instances[o]));
      expect(p.instances[o + PLANT_Y]).toBe(1);
    }
    expect([...sizes].sort()).toEqual([0.5, 1]);
    expect(maxTurn).toBeGreaterThan(3);
    expect(maxTurn).toBeLessThan(Math.PI + 0.01);
  });

  it('a kind whose file names its last shape a stand-in ("glyph") knows it; one without the names does not', () => {
    const named = parseGlb(plantsGlb(1, 4, 'short', undefined, { levels: ['lod0', 'glyph'], lodDistances: [76] })).plants!;
    expect(named.kinds[0].standIn).toBe(true);
    expect(named.kinds[0].lodDistances).toEqual([76]);
    expect(parseGlb(plantsGlb(1, 4, 'short', undefined, { levels: ['lod0', 'lod1'], lodDistances: [76] })).plants!.kinds[0].standIn).toBeUndefined();
    expect(parseGlb(plantsGlb(1, 4, 'short', undefined, { lodDistances: [76] })).plants!.kinds[0].standIn).toBeUndefined();
  });

  it('takes float rotations as well', () => {
    const p = parseGlb(plantsGlb(1, 10, 'float')).plants!;
    expect(p.count).toBe(10);
    // The 10th tree turned by 0.9 pi.
    const turns = Array.from({ length: 10 }, (_, i) => Math.atan2(p.instances[i * PLANT_FLOATS + 2], p.instances[i * PLANT_FLOATS])).sort((a, b) => a - b);
    expect(turns[9]).toBeCloseTo(0.9 * Math.PI, 3);
  });

  it('takes the exact rows of a placement over its turn and size (a tile stretched along the world axes)', () => {
    // Turned a quarter, then stretched twice along the world's x: no T * R * S says it.
    const rows = [0, 0, 2, 7, 0, 1, 0, 1, -1, 0, 0, 9];
    const p = parseGlb(plantsGlb(1, 4, 'float', rows)).plants!;
    expect(p.count).toBe(4);
    for (let i = 0; i < 4; i++) expect(Array.from(p.instances.subarray(i * PLANT_FLOATS, (i + 1) * PLANT_FLOATS))).toEqual(rows);
  });

  it('a file without plants has none', () => {
    expect(parseGlb(plantsGlb(0, 0)).plants).toBeUndefined();
  });

  it("the loader measures each kind once: the page's first plan goes over no vertex", () => {
    const p = parseGlb(plantsGlb(2, 8)).plants!;
    expect(p.extents).toHaveLength(p.kinds.length * 3);
    p.kinds.forEach((k, n) => {
      const e = shapeExtent(k.lods[0]);
      expect(Array.from(p.extents!.subarray(n * 3, n * 3 + 3))).toEqual([Math.max(k.height, e.top), Math.min(k.low ?? 0, e.low, 0), Math.max(k.reach ?? 0, e.reach)]);
    });
    const plan = (q: typeof p) => {
      const out = new PlantPlan();
      out.plan(q, new Float32Array(24), { camera: [50, 10, 50], focalPx: 800, orthoPx: 0 });
      return Array.from(out.list.subarray(0, out.draws * 4));
    };
    const want = plan({ ...p, extents: undefined, entryBox: p.entryBox.slice() });
    for (const s of p.kinds.flatMap((k) => k.lods)) {
      Object.defineProperty(s, 'vertices', {
        get() {
          throw new Error('a vertex read on the page');
        },
      });
    }
    expect(want.length).toBeGreaterThan(0);
    expect(plan(p)).toEqual(want);
  });
});
