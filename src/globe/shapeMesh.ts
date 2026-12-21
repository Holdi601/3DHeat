/**
 * Countries as geometry for the GPU (src/globe/shapesGl.ts): each region a
 * closed prism through the ground - its border as walls, its inside as a top
 * and a bottom - and each stretch of border as a line segment.
 *
 * Vertices are at height zero, in pairs (even: top, odd: bottom); the shader
 * moves each up or down along the ground's normal. Positions are a high and a
 * low float (`splitDouble`), so shapes hold still at street level like the
 * heat does. Nothing is wider than 3 degrees, so the straight top of a
 * triangle never dips into the mountains under it.
 */

import { ShapeUtils, Vector2 } from 'three';
import { geodeticToEcef, WGS84, type Vec3d } from './geodesy';
import { regionArea, type RegionSet } from './regions';

export interface ShapeMesh {
  /** Six floats a vertex: high and low halves of the position; vertices in pairs, top then bottom. */
  vertices: Float32Array;
  /** Per vertex: metres across the piece of land it belongs to (an island by itself, a mainland as a whole). */
  across: Float32Array;
  indices: Uint32Array;
  /** Per region: first index and how many. */
  ranges: Uint32Array;
  /** Twelve floats a border segment: both ends, high and low halves each. */
  lines: Float32Array;
  /** Per region: first segment and how many. */
  lineRanges: Uint32Array;
  /** Per region: the middle of its extent (unit vector) and the angle that reaches all of it. */
  bounds: Float64Array;
}

/** Triangles are cut along lines this far apart, degrees; borders at every degree. */
const CELL = 3;

/** A border's points with one more wherever an edge crosses a whole degree. */
export function densify(ring: ArrayLike<number>): number[] {
  const out: number[] = [];
  const n = ring.length;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    const x0 = ring[i];
    const y0 = ring[i + 1];
    const x1 = ring[j];
    const y1 = ring[j + 1];
    out.push(x0, y0);
    if (Math.floor(x0) === Math.floor(x1) && Math.floor(y0) === Math.floor(y1)) continue;
    const ts: Array<[number, number, number]> = [];
    const [xa, xb] = x0 < x1 ? [x0, x1] : [x1, x0];
    for (let x = Math.floor(xa) + 1; x < xb; x++) ts.push([(x - x0) / (x1 - x0), x, y0 + ((y1 - y0) * (x - x0)) / (x1 - x0)]);
    const [ya, yb] = y0 < y1 ? [y0, y1] : [y1, y0];
    for (let y = Math.floor(ya) + 1; y < yb; y++) ts.push([(y - y0) / (y1 - y0), x0 + ((x1 - x0) * (y - y0)) / (y1 - y0), y]);
    ts.sort((a, b) => a[0] - b[0]);
    let last = 0;
    for (const [t, x, y] of ts) {
      if (t - last < 1e-9 || 1 - t < 1e-9) continue;
      out.push(x, y);
      last = t;
    }
  }
  return out;
}

const area = (r: number[]) => {
  let a = 0;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) a += r[j] * r[i + 1] - r[i] * r[j + 1];
  return a / 2;
};
const reversed = (r: number[]) => {
  const o: number[] = [];
  for (let i = r.length - 2; i >= 0; i -= 2) o.push(r[i], r[i + 1]);
  return o;
};

/** Cuts a convex polygon at `at` along an axis (0 lon, 1 lat), keeping the side below or above. */
function half(p: number[], axis: 0 | 1, at: number, below: boolean): number[] {
  const out: number[] = [];
  const n = p.length;
  const inside = (v: number) => (below ? v <= at : v >= at);
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    const a = p[i + axis];
    const b = p[j + axis];
    if (inside(a)) out.push(p[i], p[i + 1]);
    if (a !== at && b !== at && inside(a) !== inside(b)) {
      const t = (at - a) / (b - a);
      const o = p[i + 1 - axis] + (p[j + 1 - axis] - p[i + 1 - axis]) * t;
      out.push(axis === 0 ? at : o, axis === 0 ? o : at);
    }
  }
  return out;
}

