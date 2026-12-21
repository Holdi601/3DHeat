/**
 * The hit analysis's surface heat (docs/vehicle-hits.md, "Heat on the surface"): the vehicle's hits splatted onto
 * its own surface in the model's frame, smooth, as a density (hits per square metre), a penetration rate, lethal
 * hits or damage, or the difference of two filter sets - worked out in the analysis worker once a choice changes,
 * never on the frame path, and handed to the page as a figure mesh the GPU keeps (`FigureMesh`): a frame draws it
 * as one instance.
 *
 * The surface is the model's plates (its damage model, or its outer surface where the pack has none), cut by
 * longest-edge bisection until no edge is longer than about the heat's radius - conforming, so neighbouring
 * triangles share their new corners and the colours have no cracks. Each corner keeps its plate's face normal.
 *
 * The hits (their rest points on the plates, with the plates' normals) go into small bins first - a cell of half
 * the radius and one of six facing directions - so a hundred thousand hits cost what a few thousand bins do; each
 * bin then spreads its sums over the corners within three radii by a Gaussian normalised to the area (a hit adds
 * 1 per square metre in all), times how far the corner faces the same way (none past a right angle), so heat stays
 * on the side it landed on.
 */

import type { Vec3 } from '../../race/geometry';
import { markEdges, MESH_STRIDE } from '../../figures/instances';
import { fullHeat, triangleArea } from '../heatScale';

/** The sums each bin and each corner keep: hits, hits with an armour result, of those through, lethal, damage share (0..1), hits with a damage share. */
export const CH_HITS = 0, CH_KNOWN = 1, CH_THROUGH = 2, CH_LETHAL = 3, CH_DAMAGE = 4, CH_DAMAGED = 5;
export const CHANNELS = 6;

/** What the heat shows. */
export type HeatValue = 'hits' | 'through' | 'rate' | 'lethal' | 'damage';
export const HEAT_VALUES: HeatValue[] = ['hits', 'through', 'rate', 'lethal', 'damage'];

export interface HeatSurface {
  /** Corners: place and normal, x3. */
  V: number;
  pos: Float32Array;
  nrm: Float32Array;
  /** Triangles, three corners each. */
  T: number;
  tri: Uint32Array;
  /** Each triangle's plate. */
  triPlate: Uint16Array;
  /** The longest edge left, m. */
  edge: number;
  min: Vec3;
  max: Vec3;
  /** The surface's area, m². */
  area: number;
}

/** The plates' total area, m². */
export function platesArea(plates: readonly { tris: Float32Array }[]): number {
  let a = 0;
  for (const p of plates) {
    const t = p.tris;
    for (let i = 0; i + 8 < t.length; i += 9) a += triArea(t, i, t, i + 3, t, i + 6);
  }
  return a;
}

function triArea(a: ArrayLike<number>, ia: number, b: ArrayLike<number>, ib: number, c: ArrayLike<number>, ic: number): number {
  const ux = b[ib] - a[ia], uy = b[ib + 1] - a[ia + 1], uz = b[ib + 2] - a[ia + 2];
  const vx = c[ic] - a[ia], vy = c[ic + 1] - a[ia + 1], vz = c[ic + 2] - a[ia + 2];
  return 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
}

/** The edge a surface is cut to near the hits for a heat of `radius` m: half the radius, so a Gaussian is drawn smooth. */
export function edgeFor(radius: number): number {
  return Math.max(radius * 0.5, 0.005);
}

/** The most triangles a cut surface may take before the cutting stops (the corners near hits come first). */
export const MOST_TRIANGLES = 80_000;

/**
 * Whether a box (min, max corner) comes within `reach` of a hit: the hits' places as cells of `reach`, grown by one.
 * A surface far from every hit needs no fine cut: its heat is nothing there.
 */
