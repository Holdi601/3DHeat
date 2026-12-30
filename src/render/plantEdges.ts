/**
 * The edge lines of a level's placed structures (`structureDraw.showWire`), as `buildEdgeList` makes a baked level's.
 *
 * One list per distinct shape of the kinds drawn as structures, its corners in the shared vertex buffer of
 * `plantShapes`: a backend draws it instanced with the shape and the trees the frame's plan picked, so a house's edges
 * are those of the detail step on screen. Solid triangles only: a pane is see-through already.
 *
 * Built when the lines are first shown: a town at once, a big level in the edge worker, some shapes a message, so no
 * frame waits for the whole. A placed shape's corners are apart per face (its normals and texture differ), so equal
 * places are one corner here; without that each edge of a box would be drawn twice and look twice as dense.
 */
import { buildEdgeList } from './level';
import { shapeEdges } from './groundEdges';
import { distinctShapes, type LevelPlants, type PlantShape } from './plants';

/** Words a (kind, shape) pair takes in `PlantEdges.spans`: its first index and its index count. */
export const EDGE_SPAN = 2;

export interface PlantEdges {
  /** Line ends, two a line, in the shared vertex buffer (`plantShapes`). */
  indices: Uint32Array;
  /** `EDGE_SPAN` words a (kind, shape), pairs as `PlantShapes.kindAt` numbers them; 0, 0 for the kinds drawn as plants. */
  spans: Uint32Array;
}

/** Indices past which the edges are built in the worker, and those one message to it holds. */
const AT_ONCE_INDICES = 300_000;

/** The solid triangles' edges of a shape (`vertices` 6 floats a corner), corners at one place (and of one breakable object,
 * `partOf`: hidden, its lines go with it) as one; from `base` on. */
export function weldedEdges(vertices: Float32Array, indices: Uint32Array, base = 0, partOf?: Uint32Array | null): Uint32Array {
  const n = Math.floor(vertices.length / 6);
  let size = 16;
  while (size < n * 2) size *= 2;
  const slots = new Int32Array(size).fill(-1);
  const first = new Uint32Array(n);
  const bits = new Uint32Array(vertices.buffer, vertices.byteOffset, vertices.length);
  // -0 and 0 are one place.
  const at = (v: number, a: number) => (bits[v * 6 + a] === 0x80000000 ? 0 : bits[v * 6 + a]);
  for (let v = 0; v < n; v++) {
    const x = at(v, 0);
    const y = at(v, 1);
    const z = at(v, 2);
    let h = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);
    h ^= h >>> 15;
    let s = (h >>> 0) & (size - 1);
    while (slots[s] >= 0 && !((!partOf || partOf[slots[s]] === partOf[v]) && at(slots[s], 0) === x && at(slots[s], 1) === y && at(slots[s], 2) === z)) s = (s + 1) & (size - 1);
    if (slots[s] < 0) slots[s] = v;
    first[v] = slots[s];
  }
  const welded = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) welded[i] = first[indices[i]];
  const edges = buildEdgeList(welded);
  let out = 0;
  for (let i = 0; i + 1 < edges.length; i += 2) {
    // A sliver's two corners at one place are no line.
    if (edges[i] === edges[i + 1]) continue;
    edges[out++] = edges[i] + base;
    edges[out++] = edges[i + 1] + base;
  }
  return edges.slice(0, out);
}

/** A shape's solid indices. */
const solidOf = (s: PlantShape): Uint32Array => s.indices.subarray(0, Math.max(0, s.indices.length - (s.glass ?? 0)));

/** Whether any kind drawn as a structure has a face to outline. */
export function hasPlacedEdges(p: LevelPlants | null | undefined): boolean {
  return !!p && p.kinds.some((k, i) => i >= p.firstStructure && k.lods.some((s) => solidOf(s).length > 0));
}

function assemble(p: LevelPlants, of: Map<PlantShape, Uint32Array>): PlantEdges {
  let n = 0;
  for (const e of of.values()) n += e.length;
  const indices = new Uint32Array(n);
  const where = new Map<PlantShape, number>();
  n = 0;
  for (const [s, e] of of) {
    where.set(s, n);
    indices.set(e, n);
    n += e.length;
  }
  const spans: number[] = [];
  p.kinds.forEach((k, i) => {
    for (const s of k.lods) spans.push(...(i >= p.firstStructure && where.has(s) ? [where.get(s)!, of.get(s)!.length] : [0, 0]));
  });
  return { indices, spans: new Uint32Array(spans) };
}

const made = new WeakMap<LevelPlants['kinds'], PlantEdges | Promise<PlantEdges>>();

/** The edges of `p`'s structures: at once for a small level, else a promise; the same answer for the same shapes. */
export function plantEdges(p: LevelPlants): PlantEdges | Promise<PlantEdges> {
  const had = made.get(p.kinds);
  if (had) return had;
  const wanted = new Set(p.kinds.slice(p.firstStructure).flatMap((k) => k.lods));
  // The shapes in the order `plantShapes` lays them out, and each one's first corner there.
  const jobs: { s: PlantShape; base: number; solid: Uint32Array }[] = [];
  let base = 0;
  let total = 0;
  for (const s of distinctShapes(p)) {
    const solid = solidOf(s);
    if (wanted.has(s) && solid.length) jobs.push({ s, base, solid });
    if (wanted.has(s)) total += solid.length;
    base += s.vertices.length / 6;
  }
  const of = new Map<PlantShape, Uint32Array>();
  if (total <= AT_ONCE_INDICES) {
    for (const j of jobs) of.set(j.s, weldedEdges(j.s.vertices, j.solid, j.base, j.s.partOf));
    const out = assemble(p, of);
    made.set(p.kinds, out);
    return out;
  }
  const later = (async () => {
    for (let i = 0; i < jobs.length; ) {
      let n = 0;
      const from = i;
      while (i < jobs.length && (i === from || n + jobs[i].solid.length <= AT_ONCE_INDICES)) n += jobs[i++].solid.length;
      const part = jobs.slice(from, i);
      const got = await shapeEdges(part.map((j) => ({ vertices: j.s.vertices, indices: j.solid, base: j.base, partOf: j.s.partOf })));
      part.forEach((j, k) => of.set(j.s, got[k]));
    }
    const out = assemble(p, of);
    made.set(p.kinds, out);
    return out;
  })();
  made.set(p.kinds, later);
  // Failed (no worker, no memory): asked for again the next time the lines are shown.
  later.catch(() => made.delete(p.kinds));
  return later;
}

/** What a backend keeps of a level's edges: asked for while the lines are shown, handed out once built. */
export class PlantEdgeFeed {
  private kinds: LevelPlants['kinds'] | null = null;
  private got: PlantEdges | null = null;
  private asked = false;

  /** The edges once built (null meanwhile); the first call asks for them. */
  want(p: LevelPlants): PlantEdges | null {
    if (this.kinds !== p.kinds) this.reset(p.kinds);
    if (this.got || this.asked) return this.got;
    this.asked = true;
    const e = plantEdges(p);
    if (!(e instanceof Promise)) return (this.got = e);
    e.then(
      (r) => {
        if (this.kinds === p.kinds) this.got = r;
      },
      () => undefined,
    );
    return null;
  }

  /** Whether edges asked for are still being built (another frame is wanted). */
  get building(): boolean {
    return this.asked && !this.got && this.kinds !== null && made.has(this.kinds);
  }

  reset(kinds: LevelPlants['kinds'] | null = null): void {
    this.kinds = kinds;
    this.got = null;
    this.asked = false;
  }
}
