/**
 * The level's surface index (what a click, the follow camera's wall check and the ground probe meet): what is drawn,
 * and the navigation mesh, which is not; the placed structures as placements of their shapes (`placedPick.ts`).
 *
 * Built in the model worker right after a level is read (`modelWorker.ts`), so it is there when the camera first
 * follows someone: built on the page in idle slices it took minutes on a big level, and until then the camera stood
 * behind walls (Ready or Not, 2026-12-31). The page builds it itself only for a level that came without one.
 */

import type { ModelLevel } from './level';
import { buildSurfaceIndex, raycastSurface, type Ray, type SurfaceHit, type SurfaceIndex } from './pick';
import { attachPlaced, placedGridSteps, placedShapeSteps, raycastPlaced, shapesToIndex, stripPlaced, type PlacedIndex } from './placedPick';
import type { LevelPlants } from './plants';

/** The index's steps between yields: under a millisecond (200k, the default, ran 5-9 ms past the idle time). */
export const IDLE_SLICE_ROWS = 20_000;

/** The level's index sets and the vertices they address. */
export interface IndexedSurface {
  vertices: Float32Array;
  indices: Uint32Array;
  structureIndices?: Uint32Array | null;
  waterIndices?: Uint32Array | null;
  navIndices?: Uint32Array | null;
}

export interface LevelIndex {
  main: SurfaceIndex;
  nav: SurfaceIndex | null;
  /** The surface the triangles index: only its vertices are read. */
  level: { vertices: Float32Array };
  /** The placed structures and the placements they were indexed from; null for a level without any. */
  placed: { index: PlacedIndex; plants: LevelPlants } | null;
}

/** The index a level came with from the model worker, filled when it arrives (a little after the level itself). */
export interface LevelIndexHolder {
  index: LevelIndex | null;
}

/** The grids over a level's own surface: both indexes, progress over the pair. */
export function* surfaceIndexSteps(level: IndexedSurface): Generator<{ fraction: number }, LevelIndex, void> {
  const sets = [
    { name: 'ground' as const, indices: level.indices },
    { name: 'structure' as const, indices: level.structureIndices ?? new Uint32Array(0) },
    { name: 'water' as const, indices: level.waterIndices ?? new Uint32Array(0) },
  ];
  const nav = level.navIndices ?? new Uint32Array(0);
  const share = level.indices.length + (level.structureIndices?.length ?? 0) + (level.waterIndices?.length ?? 0);
  const k = share / Math.max(1, share + nav.length);
  const main = buildSurfaceIndex(level.vertices, sets, IDLE_SLICE_ROWS);
  const surface = { vertices: level.vertices };
  for (;;) {
    const r = main.next();
    if (r.done) {
      if (nav.length === 0) return { main: r.value, nav: null, level: surface, placed: null };
      const navGen = buildSurfaceIndex(level.vertices, [{ name: 'nav', indices: nav }], IDLE_SLICE_ROWS);
      for (;;) {
        const n = navGen.next();
        if (n.done) return { main: r.value, nav: n.value, level: surface, placed: null };
        yield { fraction: k + (1 - k) * n.value.fraction };
      }
    }
    yield { fraction: k * r.value.fraction };
  }
}

/** A level's whole index on the page: its own surface, then its placed structures. */
export function* buildLevelIndex(level: ModelLevel): Generator<{ fraction: number }, LevelIndex, void> {
  const plants = level.plants;
  const share = plants && plants.firstStructure < plants.kinds.length ? 1 / 3 : 1;
  const out = yield* part(surfaceIndexSteps(level), 0, share);
  const index = yield* part(placedGridSteps(plants), share, (1 - share) / 2);
  if (!index || !plants) return out;
  yield* part(placedShapeSteps(index, shapesToIndex(index, plants)), (1 + share) / 2, (1 - share) / 2);
  return { ...out, placed: { index, plants } };
}

