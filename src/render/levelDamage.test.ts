import { describe, expect, it } from 'vitest';
import { breakableId, breakableRanges } from '../data/breakables';
import { InstanceBatches } from '../figures/instances';
import { changesBy, parseLevelChanges } from '../world/levelChanges';
import { drawFits, dropsLid, geometryBusy, isHatch, LevelDamage, RIM_ALPHA, RIM_COLOUR } from './levelDamage';
import type { ModelLevel } from './level';
import { cutMesh } from './meshCut';

/** A wall of two triangles in the plane z = `z`, `w` wide and `h` high from (x, 0), as corners. */
function wall(x: number, z: number, w = 2, h = 3): number[] {
  const c = (a: number, b: number) => [x + a, b, z, 0, 0, 1];
  return [c(0, 0), c(w, 0), c(w, h), c(0, 0), c(w, h), c(0, h)].flat();
}

function area(tris: Float32Array): number {
  let sum = 0;
  for (let o = 0; o < tris.length; o += 18) {
    const u = [0, 1, 2].map((k) => tris[o + 6 + k] - tris[o + k]);
    const v = [0, 1, 2].map((k) => tris[o + 12 + k] - tris[o + k]);
    sum += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
  }
  return sum;
}

/** Whether the line through (x, y) along z meets any of the triangles. */
function covered(tris: Float32Array, x: number, y: number): boolean {
  for (let o = 0; o < tris.length; o += 18) {
    const s = [0, 1, 2].map((k) => {
      const a = o + k * 6;
      const b = o + ((k + 1) % 3) * 6;
      return (tris[b] - tris[a]) * (y - tris[a + 1]) - (tris[b + 1] - tris[a + 1]) * (x - tris[a]);
    });
    if (s.every((v) => v >= 0) || s.every((v) => v <= 0)) return true;
  }
  return false;
}

/** A clock that stands still: a loaded PC must not end a step's time early. */
const still = () => 0;

describe('holes cut into a mesh', () => {
  const mesh = { tris: Float32Array.from([...wall(0, 0), ...wall(0, 0.05)]), edges: Float32Array.from([0, 1.5, 0, 2, 1.5, 0]) };

  it('a ball takes its circle out of both faces and nothing else', () => {
    const c = cutMesh(mesh, [{ p: [1, 1.5, 0], r: 0.5 }]);
    expect(covered(c.tris, 1, 1.5)).toBe(false);
    expect(covered(c.tris, 1.6, 1.5)).toBe(true);
    const gone = 12 - area(c.tris);
    expect(gone).toBeGreaterThan(2 * Math.PI * 0.25 * 0.95);
    expect(gone).toBeLessThan(2 * Math.PI * 0.25 * 1.05);
    // The edge through it is cut in two, and the rim is there.
    expect(c.edges.length / 6).toBeGreaterThan(16);
    for (let i = 0; i < c.edges.length; i += 6) expect(Math.hypot((c.edges[i] + c.edges[i + 3]) / 2 - 1, (c.edges[i + 1] + c.edges[i + 4]) / 2 - 1.5)).toBeGreaterThan(0.45);
  });

  it('a bullet goes through a door from the face it struck', () => {
    const c = cutMesh(mesh, [{ p: [1, 1, 0], r: 0.03 }]);
    expect(covered(c.tris, 1.001, 1.001)).toBe(false);
    expect(covered(c.tris, 1.05, 1)).toBe(true);
  });

  it('a box takes a door-sized piece, and a hole beside the mesh changes nothing', () => {
    const axes = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
    const c = cutMesh(mesh, [
      { p: [1, 1, 0], box: [0.5, 1, 0.2], axes },
      { p: [9, 9, 9], r: 1 },
    ]);
    expect(area(c.tris)).toBeCloseTo(12 - 2 * 2, 4);
  });

  it('holes over one another take their area once', () => {
    const once = area(cutMesh(mesh, [{ p: [1, 1.5, 0], r: 0.5 }]).tris);
    const twice = area(cutMesh(mesh, [{ p: [1, 1.5, 0], r: 0.5 }, { p: [1, 1.5, 0], r: 0.5 }]).tris);
    expect(twice).toBeCloseTo(once, 5);
  });
});

