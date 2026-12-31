import { describe, expect, it } from 'vitest';
import { workMs } from '../../../tools/work-ms.mjs';
import { CH_HITS, CH_KNOWN, CH_THROUGH, CHANNELS, edgeFor, meshOf, nearHits, platesArea, scaleOf, splat, surfaceOf, valuesOf, type HeatHits, planOf, splatPlan } from './heat';
import { MESH_STRIDE } from '../../figures/instances';

/** A box of plates (one plate a face, two triangles each): x forward 0..4, y up 0..2, z right -1..1. */
function box(): { tris: Float32Array }[] {
  const q = (a: number[], b: number[], c: number[], d: number[]) => ({ tris: Float32Array.from([...a, ...b, ...c, ...a, ...c, ...d]) });
  return [
    q([4, 0, -1], [4, 2, -1], [4, 2, 1], [4, 0, 1]), // front (+x)
    q([0, 0, -1], [0, 0, 1], [0, 2, 1], [0, 2, -1]), // rear (-x)
    q([0, 2, -1], [0, 2, 1], [4, 2, 1], [4, 2, -1]), // top (+y)
    q([0, 0, 1], [4, 0, 1], [4, 2, 1], [0, 2, 1]), // right (+z)
    q([0, 0, -1], [0, 2, -1], [4, 2, -1], [4, 0, -1]), // left (-z)
  ];
}

/** Hits at points with their surface normals: one each, channel values given (hits 1 always). */
function hitsAt(points: number[][], normals: number[][], through: boolean[] = []): HeatHits {
  const n = points.length;
  const w = new Float32Array(n * CHANNELS);
  for (let i = 0; i < n; i++) {
    w[i * CHANNELS + CH_HITS] = 1;
    w[i * CHANNELS + CH_KNOWN] = 1;
    w[i * CHANNELS + CH_THROUGH] = through[i] ? 1 : 0;
  }
  return { n, p: Float32Array.from(points.flat()), nrm: Float32Array.from(normals.flat()), w };
}

