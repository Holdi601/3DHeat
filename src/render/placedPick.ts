/**
 * The placed structures as rays meet them (clicks, the follow camera's wall check, the ground router, objectives):
 * each stays a placement of its shape, found by its place.
 *
 * Copied into one flat surface, as they were until 2026-12-31, a theatre's sixteen million buildings are 2 * 10^11
 * numbers: no array holds that, and a level of a tenth of the size took gigabytes. Here a level holds one number a
 * placement, and one grid a shape, however often the shape is placed.
 */

import { partOfCorners, placedOnce } from './plantHides';
import { PLANT_FLOATS, type LevelPlants, type PlantShape } from './plants';
import { buildSurfaceIndex, raycastSurface, rayTriangle, type Ray, type SurfaceIndex } from './pick';
import type { Vec3 } from './pose';

/** The placements of about one size, by the cell their middle is in; none reaches further than half a cell from it. */
export interface PlacedGrid {
  cell: number;
  minX: number;
  minZ: number;
  nx: number;
  nz: number;
  minY: number;
  maxY: number;
  /** `cellStart[c]`..`cellStart[c + 1]` is cell c's slice of `trees`. */
  cellStart: Uint32Array;
  /** Places in `LevelPlants.instances`. */
  trees: Uint32Array;
}

export interface PlacedIndex {
  grids: PlacedGrid[];
  /** The first placement of each kind, and one past the last: the placements lie kind by kind. */
  firstTree: Uint32Array;
  /** Per kind its finest shape's box: min x y z, max x y z. */
  boxes: Float64Array;
  /** Per kind its shape's grid in `shapes`; -1: its triangles are tested one by one. */
  shapeOf: Int32Array;
  shapes: SurfaceIndex[];
}

/** Sizes that share a grid: from one to this many times. */
const SIZE_STEP = 4;
const SIZE_GRIDS = 24;
/** Cells of one grid, at most about this. */
const MOST_CELLS = 1 << 22;
/** Triangles up to which a shape needs no grid. */
const FEW_TRIANGLES = 48;
/** Placements, or triangles of a shape, looked at between yields. */
const STEP = 20_000;
const NONE = new Uint32Array(0);

/** Where one placement is: the middle and the half size of the box round it. */
const at = { x: 0, y: 0, z: 0, hx: 0, hy: 0, hz: 0 };
function boxOf(m: Float32Array, o: number, b: Float64Array, k: number): void {
  const i = k * 6;
  const cx = (b[i] + b[i + 3]) / 2;
  const cy = (b[i + 1] + b[i + 4]) / 2;
  const cz = (b[i + 2] + b[i + 5]) / 2;
  const ex = (b[i + 3] - b[i]) / 2;
  const ey = (b[i + 4] - b[i + 1]) / 2;
  const ez = (b[i + 5] - b[i + 2]) / 2;
  at.x = m[o] * cx + m[o + 1] * cy + m[o + 2] * cz + m[o + 3];
  at.y = m[o + 4] * cx + m[o + 5] * cy + m[o + 6] * cz + m[o + 7];
  at.z = m[o + 8] * cx + m[o + 9] * cy + m[o + 10] * cz + m[o + 11];
  at.hx = Math.abs(m[o]) * ex + Math.abs(m[o + 1]) * ey + Math.abs(m[o + 2]) * ez;
  at.hy = Math.abs(m[o + 4]) * ex + Math.abs(m[o + 5]) * ey + Math.abs(m[o + 6]) * ez;
  at.hz = Math.abs(m[o + 8]) * ex + Math.abs(m[o + 9]) * ey + Math.abs(m[o + 10]) * ez;
}