/** Three walls side by side, the middle two breakable. */
function level(): ModelLevel {
  const v = [...wall(0, 0), ...wall(3, 0), ...wall(6, 0)];
  const idx = Uint32Array.from({ length: 18 }, (_, i) => i);
  const b = breakableRanges(['structure:r6 Test @1', 'structure:r6 Test @1 breakable 77', 'structure:r6 Test @1 breakable 78'], [
    { indices: new Uint32Array(0), runs: null },
    { indices: idx, runs: Uint32Array.from([0, 2, 1, 4, 2, 6]) },
  ]);
  return {
    kind: 'model',
    name: 'test',
    vertices: Float32Array.from(v),
    indices: new Uint32Array(0),
    structureIndices: idx,
    structureEdges: Uint32Array.from([0, 1, 6, 7, 12, 13]),
    breakables: b,
    triangles: 0,
    sourceTriangles: 0,
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 8, maxY: 3, maxZ: 1 },
    opacity: 1,
    desaturate: 0,
    brightness: 1,
    wireframe: false,
  };
}

const doc = {
  format: 'heat3d-level-changes',
  version: 1,
  rounds: [
    {
      round: 1,
      changes: [
        { t: 5, from: 2, kind: 'fit', id: 0, what: 'wall', slot: '1', p: [4, 0.1, 0], q: [Math.SQRT1_2, 0, 0, Math.SQRT1_2], size: [-1, 0, 1, 2.98], player: 'A' },
        { t: 10, kind: 'hole', p: [4, 0, 1.5], r: 0.5, part: '77' },
        { t: 12, kind: 'hole', p: [4, 0.1, 1.5], r: 0.4, fit: 0 },
        { t: 14, kind: 'hole', p: [4, 0, 1], r: 0.5, part: '999' },
      ],
    },
    { round: 2, changes: [{ t: 40, kind: 'hole', p: [4, 0, 1.5], r: 0.5, part: '77' }] },
  ],
};
const match = {
  rounds: [
    { round: 1, starts_at: 0 },
    { round: 2, starts_at: 30 },
  ],
};

describe('the level changes of a match', () => {
  const c = parseLevelChanges(doc, 'm', match)!;

  it('are read in the viewer axes, by round', () => {
    expect(c.rounds.map((r) => r.start)).toEqual([0, 30]);
    const f = c.rounds[0].fits[0];
    expect(f.p).toEqual([4, 0, -0.1]);
    // Its height goes up.
    expect(f.up.map((v) => Math.round(v * 1e6) / 1e6 + 0)).toEqual([0, 1, 0]);
    expect(c.rounds[0].parts.get('77')![0].p).toEqual([4, 1.5, 0]);
    expect(parseLevelChanges({ format: 'other' }, 'm')).toBeNull();
  });

  it('count what stands and what is open at a time, each round from the start', () => {
    expect(changesBy(c, 4)).toMatchObject({ round: 1, wall: 0, holes: 0 });
    expect(changesBy(c, 13)).toMatchObject({ round: 1, wall: 1, holes: 2, parts: 1 });
    expect(changesBy(c, 31)).toMatchObject({ round: 2, wall: 0, holes: 0 });
  });

  it('a hatch is gone at the first hole that opens it', () => {
    const h = parseLevelChanges({ format: 'heat3d-level-changes', rounds: [{ round: 1, changes: [{ t: 1, kind: 'fit', id: 3, what: 'hatch', p: [0, 0, 3], q: [0, 0, 0, 1], size: [-1, -1, 1, 1] }, { t: 9, kind: 'hole', p: [0, 0, 3], r: 0.7, fit: 3 }] }] }, 'm')!;
    expect(h.rounds[0].fits[0].down).toBe(9);
  });

  it('panels stand from their time, relative to the frame origin', () => {
    const b = new InstanceBatches();
    expect(drawFits(c, 4, b)).toBe(0);
    expect(drawFits(c, 6, b, [1, 0, 0])).toBe(1);
    expect(b.list[0].data[0]).toBe(3);
    const n = b.list[0].mesh.count;
    b.reset();
    drawFits(c, 13, b);
    expect(b.list[0].mesh.count).toBeGreaterThan(n);
    b.reset();
    expect(drawFits(c, 31, b)).toBe(0);
  });
});