class Buf<T extends Float32Array | Uint32Array> {
  n = 0;
  constructor(public a: T) {}
  room(k: number): void {
    if (this.n + k <= this.a.length) return;
    const b = new (this.a.constructor as new (n: number) => T)(Math.max(this.a.length * 2, this.n + k));
    b.set(this.a as never);
    this.a = b;
  }
  done(): T {
    return this.a.slice(0, this.n) as T;
  }
}

export function buildShapeMesh(set: Pick<RegionSet, 'shapes'>): ShapeMesh {
  const v = new Buf(new Float32Array(1 << 16));
  const idx = new Buf(new Uint32Array(1 << 16));
  const wide = new Buf(new Float32Array(1 << 14));
  let across = 0;
  const ln = new Buf(new Float32Array(1 << 16));
  const n = set.shapes.length;
  const ranges = new Uint32Array(n * 2);
  const lineRanges = new Uint32Array(n * 2);
  const bounds = new Float64Array(n * 4);
  const p: Vec3d = [0, 0, 0];
  const put = (b: Buf<Float32Array>, lon: number, lat: number) => {
    geodeticToEcef(WGS84, lat, lon, 0, p);
    for (let k = 0; k < 3; k++) {
      const hi = Math.fround(p[k]);
      b.a[b.n + k] = hi;
      b.a[b.n + 3 + k] = p[k] - hi;
    }
    b.n += 6;
  };
  const vertex = (lon: number, lat: number) => {
    v.room(12);
    const at = v.n / 12;
    put(v, lon, lat);
    put(v, lon, lat);
    wide.room(2);
    wide.a[wide.n++] = across;
    wide.a[wide.n++] = across;
    return at;
  };
  const tri = (a: number, b: number, c: number) => {
    idx.room(6);
    idx.a[idx.n++] = a * 2;
    idx.a[idx.n++] = b * 2;
    idx.a[idx.n++] = c * 2;
    idx.a[idx.n++] = a * 2 + 1;
    idx.a[idx.n++] = c * 2 + 1;
    idx.a[idx.n++] = b * 2 + 1;
  };
  for (let r = 0; r < n; r++) {
    ranges[r * 2] = idx.n;
    lineRanges[r * 2] = ln.n / 12;
    const firstVertex = v.n / 12;
    for (const poly of set.shapes[r]) {
      across = Math.sqrt(regionArea([poly]));
      const rings = poly.map((ring, i) => {
        const d = densify(ring);
        // Outside counter-clockwise, holes clockwise: the inside is always on the left.
        return area(d) > 0 === (i === 0) ? d : reversed(d);
      });
      const pts: number[] = [];
      const at: number[] = [];
      for (const ring of rings) {
        const first = at.length;
        const m = ring.length / 2;
        for (let i = 0; i < m; i++) {
          pts.push(ring[i * 2], ring[i * 2 + 1]);
          at.push(vertex(ring[i * 2], ring[i * 2 + 1]));
        }
        for (let i = 0; i < m; i++) {
          const j = (i + 1) % m;
          const a = at[first + i] * 2;
          const b = at[first + j] * 2;
          idx.room(6);
          idx.a[idx.n++] = a + 1;
          idx.a[idx.n++] = b + 1;
          idx.a[idx.n++] = b;
          idx.a[idx.n++] = a + 1;
          idx.a[idx.n++] = b;
          idx.a[idx.n++] = a;
          const [x0, y0, x1, y1] = [ring[i * 2], ring[i * 2 + 1], ring[j * 2], ring[j * 2 + 1]];
          // The date line and the pole cut shapes in the file, not on the earth: no border there.
          if ((Math.abs(x0) > 179.9999 && Math.abs(x1) > 179.9999) || (y0 < -89.99 && y1 < -89.99)) continue;
          ln.room(12);
          put(ln, x0, y0);
          put(ln, x1, y1);
        }
      }
      const to2 = (ring: number[]) => {
        const o: Vector2[] = [];
        for (let i = 0; i < ring.length; i += 2) o.push(new Vector2(ring[i], ring[i + 1]));
        return o;
      };
      const faces = ShapeUtils.triangulateShape(to2(rings[0]), rings.slice(1).map(to2));
      const extra = new Map<string, number>();
      const corner = (x: number, y: number) => {
        const k = `${x.toFixed(9)} ${y.toFixed(9)}`;
        let i = extra.get(k);
        if (i === undefined) extra.set(k, (i = vertex(x, y)));
        return i;
      };
      for (const f of faces) {
        let [a, b, c] = f;
        const s = (pts[b * 2] - pts[a * 2]) * (pts[c * 2 + 1] - pts[a * 2 + 1]) - (pts[c * 2] - pts[a * 2]) * (pts[b * 2 + 1] - pts[a * 2 + 1]);
        if (s < 0) [b, c] = [c, b];
        const xs = [pts[a * 2], pts[b * 2], pts[c * 2]];
        const ys = [pts[a * 2 + 1], pts[b * 2 + 1], pts[c * 2 + 1]];
        const x0 = Math.min(...xs);
        const x1 = Math.max(...xs);
        const y0 = Math.min(...ys);
        const y1 = Math.max(...ys);
        const c0 = Math.floor(x0 / CELL);
        const c1 = Math.max(c0, Math.ceil(x1 / CELL) - 1);
        const r0 = Math.floor(y0 / CELL);
        const r1 = Math.max(r0, Math.ceil(y1 / CELL) - 1);
        if (c0 === c1 && r0 === r1) {
          tri(at[a], at[b], at[c]);
          continue;
        }
        const known = (x: number, y: number) => {
          for (const k of [a, b, c]) if (pts[k * 2] === x && pts[k * 2 + 1] === y) return at[k];
          return corner(x, y);
        };
        const whole = [xs[0], ys[0], xs[1], ys[1], xs[2], ys[2]];
        for (let row = r0; row <= r1; row++) {
          const strip = half(half(whole, 1, row * CELL, false), 1, (row + 1) * CELL, true);
          if (strip.length < 6) continue;
          for (let col = c0; col <= c1; col++) {
            const q = half(half(strip, 0, col * CELL, false), 0, (col + 1) * CELL, true);
            if (q.length < 6) continue;
            const i0 = known(q[0], q[1]);
            for (let k = 2; k + 2 < q.length; k += 2) {
              const i1 = known(q[k], q[k + 1]);
              const i2 = known(q[k + 2], q[k + 3]);
              if (i0 !== i1 && i1 !== i2 && i0 !== i2) tri(i0, i1, i2);
            }
          }
        }
      }
    }
    ranges[r * 2 + 1] = idx.n - ranges[r * 2];
    lineRanges[r * 2 + 1] = ln.n / 12 - lineRanges[r * 2];
    // The middle of the extent, and how far the furthest point is from it.
    let cx = 0;
    let cy = 0;
    let cz = 0;
    const lastVertex = v.n / 12;
    for (let i = firstVertex; i < lastVertex; i++) {
      cx += v.a[i * 12];
      cy += v.a[i * 12 + 1];
      cz += v.a[i * 12 + 2];
    }
    const l = Math.hypot(cx, cy, cz) || 1;
    cx /= l;
    cy /= l;
    cz /= l;
    let low = 1;
    for (let i = firstVertex; i < lastVertex; i++) {
      const x = v.a[i * 12];
      const y = v.a[i * 12 + 1];
      const z = v.a[i * 12 + 2];
      low = Math.min(low, (x * cx + y * cy + z * cz) / Math.hypot(x, y, z));
    }
    bounds.set([cx, cy, cz, Math.acos(Math.max(-1, Math.min(1, low))) + 0.001], r * 4);
  }
  return { vertices: v.done(), across: wide.done(), indices: idx.done(), ranges, lines: ln.done(), lineRanges, bounds };
}
