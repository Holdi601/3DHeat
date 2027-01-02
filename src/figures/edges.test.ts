import { describe, expect, it } from "vitest";
import { workMs } from "../../tools/work-ms.mjs";
import { CATALOG } from "./catalog";
import { EDGE_AT, MESH_STRIDE, markEdges, meshOf } from "./instances";
import { finish, newKit, type Template } from "./kit";
import { Mesh } from "./mesh";

/** A unit cube's twelve flat-shaded triangles in mesh layout (normal per face), as the figures' boxes are built. */
function cube(): Float32Array {
  const faces: [number[], number[][]][] = [
    [
      [1, 0, 0],
      [
        [1, 0, 0],
        [1, 1, 0],
        [1, 1, 1],
        [1, 0, 1],
      ],
    ],
    [
      [-1, 0, 0],
      [
        [0, 0, 0],
        [0, 0, 1],
        [0, 1, 1],
        [0, 1, 0],
      ],
    ],
    [
      [0, 1, 0],
      [
        [0, 1, 0],
        [0, 1, 1],
        [1, 1, 1],
        [1, 1, 0],
      ],
    ],
    [
      [0, -1, 0],
      [
        [0, 0, 0],
        [1, 0, 0],
        [1, 0, 1],
        [0, 0, 1],
      ],
    ],
    [
      [0, 0, 1],
      [
        [0, 0, 1],
        [1, 0, 1],
        [1, 1, 1],
        [0, 1, 1],
      ],
    ],
    [
      [0, 0, -1],
      [
        [0, 0, 0],
        [0, 1, 0],
        [1, 1, 0],
        [1, 0, 0],
      ],
    ],
  ];
  const out = new Float32Array(36 * MESH_STRIDE);
  let v = 0;
  for (const [n, q] of faces) {
    for (const k of [0, 1, 2, 0, 2, 3]) {
      out.set(q[k], v * MESH_STRIDE);
      out.set([0.5, 0.5, 0.5, 1], v * MESH_STRIDE + 3);
      out.set(n, v * MESH_STRIDE + 7);
      v++;
    }
  }
  return out;
}

/** Whether side j (facing corner j) of triangle t is marked a feature. */
function feature(d: Float32Array, t: number, j: number): boolean {
  const code = d[t * 3 * MESH_STRIDE + EDGE_AT];
  if (code === 0) return false;
  const mask = Math.floor((code - 1) / 3);
  return (mask & (1 << j)) === 0;
}

describe("feature edges", () => {
  it("outlines a box's twelve edges and not its faces' diagonals", () => {
    const d = cube();
    markEdges(d, 36);
    let n = 0;
    for (let t = 0; t < 12; t++)
      for (let j = 0; j < 3; j++) if (feature(d, t, j)) n++;
    // Each of the 12 edges is a side of two triangles; the 6 diagonals are none.
    expect(n).toBe(24);
    // Each corner's code names its own corner.
    for (let v = 0; v < 36; v++)
      expect((d[v * MESH_STRIDE + EDGE_AT] - 1) % 3).toBe(v % 3);
  });

  it("leaves a smooth surface without lines and unlit triangles without code", () => {
    const d = cube();
    // All six faces given one shared normal per corner position: as a smooth blob would be lit.
    for (let v = 0; v < 36; v++) {
      const p = v * MESH_STRIDE;
      const l = Math.hypot(d[p] - 0.5, d[p + 1] - 0.5, d[p + 2] - 0.5);
      d.set(
        [(d[p] - 0.5) / l, (d[p + 1] - 0.5) / l, (d[p + 2] - 0.5) / l],
        p + 7,
      );
    }
    d.fill(0, 7, 10);
    d.fill(0, MESH_STRIDE + 7, MESH_STRIDE + 10);
    d.fill(0, 2 * MESH_STRIDE + 7, 2 * MESH_STRIDE + 10);
    markEdges(d, 36);
    for (let v = 0; v < 3; v++) expect(d[v * MESH_STRIDE + EDGE_AT]).toBe(0);
    let n = 0;
    for (let t = 1; t < 12; t++)
      for (let j = 0; j < 3; j++) if (feature(d, t, j)) n++;
    // Only the sides that border the unlit triangle (which counts as no neighbour) stay features.
    expect(n).toBeLessThanOrEqual(3);
  });

  it("marks the edges of a tank in a few milliseconds", () => {
    const t = CATALOG["leopard-2a4m-can"].build();
    const t0 = workMs();
    const m = meshOf(t);
    const ms = workMs() - t0;
    let coded = 0;
    for (let v = 0; v < m.count; v++)
      if (m.data[v * MESH_STRIDE + EDGE_AT] > 0) coded++;
    expect(coded).toBeGreaterThan(m.count * 0.3);
    expect(ms).toBeLessThan(100);
  });
});

describe("a game's own person (black cracks on sleeves and vests, 2026-12-31)", () => {
  // A roof of two faces, 20 degrees apart, cut open along the ridge as a texture's seam cuts it.
  const roof = () => {
    const m = new Mesh();
    const h = Math.tan((10 * Math.PI) / 180);
    const grey: [number, number, number] = [0.5, 0.5, 0.5];
    const a = ([[-1, 0, 0], [-1, 0, 1], [0, h, 1], [0, h, 0]] as [number, number, number][]).map((p) => m.v(p, grey));
    const b = ([[0, h, 0], [0, h, 1], [1, 0, 1], [1, 0, 0]] as [number, number, number][]).map((p) => m.v(p, grey));
    m.quad(a[0], a[1], a[2], a[3]);
    m.quad(b[0], b[1], b[2], b[3]);
    return m;
  };
  const normals = (weld: boolean) => {
    const k = newKit();
    roof().emit(k.fixed, { crease: 50, wound: true, weld });
    const t = finish(k, "ground");
    // The normals at the ridge (x = 0).
    const out: string[] = [];
    for (let v = 0; v < t.fixed.length / 7; v++) if (Math.abs(t.fixed[v * 7]) < 1e-6) out.push(t.fixed[v * 7 + 2] + ": " + [...t.fixedN!.slice(v * 4, v * 4 + 3)].map((x) => Math.round(x * 1000) + 0).join());
    return new Set(out);
  };

  it("is lit smoothly across a seam of its texture", () => {
    // At each end of the ridge: one normal a side, or one for both.
    expect(normals(false).size).toBe(4);
    expect(normals(true).size).toBe(2);
  });

  it("has no dark lines along its seams and rims in its game's textures; a vehicle keeps them", () => {
    const k = newKit();
    roof().emit(k.fixed, { crease: 50, wound: true });
    const t = finish(k, "ground");
    const lines = (x: Template) => {
      const m = meshOf(x);
      let n = 0;
      for (let v = 0; v < m.count; v++) if (m.data[v * MESH_STRIDE + EDGE_AT] > 0) n++;
      return n;
    };
    const skin = { id: 1 } as unknown as Template["skin"];
    expect(lines({ ...t, skin })).toBeGreaterThan(0);
    expect(lines({ ...t, bound: true })).toBeGreaterThan(0);
    expect(lines({ ...t, skin, bound: true })).toBe(0);
  });
});
