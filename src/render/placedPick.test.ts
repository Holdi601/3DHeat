/**
 * Placed structures met by rays as placements (`placedPick.ts`): the same hits as the flat surface they were written
 * out into before, for every kind of placement and ray, and levels that flat surface could not hold at all.
 */
import { describe, expect, it } from 'vitest';
import { Inspector } from './inspector';
import type { ModelLevel } from './level';
import { buildLevelIndex, indexArrived, indexToSend, levelIndexBuffers, raycastLevel, runToEnd, surfaceIndexSteps, type LevelIndex } from './levelIndex';
import { raycastSurface, type Ray } from './pick';
import { placedSurfaceSteps } from './placedFlat.testkit';
import { placedGridSteps, placedShapeSteps, raycastPlaced, shapesToIndex } from './placedPick';
import { hidePlants } from './plantHides';
import { buildPlants, PLANT_FLOATS, type LevelPlants, type PlantKind, type PlantShape } from './plants';

/** Numbers that look random and are the same every time. */
function dice(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A dome of `n` x `n` quads over a box of sx, sy, sz, a corner of it at the origin (its middle is not). */
function dome(n: number, sx: number, sy: number, sz: number): PlantShape {
  const v: number[] = [];
  const ids: number[] = [];
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) v.push((i / n) * sx, Math.sin((Math.PI * i) / n) * Math.sin((Math.PI * j) / n) * sy, (j / n) * sz, 0, 1, 0);
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const a = i * (n + 1) + j;
      ids.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1);
    }
  return { vertices: Float32Array.from(v), colours: new Float32Array((n + 1) ** 2 * 3), indices: Uint32Array.from(ids) };
}

const kind = (name: string, shape: PlantShape, structure = true): PlantKind => ({ name, height: 10, lods: [shape, shape], structure }) as PlantKind;

/** `count` placements over `size` x `size`: turned all ways, sized unevenly, some mirrored, some leaning, a few pressed flat. */
function scatter(count: number, size: number, seed: number): Float32Array {
  const r = dice(seed);
  const m = new Float32Array(count * PLANT_FLOATS);
  for (let i = 0; i < count; i++) {
    const [a, b, c] = [r() * 6.3, i % 3 ? 0 : r() - 0.5, i % 5 ? 0 : r() - 0.5];
    const s = [0.3 + r() * 2, 0.3 + r() * 2, 0.3 + r() * 2];
    if (i % 4 === 1) s[0] = -s[0];
    if (i % 41 === 7) s[1] = 0;
    if (i % 53 === 9) for (let k = 0; k < 3; k++) s[k] *= 20;
    const [ca, sa, cb, sb, cc, sc] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(c), Math.sin(c)];
    const rot = [ca * cb, ca * sb * sc - sa * cc, ca * sb * cc + sa * sc, sb * -1, cb * sc, cb * cc, sa * cb, sa * sb * sc + ca * cc, sa * sb * cc - ca * sc];
    for (let row = 0; row < 3; row++) {
      for (let k = 0; k < 3; k++) m[i * 12 + row * 4 + k] = rot[row * 3 + k] * s[k];
      m[i * 12 + row * 4 + 3] = row === 1 ? r() * 20 : r() * size;
    }
  }
  return m;
}

/** A ground, a baked wall, and placed structures of four shapes with trees among them. */
function town(count = 600, size = 400): ModelLevel {
  const shapes = [dome(1, 4, 0, 6), dome(3, 8, 6, 5), dome(12, 20, 12, 14), dome(2, 1, 3, 1)];
  const parts = Uint32Array.from({ length: shapes[2].vertices.length / 6 }, (_, i) => (i % 13 < 6 ? 0 : 2));
  const cell = { ...dome(12, 60, 12, 40), partOf: parts };
  const kinds = [kind('tree', dome(2, 5, 9, 5), false), ...shapes.map((s, i) => kind(`house ${i}`, s)), kind('cell', cell)];
  const of = Uint16Array.from({ length: count }, (_, i) => (i === 0 ? 5 : i % 5));
  const plants = { ...buildPlants(kinds, scatter(count, size, 5), of, Uint32Array.from({ length: count }, (_, i) => (i % 7 === 3 ? 1 : 0))), breakables: ['wall', 'cell part'] };
  const q = [[0, 0, 0], [size, 0, 0], [size, 0, size], [0, 0, size], [100, 0, 100], [300, 0, 100], [300, 30, 100], [100, 30, 100]];
  return {
    kind: 'model',
    name: 'town.glb',
    vertices: Float32Array.from(q.flatMap((p) => [...p, 0, 1, 0])),
    indices: Uint32Array.of(0, 2, 1, 0, 3, 2),
    structureIndices: Uint32Array.of(4, 5, 6, 4, 6, 7),
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: size, maxY: 60, maxZ: size },
    plants,
  } as unknown as ModelLevel;
}