describe('a hatch in a floor', () => {
  const box = (x: number, y: number, z: number) => ({ minX: 0, minY: 0, minZ: 0, maxX: x, maxY: y, maxZ: z });
  it('is told from carpets, floor pieces and walls by its size', () => {
    expect(isHatch(box(2.2, 0.4, 2.2))).toBe(true);
    for (const b of [box(2.2, 0.1, 2.3), box(2.2, 0.3, 1.4), box(0.2, 3, 2.2), box(2.2, 3, 2.2), box(9, 0.4, 9)]) expect(isHatch(b)).toBe(false);
  });

  it('drops whole for a charge or a grenade, not for shots and blows', () => {
    const at = { t: 1, p: [0, 0, 0] as [number, number, number] };
    for (const h of [{ box: [0.5, 0.5, 0.45] }, { box: [0.2, 0.2, 0.5] }, { r: 0.7 }]) expect(dropsLid({ ...at, ...h } as never)).toBe(true);
    for (const h of [{ r: 0.03 }, { r: 0.2 }, { box: [0.1, 0.1, 0.1] }]) expect(dropsLid({ ...at, ...h } as never)).toBe(false);
  });

  it('is gone from the charge on, back with the time, and holed by shots', () => {
    // A lid of 2.2 x 0.4 x 2.2: its top and one side.
    const c = (x: number, y: number, z: number) => [x, y, z, 0, 1, 0];
    const lid = [c(0, 0.4, 0), c(2.2, 0.4, 0), c(2.2, 0.4, 2.2), c(0, 0.4, 0), c(2.2, 0.4, 2.2), c(0, 0.4, 2.2), c(0, 0, 0), c(2.2, 0, 0), c(2.2, 0.4, 0)].flat();
    const n = lid.length / 6;
    const l = { ...level(), vertices: Float32Array.from(lid), structureIndices: Uint32Array.from({ length: n }, (_, i) => i), structureEdges: new Uint32Array(0), structureGlass: 0, breakables: { ids: ['5'], ranges: Uint32Array.from([0, 0, n]) } } as unknown as ModelLevel;
    const hole = (t: number, more: object) => ({ t, kind: 'hole', part: '5', p: [1.1, -1.1, 0.4], ...more });
    const ch = parseLevelChanges({ format: 'heat3d-level-changes', rounds: [{ round: 1, changes: [hole(10, { r: 0.1 }), hole(20, { box: [0.5, 0.5, 0.45], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }), hole(30, { r: 0.1 })] }] }, 'm')!;
    const d = new LevelDamage();
    while (d.update(l, ch, 0, false, still));
    const left = () => d.tiles.reduce((s, t) => s + t.structureIndices.length, 0);
    const whole = left();
    d.update(l, ch, 11, false, still);
    expect(left()).toBeGreaterThan(whole);
    d.update(l, ch, 21, false, still);
    expect(left()).toBe(0);
    d.update(l, ch, 31, false, still);
    expect(left()).toBe(0);
    d.update(l, ch, 9, false, still);
    expect(left()).toBe(whole);
  });

  it('has fallen from the shot after which somebody dropped through it, a wall has not', () => {
    const doc = { format: 'heat3d-level-changes', rounds: [{ round: 1, changes: [{ t: 10, r: 0.1 }, { t: 12, r: 0.1 }, { t: 30, r: 0.1 }].map((h) => ({ ...h, kind: 'hole', part: '5', p: [1.1, -1.1, 0.4] })).concat({ t: 12, kind: 'fall', part: '5' } as never) }] };
    const c = parseLevelChanges(doc, 'm')!;
    const lying = [[0, 0.4, 0], [2.2, 0.4, 0], [2.2, 0.4, 2.2], [0, 0, 0], [2.2, 0, 0], [2.2, 0.4, 0]];
    const upright = lying.map(([x, y, z]) => [x, z, y]);
    for (const [corners, open] of [[lying, true], [upright, false]] as const) {
      const l = { ...level(), vertices: Float32Array.from(corners.flatMap((p) => [...p, 0, 1, 0])), structureIndices: Uint32Array.from([0, 1, 2, 3, 4, 5]), structureEdges: new Uint32Array(0), structureGlass: 0, breakables: { ids: ['5'], ranges: Uint32Array.from([0, 0, 6]) } } as unknown as ModelLevel;
      const d = new LevelDamage();
      while (d.update(l, c, 0, false, still));
      const gone = (t: number) => (d.update(l, c, t, false, still), d.tiles.every((x) => !x.structureIndices.length));
      expect([gone(11), gone(12.5), gone(31), gone(11)]).toEqual([false, open, open, false]);
    }
  });
});