/** The finest shape of each kind drawn as a structure, boxed; a yield about every `STEP` vertices. */
function* kindBoxes(p: LevelPlants): Generator<void, Float64Array, void> {
  const boxes = new Float64Array(p.kinds.length * 6);
  let work = 0;
  for (let k = p.firstStructure; k < p.kinds.length; k++) {
    const v = p.kinds[k].lods[0].vertices;
    const o = k * 6;
    boxes.fill(Infinity, o, o + 3).fill(-Infinity, o + 3, o + 6);
    for (let i = 0; i + 5 < v.length; i += 6) {
      for (let c = 0; c < 3; c++) {
        if (v[i + c] < boxes[o + c]) boxes[o + c] = v[i + c];
        if (v[i + c] > boxes[o + 3 + c]) boxes[o + 3 + c] = v[i + c];
      }
      if (++work >= STEP) {
        work = 0;
        yield;
      }
    }
  }
  return boxes;
}

/**
 * The placements by their places, or null for a level without placed structures; the shapes' own grids come after
 * (`placedShapeSteps`), and until then every triangle of a shape near the ray is tested.
 */
export function* placedGridSteps(p: LevelPlants | null | undefined): Generator<{ fraction: number }, PlacedIndex | null, void> {
  if (!p || p.firstStructure >= p.kinds.length) return null;
  const kinds = p.kinds.length;
  const firstTree = new Uint32Array(kinds + 1);
  for (let e = 0; e < p.entries; e++) firstTree[p.entryKind[e] + 1] += p.entryCount[e];
  for (let k = 0; k < kinds; k++) firstTree[k + 1] += firstTree[k];
  const first = firstTree[p.firstStructure];
  const last = firstTree[kinds];
  if (first === last) return null;
  const boxing = kindBoxes(p);
  let boxed = boxing.next();
  while (!boxed.done) {
    yield { fraction: 0 };
    boxed = boxing.next();
  }
  const boxes = boxed.value;

  const m = p.instances;
  /** Which grid the placement in `at` belongs in, -1 for none (nothing of it, or nowhere). */
  const gridOf = (): number => {
    const r = Math.max(at.hx, at.hz, 1e-6);
    if (!(r < Infinity) || !Number.isFinite(at.x + at.y + at.z) || !(at.hx + at.hy + at.hz > 0)) return -1;
    return Math.min(SIZE_GRIDS - 1, Math.max(0, Math.floor(Math.log(r) / Math.log(SIZE_STEP)) + SIZE_GRIDS / 2));
  };
  const count = new Float64Array(SIZE_GRIDS);
  const reach = new Float64Array(SIZE_GRIDS);
  const box = Array.from({ length: SIZE_GRIDS }, () => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
  const grids: (PlacedGrid | null)[] = [];
  // Sized, counted, filled.
  for (const pass of [0, 1, 2]) {
    for (let k = p.firstStructure; k < kinds; k++) {
      for (let t = firstTree[k]; t < firstTree[k + 1]; t++) {
        if (t % STEP === 0) yield { fraction: (pass + (t - first) / (last - first)) / 3 };
        boxOf(m, t * PLANT_FLOATS, boxes, k);
        const n = gridOf();
        if (n < 0) continue;
        if (pass === 0) {
          count[n]++;
          reach[n] = Math.max(reach[n], at.hx, at.hz);
          const b = box[n];
          b[0] = Math.min(b[0], at.x);
          b[1] = Math.min(b[1], at.y - at.hy);
          b[2] = Math.min(b[2], at.z);
          b[3] = Math.max(b[3], at.x);
          b[4] = Math.max(b[4], at.y + at.hy);
          b[5] = Math.max(b[5], at.z);
          continue;
        }
        const g = grids[n]!;
        const c = Math.min(g.nz - 1, Math.floor((at.z - g.minZ) / g.cell)) * g.nx + Math.min(g.nx - 1, Math.floor((at.x - g.minX) / g.cell));
        // Counted into the cell itself, summed, then filled from its end down: the starts come out right by themselves.
        if (pass === 1) g.cellStart[c]++;
        else g.trees[--g.cellStart[c]] = t;
      }
    }
    if (pass === 0) {
      for (let n = 0; n < SIZE_GRIDS; n++) {
        if (!count[n]) {
          grids.push(null);
          continue;
        }
        const [x0, y0, z0, x1, y1, z1] = box[n];
        const most = Math.min(MOST_CELLS, Math.max(16, count[n]));
        // A touch over twice the widest, so rounding never puts one outside its own reach.
        const cell = Math.max(reach[n] * 2.001, Math.sqrt(((x1 - x0) * (z1 - z0)) / most), (x1 - x0) / most, (z1 - z0) / most);
        const nx = Math.floor((x1 - x0) / cell) + 1;
        const nz = Math.floor((z1 - z0) / cell) + 1;
        grids.push({ cell, minX: x0, minZ: z0, nx, nz, minY: y0, maxY: y1, cellStart: new Uint32Array(nx * nz + 1), trees: new Uint32Array(count[n]) });
      }
    } else if (pass === 1)
      for (const g of grids) {
        if (!g) continue;
        for (let c = 1; c < g.cellStart.length; c++) {
          g.cellStart[c] += g.cellStart[c - 1];
          if (c % (STEP * 8) === 0) yield { fraction: 2 / 3 };
        }
      }
  }
  return { grids: grids.filter((g): g is PlacedGrid => !!g), firstTree, boxes, shapeOf: new Int32Array(kinds).fill(-1), shapes: [] };
}

/** The shapes of the placed structures that get a grid of their own, by kind: null for the others. */
export function shapesToIndex(ix: PlacedIndex, p: LevelPlants): (PlantShape | null)[] {
  return p.kinds.map((kind, k) => (k >= p.firstStructure && ix.firstTree[k + 1] > ix.firstTree[k] && kind.lods[0].indices.length > FEW_TRIANGLES * 3 ? kind.lods[0] : null));
}

/** The shapes' grids into `ix`: `shapes` as `shapesToIndex` gives them, or copies of them (a shared one the same object). */
export function* placedShapeSteps(ix: PlacedIndex, shapes: (Pick<PlantShape, 'vertices' | 'indices'> | null)[]): Generator<{ fraction: number }, void, void> {
  const known = new Map<object, number>();
  for (let k = 0; k < shapes.length; k++) {
    const shape = shapes[k];
    if (!shape) continue;
    let s = known.get(shape);
    if (s === undefined) {
      const steps = buildSurfaceIndex(shape.vertices, [{ name: 'structure', indices: shape.indices }], STEP);
      let r = steps.next();
      while (!r.done) {
        yield { fraction: (k + r.value.fraction) / shapes.length };
        r = steps.next();
      }
      known.set(shape, (s = ix.shapes.push(r.value) - 1));
    }
    ix.shapeOf[k] = s;
  }
}

/** Takes the triangles out of the shapes' grids, for the way from the worker to the page, which has them. */
export function stripPlaced(ix: PlacedIndex): void {
  for (const s of ix.shapes) s.sets[0].indices = NONE;
}
/** Puts them back: `p` the placements as the page has them. */
export function attachPlaced(ix: PlacedIndex, p: LevelPlants): void {
  ix.shapeOf.forEach((s, k) => {
    if (s >= 0) ix.shapes[s].sets[0].indices = p.kinds[k].lods[0].indices;
  });
}

export interface PlacedHit {
  t: number;
  point: Vec3;
  /** The placement's place in `LevelPlants.instances`, its kind, and the triangle in the kind's finest shape. */
  tree: number;
  kind: number;
  triangle: number;
}

/** The kinds placed once, kept per set of struck parts. */
const onceOf = new WeakMap<object, boolean[]>();
function onceIn(p: LevelPlants): boolean[] {
  let once = onceOf.get(p.hidden!);
  if (!once) onceOf.set(p.hidden!, (once = placedOnce(p)));
  return once;
}

/**
 * The nearest placed structure along the ray within `maxT` (of the ray's own length), or null; what `p.hidden` names
 * is not there. `accept` as in `raycastSurface`.
 */
export function raycastPlaced(ix: PlacedIndex, p: LevelPlants, ray: Ray, maxT = Infinity, accept: ((x: number, y: number, z: number) => boolean) | null = null): PlacedHit | null {
  const { origin: o, dir: d } = ray;
  const m = p.instances;
  const bx = ix.boxes;
  const hidden = p.hidden?.parts.size ? p.hidden.parts : null;
  const once = hidden ? onceIn(p) : null;
  let best = maxT;
  let hitTree = -1;
  let hitKind = -1;
  let hitTriangle = -1;
  const lo = { x: 0, y: 0, z: 0 };
  const ld = { x: 0, y: 0, z: 0 };
  const local = { origin: lo, dir: ld };

  const test = (tree: number) => {
    if (hidden && p.treePart && hidden.has(p.treePart[tree])) return;
    let k = 0;
    for (let hi = ix.firstTree.length - 1; hi - k > 1; ) {
      const mid = (k + hi) >> 1;
      if (ix.firstTree[mid] <= tree) k = mid;
      else hi = mid;
    }
    // The ray in the shape's own space, by the placement's inverse; its lengths stay the ray's.
    const q = tree * PLANT_FLOATS;
    const a = m[q], b = m[q + 1], c = m[q + 2], e = m[q + 4], f = m[q + 5], g = m[q + 6], h = m[q + 8], i = m[q + 9], j = m[q + 10];
    const A = f * j - g * i;
    const B = g * h - e * j;
    const C = e * i - f * h;
    const det = a * A + b * B + c * C;
    if (!det) {
      flat(tree, k);
      return;
    }
    const s = 1 / det;
    const D = c * i - b * j;
    const E = a * j - c * h;
    const F = b * h - a * i;
    const G = b * g - c * f;
    const H = c * e - a * g;
    const I = a * f - b * e;
    const x = o.x - m[q + 3];
    const y = o.y - m[q + 7];
    const z = o.z - m[q + 11];
    lo.x = (A * x + D * y + G * z) * s;
    lo.y = (B * x + E * y + H * z) * s;
    lo.z = (C * x + F * y + I * z) * s;
    ld.x = (A * d.x + D * d.y + G * d.z) * s;
    ld.y = (B * d.x + E * d.y + H * d.z) * s;
    ld.z = (C * d.x + F * d.y + I * d.z) * s;
    // Past its box, with a little room: a flat shape's box is flat.
    const u = k * 6;
    const pad = 1e-4 * (bx[u + 3] - bx[u] + bx[u + 4] - bx[u + 1] + bx[u + 5] - bx[u + 2]) + 1e-9;
    let t0 = 0;
    let t1 = best;
    for (let n = 0; n < 3; n++) {
      const oo = n === 0 ? lo.x : n === 1 ? lo.y : lo.z;
      const dd = n === 0 ? ld.x : n === 1 ? ld.y : ld.z;
      const l = bx[u + n] - pad;
      const r = bx[u + 3 + n] + pad;
      if (Math.abs(dd) < 1e-300) {
        if (oo < l || oo > r) return;
        continue;
      }
      const p0 = (l - oo) / dd;
      const p1 = (r - oo) / dd;
      t0 = Math.max(t0, Math.min(p0, p1));
      t1 = Math.min(t1, Math.max(p0, p1));
      if (t0 > t1) return;
    }

    const { vertices: v, indices: ids, partOf } = p.kinds[k].lods[0];
    const own = hidden && once![k] ? partOf : null;
    /** Whether a triangle met at `t` counts: not struck, and drawn. */
    const there =
      own || accept
        ? (t: number, tri: number): boolean =>
            !(own && hidden!.has(partOfCorners(own[ids[tri * 3]], own[ids[tri * 3 + 1]], own[ids[tri * 3 + 2]]))) && (!accept || accept(o.x + d.x * t, o.y + d.y * t, o.z + d.z * t))
        : null;
    if (ix.shapeOf[k] >= 0) {
      const r = raycastSurface(ix.shapes[ix.shapeOf[k]], v, local, best, null, there);
      if (r) take(r.t, tree, k, r.triangle);
      return;
    }
    for (let n = 0; n + 2 < ids.length; n += 3) {
      const v0 = ids[n] * 6;
      const v1 = ids[n + 1] * 6;
      const v2 = ids[n + 2] * 6;
      const t = rayTriangle(lo.x, lo.y, lo.z, ld.x, ld.y, ld.z, v[v0], v[v0 + 1], v[v0 + 2], v[v1], v[v1 + 1], v[v1 + 2], v[v2], v[v2 + 1], v[v2 + 2]);
      if (t > 0 && t < best && (!there || there(t, n / 3))) take(t, tree, k, n / 3);
    }
  };
  const take = (t: number, tree: number, kind: number, triangle: number) => {
    best = t;
    hitTree = tree;
    hitKind = kind;
    hitTriangle = triangle;
  };
  /** A placement pressed flat (a scale of 0 along one axis) has no inverse: its triangles are placed instead. */
  const flat = (tree: number, k: number) => {
    const { vertices: v, indices: ids, partOf } = p.kinds[k].lods[0];
    const own = hidden && once![k] ? partOf : null;
    const q = tree * PLANT_FLOATS;
    const w = (c: number, r: number) => m[q + r] * v[c] + m[q + r + 1] * v[c + 1] + m[q + r + 2] * v[c + 2] + m[q + r + 3];
    for (let n = 0; n + 2 < ids.length; n += 3) {
      const v0 = ids[n] * 6;
      const v1 = ids[n + 1] * 6;
      const v2 = ids[n + 2] * 6;
      const t = rayTriangle(o.x, o.y, o.z, d.x, d.y, d.z, w(v0, 0), w(v0, 4), w(v0, 8), w(v1, 0), w(v1, 4), w(v1, 8), w(v2, 0), w(v2, 4), w(v2, 8));
      if (!(t > 0 && t < best) || (own && hidden!.has(partOfCorners(own[ids[n]], own[ids[n + 1]], own[ids[n + 2]])))) continue;
      if (!accept || accept(o.x + d.x * t, o.y + d.y * t, o.z + d.z * t)) take(t, tree, k, n / 3);
    }
  };

  for (const g of ix.grids) {
    // The ray's stretch over the grid, half a cell wider all round: what stands in a cell reaches that far out of it.
    const pad = g.cell / 2;
    let t0 = 0;
    let t1 = best;
    const slab = (oo: number, dd: number, l: number, r: number) => {
      if (Math.abs(dd) < 1e-300) {
        if (oo < l || oo > r) t1 = -1;
        return;
      }
      t0 = Math.max(t0, Math.min((l - oo) / dd, (r - oo) / dd));
      t1 = Math.min(t1, Math.max((l - oo) / dd, (r - oo) / dd));
    };
    slab(o.x, d.x, g.minX - pad, g.minX + g.nx * g.cell + pad);
    slab(o.z, d.z, g.minZ - pad, g.minZ + g.nz * g.cell + pad);
    const yPad = (g.maxY - g.minY) * 1e-4 + 1e-3;
    slab(o.y, d.y, g.minY - yPad, g.maxY + yPad);
    if (!(t1 >= t0)) continue;
    // Column by column along the axis the ray runs along most; in each the cells beside its stretch.
    const alongX = Math.abs(d.x) >= Math.abs(d.z);
    const ou = (alongX ? o.x - g.minX : o.z - g.minZ) / g.cell;
    const du = (alongX ? d.x : d.z) / g.cell;
    const ow = (alongX ? o.z - g.minZ : o.x - g.minX) / g.cell;
    const dw = (alongX ? d.z : d.x) / g.cell;
    const nu = alongX ? g.nx : g.nz;
    const nw = alongX ? g.nz : g.nx;
    const step = du < 0 ? -1 : 1;
    const from = Math.max(0, Math.min(nu - 1, Math.floor(ou + du * t0 - 0.5 * step)));
    const to = Math.max(0, Math.min(nu - 1, Math.floor(ou + du * t1 + 0.5 * step)));
    for (let u = from; step > 0 ? u <= to : u >= to; u += step) {
      let a = t0;
      let b = t1;
      if (Math.abs(du) > 1e-300) {
        const p0 = (u - 0.5 - ou) / du;
        const p1 = (u + 1.5 - ou) / du;
        a = Math.max(a, Math.min(p0, p1));
        b = Math.min(b, Math.max(p0, p1));
      }
      if (a > best) break;
      if (a > b) continue;
      const w0 = ow + dw * a;
      const w1 = ow + dw * b;
      const lowest = Math.max(0, Math.floor(Math.min(w0, w1) - 0.5));
      const highest = Math.min(nw - 1, Math.floor(Math.max(w0, w1) + 0.5));
      for (let w = lowest; w <= highest; w++) {
        const c = alongX ? w * g.nx + u : u * g.nx + w;
        for (let r = g.cellStart[c]; r < g.cellStart[c + 1]; r++) test(g.trees[r]);
      }
    }
  }
  if (hitTree < 0) return null;
  return { t: best, point: { x: o.x + d.x * best, y: o.y + d.y * best, z: o.z + d.z * best }, tree: hitTree, kind: hitKind, triangle: hitTriangle };
}

/** Whether something between these heights, over this ground, is asked for: lowest y, min x, min z, max x, max z. */
export type NearTest = (low: number, x0: number, z0: number, x1: number, z1: number) => boolean;

/**
 * The placed structures' triangles near a few places, in the world: six floats a corner (the last three 0), three
 * corners each, empty when there are none. Null for more than one array holds.
 */
export function* placedNearSteps(p: LevelPlants | null | undefined, near: NearTest): Generator<void, Float32Array | null, void> {
  if (!p || p.firstStructure >= p.kinds.length) return new Float32Array(0);
  const boxes = yield* kindBoxes(p);
  const m = p.instances;
  const hidden = p.hidden?.parts.size ? p.hidden.parts : null;
  const once = hidden ? onceIn(p) : null;
  let out = new Float32Array(18 * 1024);
  let n = 0;
  let work = 0;
  const c = new Float64Array(9);
  for (let e = 0; e < p.entries; e++) {
    const k = p.entryKind[e];
    if (k < p.firstStructure) continue;
    const { vertices: v, indices: ids, partOf } = p.kinds[k].lods[0];
    const own = hidden && once![k] ? partOf : null;
    for (let tree = p.entryFirst[e], end = tree + p.entryCount[e]; tree < end; tree++) {
      if (++work >= STEP) {
        work = 0;
        yield;
      }
      const o = tree * PLANT_FLOATS;
      boxOf(m, o, boxes, k);
      if (!near(at.y - at.hy, at.x - at.hx, at.z - at.hz, at.x + at.hx, at.z + at.hz)) continue;
      if (hidden && p.treePart && hidden.has(p.treePart[tree])) continue;
      for (let j = 0; j + 2 < ids.length; j += 3) {
        if (++work >= STEP) {
          work = 0;
          yield;
        }
        if (own && hidden!.has(partOfCorners(own[ids[j]], own[ids[j + 1]], own[ids[j + 2]]))) continue;
        for (let q = 0; q < 3; q++) {
          const s = ids[j + q] * 6;
          for (let a = 0; a < 3; a++) c[q * 3 + a] = m[o + a * 4] * v[s] + m[o + a * 4 + 1] * v[s + 1] + m[o + a * 4 + 2] * v[s + 2] + m[o + a * 4 + 3];
        }
        if (!near(Math.min(c[1], c[4], c[7]), Math.min(c[0], c[3], c[6]), Math.min(c[2], c[5], c[8]), Math.max(c[0], c[3], c[6]), Math.max(c[2], c[5], c[8]))) continue;
        if (n + 18 > out.length) {
          if (out.length * 2 > MOST_NEAR) return null;
          const bigger = new Float32Array(out.length * 2);
          bigger.set(out);
          out = bigger;
        }
        for (let q = 0; q < 3; q++) for (let a = 0; a < 3; a++) out[n + q * 6 + a] = c[q * 3 + a];
        n += 18;
      }
    }
  }
  return out.slice(0, n);
}
/** Floats of the triangles near a few places past which the whole level's index is waited for. */
const MOST_NEAR = 1 << 28;
