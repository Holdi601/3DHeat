import { insideCut } from '../cut/draw';
import type { Dataset } from '../state/types';
import { filterColumnData } from './filterTables';
import type { ActiveFilter } from './types';
import type { Vec3 } from './pose';

/**
 * Clicking on things: which surface of the level a ray meets, and which drawn
 * data sample lies under the cursor.
 *
 * On the CPU rather than by reading the GPU's depth buffer back. WebGL2 cannot
 * read a depth attachment at all, so a readback pick would need a second,
 * position-writing pass in both backends; and depth alone says where, not
 * *what* - the part name has to come from the geometry anyway. The geometry is
 * already on this thread (the level in the store is the one the renderer
 * uploaded), so the only cost is an index over it, built in slices so it never
 * holds a frame.
 */

// ------------------------------------------------------------------- rays

export interface Ray {
  origin: Vec3;
  /** Unit length. */
  dir: Vec3;
}

/**
 * Möller-Trumbore: distance along the ray to the triangle, or -1.
 *
 * Both faces count. A level's walls are single-sided as often as not, and a
 * click on the back of one still means that wall.
 */
export function rayTriangle(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): number {
  const e1x = bx - ax;
  const e1y = by - ay;
  const e1z = bz - az;
  const e2x = cx - ax;
  const e2y = cy - ay;
  const e2z = cz - az;
  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-12) return -1;
  const inv = 1 / det;
  const tx = ox - ax;
  const ty = oy - ay;
  const tz = oz - az;
  const u = (tx * px + ty * py + tz * pz) * inv;
  if (u < 0 || u > 1) return -1;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < 0 || u + v > 1) return -1;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t > 0 ? t : -1;
}

// ---------------------------------------------------------- surface index

/** One set of triangles over the shared vertex buffer: ground, structures or water. */
export interface TriangleSet {
  name: 'ground' | 'structure' | 'water' | 'nav';
  indices: Uint32Array;
}

/**
 * A grid of columns over the level's footprint, each listing the triangles
 * that cross it.
 *
 * Columns rather than cubes because a level is wide and flat: on the test level
 * the footprint is kilometres across and the height a few hundred metres, so a
 * column of a few metres holds the terrain under it and whatever stands on it,
 * which is a few dozen triangles. A ray is walked through the columns it
 * crosses, nearest first, and stops at the first column whose own hit is
 * nearer than where the ray leaves it.
 *
 * The cell size is taken from the triangles themselves (twice the median
 * footprint of a sample), so a triangle is listed in one or two columns and
 * the index costs about two references per triangle - 4 bytes each. A triangle
 * whose footprint would cover more than `BIG_CELLS` columns - a backdrop plane,
 * a sea - is kept on a short list that every ray tests instead of being copied
 * into thousands of columns.
 */
export interface SurfaceIndex {
  sets: TriangleSet[];
  /** First global triangle id of each set; a triangle's id is its set's base plus its index. */
  setBase: Uint32Array;
  minX: number;
  minZ: number;
  minY: number;
  maxY: number;
  cell: number;
  nx: number;
  nz: number;
  /** `cellStart[c]`..`cellStart[c + 1]` is column c's slice of `refs`. */
  cellStart: Uint32Array;
  refs: Uint32Array;
  /** Triangles too large to list per column; tested by every ray. */
  big: Uint32Array;
  /** A long big list's own coarser grid (then `big` is empty), or null. */
  bigIndex: SurfaceIndex | null;
  /** Crowded columns' own finer grids, by column (their triangles are not in `refs`), or null. */
  fine: Map<number, SurfaceIndex> | null;
  /** Triangles listed in this grid. */
  triangles: number;
}

/** Columns past which a triangle goes on the big list rather than into each column. */
const BIG_CELLS = 256;
/** Ceiling on the column count: 4M columns is 16 MB of offsets. */
const MAX_CELLS = 1 << 22;
/** Triangles past which a column gets a finer grid of its own. */
const CROWDED = 512;
/** Big-list length past which it gets a coarser grid of its own. */
const BIG_LIST = 256;
/** Grids under grids, at most. */
const MAX_DEPTH = 2;

export interface BuildProgress {
  /** 0..1 over both passes. */
  fraction: number;
}

