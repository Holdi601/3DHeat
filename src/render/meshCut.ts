/**
 * Holes cut into a triangle mesh: what a bullet, a shotgun or a charge opened
 * in a wall. A hole is a ball, a box, or - for a bullet, narrower than most
 * walls are thick - a short tunnel; each triangle loses exactly what lies in
 * it, its rest stays as clean pieces, and the hole's rim comes back as edges.
 *
 * Nothing is made up inside the wall: its two faces are cut, and one looks
 * through between them.
 */

/** Floats a corner has: position and normal. */
const V = 6;

export interface CutHole {
  /** The middle. */
  p: ArrayLike<number>;
  /** A ball's (or a tunnel's) radius. */
  r?: number;
  /** A box: half its size along each of `axes` (three unit vectors). */
  box?: ArrayLike<number>;
  axes?: ArrayLike<ArrayLike<number>>;
}

/** Below this radius a hole is a tunnel, straight through what it struck. */
export const TUNNEL_BELOW = 0.15;
/** Half a tunnel's length: through a door or a plank from the face it was struck on. */
const TUNNEL_HALF = 0.12;

/** Triangles as corners (six floats each, three a triangle) and edges as end points (three floats each, two an edge). */
export interface CutMesh {
  tris: Float32Array;
  edges: Float32Array;
  /** The outlines of the holes cut so far, as edges. */
  rims?: Float32Array;
}

/** A plane: normal and distance; inside is `n . x < d`. */
type Plane = [number, number, number, number];
/** A convex piece: its corners' floats one after the other. */
type Poly = number[];

const EPS = 1e-5;

function side(p: Plane, a: ArrayLike<number>, o: number): number {
  return p[0] * a[o] + p[1] * a[o + 1] + p[2] * a[o + 2] - p[3];
}

/** `poly` split by `pl`: what is outside it and what is inside; either may be null. */
function split(poly: Poly, pl: Plane): [Poly | null, Poly | null] {
  const n = poly.length / V;
  const d: number[] = new Array(n);
  let some = false;
  let all = true;
  for (let i = 0; i < n; i++) {
    d[i] = side(pl, poly, i * V);
    if (d[i] < -EPS) some = true;
    else if (d[i] > EPS) all = false;
  }
  if (!some) return [poly, null];
  if (all) return [null, poly];
  const out: Poly = [];
  const inn: Poly = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const a = i * V;
    if (d[i] >= -EPS) for (let k = 0; k < V; k++) out.push(poly[a + k]);
    if (d[i] <= EPS) for (let k = 0; k < V; k++) inn.push(poly[a + k]);
    if ((d[i] > EPS && d[j] < -EPS) || (d[i] < -EPS && d[j] > EPS)) {
      const t = d[i] / (d[i] - d[j]);
      const b = j * V;
      for (let k = 0; k < V; k++) {
        const v = poly[a + k] + (poly[b + k] - poly[a + k]) * t;
        out.push(v);
        inn.push(v);
      }
    }
  }
  return [out.length >= 3 * V ? out : null, inn.length >= 3 * V ? inn : null];
}

/** The box a hole lies in, for passing over what it cannot touch: lo x, y, z, hi x, y, z. */
function reach(h: CutHole): number[] {
  const p = h.p;
  if (h.box && h.axes) {
    const e = [0, 1, 2].map((k) => Math.abs(h.axes![0][k]) * h.box![0] + Math.abs(h.axes![1][k]) * h.box![1] + Math.abs(h.axes![2][k]) * h.box![2]);
    return [p[0] - e[0], p[1] - e[1], p[2] - e[2], p[0] + e[0], p[1] + e[1], p[2] + e[2]];
  }
  const r = h.r! < TUNNEL_BELOW ? Math.hypot(h.r!, TUNNEL_HALF) : h.r!;
  return [p[0] - r, p[1] - r, p[2] - r, p[0] + r, p[1] + r, p[2] + r];
}