export function nearHits(sets: readonly { n: number; p: ArrayLike<number> }[], reach: number): (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => boolean {
  const c = Math.max(1e-3, reach);
  const key = (x: number, y: number, z: number) => ((x + 2048) * 4096 + (y + 2048)) * 4096 + (z + 2048);
  const own = new Set<number>();
  for (const s of sets) for (let i = 0; i < s.n; i++) own.add(key(Math.floor(s.p[i * 3] / c), Math.floor(s.p[i * 3 + 1] / c), Math.floor(s.p[i * 3 + 2] / c)));
  const cells = new Set<number>();
  for (const k of own) {
    const z = (k % 4096) - 2048, y = (Math.floor(k / 4096) % 4096) - 2048, x = Math.floor(k / 16777216) - 2048;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) cells.add(key(x + dx, y + dy, z + dz));
  }
  return (ax, ay, az, bx, by, bz) => {
    const x0 = Math.floor(ax / c), y0 = Math.floor(ay / c), z0 = Math.floor(az / c);
    const x1 = Math.floor(bx / c), y1 = Math.floor(by / c), z1 = Math.floor(bz / c);
    // A box over very many cells is cut anyway: its pieces are asked again.
    if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > 4096) return true;
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) if (cells.has(key(x, y, z))) return true;
    return false;
  };
}

/**
 * The plates as one surface cut to `edge`: corners shared within a plate (same place, same face direction), every
 * edge longer than `edge` halved until none is (at most `passes` rounds) - only in the triangles `near` says are near
 * hits, and only until `most` triangles are made (the cut goes round by round, so what is near is cut evenly).
 */