/**
 * Build the index in slices: a generator that yields after roughly `sliceRows`
 * triangles so its driver can hand the thread back between slices.
 *
 * Two passes - count, then fill - so the reference list is allocated once at
 * its exact size rather than grown, which at tens of millions of triangles is
 * the difference between one allocation and a series of copies.
 */
export function* buildSurfaceIndex(
  vertices: Float32Array,
  sets: TriangleSet[],
  sliceRows = 200_000,
): Generator<BuildProgress, SurfaceIndex, void> {
  const setBase = new Uint32Array(sets.length + 1);
  for (let s = 0; s < sets.length; s++) setBase[s + 1] = setBase[s] + Math.floor(sets[s].indices.length / 3);
  return yield* buildGrid(vertices, sets, setBase, null, { rows: sliceRows, n: 0, fraction: 0 }, 0);
}

/**
 * How often a build yields: every `rows` steps of work over all its grids - a triangle, a column
 * it lands in, a column passed - and the top grid's progress. Counted by triangles alone, a slice
 * of big triangles each over hundreds of columns was a 300 ms task.
 */
interface Slicing {
  rows: number;
  n: number;
  fraction: number;
}

/** Books `work` steps; true when a slice is done. */
function sliceDone(slice: Slicing, work: number): boolean {
  slice.n += work;
  if (slice.n < slice.rows) return false;
  slice.n = 0;
  return true;
}

/**
 * One grid over `ids` (global triangle ids; null: every triangle), then a finer
 * grid for each column still crowded in it, and a coarser one over its big list
 * when that is long. On a theatre hundreds of kilometres across, the column
 * count's ceiling makes the columns a kilometre wide, and a town or an airfield
 * then puts 10^4 to 10^5 triangles in one: every ray through it tested them
 * all, and a ground lookup cost tens of milliseconds.
 */
