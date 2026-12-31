/**
 * A big level cut into slabs of at most ~128 MB a buffer.
 *
 * The browser's GPU process spent 70-120 ms of one frame on each of a 1.4 GB level's near-gigabyte buffers (made
 * and first written, its memory cleared), while buffers of ~110 MB made one a frame stayed at 20 ms or less. So
 * a level whose vertices or index sets are past `SLAB_BYTES` is drawn as several meshes: slab k holds the vertices
 * [k * slabVerts, (k + 1) * slabVerts) - views of the level's own arrays, no copy - and the triangles (edges) whose
 * corners all lie in that range, numbered from the slab's first vertex. The few triangles that reach across a
 * slab's end (a part of the file cut by it: 17k of a 48M-triangle theatre's) go into one more mesh, the spill,
 * with copies of their vertices.
 *
 * The split runs a slice at a time (a generator: each `next()` is about `SPLIT_SLICE` indices of work), so the
 * renderer spreads it over frames beside the uploads.
 */

/** The largest buffer a slab is given (vertices: 24 bytes each; an index set: 4 bytes an index). */
export const SLAB_BYTES = 128 * 1024 * 1024;

/** Indices one step of the split goes through: a few milliseconds (a million ran 36 to 44 in a level's first frames). */
export const SPLIT_SLICE = 1 << 18;

/**
 * A tiled terrain's placed objects (`ModelLevel.cullStructures`) are cut into slabs of this size instead: their
 * vertices come in order of place (`ParseOptions.only`), so each slab covers one patch of the map, and a slab out
 * of view or out of reach is not drawn (`slabOutOfReach`).
 */
export const CULL_SLAB_BYTES = 8 * 1024 * 1024;
/** Placed objects are drawn this far from the camera, further when it is high (twice its height), at most `OBJECT_REACH_MAX`. */
export const OBJECT_REACH = 2500;
export const OBJECT_REACH_MAX = 6000;

