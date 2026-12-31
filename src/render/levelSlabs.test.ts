import { describe, expect, it } from "vitest";
import {
  finish,
  slabPlan,
  splitIndices,
  splitLevel,
  SlabRuns,
  type IndexList,
  type SlabSource,
} from "./levelSlabs";

/** A level of `parts` strips, each a run of vertices with triangles among neighbours; some reach far back. */
function level(vertexCount: number, far: number): SlabSource {
  const vertices = new Float32Array(vertexCount * 6);
  const colours = new Float32Array(vertexCount * 3);
  const uvTiles = new Uint16Array(vertexCount);
  for (let v = 0; v < vertexCount; v++) {
    vertices[v * 6] = v;
    vertices[v * 6 + 1] = v * 2;
    vertices[v * 6 + 2] = -v;
    colours[v * 3] = v / vertexCount;
    uvTiles[v] = v % 7;
  }
  const tris: number[] = [];
  for (let v = 0; v + 2 < vertexCount; v++) tris.push(v, v + 1, v + 2);
  for (let i = 0; i < far; i++)
    tris.push(i * 13, vertexCount - 1 - i * 5, i * 13 + 1);
  const edges: number[] = [];
  for (let v = 0; v + 1 < vertexCount; v += 3) edges.push(v, v + 1);
  edges.push(0, vertexCount - 1);
  const ground = tris.filter((_, i) => Math.floor(i / 3) % 3 !== 0);
  const structure = tris.filter((_, i) => Math.floor(i / 3) % 3 === 0);
  return {
    vertices,
    colours,
    uvs: null,
    uvTiles,
    tileRects: new Float32Array(8),
    indices: new Uint32Array(ground),
    structureIndices: new Uint32Array(structure),
    structureEdges: new Uint32Array(edges),
    waterIndices: new Uint32Array([
      1,
      2,
      3,
      vertexCount - 3,
      vertexCount - 2,
      vertexCount - 1,
    ]),
  };
}

/** A primitive as the x of its corners (the vertex number, `level` puts it there): compared as a sorted list. */
function prims(
  set: Uint32Array,
  per: number,
  x: (i: number) => number,
): string[] {
  const out: string[] = [];
  for (let i = 0; i + per <= set.length; i += per) {
    const c: number[] = [];
    for (let j = 0; j < per; j++) c.push(x(set[i + j]));
    out.push(c.join(","));
  }
  return out.sort();
}

const flat = (s: IndexList): Uint32Array =>
  s instanceof SlabRuns ? s.all() : s;