function* buildGrid(
  vertices: Float32Array,
  sets: TriangleSet[],
  setBase: Uint32Array,
  ids: Uint32Array | null,
  slice: Slicing,
  depth: number,
): Generator<BuildProgress, SurfaceIndex, void> {
  const triangles = ids ? ids.length : setBase[sets.length];
  const total = Math.max(1, triangles);
  // The finer and coarser grids under the top one report as its last step.
  const report = (f: number): BuildProgress => ({ fraction: depth === 0 ? (slice.fraction = f) : slice.fraction });
  // The k-th triangle's vertex offsets (times six) into `tv`; its global id back.
  const tv = new Int32Array(3);
  let cur = 0;
  const corners = (k: number): number => {
    const g = ids ? ids[k] : k;
    while (cur + 1 < sets.length && g >= setBase[cur + 1]) cur++;
    while (cur > 0 && g < setBase[cur]) cur--;
    const idx = sets[cur].indices;
    const t = (g - setBase[cur]) * 3;
    tv[0] = idx[t] * 6;
    tv[1] = idx[t + 1] * 6;
    tv[2] = idx[t + 2] * 6;
    return g;
  };

  // Footprint of what the triangles actually address, not the whole vertex buffer.
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let k = 0; k < triangles; k++) {
    corners(k);
    for (let j = 0; j < 3; j++) {
      const o = tv[j];
      const x = vertices[o];
      const y = vertices[o + 1];
      const z = vertices[o + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    if (sliceDone(slice, 1)) yield report((0.15 * k) / total);
  }
  if (!Number.isFinite(minX)) {
    minX = minZ = minY = 0;
    maxX = maxZ = maxY = 1;
  }

  // A finer grid has at most about two columns a triangle: hundreds of them sit under one level.
  const cell = chooseCellSize(vertices, triangles, corners, tv, maxX - minX, maxZ - minZ, depth === 0 ? MAX_CELLS : Math.max(64, triangles * 2));
  // Its sample sorted: booked as work too, or hundreds of small finer grids made one long slice (9 ms in a scrub's frame).
  if (sliceDone(slice, Math.min(triangles, 4096) * 8)) yield report(0.15);
  const nx = Math.max(1, Math.ceil((maxX - minX) / cell) + 1);
  const nz = Math.max(1, Math.ceil((maxZ - minZ) / cell) + 1);
  const cells = nx * nz;
  const inv = 1 / cell;

  const counts = new Uint32Array(cells + 1);
  let bigCount = 0;
  // The footprint in columns of the k-th triangle, into `span`; its global id back.
  const span = new Int32Array(4);
  const footprint = (k: number): number => {
    const g = corners(k);
    const a = tv[0];
    const b = tv[1];
    const c = tv[2];
    const x0 = Math.min(vertices[a], vertices[b], vertices[c]);
    const x1 = Math.max(vertices[a], vertices[b], vertices[c]);
    const z0 = Math.min(vertices[a + 2], vertices[b + 2], vertices[c + 2]);
    const z1 = Math.max(vertices[a + 2], vertices[b + 2], vertices[c + 2]);
    span[0] = clampCell(Math.floor((x0 - minX) * inv), nx);
    span[1] = clampCell(Math.floor((x1 - minX) * inv), nx);
    span[2] = clampCell(Math.floor((z0 - minZ) * inv), nz);
    span[3] = clampCell(Math.floor((z1 - minZ) * inv), nz);
    return g;
  };

  for (let k = 0; k < triangles; k++) {
    footprint(k);
    const w = span[1] - span[0] + 1;
    const h = span[3] - span[2] + 1;
    if (w * h > BIG_CELLS) bigCount++;
    else {
      for (let cz = span[2]; cz <= span[3]; cz++) {
        for (let cx = span[0]; cx <= span[1]; cx++) counts[cz * nx + cx + 1]++;
      }
    }
    if (sliceDone(slice, w * h > BIG_CELLS ? 1 : w * h)) yield report(0.15 + (0.35 * k) / total);
  }
  for (let c = 0; c < cells; c++) {
    counts[c + 1] += counts[c];
    if (sliceDone(slice, 1)) yield report(0.5);
  }
  let cellStart = counts;
  let refs = new Uint32Array(cellStart[cells]);
  const cursor = cellStart.slice(0, cells);
  const big = new Uint32Array(bigCount);
  let bigAt = 0;

  for (let k = 0; k < triangles; k++) {
    const g = footprint(k);
    const w = span[1] - span[0] + 1;
    const h = span[3] - span[2] + 1;
    if (w * h > BIG_CELLS) big[bigAt++] = g;
    else {
      for (let cz = span[2]; cz <= span[3]; cz++) {
        for (let cx = span[0]; cx <= span[1]; cx++) refs[cursor[cz * nx + cx]++] = g;
      }
    }
    if (sliceDone(slice, w * h > BIG_CELLS ? 1 : w * h)) yield report(0.5 + (0.35 * k) / total);
  }

  // A crowded column gets a finer grid of its own over its triangles, and leaves the list.
  let fine: Map<number, SurfaceIndex> | null = null;
  if (depth < MAX_DEPTH) {
    for (let c = 0; c < cells; c++) {
      if (sliceDone(slice, 1)) yield report(depth === 0 ? 0.85 + (0.1 * c) / cells : slice.fraction);
      if (cellStart[c + 1] - cellStart[c] <= CROWDED) continue;
      const sub = yield* buildGrid(vertices, sets, setBase, refs.subarray(cellStart[c], cellStart[c + 1]), slice, depth + 1);
      // Only where it splits them: the same triangles stacked in one place stay a list.
      if (sub.nx * sub.nz < 4 || sub.cell > cell * 0.5) continue;
      (fine ??= new Map()).set(c, sub);
    }
    if (fine) {
      const kept = new Uint32Array(cells + 1);
      for (let c = 0; c < cells; c++) {
        kept[c + 1] = kept[c] + (fine.has(c) ? 0 : cellStart[c + 1] - cellStart[c]);
        if (sliceDone(slice, 1)) yield report(slice.fraction);
      }
      const left = new Uint32Array(kept[cells]);
      for (let c = 0; c < cells; c++) {
        if (!fine.has(c)) left.set(refs.subarray(cellStart[c], cellStart[c + 1]), kept[c]);
        if (sliceDone(slice, 1 + (cellStart[c + 1] - cellStart[c]))) yield report(slice.fraction);
      }
      cellStart = kept;
      refs = left;
    }
  }
  // A long big list gets a coarser grid of its own: its triangles' own footprints set the columns.
  const bigIndex = depth < MAX_DEPTH && big.length > BIG_LIST ? yield* buildGrid(vertices, sets, setBase, big, slice, depth + 1) : null;

  return { sets, setBase, minX, minZ, minY, maxY, cell, nx, nz, cellStart, refs, big: bigIndex ? new Uint32Array(0) : big, bigIndex, fine, triangles };
}

/** Run a slice generator to the end on the spot; for tests and small levels. */
export function finish<T>(gen: Generator<unknown, T, void>): T {
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
  }
}

