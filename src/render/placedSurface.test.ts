import { describe, expect, it } from 'vitest';
import { Inspector } from './inspector';
import { placedSurfaceSteps, type ModelLevel } from './level';
import { buildPlants, PLANT_FLOATS, plantPlacement, type PlantShape } from './plants';

/** A pyramid `h` tall on a 2 x 2 base: a stand-in building. */
function pyramid(h: number): PlantShape {
  const p = [
    [-1, 0, -1],
    [1, 0, -1],
    [1, 0, 1],
    [-1, 0, 1],
    [0, h, 0],
  ];
  return {
    vertices: new Float32Array(p.flatMap((v) => [...v, 0, 1, 0])),
    colours: new Float32Array(p.length * 3).fill(0.6),
    indices: new Uint32Array([0, 4, 1, 1, 4, 2, 2, 4, 3, 3, 4, 0]),
  };
}

/** A 100 x 100 ground plate at y 0 and, when `structures`, a house (pyramid 10 tall) at (20, 0, 20) and one turned and twice its size at (60, 5, 60); a tree (a plant, not a structure) at (80, 0, 80). */
function town(structures = true): ModelLevel {
  const trees = new Float32Array(3 * PLANT_FLOATS);
  plantPlacement(trees, 0, 20, 0, 20, 1, 0);
  plantPlacement(trees, PLANT_FLOATS, 60, 5, 60, 2, Math.PI / 4);
  plantPlacement(trees, 2 * PLANT_FLOATS, 80, 0, 80, 1, 0);
  const kindOf = new Uint16Array([0, 0, 1]);
  const plants = buildPlants([{ name: 'house', height: 10, lods: [pyramid(10), pyramid(10)], structure: structures }, { name: 'spruce', height: 30, lods: [pyramid(30), pyramid(30)] }], trees, kindOf);
  const g = [
    [0, 0, 0],
    [100, 0, 0],
    [100, 0, 100],
    [0, 0, 100],
  ];
  return {
    kind: 'model',
    name: 'town.glb',
    vertices: new Float32Array(g.flatMap((v) => [...v, 0, 1, 0])),
    indices: new Uint32Array([0, 2, 1, 0, 3, 2]),
    structureIndices: new Uint32Array(0),
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 100, maxY: 30, maxZ: 100 },
    plants,
  } as unknown as ModelLevel;
}

const run = <T>(g: Generator<unknown, T, unknown>): T => {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
};

describe('placed structures in the level surface (clicks, objectives, labels)', () => {
  it('adds each placed structure in its finest shape after the level own vertices, not the plants', () => {
    const level = town();
    const s = run(placedSurfaceSteps(level));
    expect(s).not.toBe(level);
    expect(Array.from(s.vertices.subarray(0, level.vertices.length))).toEqual(Array.from(level.vertices));
    expect(s.indices).toBe(level.indices);
    // Two houses of 4 triangles each; the tree is not a structure.
    expect(s.structureIndices!.length).toBe(2 * 12);
    expect(s.vertices.length).toBe(level.vertices.length + 2 * 5 * 6);
    const apex = (i: number) => Array.from(s.vertices.subarray(i * 6, i * 6 + 3)).map((x) => +x.toFixed(4));
    const apexes = [];
    for (let i = 4; i < s.vertices.length / 6; i++) if (s.vertices[i * 6 + 1] > 9) apexes.push(apex(i));
    expect(apexes).toEqual(expect.arrayContaining([[20, 10, 20], [60, 25, 60]]));
    // The same level gives the same surface; a level without placed structures is its own.
    expect(run(placedSurfaceSteps(level))).toBe(s);
    const bare = town(false);
    expect(run(placedSurfaceSteps(bare))).toBe(bare);
  });

  it('the objectives meet a placed roof, and the ground under it', () => {
    const inspector = new Inspector();
    inspector.setLevel(town());
    // One small place round the second house: its roof top is at 25.
    const local = run(inspector.localSteps(Float32Array.from([55, 55, 65, 65, 100])));
    expect(local).not.toBeNull();
    const down = { origin: { x: 60, y: 100, z: 60 }, dir: { x: 0, y: -1, z: 0 } };
    expect(inspector.localHit(local!, down, false)?.y).toBeCloseTo(25, 3);
    expect(inspector.localHit(local!, down, true)?.y).toBeCloseTo(0, 3);
  });
});