describe('the struck parts of the level', () => {
  const c = parseLevelChanges(doc, 'm', match)!;
  /** The middle wall's picture: whether its middle is there. */
  const whole = (d: LevelDamage) => {
    const t = d.tiles[0];
    const tris = new Float32Array(t.structureIndices.length * 6);
    t.structureIndices.forEach((v, i) => tris.set(t.vertices.subarray(v * 6, v * 6 + 6), i * 6));
    return covered(tris, 4, 1.5);
  };

  it('are named by the breakable parts', () => {
    expect(breakableId('ground:r6 Test @1 breakable 77')).toBe('77');
    expect(breakableId('ground:r6 Test @1 plate')).toBeNull();
    expect([...level().breakables!.ranges]).toEqual([0, 6, 12, 1, 12, 18]);
  });

  it('leave the level once and are drawn as they are at the time, both ways', () => {
    const l = level();
    const d = new LevelDamage();
    while (d.update(l, c, 0, false, still));
    const drawn = d.drawn(l) as ModelLevel;
    expect([...drawn.structureIndices!]).toEqual([0, 1, 2, 3, 4, 5, 12, 13, 14, 15, 16, 17]);
    expect([...drawn.structureEdges!]).toEqual([0, 1, 12, 13]);
    expect(d.drawn(l)).toBe(drawn);
    expect(d.tiles.length).toBe(1);
    expect(whole(d)).toBe(true);
    const v = d.version;
    d.update(l, c, 9, false, still);
    expect(d.version).toBe(v);
    d.update(l, c, 11, false, still);
    expect(whole(d)).toBe(false);
    expect(d.version).toBe(v + 1);
    d.update(l, c, 9, false, still);
    expect(whole(d)).toBe(true);
    d.update(l, c, 41, false, still);
    expect(whole(d)).toBe(false);
    d.update(l, c, 35, false, still);
    expect(whole(d)).toBe(true);
    d.update(l, c, null, false, still);
    expect(whole(d)).toBe(true);
    // The look changed with a slider: the same triangles.
    const dim = { ...l, opacity: 0.5 };
    const again = d.drawn(dim) as ModelLevel;
    expect(again.opacity).toBe(0.5);
    expect(again.structureIndices).toBe(drawn.structureIndices);
    d.update(l, null, null, false, still);
    expect(d.drawn(l)).toBe(l);
    expect(d.tiles.length).toBe(0);
  });

  it('carry their edges only while the level draws edges', () => {
    const l = level();
    const d = new LevelDamage();
    while (d.update(l, c, 0, false, still));
    expect(d.tiles[0].structureEdges.length).toBe(2);
    while (d.update({ ...l, showStructureWire: false }, c, 0, false, still));
    expect(d.tiles[0].structureEdges.length).toBe(0);
    expect(whole(d)).toBe(true);
  });

  it('a replaced tile stays until the renderer has sent the new one', () => {
    const l = level();
    const d = new LevelDamage();
    while (d.update(l, c, 0, false, still));
    expect(d.update(l, c, 11, true, still)).toBe(true);
    expect(d.tiles.length).toBe(2);
    d.update(l, c, 11, false, still);
    expect(d.tiles.length).toBe(1);
  });

  it('changing again and again while the renderer sends keeps one old tile, not all', () => {
    const l = level();
    const d = new LevelDamage();
    while (d.update(l, c, 0, false, still));
    for (const t of [11, 9, 11, 9, 11]) d.update(l, c, t, true, still);
    expect(d.tiles.length).toBe(2);
  });

  it('the level keeps its walls until their tiles are on the GPU', () => {
    const l = level();
    const d = new LevelDamage();
    for (let i = 0; i < 20; i++) d.update(l, c, 11, true, still);
    expect(d.tiles.length).toBeGreaterThan(0);
    expect(d.drawn(l)).toBe(l);
    expect(d.rims).toBeNull();
    d.update(l, c, 11, false, still);
    expect(d.drawn(l)).not.toBe(l);
  });

  it('outline the holes of walls and floors, cut by the holes after them', () => {
    const l = level();
    const d = new LevelDamage();
    while (d.update(l, c, 9, false, still));
    expect(d.rims).toBeNull();
    d.update(l, c, 11, false, still);
    const r = d.rims!;
    expect(r.count).toBeGreaterThanOrEqual(20);
    expect(r.data.length).toBe(r.count * 7);
    for (let i = 0; i < r.count; i++) expect(Math.hypot(r.data[i * 7] - 4, r.data[i * 7 + 1] - 1.5)).toBeGreaterThan(0.48);
    expect([...r.data.subarray(3, 6)].map((x) => Math.round(x * 100) / 100)).toEqual([...RIM_COLOUR]);
    // Faint: a wall shot all round is a hint of its holes, not a crust of yellow rings.
    expect(r.data[6]).toBeCloseTo(RIM_ALPHA, 5);
    expect(RIM_ALPHA).toBeLessThanOrEqual(0.5);
    expect(d.rims).toBe(r);
    d.update(l, c, 9, false, still);
    expect(d.rims).toBeNull();
    // A second hole over the first: no line is left inside it.
    const mesh = { tris: Float32Array.from(wall(0, 0)), edges: new Float32Array(0) };
    const one = cutMesh(mesh, [{ p: [1, 1.5, 0], r: 0.4 }]);
    expect(one.edges.length).toBe(0);
    const two = cutMesh(one, [{ p: [1.3, 1.5, 0], r: 0.4 }]);
    const rims = two.rims!;
    expect(rims.length).toBeGreaterThan(one.rims!.length);
    for (let i = 0; i < rims.length; i += 6) {
      const x = (rims[i] + rims[i + 3]) / 2;
      const y = (rims[i + 1] + rims[i + 4]) / 2;
      expect(Math.min(Math.hypot(x - 1, y - 1.5), Math.hypot(x - 1.3, y - 1.5))).toBeGreaterThan(0.33);
    }
  });

  it('a level without breakable parts, or without the struck ones, is left alone', () => {
    const d = new LevelDamage();
    const plain = { ...level(), breakables: null };
    expect(d.update(plain, c, 11, false, still)).toBe(false);
    expect(d.drawn(plain)).toBe(plain);
    const l = level();
    const other = parseLevelChanges({ ...doc, rounds: [{ round: 1, changes: [doc.rounds[0].changes[3]] }] }, 'm')!;
    while (d.update(l, other, 11, false, still));
    expect(d.drawn(l)).toBe(l);
    expect(d.active).toBe(false);
  });
});