function clampCell(v: number, n: number): number {
  return v < 0 ? 0 : v >= n ? n - 1 : v;
}

/**
 * Column size: twice the median horizontal footprint of a sample of triangles,
 * held between the bounds that keep the column count sane.
 *
 * The median rather than the mean because a level's size distribution has a
 * long tail - a few huge backdrop triangles would drag a mean up to the point
 * where every column holds a city block.
 */
function chooseCellSize(vertices: Float32Array, triangles: number, corners: (k: number) => number, tv: Int32Array, spanX: number, spanZ: number, maxCells: number): number {
  const area = Math.max(1e-6, spanX) * Math.max(1e-6, spanZ);
  const samples: number[] = [];
  const step = Math.max(1, Math.floor(triangles / 4096));
  for (let k = 0; k < triangles; k += step) {
    corners(k);
    const a = tv[0];
    const b = tv[1];
    const c = tv[2];
    const w = Math.max(vertices[a], vertices[b], vertices[c]) - Math.min(vertices[a], vertices[b], vertices[c]);
    const d = Math.max(vertices[a + 2], vertices[b + 2], vertices[c + 2]) - Math.min(vertices[a + 2], vertices[b + 2], vertices[c + 2]);
    samples.push(Math.max(w, d));
  }
  samples.sort((p, q) => p - q);
  const median = samples.length ? samples[samples.length >> 1] : 1;
  // Never so small that the grid outgrows `maxCells`, never so large that the
  // whole level is a handful of columns.
  const floor = Math.sqrt(area / maxCells);
  const ceiling = Math.max(floor, Math.sqrt(area / 64));
  return Math.max(floor, Math.min(ceiling, Math.max(1e-3, median * 2)));
}

export interface SurfaceHit {
  t: number;
  point: Vec3;
  /** Which set the triangle is in, and its index within that set. */
  set: number;
  triangle: number;
}

/** Surfaces one over the other `groundUnder` looks through at most: a tall house's floors. */
const MOST_FLOORS = 64;

/**
 * The first surface along `ray` that is no structure: the ground under a roof and its floors. Where there is none, the
 * last surface met; null when the ray meets nothing. `hitAt`: the nearest surface along a ray.
 */
export function groundUnder(ray: Ray, hitAt: (ray: Ray) => { t: number; point: Vec3; structure: boolean } | null): Vec3 | null {
  const { dir } = ray;
  let origin = ray.origin;
  let last: Vec3 | null = null;
  for (let k = 0; k < MOST_FLOORS; k++) {
    const hit = hitAt({ origin, dir });
    if (!hit) return last;
    last = hit.point;
    if (!hit.structure) return last;
    // On from just past it.
    const t = hit.t + 0.01;
    origin = { x: origin.x + dir.x * t, y: origin.y + dir.y * t, z: origin.z + dir.z * t };
  }
  return last;
}

/**
 * The nearest triangle the ray meets, or null.
 *
 * A 2D walk (Amanatides-Woo) through the columns under the ray. Each column's
 * triangles are tested in full (a crowded column's through its own finer grid,
 * walked the same way); a hit only ends the walk once it is nearer than the
 * point where the ray leaves the column, since a triangle listed here may be
 * met further on, in a column not yet visited, by something nearer. `accept`,
 * when given, passes over hits on geometry the view is not drawing.
 */