/** The box of slab `k`'s vertices (position + normal, 6 floats a vertex). */
export function slabBounds(vertices: Float32Array, plan: SlabPlan, k: number): { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number } {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const end = Math.min(plan.vertexCount, (k + 1) * plan.slabVerts) * 6;
  for (let i = k * plan.slabVerts * 6; i < end; i += 6) {
    const x = vertices[i], y = vertices[i + 1], z = vertices[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

/** How far placed objects are drawn from a camera `above` metres over the ground. */
export function objectReach(above: number): number {
  return Math.min(OBJECT_REACH_MAX, Math.max(OBJECT_REACH, (Number.isFinite(above) ? Math.max(0, above) : 0) * 2));
}

/** Whether box `b` is further than `reach` from the camera at `cam` (x, y, z). */
export function beyondReach(b: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }, cam: ArrayLike<number>, reach: number): boolean {
  const dx = Math.max(b.minX - cam[0], 0, cam[0] - b.maxX);
  const dy = Math.max(b.minY - cam[1], 0, cam[1] - b.maxY);
  const dz = Math.max(b.minZ - cam[2], 0, cam[2] - b.maxZ);
  return dx * dx + dy * dy + dz * dz > reach * reach;
}

/**
 * One slab's part of an index set, not cut out: the stretches of the level's own list that lie in the slab, numbered
 * from its first vertex as they are written to the GPU a slice at a time (`write`). Cut out, a level's index lists
 * were on the page twice until the last of them was up: 1.7 GB more for a 144M-triangle theatre, garbage right after.
 */
export class SlabRuns {
  readonly length: number;
  /** Where the last `write` ended: the run, and the position of its first index. */
  private run = 0;
  private runAt = 0;

  /** `runs`: start and end of each stretch in `src`, in order. */
  constructor(
    private readonly src: Uint32Array,
    private readonly runs: Uint32Array,
    private readonly lo: number,
  ) {
    let n = 0;
    for (let r = 0; r < runs.length; r += 2) n += runs[r + 1] - runs[r];
    this.length = n;
  }

  get byteLength(): number {
    return this.length * 4;
  }

  /** Fills `out` with the indices from the `at`th on. */
  write(at: number, out: Uint32Array): void {
    if (at < this.runAt) this.run = this.runAt = 0;
    const { src, runs, lo } = this;
    let done = 0;
    while (done < out.length && this.run < runs.length) {
      const start = runs[this.run];
      const size = runs[this.run + 1] - start;
      const skip = at + done - this.runAt;
      if (skip >= size) {
        this.run += 2;
        this.runAt += size;
        continue;
      }
      const n = Math.min(out.length - done, size - skip);
      for (let i = 0; i < n; i++) out[done + i] = src[start + skip + i] - lo;
      done += n;
    }
  }

  /** All of them, copied out. */
  all(): Uint32Array {
    const out = new Uint32Array(this.length);
    this.write(0, out);
    return out;
  }
}

/** An index list, or a slab's stretches of one. */
export type IndexList = Uint32Array | SlabRuns;

/** A mesh as the renderers upload it (`MeshSource` in each). */
export interface SlabSource<I extends IndexList = Uint32Array> {
  vertices: Float32Array;
  colours: Float32Array | null | undefined;
  uvs: Float32Array | null | undefined;
  indices: I;
  structureIndices: I;
  structureEdges: Uint32Array;
  waterIndices: Uint32Array;
  uvTiles?: Uint16Array | null;
  tileRects?: Float32Array | null;
  /** Painted ground's layer weights (`ModelLevel.uvBlend`). */
  uvBlend?: Uint32Array | null;
}

/** How a level is cut: `count` slabs of `slabVerts` vertices (the last one shorter). */
export interface SlabPlan {
  slabVerts: number;
  count: number;
  vertexCount: number;
}

/** A level's index sets, as the slabs and the spill are cut from (water is never simplified, the rest may be). */
export interface SlabSets {
  ground: Uint32Array;
  structure: Uint32Array;
  edges: Uint32Array;
  water: Uint32Array;
}

/** The level cut: each slab's mesh (views of the level's vertices), and the spill's (copies), when any. */
export interface SlabSplit {
  slabs: SlabSource<IndexList>[];
  spill: SlabSource | null;
}

/**
 * How `src` is cut, or null when it fits in one buffer each. As many slabs as its vertices or its biggest index set
 * need, the vertices shared out evenly (the index sets follow them, about evenly).
 */
export function slabPlan(
  src: SlabSource,
  slabBytes = SLAB_BYTES,
): SlabPlan | null {
  const vertexCount = Math.floor(src.vertices.length / 6);
  const biggestSet = Math.max(
    src.indices.length,
    src.structureIndices.length,
    src.structureEdges.length,
    src.waterIndices.length,
  );
  const count = Math.max(
    Math.ceil((vertexCount * 24) / slabBytes),
    Math.ceil((biggestSet * 4) / slabBytes),
  );
  if (count <= 1 || vertexCount === 0) return null;
  return { slabVerts: Math.ceil(vertexCount / count), count, vertexCount };
}

/** One index set cut: each slab's primitives (renumbered) and the ones across slabs (as they were). */
export interface SetSplit {
  slabs: Uint32Array[];
  spill: Uint32Array;
}

/**
 * Goes through the primitives of `per` (3 or 2) indices in [from, to) of `src` in runs that lie in one slab:
 * `run(k, start, end)` for each, `run(-1, start, end)` for each run of primitives across slabs. A corner past the
 * last vertex (a broken file) falls in no slab: its primitive spills. Plain loops, out of the generator, so they
 * compile as such; a level's parts lie in runs, so the callback is rare.
 */
function scan(
  src: Uint32Array,
  per: number,
  n: number,
  slabs: number,
  from: number,
  to: number,
  run: (k: number, start: number, end: number) => void,
): void {
  let i = from;
  while (i < to) {
    const k = Math.floor(src[i] / n);
    const lo = k * n;
    const hi = lo + n;
    let e = i;
    if (k < slabs) {
      if (per === 3) {
        while (e < to) {
          const x = src[e];
          const y = src[e + 1];
          const z = src[e + 2];
          if (x < lo || x >= hi || y < lo || y >= hi || z < lo || z >= hi)
            break;
          e += 3;
        }
      } else {
        while (e < to) {
          const x = src[e];
          const y = src[e + 1];
          if (x < lo || x >= hi || y < lo || y >= hi) break;
          e += 2;
        }
      }
    }
    if (e > i) {
      run(k, i, e);
      i = e;
      continue;
    }
    // A run of primitives across slabs, spilled as one.
    e = i + per;
    while (e < to && spills(src, per, n, slabs, e)) e += per;
    run(-1, i, e);
    i = e;
  }
}

/** Whether the primitive at `i` reaches across slabs (or past the last). */
function spills(
  src: Uint32Array,
  per: number,
  n: number,
  slabs: number,
  i: number,
): boolean {
  const k = Math.floor(src[i] / n);
  if (k >= slabs) return true;
  const lo = k * n;
  const hi = lo + n;
  for (let j = 1; j < per; j++) {
    const v = src[i + j];
    if (v < lo || v >= hi) return true;
  }
  return false;
}

/** Numbers `o[from..to)` from the slab's first vertex. */
function rebase(o: Uint32Array, from: number, to: number, lo: number): void {
  for (let j = from; j < to; j++) o[j] -= lo;
}

/** `src` (primitives of `per` indices) cut by `plan`: a count pass and a fill pass, a slice a step. */
function* splitSet(
  src: Uint32Array,
  per: number,
  plan: SlabPlan,
  slice: number,
): Generator<void, SetSplit, void> {
  const n = plan.slabVerts;
  const k = plan.count;
  const len = src.length - (src.length % per);
  const step = Math.max(per, slice - (slice % per));
  const counts = new Float64Array(k + 1);
  const count = (s: number, a: number, b: number) => {
    counts[s < 0 ? k : s] += b - a;
  };
  for (let i = 0; i < len; i += step) {
    scan(src, per, n, k, i, Math.min(len, i + step), count);
    yield;
  }
  // Made one a step: each is zeroed as it is made, tens of megabytes.
  const slabs: Uint32Array[] = [];
  for (let s = 0; s < k; s++) {
    slabs.push(new Uint32Array(counts[s]));
    if (counts[s] > slice) yield;
  }
  const spill = new Uint32Array(counts[k]);
  const at = new Float64Array(k + 1);
  const fill = (s: number, a: number, b: number) => {
    if (s < 0) {
      spill.set(src.subarray(a, b), at[k]);
      at[k] += b - a;
      return;
    }
    const o = slabs[s];
    const w = at[s];
    o.set(src.subarray(a, b), w);
    rebase(o, w, w + b - a, s * n);
    at[s] = w + b - a;
  };
  for (let i = 0; i < len; i += step) {
    scan(src, per, n, k, i, Math.min(len, i + step), fill);
    yield;
  }
  return { slabs, spill };
}

/** Stretches a set may lie in and still be left where it is, at least; more only for a set with so many triangles. */
const MANY_RUNS = 1 << 16;

/**
 * As `splitSet` for triangles, but with each slab's as the stretches of `src` they lie in (`SlabRuns`): a level's
 * parts lie in runs, so they are few. A set that jumps between slabs all the time is cut out after all.
 */
function* runSet(
  src: Uint32Array,
  plan: SlabPlan,
  slice: number,
): Generator<void, { slabs: IndexList[]; spill: Uint32Array }, void> {
  const len = src.length - (src.length % 3);
  const step = Math.max(3, slice - (slice % 3));
  const most = Math.max(MANY_RUNS, len / 256);
  const runs: number[][] = Array.from({ length: plan.count + 1 }, () => []);
  let count = 0;
  const note = (k: number, a: number, b: number) => {
    const r = runs[k < 0 ? plan.count : k];
    if (r.length && r[r.length - 1] === a) r[r.length - 1] = b;
    else {
      r.push(a, b);
      count++;
    }
  };
  for (let i = 0; i < len; i += step) {
    scan(src, 3, plan.slabVerts, plan.count, i, Math.min(len, i + step), note);
    yield;
    if (count > most) return yield* splitSet(src, 3, plan, slice);
  }
  const spill = new SlabRuns(src, Uint32Array.from(runs[plan.count]), 0).all();
  return {
    slabs: runs.slice(0, plan.count).map((r, k) => new SlabRuns(src, Uint32Array.from(r), k * plan.slabVerts)),
    spill,
  };
}

const NONE = new Uint32Array(0);

/** Slab `k`'s vertex arrays: views of the level's own. */
export function slabVertices(
  src: SlabSource,
  plan: SlabPlan,
  k: number,
): Pick<SlabSource, "vertices" | "colours" | "uvs" | "uvTiles" | "tileRects" | "uvBlend"> {
  const a = k * plan.slabVerts;
  const b = Math.min(plan.vertexCount, a + plan.slabVerts);
  const n = plan.vertexCount;
  return {
    vertices: src.vertices.subarray(a * 6, b * 6),
    colours:
      src.colours && src.colours.length >= n * 3
        ? src.colours.subarray(a * 3, b * 3)
        : null,
    uvs:
      src.uvs && src.uvs.length >= n * 2
        ? src.uvs.subarray(a * 2, b * 2)
        : null,
    uvTiles:
      src.uvTiles && src.uvTiles.length >= n
        ? src.uvTiles.subarray(a, b)
        : null,
    tileRects: src.tileRects,
    uvBlend:
      src.uvBlend && src.uvBlend.length >= n
        ? src.uvBlend.subarray(a, b)
        : null,
  };
}

/**
 * The spill mesh: copies of the vertices `sets` use, the sets renumbered to them. Null when there is nothing to
 * spill.
 */
export function* spillMesh(
  src: SlabSource,
  plan: SlabPlan,
  sets: SlabSets,
): Generator<void, SlabSource | null, void> {
  const all = [sets.ground, sets.structure, sets.edges, sets.water];
  const total = all.reduce((a, s) => a + s.length, 0);
  if (total === 0) return null;
  const n = plan.vertexCount;
  // The vertices used, sorted and once each (a native sort: no map of tens of thousands of entries, which ran
  // 100 ms the first time, before the code was optimised).
  const used = new Uint32Array(total);
  let at = 0;
  for (const s of all) {
    used.set(s, at);
    at += s.length;
  }
  used.sort();
  yield;
  let m = 0;
  for (let i = 0; i < used.length; i++)
    if (i === 0 || used[i] !== used[i - 1]) used[m++] = used[i];
  const ids = used.subarray(0, m);
  const find = (v: number): number => {
    let lo = 0;
    let hi = m - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (ids[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const renumbered: Uint32Array[] = [];
  for (const s of all) {
    const out = new Uint32Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = find(s[i]);
    renumbered.push(out);
    yield;
  }
  const vertices = new Float32Array(m * 6);
  const hasColours = !!src.colours && src.colours.length >= n * 3;
  const hasUvs = !!src.uvs && src.uvs.length >= n * 2;
  const hasTiles = !!src.uvTiles && src.uvTiles.length >= n;
  const colours = hasColours ? new Float32Array(m * 3) : null;
  const uvs = hasUvs ? new Float32Array(m * 2) : null;
  const uvTiles = hasTiles ? new Uint16Array(m) : null;
  const uvBlend = hasTiles && src.uvBlend && src.uvBlend.length >= n ? new Uint32Array(m) : null;
  const sb = src.uvBlend!;
  const sv = src.vertices;
  const sc = src.colours!;
  const su = src.uvs!;
  const st = src.uvTiles!;
  for (let l = 0; l < m; l++) {
    const v = ids[l];
    // A corner past the last vertex (a broken file) reads as zeros.
    if (v >= n) continue;
    for (let j = 0; j < 6; j++) vertices[l * 6 + j] = sv[v * 6 + j];
    if (colours) for (let j = 0; j < 3; j++) colours[l * 3 + j] = sc[v * 3 + j];
    if (uvs) {
      uvs[l * 2] = su[v * 2];
      uvs[l * 2 + 1] = su[v * 2 + 1];
    }
    if (uvTiles) uvTiles[l] = st[v];
    if (uvBlend) uvBlend[l] = sb[v];
  }
  return {
    vertices,
    colours,
    uvs,
    uvTiles,
    tileRects: src.tileRects,
    uvBlend,
    indices: renumbered[0],
    structureIndices: renumbered[1],
    structureEdges: renumbered[2],
    waterIndices: renumbered[3],
  };
}

/**
 * `sets` over `src`'s vertices cut by `plan`, a slice of work a step: each slab's mesh and the spill's. Water may
 * be given already cut (`water`), as a new simplification keeps it.
 */
export function* splitLevel(
  src: SlabSource,
  plan: SlabPlan,
  sets: SlabSets,
  slice = SPLIT_SLICE,
): Generator<void, SlabSplit & { water: SetSplit }, void> {
  const ground = yield* runSet(sets.ground, plan, slice);
  const structure = yield* runSet(sets.structure, plan, slice);
  const edges = yield* splitSet(sets.edges, 2, plan, slice);
  const water = yield* splitSet(sets.water, 3, plan, slice);
  return {
    ...(yield* assemble(src, plan, ground, structure, edges, water)),
    water,
  };
}

/** A new simplification's sets cut by `plan`, the level's water as cut before (`splitLevel`'s `water`). */
export function* splitIndices(
  src: SlabSource,
  plan: SlabPlan,
  sets: Omit<SlabSets, "water">,
  water: SetSplit,
  slice = SPLIT_SLICE,
): Generator<void, SlabSplit, void> {
  const ground = yield* runSet(sets.ground, plan, slice);
  const structure = yield* runSet(sets.structure, plan, slice);
  const edges = yield* splitSet(sets.edges, 2, plan, slice);
  return yield* assemble(src, plan, ground, structure, edges, water);
}

/**
 * A level's structure edges cut by `plan`, apart from the rest (they are cut when the wire is first shown): each
 * slab's, and a mesh of the edges across slabs with copies of their vertices.
 */
export function* splitEdges(
  src: SlabSource,
  plan: SlabPlan,
  edges: Uint32Array,
  slice = SPLIT_SLICE,
): Generator<void, { slabs: Uint32Array[]; spill: SlabSource | null }, void> {
  const cut = yield* splitSet(edges, 2, plan, slice);
  return {
    slabs: cut.slabs,
    spill: yield* spillMesh(src, plan, {
      ground: NONE,
      structure: NONE,
      edges: cut.spill,
      water: NONE,
    }),
  };
}

function* assemble(
  src: SlabSource,
  plan: SlabPlan,
  ground: { slabs: IndexList[]; spill: Uint32Array },
  structure: { slabs: IndexList[]; spill: Uint32Array },
  edges: SetSplit,
  water: SetSplit,
): Generator<void, SlabSplit, void> {
  const slabs: SlabSource<IndexList>[] = [];
  for (let k = 0; k < plan.count; k++) {
    slabs.push({
      ...slabVertices(src, plan, k),
      indices: ground.slabs[k] ?? NONE,
      structureIndices: structure.slabs[k] ?? NONE,
      structureEdges: edges.slabs[k] ?? NONE,
      waterIndices: water.slabs[k] ?? NONE,
    });
  }
  const spill = yield* spillMesh(src, plan, {
    ground: ground.spill,
    structure: structure.spill,
    edges: edges.spill,
    water: water.spill,
  });
  return { slabs, spill };
}

/** The triangles of `indices` with every corner in [lo, hi), numbered from `lo` (one slab's, for its ground wire). */
/**
 * How many of each slab's structure indices are glass, and of the spill's (last): the glass is the structure set's
 * last `glass` indices (`ModelLevel.structureGlass`), and the cut keeps the order, so in every slab it is at the end.
 */
export function glassCounts(
  structure: Uint32Array,
  glass: number,
  plan: SlabPlan,
): number[] {
  const out = new Array<number>(plan.count + 1).fill(0);
  const g = Math.min(structure.length, glass);
  if (g <= 0) return out;
  const from = structure.length - g;
  scan(
    structure,
    3,
    plan.slabVerts,
    plan.count,
    from - (from % 3),
    structure.length,
    (k, start, end) => {
      out[k < 0 ? plan.count : k] += end - start;
    },
  );
  return out;
}

export function trianglesInRange(
  indices: Uint32Array,
  lo: number,
  hi: number,
): Uint32Array {
  let n = 0;
  const len = indices.length - (indices.length % 3);
  for (let i = 0; i < len; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    if (a >= lo && a < hi && b >= lo && b < hi && c >= lo && c < hi) n += 3;
  }
  const out = new Uint32Array(n);
  let w = 0;
  for (let i = 0; i < len; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    if (a >= lo && a < hi && b >= lo && b < hi && c >= lo && c < hi) {
      out[w++] = a - lo;
      out[w++] = b - lo;
      out[w++] = c - lo;
    }
  }
  return out;
}

/** Runs a split to its end at once (tests, and a caller with no frames to spread it over). */
export function finish<T>(g: Generator<void, T, void>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** Indices a frame's touch of a new slab draws at most (`touchSlab`): about a million triangles (WebGPU, WebGL2). */
export const TOUCH_INDICES = 3 * 1024 * 1024;

/**
 * This frame's touch draws of a slab (`touchSlab`): [set, first index, count], `budget` indices at most, from where
 * `t` says the touch has come (moved on; past the last set when done). Counts are whole triangles.
 */
export function touchDraws(counts: readonly number[], t: { set: number; at: number }, budget: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  budget -= budget % 3;
  while (budget > 0 && t.set < counts.length) {
    const n = counts[t.set] - (counts[t.set] % 3);
    if (n <= t.at) {
      t.set++;
      t.at = 0;
      continue;
    }
    const k = Math.min(budget, n - t.at);
    out.push([t.set, t.at, k]);
    t.at += k;
    budget -= k;
  }
  // A set just finished: moved past it now, so a touch whose last draw this was is done.
  while (t.set < counts.length && counts[t.set] - (counts[t.set] % 3) <= t.at) {
    t.set++;
    t.at = 0;
  }
  return out;
}
