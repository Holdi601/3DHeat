import { describe, expect, it } from 'vitest';
import { parseGlb } from '../data/modelParse';
import { frustumPlanes } from './worldTiles';
import {
  buildPlants,
  morton,
  PLANT_FLOATS,
  PLANT_NEAR_PX,
  PLANT_SKIP_PX,
  PlantPlan,
  plantBytes,
  plantGrid,
  plantPixels,
  plantShapes,
  type PlantKind,
  type PlantShape,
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
  return { name, height: h, near, far: pyramid(h, [0.2, 0.4, 0.2]) };
}

/** `n` trees on a grid over [0, size) in x and z, alternating between `kinds` kinds. */
function forest(n: number, size: number, kinds: number): { trees: Float32Array; kindOf: Uint16Array } {
  const side = Math.ceil(Math.sqrt(n));
  const trees = new Float32Array(n * PLANT_FLOATS);
  const kindOf = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * PLANT_FLOATS;
    trees[o] = ((i % side) + 0.5) * (size / side);
    trees[o + 1] = 0;
    trees[o + 2] = (Math.floor(i / side) + 0.5) * (size / side);
    trees[o + 3] = 1;
    trees[o + 4] = i * 0.1;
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
    // Each kind's runs add up to its trees, and every tree lies inside its patch's square.
    for (let k = 0; k < 3; k++) {
      const s = p.starts;
      expect(s[k * (P + 1) + P] - s[k * (P + 1)]).toBe(kindOf.filter((x) => x === k).length);
      for (let code = 0; code < P; code++) {
        for (let i = s[k * (P + 1) + code]; i < s[k * (P + 1) + code + 1]; i++) {
          const x = p.instances[i * PLANT_FLOATS];
          const z = p.instances[i * PLANT_FLOATS + 2];
          const ix = Math.floor((x - p.minX) / p.cell);
          const iz = Math.floor((z - p.minZ) / p.cell);
          expect(morton(ix, iz)).toBe(code);
        }
      }
    }
    // The same trees as given (sums of the turns are kept whatever the order).
    let a = 0;
    let b = 0;
    for (let i = 0; i < p.count; i++) {
      a += trees[i * PLANT_FLOATS + 4];
      b += p.instances[i * PLANT_FLOATS + 4];
    }
    expect(b).toBeCloseTo(a, 0);
    expect(plantBytes(p)).toBeGreaterThan(p.instances.byteLength);
  });

  it('the shapes share one buffer, each kind pointing at its near and far shape', () => {
    const { trees, kindOf } = forest(100, 100, 2);
    const k0 = kind('a');
    const p = buildPlants([k0, { ...kind('b'), far: kind('b').near }], trees, kindOf);
    const s = plantShapes(p);
    expect(s.spans.length).toBe(8);
    expect(s.spans[1]).toBe(12);
    // Indices of a later shape are offset past the vertices before it.
    expect(Math.max(...s.indices.subarray(s.spans[2], s.spans[2] + s.spans[3]))).toBeGreaterThan(4);
    expect(s.indices.length).toBe(12 * 4);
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
      const P = plants.grid * plants.grid;
      expect(first).toBeGreaterThanOrEqual(plants.starts[k * (P + 1)]);
      expect(first + n).toBeLessThanOrEqual(plants.starts[k * (P + 1) + P]);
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
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) plan.plan(plants, v.planes, { camera: v.eye, ...plantPixels(v.proj, 1000, true) });
    expect((performance.now() - t0) / 100).toBeLessThan(2);
  });
});

/** A glb: a ground square and `kinds` plants nodes with `per` trees each, in the plants contract. */
export function plantsGlb(kinds: number, per: number, rotation: 'short' | 'float' = 'short'): ArrayBuffer {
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
    nodes.push({
      name: `plants:test kind${k}`,
      mesh: near,
      extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: T, ROTATION: R, SCALE: S } } },
      extras: { kind: `kind${k}`, lods: [far], height: 8 },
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
    expect(p.kinds[0].far).not.toBe(p.kinds[0].near);
    // Colours from COLOR_0 (normalised bytes), sizes and turns from the instance attributes.
    expect(p.kinds[0].near.colours[1]).toBeCloseTo(128 / 255, 2);
    const sizes = new Set<number>();
    let maxTurn = 0;
    for (let i = 0; i < p.count; i++) {
      sizes.add(p.instances[i * PLANT_FLOATS + 3]);
      maxTurn = Math.max(maxTurn, p.instances[i * PLANT_FLOATS + 4]);
      expect(p.instances[i * PLANT_FLOATS + 1]).toBe(1);
    }
    expect([...sizes].sort()).toEqual([0.5, 1]);
    expect(maxTurn).toBeGreaterThan(3);
    expect(maxTurn).toBeLessThan(Math.PI + 0.01);
  });

  it('takes float rotations as well', () => {
    const p = parseGlb(plantsGlb(1, 10, 'float')).plants!;
    expect(p.count).toBe(10);
    // The 10th tree turned by 0.9 pi.
    const turns = Array.from({ length: 10 }, (_, i) => p.instances[i * PLANT_FLOATS + 4]).sort((a, b) => a - b);
    expect(turns[9]).toBeCloseTo(0.9 * Math.PI, 3);
  });

  it('a file without plants has none', () => {
    expect(parseGlb(plantsGlb(0, 0)).plants).toBeUndefined();
  });
});