export function surfaceOf(plates: readonly { tris: Float32Array }[], edge: number, passes = 14, near?: ReturnType<typeof nearHits>, most = Infinity): HeatSurface {
  const pos: number[] = [];
  const nrm: number[] = [];
  let tri: number[] = [];
  let plateOf: number[] = [];
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let area = 0;
  plates.forEach((p, pi) => {
    const t = p.tris;
    const ids = new Map<string, number>();
    for (let i = 0; i + 8 < t.length; i += 9) {
      const ux = t[i + 3] - t[i], uy = t[i + 4] - t[i + 1], uz = t[i + 5] - t[i + 2];
      const vx = t[i + 6] - t[i], vy = t[i + 7] - t[i + 1], vz = t[i + 8] - t[i + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz);
      if (l < 1e-12) continue;
      area += l / 2;
      nx /= l;
      ny /= l;
      nz /= l;
      const corner: number[] = [];
      for (let k = 0; k < 3; k++) {
        const x = t[i + k * 3], y = t[i + k * 3 + 1], z = t[i + k * 3 + 2];
        const key = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)},${Math.round(nx * 8)},${Math.round(ny * 8)},${Math.round(nz * 8)}`;
        let id = ids.get(key);
        if (id === undefined) {
          id = pos.length / 3;
          ids.set(key, id);
          pos.push(x, y, z);
          nrm.push(nx, ny, nz);
          for (let a = 0; a < 3; a++) {
            const v = a === 0 ? x : a === 1 ? y : z;
            if (v < min[a]) min[a] = v;
            if (v > max[a]) max[a] = v;
          }
        }
        corner.push(id);
      }
      tri.push(corner[0], corner[1], corner[2]);
      plateOf.push(pi);
    }
  });
  const e2 = edge * edge;
  const len2 = (a: number, b: number) => {
    const x = pos[a * 3] - pos[b * 3], y = pos[a * 3 + 1] - pos[b * 3 + 1], z = pos[a * 3 + 2] - pos[b * 3 + 2];
    return x * x + y * y + z * z;
  };
  for (let pass = 0; pass < passes; pass++) {
    // The edges to halve this round, and their middles (made once, shared by both triangles of an edge).
    const mids = new Map<number, number>();
    const V = () => pos.length / 3;
    const key = (a: number, b: number) => (a < b ? a * 4194304 + b : b * 4194304 + a);
    const room = most - tri.length / 3;
    if (room <= 0) break;
    /** The edges too long, with how many triangles halving each adds (one a side of it). */
    const long = new Map<number, { a: number; b: number; len: number; adds: number }>();
    for (let t = 0; t < tri.length; t += 3) {
      if (near) {
        let ax = Infinity, ay = Infinity, az = Infinity, bx = -Infinity, by = -Infinity, bz = -Infinity;
        for (let k = 0; k < 3; k++) {
          const v = tri[t + k] * 3;
          ax = Math.min(ax, pos[v]); bx = Math.max(bx, pos[v]);
          ay = Math.min(ay, pos[v + 1]); by = Math.max(by, pos[v + 1]);
          az = Math.min(az, pos[v + 2]); bz = Math.max(bz, pos[v + 2]);
        }
        if (!near(ax, ay, az, bx, by, bz)) continue;
      }
      for (let k = 0; k < 3; k++) {
        const a = tri[t + k], b = tri[t + ((k + 1) % 3)];
        const len = len2(a, b);
        if (len <= e2) continue;
        const kk = key(a, b);
        const had = long.get(kk);
        if (had) had.adds++;
        else long.set(kk, { a, b, len, adds: 1 });
      }
    }
    let adds = 0;
    for (const x of long.values()) adds += x.adds;
    // Over the budget: the longest of them only, so what the budget allows goes evenly over the surface.
    const last = adds > room;
    const picked: Iterable<[number, { a: number; b: number; adds: number }]> = last ? [...long].sort((x, y) => y[1].len - x[1].len) : long;
    let left = room;
    for (const [kk, { a, b, adds: n }] of picked) {
      if (n > left) break;
      left -= n;
      mids.set(kk, V());
      pos.push((pos[a * 3] + pos[b * 3]) / 2, (pos[a * 3 + 1] + pos[b * 3 + 1]) / 2, (pos[a * 3 + 2] + pos[b * 3 + 2]) / 2);
      nrm.push(nrm[a * 3], nrm[a * 3 + 1], nrm[a * 3 + 2]);
    }
    if (!mids.size) break;
    const next: number[] = [];
    const nextPlate: number[] = [];
    const add = (a: number, b: number, c: number, p: number) => {
      next.push(a, b, c);
      nextPlate.push(p);
    };
    for (let t = 0, ti = 0; t < tri.length; t += 3, ti++) {
      const v = [tri[t], tri[t + 1], tri[t + 2]];
      const m = [0, 1, 2].map((k) => mids.get(key(v[k], v[(k + 1) % 3])) ?? -1);
      const cut = m.filter((x) => x >= 0).length;
      const p = plateOf[ti];
      if (cut === 0) add(v[0], v[1], v[2], p);
      else if (cut === 3) {
        add(v[0], m[0], m[2], p);
        add(m[0], v[1], m[1], p);
        add(m[2], m[1], v[2], p);
        add(m[0], m[1], m[2], p);
      } else if (cut === 1) {
        const k = m.findIndex((x) => x >= 0);
        const a = v[k], b = v[(k + 1) % 3], c = v[(k + 2) % 3];
        add(a, m[k], c, p);
        add(m[k], b, c, p);
      } else {
        // Two edges halved: the one not halved is k's opposite corner's side.
        const k = m.findIndex((x) => x < 0);
        const a = v[k], b = v[(k + 1) % 3], c = v[(k + 2) % 3];
        const mb = m[(k + 1) % 3], mc = m[(k + 2) % 3];
        // b-c and c-a halved: (c, mc, mb), and the quad (a, b, mb, mc) cut along its shorter diagonal.
        add(c, mc, mb, p);
        if (len2(a, mb) < len2(b, mc)) {
          add(a, b, mb, p);
          add(a, mb, mc, p);
        } else {
          add(a, b, mc, p);
          add(b, mb, mc, p);
        }
      }
    }
    tri = next;
    plateOf = nextPlate;
    if (last) break;
  }
  let longest = 0;
  for (let t = 0; t < tri.length; t += 3) for (let k = 0; k < 3; k++) longest = Math.max(longest, len2(tri[t + k], tri[t + ((k + 1) % 3)]));
  return {
    V: pos.length / 3,
    pos: Float32Array.from(pos),
    nrm: Float32Array.from(nrm),
    T: tri.length / 3,
    tri: Uint32Array.from(tri),
    triPlate: Uint16Array.from(plateOf),
    edge: Math.sqrt(longest),
    min: pos.length ? min : [0, 0, 0],
    max: pos.length ? max : [0, 0, 0],
    area,
  };
}

/** Hits as the heat takes them: rest point and surface normal x3, and per channel what each adds. */
export interface HeatHits {
  n: number;
  p: Float32Array;
  nrm: Float32Array;
  /** CHANNELS values a hit. */
  w: Float32Array;
}

/** Corners of a surface by place, in cells of `cell` m (compressed rows: each cell's corners together). */
interface CornerGrid {
  cell: number;
  nx: number;
  ny: number;
  nz: number;
  start: Uint32Array;
  ids: Uint32Array;
}

const grids = new WeakMap<HeatSurface, Map<number, CornerGrid>>();

function cornerGrid(s: HeatSurface, cell: number): CornerGrid {
  let m = grids.get(s);
  if (!m) grids.set(s, (m = new Map()));
  const k = Math.round(cell * 1e5);
  let g = m.get(k);
  if (g) return g;
  const nx = Math.max(1, Math.ceil((s.max[0] - s.min[0]) / cell) + 1);
  const ny = Math.max(1, Math.ceil((s.max[1] - s.min[1]) / cell) + 1);
  const nz = Math.max(1, Math.ceil((s.max[2] - s.min[2]) / cell) + 1);
  const at = new Uint32Array(s.V);
  const count = new Uint32Array(nx * ny * nz + 1);
  for (let v = 0; v < s.V; v++) {
    const ix = Math.min(nx - 1, Math.floor((s.pos[v * 3] - s.min[0]) / cell));
    const iy = Math.min(ny - 1, Math.floor((s.pos[v * 3 + 1] - s.min[1]) / cell));
    const iz = Math.min(nz - 1, Math.floor((s.pos[v * 3 + 2] - s.min[2]) / cell));
    at[v] = (ix * ny + iy) * nz + iz;
    count[at[v] + 1]++;
  }
  for (let c = 1; c < count.length; c++) count[c] += count[c - 1];
  const ids = new Uint32Array(s.V);
  const fill = count.slice(0, -1);
  for (let v = 0; v < s.V; v++) ids[fill[at[v]]++] = v;
  g = { cell, nx, ny, nz, start: count, ids };
  if (m.size > 4) m.clear();
  m.set(k, g);
  return g;
}

/** The facing of a normal as one of six directions (its largest axis, its sign). */
function facing(x: number, y: number, z: number): number {
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  if (ax >= ay && ax >= az) return x >= 0 ? 0 : 1;
  if (ay >= az) return y >= 0 ? 2 : 3;
  return z >= 0 ? 4 : 5;
}

/** Hits gathered in bins of half a radius a side, one per facing: each bin's centre and mean normal. */
interface HeatBins {
  bin: Int32Array;
  bins: number;
  c: Float32Array;
  /** The mean normal, 0 0 0 where its hits have none. */
  nrm: Float32Array;
  off: number;
}

function binsOf(s: HeatSurface, hits: HeatHits, sigma: number): HeatBins {
  const size = sigma / 2, pad = 4 * sigma;
  const keyOf = new Map<number, number>();
  const sumP: number[] = [], sumN: number[] = [], count: number[] = [];
  const bin = new Int32Array(hits.n).fill(-1);
  let off = 0;
  for (let i = 0; i < hits.n; i++) {
    const x = hits.p[i * 3], y = hits.p[i * 3 + 1], z = hits.p[i * 3 + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || x < s.min[0] - pad || x > s.max[0] + pad || y < s.min[1] - pad || y > s.max[1] + pad || z < s.min[2] - pad || z > s.max[2] + pad) {
      off++;
      continue;
    }
    const nx = hits.nrm[i * 3], ny = hits.nrm[i * 3 + 1], nz = hits.nrm[i * 3 + 2];
    const f = Number.isFinite(nx) ? facing(nx, ny, nz) : 6;
    const k = ((Math.floor((x - s.min[0] + pad) / size) * 4096 + Math.floor((y - s.min[1] + pad) / size)) * 4096 + Math.floor((z - s.min[2] + pad) / size)) * 8 + f;
    let b = keyOf.get(k);
    if (b === undefined) {
      b = count.length;
      keyOf.set(k, b);
      sumP.push(0, 0, 0);
      sumN.push(0, 0, 0);
      count.push(0);
    }
    bin[i] = b;
    count[b]++;
    sumP[b * 3] += x;
    sumP[b * 3 + 1] += y;
    sumP[b * 3 + 2] += z;
    if (f < 6) {
      sumN[b * 3] += nx;
      sumN[b * 3 + 1] += ny;
      sumN[b * 3 + 2] += nz;
    }
  }
  const bins = count.length;
  const c = new Float32Array(bins * 3), nrm = new Float32Array(bins * 3);
  for (let b = 0; b < bins; b++) {
    const l = Math.hypot(sumN[b * 3], sumN[b * 3 + 1], sumN[b * 3 + 2]);
    for (let a = 0; a < 3; a++) {
      c[b * 3 + a] = sumP[b * 3 + a] / count[b];
      nrm[b * 3 + a] = l > 1e-6 ? sumN[b * 3 + a] / l : 0;
    }
  }
  return { bin, bins, c, nrm, off };
}

/** The corners within three radii of a bin that face its way, each with its weight; false when `f` stopped it. */
function eachCorner(s: HeatSurface, b: HeatBins, i: number, sigma: number, f: (v: number, w: number) => boolean): boolean {
  const reach = 3 * sigma, r2 = reach * reach;
  const g = cornerGrid(s, reach);
  const inv = 1 / (2 * sigma * sigma), norm = 1 / (2 * Math.PI * sigma * sigma);
  const cx = b.c[i * 3], cy = b.c[i * 3 + 1], cz = b.c[i * 3 + 2];
  const bx = b.nrm[i * 3], by = b.nrm[i * 3 + 1], bz = b.nrm[i * 3 + 2];
  const hasN = bx !== 0 || by !== 0 || bz !== 0;
  const ix = Math.floor((cx - s.min[0]) / g.cell), iy = Math.floor((cy - s.min[1]) / g.cell), iz = Math.floor((cz - s.min[2]) / g.cell);
  for (let gx = Math.max(0, ix - 1); gx <= Math.min(g.nx - 1, ix + 1); gx++)
    for (let gy = Math.max(0, iy - 1); gy <= Math.min(g.ny - 1, iy + 1); gy++)
      for (let gz = Math.max(0, iz - 1); gz <= Math.min(g.nz - 1, iz + 1); gz++) {
        const cell = (gx * g.ny + gy) * g.nz + gz;
        for (let q = g.start[cell], end = g.start[cell + 1]; q < end; q++) {
          const v = g.ids[q];
          const dx = s.pos[v * 3] - cx, dy = s.pos[v * 3 + 1] - cy, dz = s.pos[v * 3 + 2] - cz;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 > r2) continue;
          let k = Math.exp(-d2 * inv) * norm;
          if (hasN) {
            const agree = s.nrm[v * 3] * bx + s.nrm[v * 3 + 1] * by + s.nrm[v * 3 + 2] * bz;
            if (agree <= 0) continue;
            if (agree < 0.5) k *= agree * 2;
          }
          if (!f(v, k)) return false;
        }
      }
  return true;
}

/**
 * Per corner and channel, the hits' heat: CHANNELS x V, channel-major. `sigma` is the Gaussian's radius, m.
 * Hits off the surface (further than four radii from it, or without a point) are counted in `off`.
 */
export function splat(s: HeatSurface, hits: HeatHits, sigma: number): { acc: Float32Array; off: number } {
  const V = s.V;
  const acc = new Float32Array(CHANNELS * V);
  if (!hits.n || !V) return { acc, off: hits.n };
  const b = binsOf(s, hits, sigma);
  const sum = new Float64Array(b.bins * CHANNELS);
  for (let i = 0; i < hits.n; i++) if (b.bin[i] >= 0) for (let c = 0; c < CHANNELS; c++) sum[b.bin[i] * CHANNELS + c] += hits.w[i * CHANNELS + c];
  for (let i = 0; i < b.bins; i++)
    eachCorner(s, b, i, sigma, (v, k) => {
      for (let c = 0; c < CHANNELS; c++) {
        const w = sum[i * CHANNELS + c];
        if (w) acc[c * V + v] += w * k;
      }
      return true;
    });
  return { acc, off: b.off };
}

/**
 * Where each of a vehicle's hits goes on its surface, worked out once: a filter then only adds up which hits count
 * (`splatPlan`), so the heat follows a slider dragged over a hundred thousand hits. The bins' centres are those of
 * all the hits, so a place does not wander while hits are filtered.
 */
export interface HeatPlan {
  /** Per hit its bin; -1 off the surface. */
  bin: Int32Array;
  bins: number;
  /** Per bin its corners and their weights (compressed rows). */
  start: Uint32Array;
  ids: Uint32Array;
  k: Float32Array;
}

/** The plan's weights at most (8 bytes each); a surface and radius that need more go without a plan. */
const MOST_WEIGHTS = 12_000_000;

export function planOf(s: HeatSurface, hits: HeatHits, sigma: number): HeatPlan | null {
  const b = binsOf(s, hits, sigma);
  const start = new Uint32Array(b.bins + 1);
  let ids = new Uint32Array(1 << 16), k = new Float32Array(1 << 16), n = 0;
  for (let i = 0; i < b.bins; i++) {
    const more = eachCorner(s, b, i, sigma, (v, w) => {
      if (n === ids.length) {
        const i2 = new Uint32Array(n * 2), k2 = new Float32Array(n * 2);
        i2.set(ids);
        k2.set(k);
        ids = i2;
        k = k2;
      }
      ids[n] = v;
      k[n++] = w;
      return n < MOST_WEIGHTS;
    });
    if (!more) return null;
    start[i + 1] = n;
  }
  return { bin: b.bin, bins: b.bins, start, ids: ids.slice(0, n), k: k.slice(0, n) };
}

/** The channels a value is worked out from. */
export function channelsOf(value: HeatValue): number[] {
  return value === 'rate' ? [CH_KNOWN, CH_THROUGH] : [value === 'damage' ? CH_DAMAGE : value === 'through' ? CH_THROUGH : value === 'lethal' ? CH_LETHAL : CH_HITS];
}

/** `splat` of the plan's hits whose `keep` is set, for the channels asked; `n` of them kept, `off` of those off the surface. */
export function splatPlan(s: HeatSurface, plan: HeatPlan, hits: HeatHits, keep: Uint8Array, channels: readonly number[]): { acc: Float32Array; off: number; n: number } {
  const acc = new Float32Array(CHANNELS * s.V);
  let n = 0, off = 0;
  for (let i = 0; i < hits.n; i++) if (keep[i]) {
    n++;
    if (plan.bin[i] < 0) off++;
  }
  const sum = new Float64Array(plan.bins);
  for (const c of channels) {
    sum.fill(0);
    for (let i = 0; i < hits.n; i++) if (keep[i] && plan.bin[i] >= 0) sum[plan.bin[i]] += hits.w[i * CHANNELS + c];
    const at = c * s.V;
    for (let b = 0; b < plan.bins; b++) {
      const w = sum[b];
      if (w) for (let q = plan.start[b], end = plan.start[b + 1]; q < end; q++) acc[at + plan.ids[q]] += w * plan.k[q];
    }
  }
  return { acc, off, n };
}

export interface HeatLegend {
  value: HeatValue;
  /** The difference of two filter sets (A minus B). */
  diff: boolean;
  /** The colour scale's ends and middle, in the value's units (hits per m², per cent, ...). */
  lo: number;
  hi: number;
  diverging: boolean;
  /** Hits on the surface, off it; of set B when comparing. */
  hits: number;
  off: number;
  hitsB: number;
  /** The radius, m, and the edge the surface is cut to near the hits, m. */
  radius: number;
  edge: number;
  /** The hottest place's value and where it is (model frame). */
  peak: number;
  peakAt: Vec3 | null;
}

/**
 * Each corner's value (NaN: nothing to show there): `value` of set A, or A minus B with `b`. Densities are per m²
 * (damage in per cent of the unit's strength per m²); the rate is per cent where the hits with an armour result
 * near a corner come to at least `minHits`; a difference of densities compares the two sets' shares (per cent of
 * each set's hits per m²), so sets of different sizes compare fairly.
 */
export function valuesOf(V: number, a: Float32Array, b: Float32Array | null, value: HeatValue, sigma: number, minHits: number, totals: { a: number; b: number }): Float32Array {
  const out = new Float32Array(V);
  const area = 2 * Math.PI * sigma * sigma;
  const one = (acc: Float32Array, v: number, total: number, share: boolean): number => {
    switch (value) {
      case 'rate': {
        const known = acc[CH_KNOWN * V + v];
        return known * area >= minHits ? (100 * acc[CH_THROUGH * V + v]) / known : NaN;
      }
      case 'damage': {
        const d = acc[CH_DAMAGE * V + v] * 100;
        return share ? (total > 0 ? d / total : NaN) : d;
      }
      default: {
        const ch = value === 'through' ? CH_THROUGH : value === 'lethal' ? CH_LETHAL : CH_HITS;
        const x = acc[ch * V + v];
        return share ? (total > 0 ? (100 * x) / total : NaN) : x;
      }
    }
  };
  for (let v = 0; v < V; v++) {
    if (!b) out[v] = one(a, v, totals.a, false);
    else {
      const x = one(a, v, totals.a, value !== 'rate'), y = one(b, v, totals.b, value !== 'rate');
      out[v] = Number.isFinite(x) && Number.isFinite(y) ? x - y : NaN;
    }
  }
  return out;
}

/** The scale's ends over `values` (`heatScale.ts`: one hot spot does not dim the rest), symmetric for a difference. */
export function scaleOf(s: Pick<HeatSurface, 'pos' | 'tri' | 'T'>, values: Float32Array, diverging: boolean, value: HeatValue): { lo: number; hi: number } {
  if (value === 'rate' && !diverging) return { lo: 0, hi: 100 };
  const area = new Float32Array(values.length);
  for (let t = 0; t < s.T * 3; t += 3) {
    const a = triangleArea(s.pos, s.tri[t] * 3, s.tri[t + 1] * 3, s.tri[t + 2] * 3) / 3;
    for (let k = 0; k < 3; k++) area[s.tri[t + k]] += a;
  }
  const top = fullHeat(values.length, (i) => (diverging ? Math.abs(values[i]) : values[i]), (i) => area[i]);
  if (!top) return { lo: diverging ? -1 : 0, hi: 1 };
  return diverging ? { lo: -top, hi: top } : { lo: 0, hi: top };
}

/** The diverging pair (blue, a neutral grey, red), as the plates' colours (client.ts `metricColour`). */
const BLUE = [0x39 / 255, 0x87 / 255, 0xe5 / 255];
const RED = [0xe6 / 255, 0x67 / 255, 0x67 / 255];
const MID = [0.56, 0.56, 0.55];
/** The surface where the heat has nothing: the vehicle's paint (`surface.ts` BODY, a little darker). */
const PAINT = [0.5, 0.52, 0.54];
/** The light the heat is shaded by, a little: a hot surface keeps its form (`surface.ts`). */
const LIGHT = [0.35 / 1.0, 0.85 / 1.0, 0.4 / 1.0].map((x, _, a) => x / Math.hypot(a[0], a[1], a[2]));

/**
 * The surface as a figure mesh (`instances.ts` layout, triangle list), each corner in its value's colour: the
 * heatmap's ramp (`lut`, RGBA8 256 wide; its clear low end lets the paint show) or the diverging pair, shaded
 * a little by the light, unlit by the figure shader (normal 0) so the colour reads the same from every side.
 * Plate borders are marked as edges (`markEdges`).
 */
export function meshOf(s: HeatSurface, values: Float32Array, scale: { lo: number; hi: number }, diverging: boolean, lut: Uint8Array | null): Float32Array {
  const out = baseOf(s).slice();
  const colour = new Float32Array(s.V * 3);
  const span = scale.hi - scale.lo || 1;
  for (let v = 0; v < s.V; v++) {
    const x = values[v];
    let r = PAINT[0], g = PAINT[1], b = PAINT[2];
    if (Number.isFinite(x) && (diverging || x > 0)) {
      if (diverging) {
        const t = Math.max(-1, Math.min(1, x / (scale.hi || 1)));
        const c = t < 0 ? BLUE : RED;
        const k = Math.abs(t);
        r = MID[0] + (c[0] - MID[0]) * k;
        g = MID[1] + (c[1] - MID[1]) * k;
        b = MID[2] + (c[2] - MID[2]) * k;
      } else {
        const t = Math.max(0, Math.min(1, (x - scale.lo) / span));
        const i = Math.round(t * 255) * 4;
        const cr = lut ? lut[i] / 255 : t, cg = lut ? lut[i + 1] / 255 : t * 0.4, cb = lut ? lut[i + 2] / 255 : 0.1;
        // The ramp's own opacity lays it over the paint; even the faintest heat shows a little.
        const a = Math.max(lut ? lut[i + 3] / 255 : 1, Math.min(1, t * 6) * 0.35);
        r = r * (1 - a) + cr * a;
        g = g * (1 - a) + cg * a;
        b = b * (1 - a) + cb * a;
      }
    }
    const lit = 0.72 + 0.28 * Math.abs(s.nrm[v * 3] * LIGHT[0] + s.nrm[v * 3 + 1] * LIGHT[1] + s.nrm[v * 3 + 2] * LIGHT[2]);
    colour[v * 3] = r * lit;
    colour[v * 3 + 1] = g * lit;
    colour[v * 3 + 2] = b * lit;
  }
  for (let t = 0; t < s.T * 3; t++) {
    const v = s.tri[t], o = t * MESH_STRIDE;
    out[o + 3] = colour[v * 3];
    out[o + 4] = colour[v * 3 + 1];
    out[o + 5] = colour[v * 3 + 2];
  }
  return out;
}

const bases = new WeakMap<HeatSurface, Float32Array>();
/** The surface's mesh without its colours, made once a cut. */
function baseOf(s: HeatSurface): Float32Array {
  let out = bases.get(s);
  if (out) return out;
  out = new Float32Array(s.T * 3 * MESH_STRIDE);
  for (let t = 0; t < s.T * 3; t++) {
    const v = s.tri[t], o = t * MESH_STRIDE;
    out[o] = s.pos[v * 3];
    out[o + 1] = s.pos[v * 3 + 1];
    out[o + 2] = s.pos[v * 3 + 2];
    out[o + 6] = 1;
    out[o + 7] = s.nrm[v * 3];
    out[o + 8] = s.nrm[v * 3 + 1];
    out[o + 9] = s.nrm[v * 3 + 2];
  }
  // The plates' borders and creases as edges (they need the normals), then the normals off: unlit, the shading is in
  // the colour; gloss, tint (0: its own colour) and the joints none.
  markEdges(out, s.T * 3);
  for (let t = 0; t < s.T * 3; t++) out[t * MESH_STRIDE + 7] = out[t * MESH_STRIDE + 8] = out[t * MESH_STRIDE + 9] = 0;
  bases.set(s, out);
  return out;
}