describe("levelSlabs", () => {
  it("leaves a level that fits in one buffer whole", () => {
    expect(slabPlan(level(100, 2))).toBeNull();
  });

  it("cuts by vertices, or by the biggest index set", () => {
    const l = level(1000, 4);
    const p = slabPlan(l, 24 * 300)!;
    expect(p.count).toBe(4);
    expect(p.slabVerts).toBe(250);
    // 4 bytes an index: ground ~2000 indices > 1000 bytes.
    expect(slabPlan(l, 4 * 1000)!.count).toBeGreaterThanOrEqual(2);
  });

  it("keeps every primitive once, inside its slab, with the same corners", () => {
    const l = level(1000, 6);
    const plan = slabPlan(l, 24 * 256)!;
    let steps = 0;
    const g = splitLevel(
      l,
      plan,
      {
        ground: l.indices,
        structure: l.structureIndices,
        edges: l.structureEdges,
        water: l.waterIndices,
      },
      90,
    );
    let r = g.next();
    while (!r.done) {
      steps++;
      r = g.next();
    }
    expect(steps).toBeGreaterThan(8);
    const split = r.value;
    expect(split.slabs.length).toBe(plan.count);
    expect(split.spill).not.toBeNull();
    const sets: [
      keyof SlabSource &
        ("indices" | "structureIndices" | "structureEdges" | "waterIndices"),
      number,
    ][] = [
      ["indices", 3],
      ["structureIndices", 3],
      ["structureEdges", 2],
      ["waterIndices", 3],
    ];
    for (const [set, per] of sets) {
      const got: string[] = [];
      for (const s of [...split.slabs, split.spill!]) {
        const n = s.vertices.length / 6;
        for (const i of flat(s[set])) expect(i).toBeLessThan(n);
        got.push(...prims(flat(s[set]), per, (i) => s.vertices[i * 6]));
        // The colours and tiles go with the vertices.
        for (let v = 0; v < n; v++) {
          expect(s.colours![v * 3]).toBeCloseTo(s.vertices[v * 6] / 1000);
          expect(s.uvTiles![v]).toBe(s.vertices[v * 6] % 7);
        }
      }
      expect(got.sort()).toEqual(prims(l[set], per, (i) => i));
    }
    // The slabs are views of the level's arrays, not copies.
    expect(split.slabs[1].vertices.buffer).toBe(l.vertices.buffer);
    expect(split.slabs[1].vertices[0]).toBe(plan.slabVerts);
    // Only what reaches across slabs spills.
    expect(split.spill!.indices.length / 3).toBeLessThan(20);
  });

  it("cuts a new simplification with the water kept", () => {
    const l = level(1000, 3);
    const plan = slabPlan(l, 24 * 300)!;
    const first = finish(
      splitLevel(l, plan, {
        ground: l.indices,
        structure: l.structureIndices,
        edges: l.structureEdges,
        water: l.waterIndices,
      }),
    );
    const fewer = l.indices.subarray(0, 300);
    const next = finish(
      splitIndices(
        l,
        plan,
        {
          ground: fewer,
          structure: new Uint32Array(0),
          edges: new Uint32Array(0),
        },
        first.water,
      ),
    );
    const got = [...next.slabs, ...(next.spill ? [next.spill] : [])].flatMap(
      (s) => prims(flat(s.indices), 3, (i) => s.vertices[i * 6]),
    );
    expect(got.sort()).toEqual(prims(fewer, 3, (i) => i));
    const water = [...next.slabs, ...(next.spill ? [next.spill] : [])].flatMap(
      (s) => prims(s.waterIndices, 3, (i) => s.vertices[i * 6]),
    );
    expect(water.sort()).toEqual(prims(l.waterIndices, 3, (i) => i));
  });

  it("spills a corner past the last vertex instead of failing", () => {
    const l = level(1000, 0);
    l.indices = new Uint32Array([0, 1, 2, 5000, 1, 2]);
    const plan = slabPlan(l, 24 * 300)!;
    const s = finish(
      splitLevel(l, plan, {
        ground: l.indices,
        structure: l.structureIndices,
        edges: l.structureEdges,
        water: l.waterIndices,
      }),
    );
    expect(s.slabs[0].indices.length).toBe(3);
    expect(s.spill!.indices.length).toBe(3);
  });

  it("leaves the slabs' triangles in the level's own lists, whatever the slice they are written in", () => {
    const l = level(1000, 6);
    const plan = slabPlan(l, 24 * 256)!;
    const s = finish(
      splitLevel(l, plan, {
        ground: l.indices,
        structure: l.structureIndices,
        edges: l.structureEdges,
        water: l.waterIndices,
      }),
    );
    for (const [k, slab] of s.slabs.entries()) {
      const runs = slab.indices as SlabRuns;
      expect(runs).toBeInstanceOf(SlabRuns);
      const want: number[] = [];
      const lo = k * plan.slabVerts;
      for (let i = 0; i < l.indices.length; i += 3) {
        const t = [...l.indices.subarray(i, i + 3)];
        if (t.every((v) => v >= lo && v < lo + plan.slabVerts))
          want.push(...t.map((v) => v - lo));
      }
      expect(runs.length).toBe(want.length);
      expect(runs.byteLength).toBe(want.length * 4);
      for (const size of [1, 7, 100, 5000]) {
        const got: number[] = [];
        for (let at = 0; at < runs.length; at += size) {
          const out = new Uint32Array(Math.min(size, runs.length - at));
          runs.write(at, out);
          got.push(...out);
        }
        expect(got).toEqual(want);
      }
      // From anywhere again.
      const some = new Uint32Array(5);
      runs.write(11, some);
      expect([...some]).toEqual(want.slice(11, 16));
    }
  });

  it("cuts out a set that jumps between the slabs with every triangle", () => {
    const n = 300_000;
    const l = level(1200, 0);
    const plan = slabPlan(l, 24 * 600)!;
    const jumping = new Uint32Array(n * 3);
    for (let t = 0; t < n; t++)
      jumping.set([0, 1, 2].map((c) => (t % 2) * 600 + (t % 500) + c), t * 3);
    const s = finish(
      splitLevel(l, plan, {
        ground: jumping,
        structure: l.structureIndices,
        edges: l.structureEdges,
        water: l.waterIndices,
      }),
    );
    expect(s.slabs[0].indices).toBeInstanceOf(Uint32Array);
    expect(s.slabs[0].indices.length + s.slabs[1].indices.length).toBe(n * 3);
    expect([...flat(s.slabs[1].indices).subarray(0, 3)]).toEqual([1, 2, 3]);
  });
});
