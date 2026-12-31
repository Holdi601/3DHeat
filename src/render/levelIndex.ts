/**
 * The level's surface index (what a click, the follow camera's wall check and the ground probe meet): what is drawn,
 * and the navigation mesh, which is not, over the level with its placed structures in it (`placedSurfaceSteps`).
 *
 * Built in the model worker right after a level is read (`modelWorker.ts`), so it is there when the camera first
 * follows someone: built on the page in idle slices it took minutes on a big level, and until then the camera stood
 * behind walls (Ready or Not, 2026-12-31). The page builds it itself only for a level that came without one.
 */

import { placedSurfaceSteps, type ModelLevel } from './level';
import { buildSurfaceIndex, type SurfaceIndex } from './pick';

/** The index's steps between yields: under a millisecond (200k, the default, ran 5-9 ms past the idle time). */
export const IDLE_SLICE_ROWS = 20_000;

/** The level's index sets and the vertices they address (the level's own first, then the placed structures'). */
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
}

/**
 * The index a level came with from the model worker, filled when it arrives (a little after the level itself);
 * `vertexCount` the level's own vertex floats it was made for, so a level with other vertices never takes it.
 */
export interface LevelIndexHolder {
  index: LevelIndex | null;
  vertexCount: number;
}

/** The grids over a surface whose placed structures are in it already: both indexes, progress over the pair. */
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
      if (nav.length === 0) return { main: r.value, nav: null, level: surface };
      const navGen = buildSurfaceIndex(level.vertices, [{ name: 'nav', indices: nav }], IDLE_SLICE_ROWS);
      for (;;) {
        const n = navGen.next();
        if (n.done) return { main: r.value, nav: n.value, level: surface };
        yield { fraction: k + (1 - k) * n.value.fraction };
      }
    }
    yield { fraction: k * r.value.fraction };
  }
}

/** The placed buildings first, as a click and the objectives meet them (`placedSurfaceSteps`), then the grids. */
export function* buildLevelIndex(drawn: ModelLevel): Generator<{ fraction: number }, LevelIndex, void> {
  const placed = placedSurfaceSteps(drawn);
  let level: ModelLevel;
  for (;;) {
    const r = placed.next();
    if (r.done) {
      level = r.value;
      break;
    }
    yield { fraction: 0 };
  }
  return yield* surfaceIndexSteps(level);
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
  add(ix.level.vertices);
  return [...out];
}

/** The index a level came with, where it was made for this level's vertices and has arrived. */
export function prebuiltIndex(level: { vertices: Float32Array; lineIndex?: LevelIndexHolder | null }): LevelIndex | null {
  const h = level.lineIndex;
  return h?.index && h.vertexCount === level.vertices.length ? h.index : null;
}