/** A generator's progress as `span` of the whole's from `from` on. */
function* part<T>(gen: Generator<{ fraction: number }, T, void>, from: number, span: number): Generator<{ fraction: number }, T, void> {
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
    yield { fraction: from + span * r.value.fraction };
  }
}

/** The set the placed structures count as: `surfaceIndexSteps` has the structures there. */
const STRUCTURES = 1;

/**
 * The nearest surface along a ray, the level's own or a placed structure (`raycastSurface`, `raycastPlaced`). A placed
 * one's triangle is numbered past the level's own structures: no part of the level's.
 */
export function raycastLevel(ix: LevelIndex, ray: Ray, maxT = Infinity, accept: ((x: number, y: number, z: number) => boolean) | null = null): SurfaceHit | null {
  const own = raycastSurface(ix.main, ix.level.vertices, ray, maxT, accept);
  const hit = ix.placed ? raycastPlaced(ix.placed.index, ix.placed.plants, ray, own ? own.t : maxT, accept) : null;
  return hit ? { t: hit.t, point: hit.point, set: STRUCTURES, triangle: ix.main.setBase[STRUCTURES + 1] - ix.main.setBase[STRUCTURES] + hit.triangle } : own;
}

const EMPTY = new Uint32Array(0);

/** The index without the arrays the page has already (the level's own, the placements), to send it from the worker. */
export function indexToSend(ix: LevelIndex): LevelIndex {
  for (const s of [ix.main, ix.nav]) if (s) for (const t of s.sets) t.indices = EMPTY;
  if (ix.placed) stripPlaced(ix.placed.index);
  return { ...ix, level: { vertices: new Float32Array(0) }, placed: ix.placed && { index: ix.placed.index, plants: null as unknown as LevelPlants } };
}

/** An index of `indexToSend` over the arrays of the level it was made for. */
export function indexArrived(ix: LevelIndex, level: IndexedSurface & { plants?: LevelPlants | null }): LevelIndex {
  const own = { ground: level.indices, structure: level.structureIndices, water: level.waterIndices, nav: level.navIndices };
  for (const s of [ix.main, ix.nav]) if (s) for (const t of s.sets) t.indices = own[t.name] ?? EMPTY;
  if (ix.placed && level.plants) attachPlaced(ix.placed.index, level.plants);
  return { ...ix, level: { vertices: level.vertices }, placed: ix.placed && level.plants ? { index: ix.placed.index, plants: level.plants } : null };
}

/** A generator run to its end at once (in a worker, where nothing waits on the thread). */
export function runToEnd<T>(gen: Generator<unknown, T, void>): T {
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
  }
}

/** The buffers an index holds, to hand it over from a worker without copying. */
export function levelIndexBuffers(ix: LevelIndex): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>();
  const add = (a: ArrayBufferView | null | undefined) => {
    if (a && a.buffer instanceof ArrayBuffer) out.add(a.buffer);
  };
  const walk = (s: SurfaceIndex | null) => {
    if (!s) return;
    for (const t of s.sets) add(t.indices);
    add(s.setBase);
    add(s.cellStart);
    add(s.refs);
    add(s.big);
    walk(s.bigIndex);
    if (s.fine) for (const f of s.fine.values()) walk(f);
  };
  walk(ix.main);
  walk(ix.nav);
  const p = ix.placed?.index;
  if (p) {
    for (const a of [p.firstTree, p.boxes, p.shapeOf, ...p.grids.flatMap((g) => [g.cellStart, g.trees])]) add(a);
    p.shapes.forEach(walk);
  }
  add(ix.level.vertices);
  return [...out];
}

/** The index a level came with, where it has arrived and was made for these very vertices: a level turned or sized since has others. */
export function prebuiltIndex(level: { vertices: Float32Array; lineIndex?: LevelIndexHolder | null }): LevelIndex | null {
  const ix = level.lineIndex?.index;
  return ix && ix.level.vertices === level.vertices ? ix : null;
}
