/**
 * Placed (instanced) structures behave as baked ones: the first look, the level's box, a level turned or moved, its
 * textures swapped, the library's copy. All on the made-up town (`tools/make-town-level.mjs`).
 */
import { describe, expect, it } from 'vitest';
import { townLevel } from '../../tools/make-town-level.mjs';
import type { LoadedModel } from '../data/modelLoader';
import { copyPlants } from '../data/levelLibrary';
import { PAYLOAD_FIELDS } from '../data/levelDb';
import { parseGlb } from '../data/modelParse';
import { turnedLevel } from '../state/levelFit';
import { modelLevelFrom } from '../ui/panels/LevelPanel';
import { surfacedLevel } from '../ui/panels/levelSurfaces';
import { movedPlants } from '../ui/worldPlacement';
import { levelStructureTriangles, plantStructuresColoured, structureDraw, type ModelLevel } from './level';
import { onlyIndicesChanged, onlyTexturesChanged } from './levelIndices';
import { placedSurfaceSteps } from './placedFlat.testkit';
import { distinctShapes, plantKindOf, PLANT_FLOATS, PLANT_X, PLANT_Y, PLANT_Z, type LevelPlants } from './plants';

const town = (o: Parameters<typeof townLevel>[0] = {}) => {
  const b = townLevel({ houses: 16, trees: 20, fences: 8, size: 200, ...o });
  return parseGlb(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
};

/** The town as the panel makes a level of it, its images left out (the atlas needs a canvas). */
const asLevel = (o: Parameters<typeof townLevel>[0] = {}, over: Partial<LoadedModel> = {}): ModelLevel => {
  const raw = town(o);
  return modelLevelFrom('town', {
    vertices: raw.vertices,
    colours: raw.colours ?? null,
    uvs: null,
    atlas: null,
    indices: raw.indices,
    structureIndices: new Uint32Array(0),
    structureEdges: new Uint32Array(0),
    waterIndices: new Uint32Array(0),
    triangles: raw.indices.length / 3,
    structureTriangles: 0,
    waterTriangles: 0,
    sourceTriangles: raw.indices.length / 3,
    sourceStructureTriangles: 0,
    error: 0,
    partNames: [],
    partClasses: [],
    partReasons: [],
    bounds: raw.bounds,
    groundBand: { minY: 0, maxY: 1 },
    plants: raw.plants,
    ...over,
  } as LoadedModel);
};

const run = <T>(g: Generator<unknown, T, unknown>): T => {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
};

/** To 2 cm, ties the same way on both sides of zero. */
const near = (v: number): string => ((Math.sign(v) * Math.round(Math.abs(v) * 50 + 1e-3)) / 50 || 0).toFixed(2);

/** Every placed corner of the structures in the world, sorted: the same set whatever order the trees lie in. */
const corners = (l: ModelLevel): string[] => {
  const s = run(placedSurfaceSteps(l));
  const out: string[] = [];
  for (let i = l.vertices.length; i < s.vertices.length; i += 6) out.push([0, 1, 2].map((k) => near(s.vertices[i + k])).join(' '));
  return out.sort();
};

describe('the first look of a level whose buildings are placed', () => {
  it('very many untextured ones are the quiet grey of a baked level, not cyan shells', () => {
    // 16,000 houses of 42 triangles: past `WIRE_OFF_ABOVE_TRIANGLES`.
    const l = asLevel({ plain: true, houses: 16_000, size: 4000 });
    expect(levelStructureTriangles(l)).toBeGreaterThan(300_000);
    const d = structureDraw(l);
    expect(Math.max(...d.tint) - Math.min(...d.tint)).toBeLessThan(0.2);
    expect(l.showStructureWire).toBe(false);
    expect(l.groundWireOpacity).toBe(0);
  });

  it('a few keep the shell of a few boxes; the stand-in grey of a file without colours is not a colour', () => {
    const l = asLevel({ plain: true });
    expect(plantStructuresColoured(l.plants)).toBe(false);
    expect(l.structureColours).toBe(false);
    expect(structureDraw(l).tint[2] - structureDraw(l).tint[0]).toBeGreaterThan(0.5);
  });

  it('ones painted by the file count as painted buildings, drawn in their colours when solid', () => {
    const l = asLevel();
    expect(l.structureColours).toBe(true);
    expect(structureDraw({ ...l, structureTexture: true, structureOpacity: 1 }).textured).toBe(true);
  });
});

describe('the box of a level', () => {
  it('holds the placed buildings', () => {
    // The hall is 11 high; the houses at most 10 x 1.1: the ground alone is flat.
    expect(town().bounds.maxY).toBeGreaterThan(9);
    const only = town({ ownLevel: false });
    expect(only.vertices.length).toBe(0);
    expect(only.indices.length).toBe(0);
    expect(only.plants!.count).toBe(44);
    expect(only.bounds.maxY).toBeGreaterThan(8);
    expect(only.bounds.minX).toBeGreaterThan(-120);
    expect(only.bounds.maxX).toBeLessThan(120);
  });
});

describe('a level turned, sized or moved takes its placed things along', () => {
  it('turned: every corner has its z the other way, and turned back it is where it was', () => {
    const l = asLevel();
    const t = turnedLevel(l, { turn: true, scale: 1 });
    const mirrored = corners(l).map((c) => c.split(' ').map(Number)).map(([x, y, z]) => [x, y, -z || 0].map((v) => v.toFixed(2)).join(' ')).sort();
    expect(corners(t)).toEqual(mirrored);
    expect(corners(turnedLevel(t, { turn: true, scale: 1 }))).toEqual(corners(l));
    // The level on screen keeps its own arrays, and the trees their kinds.
    expect(t.plants!.instances).not.toBe(l.plants!.instances);
    const per = (p: LevelPlants) => p.kinds.map((_, k) => plantKindOf(p).filter((x) => x === k).length);
    expect(per(t.plants!)).toEqual(per(l.plants!));
  });

  it('at its true size: places, sizes and switch distances', () => {
    const l = asLevel();
    const t = turnedLevel(l, { turn: false, scale: 0.01 });
    const house = t.plants!.kinds.find((k) => k.name === 'house')!;
    expect(house.lodDistances).toEqual([0.9, 2.6]);
    expect(Math.max(...t.plants!.entryBox)).toBeCloseTo(Math.max(...l.plants!.entryBox) * 0.01, 4);
  });

  it('moved under other data: each foot by the move, turned as the map turns', () => {
    const p = town().plants!;
    // A quarter turn about the origin and 1,000 east.
    const m = movedPlants(p, (x, y, z) => ({ x: -z + 1000, y: y + 2, z: x }));
    const feet = (q: LevelPlants) => Array.from({ length: q.count }, (_, i) => [PLANT_X, PLANT_Y, PLANT_Z].map((k) => q.instances[i * PLANT_FLOATS + k]));
    const want = feet(p).map(([x, y, z]) => [-z + 1000, y + 2, x].map((v) => v.toFixed(2)).join(' ')).sort();
    expect(feet(m).map((f) => f.map((v) => v.toFixed(2)).join(' ')).sort()).toEqual(want);
    // Sizes stay: a column of the rows is as long as before.
    const long = (q: LevelPlants) => Array.from({ length: q.count }, (_, i) => Math.hypot(q.instances[i * 12], q.instances[i * 12 + 4], q.instances[i * 12 + 8]).toFixed(3)).sort();
    expect(long(m)).toEqual(long(p));
  });
});

describe('surface maps (new textures on the level drawn)', () => {
  const textured = (l: ModelLevel, tag: string, rects: number[]): ModelLevel => ({
    ...l,
    atlas: new Blob([tag]),
    surface: tag === 'new' ? new Blob(['maps']) : null,
    plants: { ...l.plants!, tileRects: Float32Array.from(rects) },
  });

  it('reach the placed structures: the tiles their shapes draw from move with the atlas, nothing else goes up again', async () => {
    const base = asLevel();
    const drawn = textured(base, 'old', [0, 0, 0.5, 0.5]);
    const again = textured(asLevel(), 'new', [0.25, 0, 0.25, 0.25]);
    const patch = (await surfacedLevel(drawn, again))!;
    expect(patch).not.toBeNull();
    expect(Array.from(patch.plants!.tileRects!)).toEqual([0.25, 0, 0.25, 0.25]);
    expect(patch.plants!.instances).toBe(drawn.plants!.instances);
    const now = { ...drawn, ...patch };
    expect(onlyTexturesChanged(drawn, now)).toBe(true);
    expect(onlyIndicesChanged(drawn, now)).toBe(false);
  });

  it('a level whose placed shapes changed is swapped whole', async () => {
    const drawn = textured(asLevel(), 'old', [0, 0, 1, 1]);
    const again = textured(asLevel(), 'new', [0, 0, 1, 1]);
    const shape = again.plants!.kinds[1].lods[0];
    shape.uvs = shape.uvs!.map((u) => u + 0.1);
    expect(await surfacedLevel(drawn, again)).toBeNull();
    const fewer = textured(asLevel({ houses: 9 }), 'new', [0, 0, 1, 1]);
    expect(await surfacedLevel(drawn, fewer)).toBeNull();
    expect(onlyIndicesChanged(drawn, { ...fewer, vertices: drawn.vertices })).toBe(false);
  });
});

describe('the library keeps placed things', () => {
  it('a copy of its own, every buffer listed once, a shared shape still shared', async () => {
    const p = town().plants!;
    p.tileRects = new Float32Array([0, 0, 1, 1]);
    // The fence has one shape for both its levels (`modelParse.ts`).
    const fence = p.kinds.find((k) => k.name === 'fence')!;
    expect(fence.lods[0]).toBe(fence.lods[1]);
    const buffers: ArrayBuffer[] = [];
    const c = await copyPlants(p, true, buffers);
    expect(new Set(buffers).size).toBe(buffers.length);
    for (const s of distinctShapes(c)) expect(buffers).toContain(s.vertices.buffer);
    expect(distinctShapes(c).length).toBe(distinctShapes(p).length);
    expect(c.instances.buffer).not.toBe(p.instances.buffer);
    // Through the store's own copy: the same level comes back.
    const kept = structuredClone(c, { transfer: buffers });
    const plain = (q: LevelPlants) => ({ ...q, kinds: q.kinds.map((k) => ({ ...k, lods: k.lods.map(({ imageOf: _, ...s }) => s) })) });
    expect(plain(kept)).toEqual(plain(p));
    const again = kept.kinds.find((k) => k.name === 'fence')!;
    expect(again.lods[0]).toBe(again.lods[1]);
  });

  it('without the atlas the texture coordinates stay behind', async () => {
    const c = await copyPlants(town().plants!, false, []);
    expect(distinctShapes(c).every((s) => !s.uvs && !s.tiles)).toBe(true);
  });

  it('a listing leaves them out', () => {
    expect(PAYLOAD_FIELDS).toContain('plants');
    expect(PAYLOAD_FIELDS).toContain('surface');
  });
});
