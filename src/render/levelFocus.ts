/**
 * The part of a level worth framing: the box that holds 99 % of its triangles, the placed copies' counted too.
 *
 * A level's bounds hold every vertex, and many levels carry a little geometry far from where anyone plays: a racing
 * course's horizon ring tens of kilometres across, a city's landmark on the skyline, a world's far terrain. Framed by
 * its bounds the play area is a speck in the middle of the picture. The bounds stay what the far plane and the clip
 * box use (nothing is cut off); framing and the scene's size for zooming use this box.
 *
 * Read once per level (`levelFocus` keeps it by the level object), from a sample of the triangles: at most `SAMPLES`
 * of the level's own, and every placed entry (a kind's copies in one patch) by its box's middle, weighed by its
 * copies times its kind's finest triangles.
 */

import type { Bounds } from '../state/types';
import type { LevelPlants } from './plants';

/** Share of the weight left out on each side of each axis: 0.5 % below and above, 99 % kept. */
export const FOCUS_TAIL = 0.005;
/** Most triangles of the level's own looked at. */
export const SAMPLES = 60_000;

export interface FocusSource {
  vertices: Float32Array;
  indices?: Uint32Array | null;
  structureIndices?: Uint32Array | null;
  waterIndices?: Uint32Array | null;
  plants?: LevelPlants | null;
  bounds: Bounds;
}

const kept = new WeakMap<object, Bounds>();

/** `focusBounds` of `level`, worked out once per level object. */
export function levelFocus(level: FocusSource): Bounds {
  let b = kept.get(level);
  if (!b) {
    b = focusBounds(level);
    kept.set(level, b);
  }
  return b;
}

/** The weighted value below which `tail` of the weight lies. */
function quantile(values: Float64Array, weights: Float64Array, n: number, tail: number): number {
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => values[a] - values[b]);
  let total = 0;
  for (let i = 0; i < n; i++) total += weights[i];
  const want = total * tail;
  let sum = 0;
  for (const i of order) {
    sum += weights[i];
    if (sum >= want) return values[i];
  }
  return values[order[n - 1]];
}

/** The box holding 99 % of the level's triangles (see the module's notes), within its bounds; the bounds when it has none. */
export function focusBounds(level: FocusSource): Bounds {
  const lists = [level.indices, level.structureIndices, level.waterIndices].filter((a): a is Uint32Array => !!a && a.length >= 3);
  const own = lists.reduce((s, a) => s + Math.floor(a.length / 3), 0);
  const p = level.plants;
  const entries = p?.entries ?? 0;
  const step = Math.max(1, Math.ceil(own / SAMPLES));
  const cap = Math.ceil(own / step) + entries;
  const xs = new Float64Array(cap);
  const ys = new Float64Array(cap);
  const zs = new Float64Array(cap);
  const ws = new Float64Array(cap);
  let n = 0;
  const v = level.vertices;
  for (const list of lists) {
    const tris = Math.floor(list.length / 3);
    for (let t = 0; t < tris; t += step) {
      const o = list[t * 3] * 6;
      if (o + 2 >= v.length) continue;
      const x = v[o];
      const y = v[o + 1];
      const z = v[o + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      xs[n] = x;
      ys[n] = y;
      zs[n] = z;
      ws[n] = Math.min(step, tris - t);
      n++;
    }
  }
  if (p) {
    const finest = p.kinds.map((k) => (k.lods[0] ? Math.floor(k.lods[0].indices.length / 3) : 0));
    for (let e = 0; e < entries; e++) {
      const w = p.entryCount[e] * (finest[p.entryKind[e]] ?? 0);
      if (!(w > 0)) continue;
      const o = e * 6;
      const q = p.entryBox;
      xs[n] = (q[o] + q[o + 3]) / 2;
      ys[n] = (q[o + 1] + q[o + 4]) / 2;
      zs[n] = (q[o + 2] + q[o + 5]) / 2;
      ws[n] = w;
      n++;
    }
  }
  const b = level.bounds;
  if (n < 8) return { ...b };
  const clamp = (lo: number, hi: number, min: number, max: number): [number, number] => {
    const a = Math.max(min, Math.min(max, lo));
    const c = Math.max(min, Math.min(max, hi));
    return a <= c ? [a, c] : [min, max];
  };
  const [minX, maxX] = clamp(quantile(xs, ws, n, FOCUS_TAIL), quantile(xs, ws, n, 1 - FOCUS_TAIL), b.minX, b.maxX);
  const [minY, maxY] = clamp(quantile(ys, ws, n, FOCUS_TAIL), quantile(ys, ws, n, 1 - FOCUS_TAIL), b.minY, b.maxY);
  const [minZ, maxZ] = clamp(quantile(zs, ws, n, FOCUS_TAIL), quantile(zs, ws, n, 1 - FOCUS_TAIL), b.minZ, b.maxZ);
  return { minX, minY, minZ, maxX, maxY, maxZ };
}