export function raycastSurface(
  index: SurfaceIndex,
  vertices: Float32Array,
  ray: Ray,
  maxT = Infinity,
  accept: ((x: number, y: number, z: number) => boolean) | null = null,
  /** As `accept`, by the ray's length to the hit and the triangle's id. */
  acceptTriangle: ((t: number, id: number) => boolean) | null = null,
): SurfaceHit | null {
  const { origin: o, dir: d } = ray;
  let best = maxT;
  let bestId = -1;

  const test = (id: number) => {
    const s = setOf(index, id);
    const tri = id - index.setBase[s];
    const idx = index.sets[s].indices;
    const a = idx[tri * 3] * 6;
    const b = idx[tri * 3 + 1] * 6;
    const c = idx[tri * 3 + 2] * 6;
    const t = rayTriangle(
      o.x, o.y, o.z, d.x, d.y, d.z,
      vertices[a], vertices[a + 1], vertices[a + 2],
      vertices[b], vertices[b + 1], vertices[b + 2],
      vertices[c], vertices[c + 1], vertices[c + 2],
    );
    if (t > 0 && t < best) {
      // Geometry the view is not drawing - sliced away, or past the distance
      // cull - is not there to click, and the ray goes on through it.
      if (accept && !accept(o.x + d.x * t, o.y + d.y * t, o.z + d.z * t)) return;
      if (acceptTriangle && !acceptTriangle(t, id)) return;
      best = t;
      bestId = id;
    }
  };

  const walk = (g: SurfaceIndex) => {
    if (g.bigIndex) walk(g.bigIndex);
    for (let i = 0; i < g.big.length; i++) test(g.big[i]);

    // The ray's stretch over the grid's footprint and height band.
    const x0 = g.minX;
    const z0 = g.minZ;
    const x1 = x0 + g.nx * g.cell;
    const z1 = z0 + g.nz * g.cell;
    let tMin = 0;
    let tMax = best;
    const slab = (orig: number, dir: number, lo: number, hi: number) => {
      if (Math.abs(dir) < 1e-15) {
        if (orig < lo || orig > hi) tMax = -1;
        return;
      }
      let a = (lo - orig) / dir;
      let b = (hi - orig) / dir;
      if (a > b) [a, b] = [b, a];
      if (a > tMin) tMin = a;
      if (b < tMax) tMax = b;
    };
    slab(o.x, d.x, x0, x1);
    slab(o.z, d.z, z0, z1);
    // A little headroom on the height band, so a ray grazing the top of the
    // tallest thing is not clipped off it by rounding.
    const pad = (g.maxY - g.minY) * 1e-4 + 1e-3;
    slab(o.y, d.y, g.minY - pad, g.maxY + pad);
    if (!(tMax >= tMin && tMax > 0)) return;

    const inv = 1 / g.cell;
    const sx = o.x + d.x * tMin;
    const sz = o.z + d.z * tMin;
    let cx = clampCell(Math.floor((sx - x0) * inv), g.nx);
    let cz = clampCell(Math.floor((sz - z0) * inv), g.nz);
    const stepX = d.x > 0 ? 1 : d.x < 0 ? -1 : 0;
    const stepZ = d.z > 0 ? 1 : d.z < 0 ? -1 : 0;
    const nextX = stepX > 0 ? x0 + (cx + 1) * g.cell : x0 + cx * g.cell;
    const nextZ = stepZ > 0 ? z0 + (cz + 1) * g.cell : z0 + cz * g.cell;
    let tX = stepX !== 0 ? (nextX - o.x) / d.x : Infinity;
    let tZ = stepZ !== 0 ? (nextZ - o.z) / d.z : Infinity;
    const dtX = stepX !== 0 ? g.cell / Math.abs(d.x) : Infinity;
    const dtZ = stepZ !== 0 ? g.cell / Math.abs(d.z) : Infinity;
    const fine = g.fine;
    for (;;) {
      const c = cz * g.nx + cx;
      const sub = fine ? fine.get(c) : undefined;
      if (sub) walk(sub);
      else for (let r = g.cellStart[c]; r < g.cellStart[c + 1]; r++) test(g.refs[r]);
      const exit = Math.min(tX, tZ, tMax);
      if (best <= exit + 1e-6 || exit >= tMax) break;
      if (tX < tZ) {
        cx += stepX;
        tX += dtX;
        if (cx < 0 || cx >= g.nx) break;
      } else {
        cz += stepZ;
        tZ += dtZ;
        if (cz < 0 || cz >= g.nz) break;
      }
    }
  };
  walk(index);

  if (bestId < 0) return null;
  const set = setOf(index, bestId);
  return {
    t: best,
    point: { x: o.x + d.x * best, y: o.y + d.y * best, z: o.z + d.z * best },
    set,
    triangle: bestId - index.setBase[set],
  };
}

function setOf(index: SurfaceIndex, id: number): number {
  let s = 0;
  while (s + 1 < index.sets.length && id >= index.setBase[s + 1]) s++;
  return s;
}

/**
 * The source part a triangle came from, by its index within its set.
 *
 * `runs` is (part, end) pairs over the set's triangles in order, as the model
 * worker records them for a set it did not simplify; a binary search finds the
 * run the triangle is in.
 */