/** Rays of every kind asked for: clicks from far up, along the ground, straight down, along an axis, short segments of their own length. */
function rays(n: number, size: number): { ray: Ray; maxT: number }[] {
  const r = dice(11);
  return Array.from({ length: n }, (_, i) => {
    const o = { x: r() * size * 1.4 - size * 0.2, y: r() * 80, z: r() * size * 1.4 - size * 0.2 };
    const to = { x: r() * size, y: r() * 20, z: r() * size };
    const d = i % 5 === 0 ? { x: 0, y: -1, z: 0 } : i % 5 === 1 ? { x: r() < 0.5 ? 1 : -1, y: 0, z: 0 } : i % 5 === 2 ? { x: 0, y: -0.02, z: r() < 0.5 ? 1 : -1 } : { x: to.x - o.x, y: to.y - o.y, z: to.z - o.z };
    if (i % 5 === 1 || i % 5 === 2) o.y = r() * 15;
    const l = i % 5 === 4 ? 1 : Math.hypot(d.x, d.y, d.z);
    return { ray: { origin: o, dir: { x: d.x / l, y: d.y / l, z: d.z / l } }, maxT: i % 5 === 4 ? 1 : i % 10 === 3 ? 150 : Infinity };
  });
}

/** Every ray against the placements and against the flat surface: the same surface at the same place, or nothing in both. */
function same(level: ModelLevel, index: LevelIndex, accept: ((x: number, y: number, z: number) => boolean) | null = null): number {
  const flat = runToEnd(placedSurfaceSteps(level));
  const before = runToEnd(surfaceIndexSteps(flat));
  const own = level.structureIndices!.length / 3;
  let onPlaced = 0;
  let grazed = 0;
  for (const { ray, maxT } of rays(4000, 400)) {
    const a = raycastSurface(before.main, flat.vertices, ray, maxT, accept);
    const b = raycastLevel(index, ray, maxT, accept);
    const length = Math.hypot(ray.dir.x, ray.dir.y, ray.dir.z);
    if (!a !== !b || (a && b && Math.abs(a.t - b.t) * length > 0.002)) {
      grazed++; // Along an edge by less than a rounding: counted, a handful at most.
      continue;
    }
    if (!a || !b) continue;
    expect(b.set).toBe(a.set);
    expect(b.triangle >= own).toBe(a.set === 1 && a.triangle >= own);
    if (a.triangle < own || a.set !== 1) expect(b.triangle).toBe(a.triangle);
    if (a.set === 1 && a.triangle >= own) onPlaced++;
  }
  expect(grazed).toBeLessThanOrEqual(4);
  return onPlaced;
}

