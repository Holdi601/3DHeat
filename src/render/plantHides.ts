/**
 * Placed structures a replay strikes, taken out of the level as baked ones are (`levelDamage.ts`): their parts are
 * drawn on their own then, and the level's own copy must not be.
 *
 * What the file says is breakable (`LevelPlants.breakables`): whole placements (`treePart`: a wall placed as itself)
 * and vertices of a shape placed once (`PlantShape.partOf`: a baked level's cell with several objects in it). Hidden,
 * a placement's rows are all 0 and a part's triangles are of no size in every detail step, in the buffers the card
 * already holds: a few small writes when a match is shown and when it goes, nothing per frame, no second copy.
 */
import { EDGE_SPAN, type PlantEdges } from './plantEdges';
import { distinctShapes, PLANT_FLOATS, type LevelPlants, type PlantShape } from './plants';

/** The part of a triangle or a line, 0 none: the part's most of its corners are (a simplified one may borrow a corner). */
export function partOfCorners(a: number, b: number, c = 0): number {
  return a && (a === b || a === c) ? a : b && b === c ? b : 0;
}

/** The kinds placed once: only of those a vertex names one object. */
export function placedOnce(p: LevelPlants): boolean[] {
  const n = new Uint32Array(p.kinds.length);
  for (let e = 0; e < p.entries; e++) n[p.entryKind[e]] += p.entryCount[e];
  return [...n].map((c) => c === 1);
}

/** `p` with the parts `parts` (1-based places in `breakables`) out of it: the same shapes and trees, `hidden` set. */
export function hidePlants(p: LevelPlants, parts: ReadonlySet<number>): LevelPlants {
  const trees: number[] = [];
  if (p.treePart) for (let i = 0; i < p.count; i++) if (parts.has(p.treePart[i])) trees.push(i);
  const once = placedOnce(p);
  const shapes = new Set<PlantShape>();
  p.kinds.forEach((k, i) => {
    if (once[i]) for (const s of k.lods) if (s.partOf) shapes.add(s);
  });
  const runs: number[] = [];
  let first = 0;
  for (const s of distinctShapes(p)) {
    if (shapes.has(s)) {
      const own = s.partOf!;
      for (let t = 0; t + 2 < s.indices.length; t += 3) {
        const q = partOfCorners(own[s.indices[t]], own[s.indices[t + 1]], own[s.indices[t + 2]]);
        if (!q || !parts.has(q)) continue;
        const n = runs.length;
        if (n && runs[n - 2] + runs[n - 1] === first + t) runs[n - 1] += 3;
        else runs.push(first + t, 3);
      }
    }
    first += s.indices.length;
  }
  return { ...p, hidden: { parts, trees: new Uint32Array(trees), runs: new Uint32Array(runs) } };
}

/** The shared index buffer's `count` indices from `first` on, as `plantShapes` made them (one shape's). */
export function sharedIndices(p: LevelPlants, first: number, count: number): Uint32Array {
  let at = 0;
  let base = 0;
  for (const s of distinctShapes(p)) {
    if (first < at + s.indices.length) return s.indices.slice(first - at, first - at + count).map((v) => v + base);
    at += s.indices.length;
    base += s.vertices.length / 6;
  }
  return new Uint32Array(count);
}

/** The hidden parts' lines: (first, count) runs of `edges.indices`. */
export function hiddenEdges(p: LevelPlants, edges: PlantEdges): Uint32Array {
  const out: number[] = [];
  const parts = p.hidden?.parts;
  if (!parts) return new Uint32Array(0);
  const once = placedOnce(p);
  const base = new Map<PlantShape, number>();
  let v = 0;
  for (const s of distinctShapes(p)) {
    base.set(s, v);
    v += s.vertices.length / 6;
  }
  const done = new Set<PlantShape>();
  let pair = 0;
  p.kinds.forEach((k, i) => {
    for (const s of k.lods) {
      const at = edges.spans[pair * EDGE_SPAN];
      const n = edges.spans[pair * EDGE_SPAN + 1];
      pair++;
      if (!once[i] || !s.partOf || done.has(s)) continue;
      done.add(s);
      const b = base.get(s)!;
      for (let j = at; j < at + n; j += 2) {
        const a = s.partOf[edges.indices[j] - b];
        if (!a || a !== s.partOf[edges.indices[j + 1] - b] || !parts.has(a)) continue;
        const m = out.length;
        if (m && out[m - 2] + out[m - 1] === j) out[m - 1] += 2;
        else out.push(j, 2);
      }
    }
  });
  return new Uint32Array(out);
}

/** Where a backend writes what changed, into the buffers of `plantShapes`, the trees and the edges. */
export interface PlantWriter {
  tree(i: number, rows: Float32Array): void;
  indices(first: number, data: Uint32Array): void;
  edges(first: number, data: Uint32Array): void;
}