export function partOfTriangle(runs: Uint32Array | null | undefined, triangle: number): number {
  if (!runs || runs.length < 2) return -1;
  let lo = 0;
  let hi = runs.length / 2;
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    if (runs[m * 2 + 1] <= triangle) lo = m + 1;
    else hi = m;
  }
  return lo < runs.length / 2 ? runs[lo * 2] : -1;
}

/**
 * The part a point most likely belongs to, from the parts' bounding boxes.
 *
 * For a set the simplifier rebuilt, where triangles no longer say which part
 * they came from. The smallest box of the right class that holds the point
 * (grown by `slack` for the simplifier's own error) is the best guess there is,
 * and the card says it is a guess.
 */
export function partByBounds(
  bounds: Float32Array | null | undefined,
  classes: ReadonlyArray<string> | null | undefined,
  cls: string,
  p: Vec3,
  slack: number,
): number {
  if (!bounds || !classes) return -1;
  let best = -1;
  let bestVolume = Infinity;
  for (let i = 0; i < classes.length; i++) {
    if (classes[i] !== cls) continue;
    const o = i * 6;
    if (
      p.x < bounds[o] - slack || p.x > bounds[o + 3] + slack ||
      p.y < bounds[o + 1] - slack || p.y > bounds[o + 4] + slack ||
      p.z < bounds[o + 2] - slack || p.z > bounds[o + 5] + slack
    ) continue;
    const volume =
      Math.max(slack, bounds[o + 3] - bounds[o]) *
      Math.max(slack, bounds[o + 4] - bounds[o + 1]) *
      Math.max(slack, bounds[o + 5] - bounds[o + 2]);
    if (volume < bestVolume) {
      bestVolume = volume;
      best = i;
    }
  }
  return best;
}

// ------------------------------------------------------------ data samples

/**
 * What the heat pass drew last frame, as far as which rows it drew.
 *
 * The same rules the vertex shaders apply, said once on the CPU: the time
 * window's rows, the filters, the group and split tables, the lifetime, the
 * distance cull and a slice that clips. Captured per frame by the engine, so a
 * click is answered against what was on screen when it was made.
 */
export interface DrawnRows {
  rowLo: number;
  rowHi: number;
  filters: ActiveFilter[];
  /** Group table, applied when `useSign`; see `frameSignTables`. */
  teamSign: Int8Array | null;
  useSign: boolean;
  splitMode: import('./types').SplitMode;
  splitColumn: string | null;
  splitSign: Int8Array | null;
  splitPositive: [number, number];
  splitNegative: [number, number];
  lifetime: { now: number; defaultLifetime: number } | null;
  cull: { near: number; far: number; planar: boolean; eye: Vec3; forward: Vec3 } | null;
  /** The data's cut, when it leaves nothing outside (`cut/draw.ts`). */
  clip: Float32Array | null;
  /**
   * A parallel view's cut (`FlyCamera.cut`): only rows between `near` and
   * `far` along `forward` from `eye` are drawn - the projection's own planes,
   * so a row the cut takes away is not counted, picked or summed. Absent or
   * null: no cut.
   */
  cut?: { near: number; far: number; eye: Vec3; forward: Vec3 } | null;
  /** Ground-projected heat draws every row at this height. */
  groundY: number | null;
}

/**
 * Per-filter column values, resolved once per pick rather than per row.
 */
function resolveFilters(ds: Dataset, d: DrawnRows): Array<{ f: ActiveFilter; data: ArrayLike<number> | null }> {
  return d.filters.map((f) => ({ f, data: filterColumnData(ds, f.column) }));
}