describe("what the holes wait for", () => {
  it("is the level's geometry, not a pack's unit models still arriving", () => {
    expect(geometryBusy({ uploadsPending: true, geometryUploading: false })).toBe(false);
    expect(geometryBusy({ uploadsPending: true, geometryUploading: true })).toBe(true);
    // A renderer that does not tell them apart: everything counts.
    expect(geometryBusy({ uploadsPending: true })).toBe(true);
    expect(geometryBusy({})).toBe(false);
  });

  it('leaves out panels standing over a cut level', () => {
    // `drawFits` with `under`: a panel whose foot is above the cut is not drawn.
    const c = { match: 'm', rounds: [{ round: 1, start: 0, end: 100, parts: new Map(), fits: [{ what: 'wall', t: 1, down: Infinity, p: [0, 4, 0], along: [1, 0, 0], up: [0, 1, 0], size: [0, 0, 1, 2], holes: [] }], times: new Float64Array(0) }] } as unknown as Parameters<typeof drawFits>[0];
    const b = new InstanceBatches();
    expect(drawFits(c, 5, b, undefined, 1, 3)).toBe(0);
    expect(drawFits(c, 5, b, undefined, 1, 6)).toBe(1);
    // Its origin at its top, over the cut, its foot under it: a barricade in a window of the floor looked into.
    Object.assign(c.rounds[0].fits[0], { p: [0, 6.5, 0], size: [-0.5, -2.2, 0.5, 0] });
    expect(drawFits(c, 5, b, undefined, 1, 6)).toBe(1);
  });
});