/** Keeps what the card holds in step with `LevelPlants.hidden`. */
export class PlantHides {
  private done: LevelPlants['hidden'] = null;
  private edgesFor: PlantEdges | null = null;
  private edgeRuns: Uint32Array = new Uint32Array(0);
  private edgesDone: LevelPlants['hidden'] = null;

  /** New buffers: nothing hidden in them yet. */
  reset(): void {
    this.done = this.edgesDone = null;
    this.edgesFor = null;
    this.edgeRuns = new Uint32Array(0);
  }

  /** Once all of `p` is written: what is hidden no longer put back, what is hidden now taken out; `edges` once they are written too. */
  apply(p: LevelPlants, edges: PlantEdges | null, w: PlantWriter): void {
    const want = p.hidden ?? null;
    if (want !== this.done) {
      const rows = (i: number) => p.instances.subarray(i * PLANT_FLOATS, (i + 1) * PLANT_FLOATS);
      const now = new Set(want?.trees);
      const was = new Set(this.done?.trees);
      for (const i of was) if (!now.has(i)) w.tree(i, rows(i));
      const none = new Float32Array(PLANT_FLOATS);
      for (const i of now) if (!was.has(i)) w.tree(i, none);
      const old = this.done?.runs ?? [];
      for (let k = 0; k < old.length; k += 2) w.indices(old[k], sharedIndices(p, old[k], old[k + 1]));
      const runs = want?.runs ?? [];
      for (let k = 0; k < runs.length; k += 2) w.indices(runs[k], new Uint32Array(runs[k + 1]));
      this.done = want;
    }
    if (!edges) return;
    if (edges !== this.edgesFor) {
      this.edgesFor = edges;
      this.edgeRuns = new Uint32Array(0);
      this.edgesDone = null;
    }
    if (want === this.edgesDone) return;
    for (let k = 0; k < this.edgeRuns.length; k += 2) w.edges(this.edgeRuns[k], edges.indices.slice(this.edgeRuns[k], this.edgeRuns[k] + this.edgeRuns[k + 1]));
    this.edgeRuns = hiddenEdges(p, edges);
    for (let k = 0; k < this.edgeRuns.length; k += 2) w.edges(this.edgeRuns[k], new Uint32Array(this.edgeRuns[k + 1]));
    this.edgesDone = want;
  }
}

/** One placement's corner (`a` its first float in `sv`, 6 a corner) in the world: place and unit normal into `out` at `d`. */
export function placedCorner(m: Float32Array, o: number, sv: Float32Array, a: number, out: Float32Array | number[], d: number): void {
  const x = sv[a];
  const y = sv[a + 1];
  const z = sv[a + 2];
  const nx = sv[a + 3];
  const ny = sv[a + 4];
  const nz = sv[a + 5];
  out[d] = m[o] * x + m[o + 1] * y + m[o + 2] * z + m[o + 3];
  out[d + 1] = m[o + 4] * x + m[o + 5] * y + m[o + 6] * z + m[o + 7];
  out[d + 2] = m[o + 8] * x + m[o + 9] * y + m[o + 10] * z + m[o + 11];
  const wx = m[o] * nx + m[o + 1] * ny + m[o + 2] * nz;
  const wy = m[o + 4] * nx + m[o + 5] * ny + m[o + 6] * nz;
  const wz = m[o + 8] * nx + m[o + 9] * ny + m[o + 10] * nz;
  const len = Math.hypot(wx, wy, wz) || 1;
  out[d + 3] = wx / len;
  out[d + 4] = wy / len;
  out[d + 5] = wz / len;
}

/** The world corners (6 floats each, three a triangle) of every struck part in its finest shape, by its place in `parts`. */
export function* placedParts(p: LevelPlants, slot: ReadonlyMap<number, number>, n: number): Generator<void, number[][], void> {
  const out: number[][] = Array.from({ length: n }, () => []);
  const once = placedOnce(p);
  let left = 200_000;
  for (let e = 0; e < p.entries; e++) {
    const shape = p.kinds[p.entryKind[e]].lods[0];
    const own = once[p.entryKind[e]] ? shape.partOf : null;
    if (!own && !p.treePart) continue;
    for (let i = p.entryFirst[e], end = i + p.entryCount[e]; i < end; i++) {
      const tree = slot.get(p.treePart?.[i] ?? 0);
      if (tree === undefined && !own) continue;
      const idx = shape.indices;
      for (let t = 0; t + 2 < idx.length; t += 3) {
        const at = tree ?? slot.get(partOfCorners(own![idx[t]], own![idx[t + 1]], own![idx[t + 2]]));
        if (at === undefined) continue;
        const to = out[at];
        for (let c = 0; c < 3; c++) placedCorner(p.instances, i * PLANT_FLOATS, shape.vertices, idx[t + c] * 6, to, to.length);
      }
      left -= idx.length;
      if (left < 0) {
        left = 200_000;
        yield;
      }
    }
  }
  return out;
}