function normalOf(a: ArrayLike<number>): [number, number, number] | null {
  const ux = a[V] - a[0];
  const uy = a[V + 1] - a[1];
  const uz = a[V + 2] - a[2];
  const vx = a[2 * V] - a[0];
  const vy = a[2 * V + 1] - a[1];
  const vz = a[2 * V + 2] - a[2];
  const n: [number, number, number] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const l = Math.hypot(n[0], n[1], n[2]);
  if (l < 1e-12) return null;
  n[0] /= l;
  n[1] /= l;
  n[2] /= l;
  return n;
}

/** How many sides a round hole is cut with. */
function sidesOf(r: number): number {
  return r < 0.06 ? 6 : r < 0.3 ? 10 : 16;
}

/** The side planes of a round hole of radius `r` round the line through `p` along `n`. */
function ring(p: ArrayLike<number>, r: number, n: ArrayLike<number>): Plane[] {
  // The same turn for both faces of a wall, whichever way each looks: from the axis, not its sign.
  const ax = Math.abs(n[0]) < 0.7 ? [1, 0, 0] : [0, 1, 0];
  const dot = ax[0] * n[0] + ax[1] * n[1] + ax[2] * n[2];
  const u = [ax[0] - dot * n[0], ax[1] - dot * n[1], ax[2] - dot * n[2]];
  const ul = Math.hypot(u[0], u[1], u[2]);
  u[0] /= ul;
  u[1] /= ul;
  u[2] /= ul;
  const w = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
  const count = sidesOf(r);
  const out: Plane[] = [];
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    const m: [number, number, number] = [u[0] * Math.cos(a) + w[0] * Math.sin(a), u[1] * Math.cos(a) + w[1] * Math.sin(a), u[2] * Math.cos(a) + w[2] * Math.sin(a)];
    out.push([m[0], m[1], m[2], m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + r]);
  }
  return out;
}

function boxPlanes(h: CutHole): Plane[] {
  const out: Plane[] = [];
  for (let k = 0; k < 3; k++) {
    const a = h.axes![k];
    const c = a[0] * h.p[0] + a[1] * h.p[1] + a[2] * h.p[2];
    out.push([a[0], a[1], a[2], c + h.box![k]], [-a[0], -a[1], -a[2], -c + h.box![k]]);
  }
  return out;
}

/** Which way a tunnel goes: through the face nearest to where it struck. */
function tunnelAxis(h: CutHole, tris: Float32Array, touched: readonly number[]): [number, number, number] | null {
  let best = Infinity;
  let axis: [number, number, number] | null = null;
  const p = h.p;
  for (const t of touched) {
    const c = tris.subarray(t, t + 3 * V);
    const n = normalOf(c);
    if (!n) continue;
    const off = Math.abs(n[0] * (p[0] - c[0]) + n[1] * (p[1] - c[1]) + n[2] * (p[2] - c[2]));
    // How far the point lies outside the triangle, by its box: enough to tell the struck face from another in its plane.
    let out = 0;
    for (let k = 0; k < 3; k++) {
      const lo = Math.min(c[k], c[V + k], c[2 * V + k]);
      const hi = Math.max(c[k], c[V + k], c[2 * V + k]);
      out += Math.max(0, lo - p[k], p[k] - hi);
    }
    if (off + out < best) {
      best = off + out;
      axis = n;
    }
  }
  return axis;
}

/** The part of `a`-`b` inside a convex volume, as two shares of its length; null when none. */
function insideSpan(planes: Plane[], e: ArrayLike<number>, o: number): [number, number] | null {
  let t0 = 0;
  let t1 = 1;
  for (const pl of planes) {
    const a = side(pl, e, o);
    const b = side(pl, e, o + 3);
    if (a >= 0 && b >= 0) return null;
    if (a > 0) t0 = Math.max(t0, a / (a - b));
    else if (b > 0) t1 = Math.min(t1, a / (a - b));
    if (t0 >= t1) return null;
  }
  return [t0, t1];
}

/** Whether floats `o`.. of `a` (`n` points, `stride` apart) lie apart from the box `b`; no arrays made: asked for every triangle. */
function clear(b: number[], a: ArrayLike<number>, o: number, n: number, stride: number): boolean {
  for (let k = 0; k < 3; k++) {
    let below = true;
    let above = true;
    for (let i = 0; i < n; i++) {
      const v = a[o + i * stride + k];
      if (v >= b[k]) below = false;
      if (v <= b[k + 3]) above = false;
    }
    if (below || above) return true;
  }
  return false;
}