/** Whether row `i` was drawn, by the rules the shaders apply. */
export function rowDrawn(
  ds: Dataset,
  i: number,
  d: DrawnRows,
  resolved = resolveFilters(ds, d),
  split: ArrayLike<number> | null = d.splitColumn ? filterColumnData(ds, d.splitColumn) : null,
): boolean {
  if (i < d.rowLo || i >= d.rowHi) return false;
  const x = ds.px[i];
  const y = d.groundY ?? ds.py[i];
  const z = ds.pz[i];
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;

  if (d.cull && (d.cull.near > 0 || d.cull.far > 0)) {
    const e = d.cull.eye;
    const dist = d.cull.planar
      ? (x - e.x) * d.cull.forward.x + (y - e.y) * d.cull.forward.y + (z - e.z) * d.cull.forward.z
      : Math.hypot(x - e.x, y - e.y, z - e.z);
    if (dist < d.cull.near) return false;
    if (d.cull.far > 0 && dist > d.cull.far) return false;
  }

  if (d.cut) {
    const e = d.cut.eye;
    const dist = (x - e.x) * d.cut.forward.x + (y - e.y) * d.cut.forward.y + (z - e.z) * d.cut.forward.z;
    if (dist < d.cut.near || dist > d.cut.far) return false;
  }

  for (const { f, data } of resolved) {
    // A slot whose column is gone uploads nothing the shader could pass.
    if (!data) return false;
    const v = data[i];
    if (f.kind === 'range') {
      if (!(v >= f.min && v <= f.max)) return false;
    } else {
      const c = Math.trunc(v);
      if (!f.mask || c < 0 || c >= f.mask.length || f.mask[c] === 0) return false;
    }
  }

  if (d.useSign) {
    const g = ds.teamId ? ds.teamId[i] : 0;
    const groupSign = d.teamSign && g < d.teamSign.length ? d.teamSign[g] : 1;
    let sign = groupSign;
    if (d.splitMode !== 0) {
      if (groupSign === 0) return false;
      if (!split) return false;
      const v = split[i];
      if (d.splitMode === 1 || d.splitMode === 3) {
        const cat = Math.round(v);
        sign = d.splitSign && cat >= 0 && cat < d.splitSign.length ? d.splitSign[cat] : 0;
      } else {
        sign =
          v >= d.splitPositive[0] && v <= d.splitPositive[1]
            ? 1
            : v >= d.splitNegative[0] && v <= d.splitNegative[1]
              ? -1
              : 0;
      }
    }
    if (sign === 0) return false;
  }

  if (d.lifetime && ds.time && ds.lifetime) {
    const raw = ds.lifetime[i];
    const life = raw < 0 ? d.lifetime.defaultLifetime : raw;
    if (Math.max(0, d.lifetime.now - ds.time[i]) > life) return false;
  }

  return insideCut(d.clip, x, y, z);
}

/**
 * The side a drawn row adds to: +1, -1 (difference, a two-sided split), or 0
 * for a row the group or split tables drop. 1 when the frame uses no sign.
 * The same tables `rowDrawn` applies, read for their value rather than as a
 * yes or no (render/heatStack.ts).
 */
export function rowSign(ds: Dataset, i: number, d: DrawnRows, split: ArrayLike<number> | null): number {
  if (!d.useSign) return 1;
  const g = ds.teamId ? ds.teamId[i] : 0;
  const groupSign = d.teamSign && g < d.teamSign.length ? d.teamSign[g] : 1;
  if (d.splitMode === 0) return groupSign;
  if (groupSign === 0 || !split) return 0;
  const v = split[i];
  if (d.splitMode === 1 || d.splitMode === 3) {
    const cat = Math.round(v);
    return d.splitSign && cat >= 0 && cat < d.splitSign.length ? d.splitSign[cat] : 0;
  }
  return v >= d.splitPositive[0] && v <= d.splitPositive[1] ? 1 : v >= d.splitNegative[0] && v <= d.splitNegative[1] ? -1 : 0;
}

/** A column-major view-projection (OpenGL clip space) and the canvas it maps onto. */
export interface ScreenSpace {
  viewProj: ArrayLike<number>;
  width: number;
  height: number;
}

/** Where a world point lands, in CSS pixels, with its clip w; null when clipped. */
export function projectPoint(s: ScreenSpace, x: number, y: number, z: number): { x: number; y: number; w: number } | null {
  const e = s.viewProj;
  const cx = e[0] * x + e[4] * y + e[8] * z + e[12];
  const cy = e[1] * x + e[5] * y + e[9] * z + e[13];
  const cz = e[2] * x + e[6] * y + e[10] * z + e[14];
  const w = e[3] * x + e[7] * y + e[11] * z + e[15];
  if (w <= 1e-9) return null;
  const nz = cz / w;
  // Outside the near and far planes is not drawn, so not clickable.
  if (nz < -1 || nz > 1) return null;
  return { x: (cx / w * 0.5 + 0.5) * s.width, y: (1 - (cy / w * 0.5 + 0.5)) * s.height, w };
}