describe('rays on placed structures', () => {
  const level = town();

  it('meet what they met on the flat surface: mirrored, leaning, uneven, huge and pressed placements', () => {
    const index = runToEnd(buildLevelIndex(level));
    expect(index.placed!.index.grids.length).toBeGreaterThan(1);
    expect(index.placed!.index.shapes.length).toBeGreaterThan(0);
    expect(same(level, index)).toBeGreaterThan(1000);
  });

  it('go on through what the view cuts away', () => {
    expect(same(level, runToEnd(buildLevelIndex(level)), (x, y) => y < 8 && x > 90)).toBeGreaterThan(300);
  });

  it('and through what a replay struck: whole placements and parts of a cell', () => {
    const struck = { ...level, plants: hidePlants(level.plants!, new Set([1, 2])) };
    const index = runToEnd(buildLevelIndex(struck));
    const hits = same(struck, index);
    expect(hits).toBeGreaterThan(1000);
    // Without it the same rays differ: the test above would notice.
    const all = runToEnd(buildLevelIndex(level));
    expect(rays(4000, 400).some(({ ray }) => raycastLevel(all, ray)?.t !== raycastLevel(index, ray)?.t)).toBe(true);
  });

  it('the same from the worker: its arrays handed over, nothing sent the page has', () => {
    const p = level.plants!;
    const placed = runToEnd(placedGridSteps(p))!;
    const shapes = shapesToIndex(placed, p).map((s) => s && { vertices: s.vertices.slice(), indices: s.indices.slice() });
    const own = runToEnd(surfaceIndexSteps({ vertices: level.vertices.slice(), indices: level.indices.slice(), structureIndices: level.structureIndices!.slice() }));
    runToEnd(placedShapeSteps(placed, shapes));
    const sent = indexToSend({ ...own, placed: { index: placed, plants: p } });
    const buffers = levelIndexBuffers(sent);
    expect(new Set(buffers).size).toBe(buffers.length);
    const there = structuredClone(sent, { transfer: buffers });
    expect(p.instances.length).toBe(600 * PLANT_FLOATS);
    expect(same(level, indexArrived(there, level))).toBeGreaterThan(1000);
  });

  it('under a few places only: the same floors and ground as the whole index gives', () => {
    const inspector = new Inspector();
    inspector.setLevel(level);
    const local = runToEnd(inspector.localSteps(Float32Array.of(150, 150, 220, 220, Infinity)))!;
    const index = runToEnd(buildLevelIndex(level));
    expect(local.placed!.vertices.length / 18).toBeLessThan(index.placed!.index.grids.length * 1e5);
    let roofs = 0;
    for (let x = 151.3; x < 219; x += 1.7)
      for (let z = 151.1; z < 219; z += 1.9) {
        const down = { origin: { x, y: 500, z }, dir: { x: 0, y: -1, z: 0 } };
        const want = raycastLevel(index, down)!;
        expect(inspector.localHit(local, down, false)!.y).toBeCloseTo(want.point.y, 3);
        expect(inspector.localHit(local, down, true)!.y).toBeCloseTo(0, 6);
        if (want.set === 1) roofs++;
      }
    expect(roofs).toBeGreaterThan(100);
  });
});

describe('a level the flat surface could not hold', () => {
  /** 300,000 houses of 2,601 corners each, ten metres apart: 4.7 * 10^9 numbers written out, more than 2^32. */
  function theatre(): LevelPlants {
    const n = 300_000;
    const side = Math.ceil(Math.sqrt(n));
    const m = new Float32Array(n * PLANT_FLOATS);
    for (let i = 0; i < n; i++) {
      m[i * 12] = m[i * 12 + 5] = m[i * 12 + 10] = 1;
      m[i * 12 + 3] = (i % side) * 10;
      m[i * 12 + 7] = i % 7;
      m[i * 12 + 11] = Math.floor(i / side) * 10;
    }
    return buildPlants([kind('house', dome(50, 8, 6, 8))], m, new Uint16Array(n));
  }

  it('is indexed and answers', () => {
    const p = theatre();
    expect(p.count * p.kinds[0].lods[0].vertices.length).toBeGreaterThan(2 ** 32);
    const index = runToEnd(placedGridSteps(p))!;
    runToEnd(placedShapeSteps(index, shapesToIndex(index, p)));
    // Its size goes by the placements and the shapes, not by their product.
    let bytes = 0;
    for (const b of levelIndexBuffers({ main: index.shapes[0], nav: null, level: { vertices: new Float32Array(0) }, placed: { index, plants: p } })) bytes += b.byteLength;
    expect(bytes).toBeLessThan(8e6);
    const side = Math.ceil(Math.sqrt(p.count));
    for (const i of [0, 12_345, 299_999]) {
      const [x, z] = [(i % side) * 10 + 4, Math.floor(i / side) * 10 + 4];
      const hit = raycastPlaced(index, p, { origin: { x: x + 0.01, y: 900, z: z + 0.02 }, dir: { x: 0, y: -1, z: 0 } })!;
      expect(hit.point.y).toBeCloseTo((i % 7) + 6, 1);
      expect(p.instances[hit.tree * 12 + 3]).toBeCloseTo(x - 4, 3);
    }
    // Between the houses: nothing, along the whole level.
    expect(raycastPlaced(index, p, { origin: { x: 9, y: 0.5, z: -50 }, dir: { x: 0, y: 0, z: 1 } })).toBeNull();
  });
});