/** Floats gathered: long untouched stretches copied whole, cut pieces one by one. */
class Floats {
  data: Float32Array;
  n = 0;
  constructor(size: number) {
    this.data = new Float32Array(size);
  }
  private room(more: number): void {
    if (this.n + more <= this.data.length) return;
    const next = new Float32Array(Math.max(this.n + more, this.data.length * 2));
    next.set(this.data.subarray(0, this.n));
    this.data = next;
  }
  copy(src: Float32Array, from: number, to: number): void {
    if (to <= from) return;
    this.room(to - from);
    this.data.set(src.subarray(from, to), this.n);
    this.n += to - from;
  }
  add(src: ArrayLike<number>, o: number, count: number): void {
    this.room(count);
    for (let k = 0; k < count; k++) this.data[this.n++] = src[o + k];
  }
  done(): Float32Array {
    return this.data.slice(0, this.n);
  }
}

/** `mesh` without what lies in `holes`, in their order. The mesh itself is left as it is. */
export function cutMesh(mesh: CutMesh, holes: readonly CutHole[]): CutMesh {
  if (!holes.length) return mesh;
  // The triangles any hole can touch, found once: a part may have tens of thousands, a hole meets a few.
  const reaches = holes.map(reach);
  const all = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const r of reaches)
    for (let k = 0; k < 3; k++) {
      all[k] = Math.min(all[k], r[k]);
      all[k + 3] = Math.max(all[k + 3], r[k + 3]);
    }
  const src = mesh.tris;
  const touched: number[] = [];
  for (let t = 0; t + 3 * V <= src.length; t += 3 * V) if (!clear(all, src, t, 3, V)) touched.push(t);
  const prepared = holes.map((h, i) => {
    const box = !!(h.box && h.axes);
    const tunnel = !box && h.r! < TUNNEL_BELOW ? tunnelAxis(h, src, touched) : null;
    let planes: Plane[] | null = box ? boxPlanes(h) : null;
    if (tunnel) {
      const c = tunnel[0] * h.p[0] + tunnel[1] * h.p[1] + tunnel[2] * h.p[2];
      planes = [...ring(h.p, h.r!, tunnel), [tunnel[0], tunnel[1], tunnel[2], c + TUNNEL_HALF], [-tunnel[0], -tunnel[1], -tunnel[2], -c + TUNNEL_HALF]];
    }
    return { h, planes, reach: reaches[i] };
  });
  const kept = new Floats(src.length + 1024);
  // Each hole's own rim, cut again by the holes after it.
  const rims: number[][] = holes.map(() => []);
  let whole = 0;
  for (const t of touched) {
    const tri = src.subarray(t, t + 3 * V);
    let n: [number, number, number] | null = null;
    let polys: Poly[] | null = null;
    for (let i = 0; i < prepared.length; i++) {
      const { h, planes, reach: b } = prepared[i];
      if (clear(b, tri, 0, 3, V)) continue;
      let cut = planes;
      if (!cut) {
        n ??= normalOf(tri);
        if (!n) break;
        // A ball meets the triangle's plane in a circle.
        const off = n[0] * (h.p[0] - tri[0]) + n[1] * (h.p[1] - tri[1]) + n[2] * (h.p[2] - tri[2]);
        const r2 = h.r! * h.r! - off * off;
        if (r2 <= 1e-6) continue;
        cut = ring(h.p, Math.sqrt(r2), n);
      }
      polys ??= [Array.from(tri)];
      const next: Poly[] = [];
      for (const poly of polys) {
        if (clear(b, poly, 0, poly.length / V, V)) {
          next.push(poly);
          continue;
        }
        const pieces: Poly[] = [];
        let rest: Poly | null = poly;
        for (const pl of cut) {
          const [out, inn]: [Poly | null, Poly | null] = split(rest, pl);
          if (out) pieces.push(out);
          rest = inn;
          if (!rest) break;
        }
        if (!rest) {
          next.push(poly);
          continue;
        }
        next.push(...pieces);
        const m = rest.length / V;
        for (let a = 0; a < m; a++) {
          const o = a * V;
          const q = ((a + 1) % m) * V;
          if (cut.some((pl) => Math.abs(side(pl, rest!, o)) < 1e-4 && Math.abs(side(pl, rest!, q)) < 1e-4)) rims[i].push(rest[o], rest[o + 1], rest[o + 2], rest[q], rest[q + 1], rest[q + 2]);
        }
      }
      polys = next;
      if (!polys.length) break;
    }
    if (!polys) continue;
    kept.copy(src, whole, t);
    whole = t + 3 * V;
    for (const poly of polys) {
      const m = poly.length / V;
      for (let a = 1; a + 1 < m; a++) {
        kept.add(poly, 0, V);
        kept.add(poly, a * V, V);
        kept.add(poly, (a + 1) * V, V);
      }
    }
  }
  kept.copy(src, whole, src.length);
  const near: number[] = [];
  const edges = new Floats(mesh.edges.length + 1024);
  whole = 0;
  for (let o = 0; o + 6 <= mesh.edges.length; o += 6) {
    if (clear(all, mesh.edges, o, 2, 3)) continue;
    edges.copy(mesh.edges, whole, o);
    whole = o + 6;
    for (let k = 0; k < 6; k++) near.push(mesh.edges[o + k]);
  }
  edges.copy(mesh.edges, whole, mesh.edges.length);
  const none = rims.map(() => []);
  const outlines: number[] = [];
  const before = mesh.rims ?? new Float32Array(0);
  for (let k = 0; k < before.length; k++) outlines.push(before[k]);
  const left = cutLines(near, prepared, mesh.edges.length ? rims : none);
  edges.add(left, 0, left.length);
  return { tris: kept.done(), edges: edges.done(), rims: Float32Array.from(cutLines(outlines, prepared, rims)) };
}