export interface RowPick {
  row: number;
  /** Screen distance to the click, CSS pixels. */
  pixels: number;
  /** The position it was drawn at, world. */
  point: Vec3;
  /** Clip w: view depth under perspective, for breaking ties nearest first. */
  depth: number;
}

/**
 * Nearest drawn row to a click, scanning `rows` in slices.
 *
 * A ray test first, because it is a handful of multiplications against the
 * projection's dozen and almost every row fails it: a row whose distance from
 * the click's ray is more than the pick radius at its depth cannot project
 * within the radius. Only the survivors are projected and checked against the
 * filters. `worldPerPixel(t)` is the size of one CSS pixel at distance t along
 * the ray - growing with t under perspective, constant under a parallel view.
 *
 * Yields every `sliceRows` rows so the caller can spread a scan of tens of
 * millions of rows over several frames.
 */
export function* nearestDrawnRow(
  ds: Dataset,
  drawn: DrawnRows,
  screen: ScreenSpace,
  click: { x: number; y: number },
  ray: Ray,
  worldPerPixel: (t: number) => number,
  radiusPx: number,
  sliceRows = 262_144,
): Generator<number, RowPick | null, void> {
  const resolved = resolveFilters(ds, drawn);
  const split = drawn.splitColumn ? filterColumnData(ds, drawn.splitColumn) : null;
  const { px, py, pz } = ds;
  const gy = drawn.groundY;
  const ox = ray.origin.x;
  const oy = ray.origin.y;
  const oz = ray.origin.z;
  const dx = ray.dir.x;
  const dy = ray.dir.y;
  const dz = ray.dir.z;
  // A pixel's world size is linear in t (or constant), so the cone's radius
  // squared is (a + b t)^2 - sampled at two distances to recover a and b.
  const a = worldPerPixel(0) * radiusPx * 1.5;
  const b = (worldPerPixel(1) * radiusPx * 1.5 - a);
  let best: RowPick | null = null;
  const r2 = radiusPx * radiusPx;
  for (let i = drawn.rowLo; i < drawn.rowHi; i++) {
    if ((i - drawn.rowLo) % sliceRows === sliceRows - 1) yield (i - drawn.rowLo) / Math.max(1, drawn.rowHi - drawn.rowLo);
    const x = px[i];
    const y = gy ?? py[i];
    const z = pz[i];
    const vx = x - ox;
    const vy = y - oy;
    const vz = z - oz;
    const t = vx * dx + vy * dy + vz * dz;
    if (!(t > 0)) continue;
    const perp2 = vx * vx + vy * vy + vz * vz - t * t;
    const rad = a + b * t;
    if (perp2 > rad * rad) continue;
    const p = projectPoint(screen, x, y, z);
    if (!p) continue;
    const ddx = p.x - click.x;
    const ddy = p.y - click.y;
    const d2 = ddx * ddx + ddy * ddy;
    if (d2 > r2) continue;
    const pixels = Math.sqrt(d2);
    // Nearest on screen; within half a pixel, nearest to the camera, which is
    // the one drawn on top.
    if (best && (pixels > best.pixels + 0.5 || (pixels > best.pixels - 0.5 && p.w >= best.depth))) continue;
    if (!rowDrawn(ds, i, drawn, resolved, split)) continue;
    best = { row: i, pixels, point: { x, y, z }, depth: p.w };
  }
  return best;
}

/**
 * Nearest of a small list of drawn things - the box replay's boxes - each with
 * its own pick radius in pixels.
 */
export function nearestPoint(
  screen: ScreenSpace,
  click: { x: number; y: number },
  points: Float32Array,
  stride: number,
  count: number,
  radiusPx: (w: number) => number,
): { index: number; pixels: number; depth: number } | null {
  let best: { index: number; pixels: number; depth: number } | null = null;
  for (let i = 0; i < count; i++) {
    const o = i * stride;
    const p = projectPoint(screen, points[o], points[o + 1], points[o + 2]);
    if (!p) continue;
    const pixels = Math.hypot(p.x - click.x, p.y - click.y);
    if (pixels > radiusPx(p.w)) continue;
    if (best && (pixels > best.pixels + 0.5 || (pixels > best.pixels - 0.5 && p.w >= best.depth))) continue;
    best = { index: i, pixels, depth: p.w };
  }
  return best;
}
