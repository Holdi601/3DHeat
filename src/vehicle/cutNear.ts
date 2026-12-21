/**
 * A vehicle's surface cut finer where it was hit (docs/vehicle-hits.md, "Heat on the surface"). A figure's flat side
 * may be two triangles for eight metres: the heat of one hit there came out as a hard diamond between corners half a
 * metre apart. Cut near the hits only, the heat is round and the surface stays small.
 */

import type { HeatMesh, Splat, Steps } from './surface';
import { triangleArea } from './heatScale';

/** Triangles this adds, about; and at most. */
const ADDED = 30_000, ADDED_MOST = 90_000;
/** Triangles looked at in one step. */
const STEP = 1_500;

/** `mesh` with every triangle within three `sigma` of a splat cut to about half a `sigma`; `mesh` itself where none is too coarse. */
export function* cutNearSteps(mesh: HeatMesh, splats: readonly Splat[], sigma: number): Steps<HeatMesh> {
  const on = splats.filter((s) => s.n);
  if (!on.length) return mesh;
  const reach = 3 * sigma, T = mesh.count / 3;
  const { pos } = mesh;
  let area = 0;
  for (let t = 0; t < T; t++) {
    if (t % (STEP * 20) === STEP * 20 - 1) yield;
    area += triangleArea(pos, t * 9, t * 9 + 3, t * 9 + 6);
  }
  const warm = Math.min(area, on.length * Math.PI * reach * reach);
  const longest = Math.max(sigma / 2, Math.sqrt((4 * warm) / ADDED));

  const cells = new Set<number>();
  const key = (x: number, y: number, z: number) => ((x + 512) * 1024 + (y + 512)) * 1024 + (z + 512);
  for (const s of on) cells.add(key(Math.floor(s.p[0] / reach), Math.floor(s.p[1] / reach), Math.floor(s.p[2] / reach)));
  /** Whether a splat may be within reach of the box of three corners (`w`: weights of the triangle at `o`). */
  const box = new Float64Array(6);
  const p = new Float64Array(9);
  const corners = (o: number, w: ArrayLike<number>, at: number) => {
    for (let c = 0; c < 3; c++)
      for (let k = 0; k < 3; k++) p[c * 3 + k] = pos[o + k] * w[at + c * 3] + pos[o + 3 + k] * w[at + c * 3 + 1] + pos[o + 6 + k] * w[at + c * 3 + 2];
  };
  const near = (): boolean => {
    let n = 1;
    for (let k = 0; k < 3; k++) {
      box[k] = Math.floor((Math.min(p[k], p[3 + k], p[6 + k]) - reach) / reach);
      box[k + 3] = Math.floor((Math.max(p[k], p[3 + k], p[6 + k]) + reach) / reach);
      n *= box[k + 3] - box[k] + 1;
    }
    if (n > 300) return true;
    for (let x = box[0]; x <= box[3]; x++) for (let y = box[1]; y <= box[4]; y++) for (let z = box[2]; z <= box[5]; z++) if (cells.has(key(x, y, z))) return true;
    return false;
  };
  const side = (a: number, b: number) => Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);

  // The corners of what comes out: the source triangle, and each corner's weights in it.
  let n = 0;
  let from = new Uint32Array(T + 4096), weights = new Float32Array(from.length * 9);
  const WHOLE = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const keep = (t: number, w: ArrayLike<number>, at: number) => {
    if (n === from.length) {
      const f = new Uint32Array(n * 2), g = new Float32Array(n * 18);
      f.set(from);
      g.set(weights);
      from = f;
      weights = g;
    }
    from[n] = t;
    for (let i = 0; i < 9; i++) weights[n * 9 + i] = w[at + i];
    n++;
  };
  const stack = new Float64Array(9 * 256);
  let looked = 0;
  for (let t = 0; t < T; t++) {
    let depth = 1;
    stack.set(WHOLE);
    while (depth > 0) {
      const at = --depth * 9;
      if (++looked % STEP === 0) yield;
      corners(t * 9, stack, at);
      const d = [side(1, 2), side(2, 0), side(0, 1)];
      const far = d[0] >= d[1] && d[0] >= d[2] ? 0 : d[1] >= d[2] ? 1 : 2;
      if (d[far] <= longest || depth > 250 || n + depth > T + ADDED_MOST || !near()) {
        keep(t, stack, at);
        continue;
      }
      // Its longest side halved: corner `far` stays in both.
      const w = stack.slice(at, at + 9), a = (far + 1) % 3, b = (far + 2) % 3;
      for (let half = 0; half < 2; half++) {
        const o = (depth + half) * 9;
        stack.set(w, o);
        for (let k = 0; k < 3; k++) stack[o + (half ? a : b) * 3 + k] = (w[a * 3 + k] + w[b * 3 + k]) / 2;
      }
      depth += 2;
    }
  }
  if (n === T) return mesh;

  const count = n * 3;
  const out: HeatMesh = { ...mesh, count, pos: new Float32Array(count * 3), nrm: new Float32Array(count * 3), base: new Float32Array(count * 4), fixed: new Uint8Array(count) };
  const mix = (into: Float32Array, src: Float32Array, size: number, v: number, t: number, w: number) => {
    for (let k = 0; k < size; k++) into[v * size + k] = src[t * 3 * size + k] * weights[w] + src[(t * 3 + 1) * size + k] * weights[w + 1] + src[(t * 3 + 2) * size + k] * weights[w + 2];
  };
  for (let i = 0; i < n; i++) {
    if (i % (STEP * 4) === 0) yield;
    const t = from[i];
    for (let c = 0; c < 3; c++) {
      const v = i * 3 + c, w = i * 9 + c * 3;
      mix(out.pos, pos, 3, v, t, w);
      mix(out.nrm, mesh.nrm, 3, v, t, w);
      const l = Math.hypot(out.nrm[v * 3], out.nrm[v * 3 + 1], out.nrm[v * 3 + 2]) || 1;
      for (let k = 0; k < 3; k++) out.nrm[v * 3 + k] /= l;
      mix(out.base, mesh.base, 4, v, t, w);
      out.fixed[v] = mesh.fixed[t * 3];
    }
  }
  return out;
}