/** `lines` without what lies in the holes, each hole's own `rims` added before the holes after it cut them too. */
function cutLines(lines: number[], prepared: readonly { h: CutHole; planes: Plane[] | null; reach: number[] }[], rims: readonly number[][]): number[] {
  let left = lines;
  for (let i = 0; i < prepared.length; i++) {
    const { h, planes, reach: b } = prepared[i];
    // A ball's edges are cut by a ball of as many sides as its rim has, so none reaches into the hole.
    const solid = planes ?? ballPlanes(h);
    const next: number[] = [];
    for (let o = 0; o < left.length; o += 6) {
      const span = clear(b, left, o, 2, 3) ? null : insideSpan(solid, left, o);
      if (!span) {
        for (let k = 0; k < 6; k++) next.push(left[o + k]);
        continue;
      }
      for (let part = 0; part < 2; part++) {
        const from = part ? span[1] : 0;
        const to = part ? 1 : span[0];
        if (to - from < 1e-4) continue;
        for (let s = 0; s < 2; s++) for (let k = 0; k < 3; k++) next.push(left[o + k] + (left[o + k + 3] - left[o + k]) * (s ? to : from));
      }
    }
    for (const v of rims[i]) next.push(v);
    left = next;
  }
  return left;
}

/** A ball as planes, just inside it so its own rim is never cut: twenty of them. */
function ballPlanes(h: CutHole): Plane[] {
  const out: Plane[] = [];
  const g = (1 + Math.sqrt(5)) / 2;
  const dirs = [
    [1, 1, 1],
    [0, 1 / g, g],
    [1 / g, g, 0],
    [g, 0, 1 / g],
  ];
  for (const d of dirs) {
    const signs = d.map((v) => (v === 0 ? [1] : [1, -1]));
    for (const x of signs[0])
      for (const y of signs[1])
        for (const z of signs[2]) {
          const v = [d[0] * x, d[1] * y, d[2] * z];
          const l = Math.hypot(v[0], v[1], v[2]);
          const n = [v[0] / l, v[1] / l, v[2] / l];
          out.push([n[0], n[1], n[2], n[0] * h.p[0] + n[1] * h.p[1] + n[2] * h.p[2] + h.r! * 0.95]);
        }
  }
  return out;
}