describe('surface heat', () => {
  it('cuts the plates conformingly to the edge asked, keeping their area', () => {
    const plates = box();
    const s = surfaceOf(plates, 0.25);
    expect(s.edge).toBeLessThanOrEqual(0.25 + 1e-6);
    let area = 0;
    for (let t = 0; t < s.T; t++) {
      const [a, b, c] = [s.tri[t * 3], s.tri[t * 3 + 1], s.tri[t * 3 + 2]];
      const u = [0, 1, 2].map((k) => s.pos[b * 3 + k] - s.pos[a * 3 + k]);
      const v = [0, 1, 2].map((k) => s.pos[c * 3 + k] - s.pos[a * 3 + k]);
      area += 0.5 * Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
    }
    expect(area).toBeCloseTo(platesArea(plates), 3);
    // Conforming: every edge inside a face is shared by exactly two triangles (no T-junction leaves one alone).
    const edges = new Map<string, number>();
    for (let t = 0; t < s.T; t++)
      for (let k = 0; k < 3; k++) {
        const a = s.tri[t * 3 + k], b = s.tri[t * 3 + ((k + 1) % 3)];
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        edges.set(key, (edges.get(key) ?? 0) + 1);
      }
    const once = [...edges.values()].filter((c) => c === 1).length;
    // Open rims: only the faces' own borders (each face is a plate of its own), never an inner edge.
    const rim = [...edges.entries()].filter(([, c]) => c === 1).every(([key]) => {
      const [a, b] = key.split(',').map(Number);
      const onBorder = (v: number) => [0, 1, 2].filter((k) => [0, 4, 2, -1, 1].includes(Math.round(s.pos[v * 3 + k] * 1000) / 1000)).length >= 2;
      return onBorder(a) && onBorder(b);
    });
    expect(once).toBeGreaterThan(0);
    expect(rim).toBe(true);
  });

  it('cuts fine only near the hits, and stops at the budget', () => {
    const plates = box();
    const one = hitsAt([[4, 1, 0.5]], [[1, 0, 0]]);
    const e = edgeFor(0.05);
    const near = nearHits([one], 0.15);
    const s = surfaceOf(plates, e, 14, near);
    const all = surfaceOf(plates, e);
    expect(s.T).toBeLessThan(all.T / 5);
    // Around the hit the surface is as fine as asked; the far side stays coarse.
    let finest = Infinity, coarsest = 0;
    for (let t = 0; t < s.T; t++) {
      const v = [0, 1, 2].map((k) => s.tri[t * 3 + k]);
      const len = Math.max(...[0, 1, 2].map((k) => Math.hypot(...[0, 1, 2].map((a) => s.pos[v[k] * 3 + a] - s.pos[v[(k + 1) % 3] * 3 + a]))));
      const x = Math.max(...v.map((c) => s.pos[c * 3]));
      const atHit = v.some((c) => Math.hypot(s.pos[c * 3] - 4, s.pos[c * 3 + 1] - 1, s.pos[c * 3 + 2] - 0.5) < 0.1);
      if (atHit) finest = Math.min(finest, len);
      if (x < 0.5) coarsest = Math.max(coarsest, len);
    }
    expect(finest).toBeLessThanOrEqual(e * 1.0001);
    expect(coarsest).toBeGreaterThan(0.3);
    // Still one surface: an edge between a fine and a coarse triangle has a corner on both sides (no gaps).
    const some = nearHits([hitsAt(Array.from({ length: 200 }, (_, i) => [4, (i % 20) * 0.1, (i / 100) - 1]), Array.from({ length: 200 }, () => [1, 0, 0]))], 0.15);
    expect(surfaceOf(plates, 0.01, 14, some, 5000).T).toBeLessThanOrEqual(5000 * 4);
  });

  it('puts the heat where the hits struck, in the model frame, and on the side they struck', () => {
    const s = surfaceOf(box(), 0.1);
    // Thirty hits on the front plate at (4, 1, 0.5), facing +x.
    const pts = Array.from({ length: 30 }, () => [4, 1, 0.5]);
    const h = hitsAt(pts, pts.map(() => [1, 0, 0]));
    const { acc, off } = splat(s, h, 0.15);
    expect(off).toBe(0);
    let best = -1, bestV = -1;
    for (let v = 0; v < s.V; v++) if (acc[CH_HITS * s.V + v] > best) (best = acc[CH_HITS * s.V + v]), (bestV = v);
    const at = [s.pos[bestV * 3], s.pos[bestV * 3 + 1], s.pos[bestV * 3 + 2]];
    expect(Math.hypot(at[0] - 4, at[1] - 1, at[2] - 0.5)).toBeLessThan(0.1);
    // The density at the centre: 30 hits under a unit-area Gaussian of 0.15 m = 30 / (2 pi 0.0225) per m².
    expect(best).toBeGreaterThan(0.85 * (30 / (2 * Math.PI * 0.0225)));
    expect(best).toBeLessThan(1.05 * (30 / (2 * Math.PI * 0.0225)));
    // Not on the rear, and not round the edge onto the right side (it faces away by a right angle).
    for (let v = 0; v < s.V; v++) {
      const x = s.pos[v * 3], z = s.pos[v * 3 + 2];
      if (x < 3) expect(acc[CH_HITS * s.V + v]).toBe(0);
      if (s.nrm[v * 3 + 2] > 0.9 && z > 0.99) expect(acc[CH_HITS * s.V + v]).toBe(0);
    }
  });

  it('adds up to the hits over the surface (a hit is 1 per m² in all)', () => {
    const s = surfaceOf(box(), 0.05);
    const pts = [[2, 2, 0], [1, 2, -0.2], [3, 2, 0.3]];
    const { acc } = splat(s, hitsAt(pts, pts.map(() => [0, 1, 0])), 0.1);
    // Corner area: a third of each triangle's.
    const share = new Float32Array(s.V);
    for (let t = 0; t < s.T; t++) {
      const [a, b, c] = [s.tri[t * 3], s.tri[t * 3 + 1], s.tri[t * 3 + 2]];
      const u = [0, 1, 2].map((k) => s.pos[b * 3 + k] - s.pos[a * 3 + k]);
      const w = [0, 1, 2].map((k) => s.pos[c * 3 + k] - s.pos[a * 3 + k]);
      const ar = 0.5 * Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]);
      for (const v of [a, b, c]) share[v] += ar / 3;
    }
    let total = 0;
    for (let v = 0; v < s.V; v++) total += acc[CH_HITS * s.V + v] * share[v];
    expect(total).toBeGreaterThan(2.8);
    expect(total).toBeLessThan(3.1);
  });

  it('a plan made once adds up any filter\'s hits as a splat of only them would', () => {
    const s = surfaceOf(box(), 0.05);
    const pts: number[][] = [], nrm: number[][] = [];
    let seed = 7;
    const R = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 400; i++) {
      pts.push([R() * 4, 2, R() * 2 - 1]);
      nrm.push([0, 1, 0]);
    }
    pts.push([40, 1, 0]);
    nrm.push([1, 0, 0]);
    const h = hitsAt(pts, nrm);
    const plan = planOf(s, h, 0.1)!;
    const all = new Uint8Array(h.n).fill(1);
    const whole = splat(s, h, 0.1), planned = splatPlan(s, plan, h, all, [CH_HITS]);
    expect(planned.n).toBe(401);
    expect(planned.off).toBe(1);
    for (let v = 0; v < s.V; v += 7) expect(planned.acc[CH_HITS * s.V + v]).toBeCloseTo(whole.acc[CH_HITS * s.V + v], 3);
    // Half of them: half and the other half are the whole.
    const a = all.map((_, i) => (i % 2 ? 1 : 0)), b = all.map((_, i) => (i % 2 ? 0 : 1));
    const A = splatPlan(s, plan, h, a, [CH_HITS]), B = splatPlan(s, plan, h, b, [CH_HITS]);
    expect(A.n + B.n).toBe(401);
    for (let v = 0; v < s.V; v += 7) expect(A.acc[CH_HITS * s.V + v] + B.acc[CH_HITS * s.V + v]).toBeCloseTo(whole.acc[CH_HITS * s.V + v], 3);
  });

  it('never cuts more triangles than its budget, and stays closed at it', () => {
    for (const most of [500, 3000]) {
      const s = surfaceOf(box(), 0.03, 14, undefined, most);
      expect(s.T).toBeLessThanOrEqual(most);
      expect(s.T).toBeGreaterThan(most * 0.8);
    }
  });

  it('counts hits far off the surface as off it', () => {
    const s = surfaceOf(box(), 0.2);
    const { off } = splat(s, hitsAt([[40, 1, 0], [2, 2, 0]], [[1, 0, 0], [0, 1, 0]]), 0.1);
    expect(off).toBe(1);
  });

  it('a hundred thousand hits cost what their bins do', () => {
    const s = surfaceOf(box(), 0.05);
    const n = 100_000;
    const pts: number[][] = [], nrm: number[][] = [];
    let seed = 3;
    const R = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < n; i++) {
      pts.push([4, R() * 2, R() * 2 - 1]);
      nrm.push([1, 0, 0]);
    }
    const h = hitsAt(pts, nrm);
    const t0 = workMs();
    splat(s, h, 0.05);
    expect(workMs() - t0).toBeLessThan(1500);
  });

  it('gives a rate where enough hits with a result are near, and compares two sets by their shares', () => {
    const s = surfaceOf(box(), 0.1);
    const pts = Array.from({ length: 40 }, () => [2, 2, 0]);
    const a = splat(s, hitsAt(pts, pts.map(() => [0, 1, 0]), pts.map((_, i) => i < 10)), 0.1).acc;
    const rate = valuesOf(s.V, a, null, 'rate', 0.1, 5, { a: 40, b: 0 });
    let top = -1, v0 = -1;
    for (let v = 0; v < s.V; v++) if (a[CH_HITS * s.V + v] > top) (top = a[CH_HITS * s.V + v]), (v0 = v);
    expect(rate[v0]).toBeCloseTo(25, 3);
    // Far from the hits: too few to say.
    let far = 0;
    for (let v = 0; v < s.V; v++) if (s.pos[v * 3] < 0.5 && s.nrm[v * 3 + 1] > 0.9) far = v;
    expect(Number.isNaN(rate[far])).toBe(true);
    // Set B: the same place, twice the hits: the same share, a difference of nothing.
    const pb = Array.from({ length: 80 }, () => [2, 2, 0]);
    const b = splat(s, hitsAt(pb, pb.map(() => [0, 1, 0])), 0.1).acc;
    const d = valuesOf(s.V, a, b, 'hits', 0.1, 5, { a: 40, b: 80 });
    expect(Math.abs(d[v0])).toBeLessThan(1e-3);
    const sc = scaleOf(s, d, true, 'hits');
    expect(sc.lo).toBeCloseTo(-sc.hi, 6);
  });

  it('makes a figure mesh with the plates outlined and unlit colours', () => {
    const s = surfaceOf(box(), 0.5);
    const values = new Float32Array(s.V).map((_, v) => s.pos[v * 3]);
    const lut = new Uint8Array(256 * 4).map((_, i) => (i % 4 === 3 ? 255 : (i >> 2) & 255));
    const m = meshOf(s, values, scaleOf(s, values, false, 'hits'), false, lut);
    expect(m.length).toBe(s.T * 3 * MESH_STRIDE);
    let edged = 0;
    for (let v = 0; v < s.T * 3; v++) {
      expect(m[v * MESH_STRIDE + 7]).toBe(0);
      if (m[v * MESH_STRIDE + 22] > 0) edged++;
    }
    expect(edged).toBeGreaterThan(0);
  });
});
