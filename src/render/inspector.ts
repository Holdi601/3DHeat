import { useInspectStore, type PickedSurface } from '../state/inspectStore';
import type { Dataset } from '../state/types';
import { mapQuadFromAnchors, placedSurfaceSteps, type Level, type ModelLevel } from './level';
import {
  buildSurfaceIndex,
  nearestDrawnRow,
  nearestPoint,
  partByBounds,
  partOfTriangle,
  groundUnder,
  raycastSurface,
  type DrawnRows,
  type Ray,
  type ScreenSpace,
  type SurfaceIndex,
} from './pick';
import { rowLookDirection, type Vec3 } from './pose';
import { raycastTiles, type TileHit } from './tilePick';
import type { GroundProbe } from '../tactics/groundPath';
import type { WorldTile } from '../world/tileSet';
import { t } from '../i18n';
import { heatStackAlongRay, type RowWeight, type SpriteKernel } from './heatStack';

/**
 * Pick radius around a click, in CSS pixels: "a few pixels", wide enough to hit
 * a sample without pixel-hunting and narrow enough that in a dense field the
 * nearest one is still the one under the pointer.
 */
export const PICK_RADIUS_PX = 8;

/** Rows past which the scan says it is working rather than leaving the click unanswered. */
const ANNOUNCE_SCAN_ROWS = 4_000_000;

/** Everything a click is answered against, captured at the moment of the click. */
export interface PickContext {
  /** CSS pixels on the canvas. */
  click: { x: number; y: number };
  /** The click's ray, world space. */
  ray: Ray;
  /** The camera, world space. */
  eye: Vec3;
  screen: ScreenSpace;
  /** Size of one CSS pixel at distance t along the ray, world units. */
  worldPerPixel: (t: number) => number;
  dataset: Dataset | null;
  /** The rows as the heat draws them, where that is a copy with places of its own (near misses); else `dataset`. */
  rows?: Dataset | null;
  /** The heat rows drawn last frame; null when no heat is drawn. */
  drawn: DrawnRows | null;
  /** The box replay's boxes, when that is what is drawn. */
  cubes: {
    data: Float32Array;
    stride: number;
    count: number;
    rows: Int32Array;
    size: number;
    /** The box whose figure the ray goes through first, -1 for none (box replay with figures). */
    figureHit?: (origin: [number, number, number], dir: [number, number, number]) => number;
    /** The raw samples' boxes instead (`sampleBoxes.ts`): the nearest one to a click, a slice at a time. */
    nearest?: (screen: ScreenSpace, click: { x: number; y: number }, radiusPx: (w: number) => number) => Generator<number, { row: number; point: Vec3 } | null, void>;
  } | null;
  level: Level | null;
  /** Whether the view draws the level at a point: the slice and the distance cull. */
  accept: ((x: number, y: number, z: number) => boolean) | null;
  /** How a heat sprite weighs, when heat sprites are drawn: the stack under the click is read with it. */
  heat?: { kernel: SpriteKernel; weight: RowWeight | null } | null;
}

/** The browser's idle callbacks, where it has them. */
type IdleDeadline = { timeRemaining(): number; didTimeout: boolean };
const idleApi = globalThis as { requestIdleCallback?: (f: (d: IdleDeadline) => void, o?: { timeout: number }) => number };

/**
 * Runs a slice generator a few milliseconds at a time, handing the thread back
 * between slices. Resolves null when `cancelled` turns true first.
 *
 * `idle`: slices only in the time the viewer leaves between its frames (idle
 * callbacks), for work nobody waits on. Run on timers, back to back, its
 * slices (10 ms and a step over) sat in front of the frames: building a big
 * level's index after loading, a scrub through the replay dropped every
 * other frame.
 */
export function runSliced<T>(
  gen: Generator<unknown, T, void>,
  cancelled: () => boolean,
  onYield?: (v: unknown) => void,
  budgetMs = 10,
  idle = false,
): Promise<T | null> {
  const ric = idle ? idleApi.requestIdleCallback : undefined;
  return new Promise((resolve) => {
    const step = (deadline?: IdleDeadline) => {
      if (cancelled()) {
        resolve(null);
        return;
      }
      // Idle: what is left before the next frame, a short slice when the frames leave none for a while.
      const ms = deadline ? (deadline.didTimeout ? Math.min(budgetMs, IDLE_FORCED_MS) : Math.min(budgetMs, deadline.timeRemaining() - IDLE_MARGIN_MS)) : budgetMs;
      if (ms > 0) {
        const until = performance.now() + ms;
        for (;;) {
          const r = gen.next();
          if (r.done) {
            resolve(r.value);
            return;
          }
          onYield?.(r.value);
          if (performance.now() >= until) break;
        }
      }
      if (ric) ric(step, { timeout: IDLE_TIMEOUT_MS });
      else setTimeout(step, 0);
    };
    if (ric) ric(step, { timeout: IDLE_TIMEOUT_MS });
    else step();
  });
}

/** Idle slices: kept this far inside the time left, at most this long when forced, forced after this wait. */
const IDLE_MARGIN_MS = 2;
const IDLE_FORCED_MS = 3;
const IDLE_TIMEOUT_MS = 250;
/** The level index's steps between idle checks: under a millisecond (200k, the default, ran 5-9 ms past the idle time). */
const IDLE_SLICE_ROWS = 20_000;

/** The ground router's probe, and the first solid surface on a segment as a share of it (`Inspector.firstSolid`). */
type LineProbe = GroundProbe & { first(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number | null };

/** A surface indexed under a few places only (`Inspector.localSteps`). */
export interface LocalSurface {
  level: ModelLevel;
  index: SurfaceIndex;
}
/** The places' grid over the level, columns a side; their share of it past which the whole level's index is waited for. */
const LOCAL_GRID = 1024;
/** Floats a place: min x, min z, max x, max z, the highest the ground is asked from there. */
const LOCAL_STRIDE = 5;
const LOCAL_MOST = 0.25;
/** A triangle over more columns than this is looked up in a grid this many times coarser (the ground's big ones). */
const LOCAL_SPAN = 64;
const LOCAL_COARSE = 32;
/** Triangles looked at between yields, a multiple of three. */
const LOCAL_STEP = 3 * 20_000;

/**
 * The level's indexes: what is drawn, and the navigation mesh, which is not; over `level`, the level with its placed
 * structures in it (`placedSurfaceSteps`), whose vertices their triangles index.
 */
interface LevelIndex {
  main: SurfaceIndex;
  nav: SurfaceIndex | null;
  level: ModelLevel;
}

/** Both indexes, built one after the other, progress over the pair. */
function* buildLevelIndex(drawn: ModelLevel): Generator<{ fraction: number }, LevelIndex, void> {
  // The placed buildings in it first, as a click and the objectives meet them (`placedSurfaceSteps`).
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
  const sets = [
    { name: 'ground' as const, indices: level.indices },
    { name: 'structure' as const, indices: level.structureIndices ?? new Uint32Array(0) },
    { name: 'water' as const, indices: level.waterIndices ?? new Uint32Array(0) },
  ];
  const nav = level.navIndices ?? new Uint32Array(0);
  const share = level.indices.length + (level.structureIndices?.length ?? 0) + (level.waterIndices?.length ?? 0);
  const k = share / Math.max(1, share + nav.length);
  const main = buildSurfaceIndex(level.vertices, sets, IDLE_SLICE_ROWS);
  for (;;) {
    const r = main.next();
    if (r.done) {
      if (nav.length === 0) return { main: r.value, nav: null, level };
      const navGen = buildSurfaceIndex(level.vertices, [{ name: 'nav', indices: nav }], IDLE_SLICE_ROWS);
      for (;;) {
        const n = navGen.next();
        if (n.done) return { main: r.value, nav: n.value, level };
        yield { fraction: k + (1 - k) * n.value.fraction };
      }
    }
    yield { fraction: k * r.value.fraction };
  }
}

/**
 * Answers clicks: the drawn sample under the pointer, or failing that the
 * surface of the level, written to the inspect store for the pick card.
 *
 * The level's index is built the first time a click needs it, in slices of a
 * few milliseconds between frames - the test level's nine million triangles
 * take a couple of seconds that way, against a hitch of over a second built in
 * one go - and kept until the level changes. While it builds, the card says
 * so, and the click is answered when it is ready.
 */
export class Inspector {
  /** Where the marker is drawn, world space; null for none. */
  marker: Vec3 | null = null;
  private level: Level | null = null;
  /**
   * The streamed world tiles drawn with the level (src/world/tileSet), as the
   * renderer was last handed them. Each is indexed on its own when a ray first
   * comes near it (src/render/tilePick), so the set changing costs nothing here.
   */
  private tiles: readonly WorldTile[] = [];
  private index: LevelIndex | null = null;
  private building: Promise<LevelIndex | null> | null = null;
  private buildFraction = 0;
  private buildToken = 0;
  private pickId = 0;

  /** The level the rays are cast against. */
  get drawnLevel(): Level | null {
    return this.level;
  }

  /** Follow the level in the store; a new one drops the old index and any surface pick on it. */
  setLevel(level: Level | null): void {
    if (level === this.level) return;
    this.level = level;
    this.index = null;
    this.building = null;
    this.buildToken++;
    const pick = useInspectStore.getState().pick;
    if (pick && pick.kind !== 'data') this.clear();
  }

  /** Follow the world tiles the renderer draws; a surface pick already made stays, as it does when the camera moves. */
  setTiles(tiles: readonly WorldTile[]): void {
    this.tiles = tiles;
  }

  /** Drop a pick that refers to a dataset no longer loaded. */
  setDataset(dataset: Dataset | null): void {
    const pick = useInspectStore.getState().pick;
    if (pick?.dataset && pick.dataset !== dataset) this.clear();
  }

  clear(): void {
    this.pickId++;
    this.marker = null;
    useInspectStore.getState().setPick(null);
    useInspectStore.getState().setStack(null);
  }

  /** How the level's index stands: absent, being built (0..1), or ready. */
  get surfaceState(): { ready: boolean; building: boolean; fraction: number } {
    return { ready: !!this.index, building: !!this.building && !this.index, fraction: this.buildFraction };
  }

  async pick(ctx: PickContext): Promise<void> {
    const id = ++this.pickId;
    const stale = () => id !== this.pickId;
    const store = useInspectStore.getState();
    store.setStack(null);
    // The heat under the click, read beside the pick: the card shows the pick
    // at once and the stack when its scan is done.
    void this.readStack(id, ctx, stale);

    // ---- a drawn sample, which wins over the surface behind it
    const ds = ctx.dataset;
    let found: { row: number; point: Vec3 } | null = null;
    const cubes = ctx.cubes;
    // A box is bigger than a few pixels up close: anywhere on it counts.
    const reach = (w: number) => Math.max(PICK_RADIUS_PX, ((cubes?.size ?? 0) * 0.6) / Math.max(1e-9, ctx.worldPerPixel(w)));
    if (ds && cubes?.nearest) {
      const r = await runSliced(cubes.nearest(ctx.screen, ctx.click, reach), stale);
      if (stale()) return;
      if (r) found = r;
    } else if (ds && cubes && cubes.count > 0) {
      const c = cubes;
      // A figure is picked where it is drawn: the one the ray goes through, wing tip to tail.
      const r = ctx.ray;
      const onFigure = c.figureHit ? c.figureHit([r.origin.x, r.origin.y, r.origin.z], [r.dir.x, r.dir.y, r.dir.z]) : -1;
      const hit = onFigure >= 0 ? { index: onFigure } : nearestPoint(ctx.screen, ctx.click, c.data, c.stride, c.count, reach);
      if (hit) {
        const o = hit.index * c.stride;
        found = { row: c.rows[hit.index], point: { x: c.data[o], y: c.data[o + 1], z: c.data[o + 2] } };
      }
    } else if (ds && ctx.drawn && ctx.drawn.rowHi > ctx.drawn.rowLo) {
      if (ctx.drawn.rowHi - ctx.drawn.rowLo > ANNOUNCE_SCAN_ROWS) {
        store.setPick({ id, kind: 'pending', point: null, distance: 0, progress: null });
      }
      const r = await runSliced(
        nearestDrawnRow(ctx.rows ?? ds, ctx.drawn, ctx.screen, ctx.click, ctx.ray, ctx.worldPerPixel, PICK_RADIUS_PX),
        stale,
      );
      if (stale()) return;
      if (r) found = { row: r.row, point: r.point };
    }
    if (found && ds) {
      const look = ds.yaw ? rowLookDirection(ds.yaw[found.row], ds.pitch ? ds.pitch[found.row] : 0) : null;
      this.marker = found.point;
      store.setPick({
        id,
        kind: 'data',
        point: found.point,
        distance: distance(ctx.eye, found.point),
        row: found.row,
        dataset: ds,
        look,
      });
      return;
    }

    // ---- the level
    const level = ctx.level;
    if (level?.kind === 'image') {
      const q = mapQuadFromAnchors(level);
      const d = ctx.ray.dir;
      const o = ctx.ray.origin;
      const t = Math.abs(d.y) > 1e-12 ? (q.y - o.y) / d.y : -1;
      if (!q.degenerate && t > 0) {
        const p = { x: o.x + d.x * t, y: q.y, z: o.z + d.z * t };
        if (p.x >= q.minX && p.x <= q.maxX && p.z >= q.minZ && p.z <= q.maxZ && (!ctx.accept || ctx.accept(p.x, p.y, p.z))) {
          this.publishSurface(id, ctx, p, { part: level.name, cls: 'map', approximate: false });
          return;
        }
      }
    } else if (level?.kind === 'model' && level.terrain) {
      // A tiled terrain: its heights marched along the ray (src/world/terrainStream.ts); no index to build.
      const hit = terrainHit(level, ctx.ray);
      const tile = raycastTiles(this.tiles, ctx.ray, hit ? hit.t : Infinity, ctx.accept);
      if (tile) {
        this.publishSurface(id, ctx, tile.point, tileSurface(tile));
        return;
      }
      if (hit && (!ctx.accept || ctx.accept(hit.point.x, hit.point.y, hit.point.z))) {
        this.publishSurface(id, ctx, hit.point, { part: level.name, cls: 'ground', approximate: false });
        return;
      }
    } else if (level?.kind === 'model') {
      if (!this.index) {
        store.setPick({ id, kind: 'pending', point: null, distance: 0, progress: this.buildFraction });
      }
      const index = await this.ensureIndex(level, (f) => {
        const cur = useInspectStore.getState().pick;
        if (!stale() && cur?.id === id && cur.kind === 'pending') {
          useInspectStore.getState().setPick({ ...cur, progress: f });
        }
      });
      if (stale() || !index || level !== this.level) return;
      const hit = raycastSurface(index.main, index.level.vertices, ctx.ray, Infinity, ctx.accept);
      // The world tiles round a streamed theatre are drawn with the level, so a
      // click meets whichever of the two is nearer.
      const tile = raycastTiles(this.tiles, ctx.ray, hit ? hit.t : Infinity, ctx.accept);
      if (tile) {
        this.publishSurface(id, ctx, tile.point, tileSurface(tile));
        return;
      }
      if (hit) {
        const surface = this.nameSurface(level, index.main, hit.set, hit.triangle, hit.point);
        surface.nav = this.navAt(level, index.nav, ctx, hit.t);
        this.publishSurface(id, ctx, hit.point, surface);
        return;
      }
    }

    // Nothing under the pointer: the click closes the card, as a click on empty
    // space closes any popup.
    if (!stale()) this.clear();
  }

  /** The rows whose sprites cover the click, and what they add up to (render/heatStack.ts). */
  private async readStack(id: number, ctx: PickContext, stale: () => boolean): Promise<void> {
    const ds = ctx.rows ?? ctx.dataset;
    if (!ds || !ctx.drawn || !ctx.heat || ctx.cubes || ctx.drawn.rowHi <= ctx.drawn.rowLo) return;
    const store = useInspectStore.getState();
    store.setStack({ pickId: id, progress: 0, stack: null });
    const stack = await runSliced(
      heatStackAlongRay(ds, ctx.drawn, ctx.ray, ctx.worldPerPixel, ctx.heat.kernel, ctx.heat.weight),
      stale,
      (v) => {
        const cur = useInspectStore.getState().stack;
        if (!stale() && cur?.pickId === id && !cur.stack && typeof v === 'number' && v - cur.progress > 0.05) {
          useInspectStore.getState().setStack({ ...cur, progress: v });
        }
      },
    );
    if (stale() || !stack) return;
    useInspectStore.getState().setStack({ pickId: id, progress: 1, stack });
  }

  private publishSurface(id: number, ctx: PickContext, point: Vec3, surface: PickedSurface): void {
    this.marker = point;
    useInspectStore.getState().setPick({ id, kind: 'surface', point, distance: distance(ctx.eye, point), surface });
  }

  /**
   * Whether the navigation mesh lies where the ray met the surface: within a
   * few centimetres of it, or a hundredth of the distance, whichever is more -
   * a nav mesh floats a little over the ground it was generated from.
   */
  private navAt(level: ModelLevel, nav: SurfaceIndex | null, ctx: PickContext, t: number): PickedSurface['nav'] {
    if (!nav) return null;
    const runs = level.partRuns?.nav ?? null;
    const names = level.partNames ?? [];
    // The nav mesh indexes the level's own vertices, which come first in the index's level too.
    const near = raycastSurface(nav, level.vertices, ctx.ray, t + Math.max(0.3, t * 0.01));
    const walkable = !!near && Math.abs(near.t - t) <= Math.max(0.3, t * 0.01);
    const part = near ? partOfTriangle(runs, near.triangle) : partOfTriangle(runs, 0);
    return { part: part >= 0 && part < names.length ? names[part] : 'nav', walkable };
  }

  private nameSurface(level: ModelLevel, index: SurfaceIndex, set: number, triangle: number, p: Vec3): PickedSurface {
    const cls = index.sets[set].name as PickedSurface['cls'] & ('ground' | 'structure' | 'water');
    const names = level.partNames ?? [];
    const runs = level.partRuns?.[cls];
    const part = partOfTriangle(runs, triangle);
    if (part >= 0 && part < names.length) return { part: names[part], cls, approximate: false };
    if (!runs) {
      const b = level.bounds;
      const slack = Math.hypot(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ) * 0.002;
      const guess = partByBounds(level.partBounds, level.partClasses, cls, p, slack);
      if (guess >= 0 && guess < names.length) return { part: names[guess], cls, approximate: true };
    }
    return { part: null, cls, approximate: false };
  }

  /** The level's index, building it in slices if it is not there yet. */
  /**
   * The level's surface along a ray, at once, for the tactics board: the hit
   * when the index is built, null otherwise - and the index is started then, so
   * the next frames have it. An image level is its map plane.
   */
  surfaceHit(ray: { origin: Vec3; dir: Vec3 }): Vec3 | null {
    const level = this.level;
    if (level?.kind === 'image') {
      const q = mapQuadFromAnchors(level);
      const t = Math.abs(ray.dir.y) > 1e-12 ? (q.y - ray.origin.y) / ray.dir.y : -1;
      return t > 0 ? { x: ray.origin.x + ray.dir.x * t, y: q.y, z: ray.origin.z + ray.dir.z * t } : null;
    }
    if (level?.kind !== 'model') return null;
    let hit: { t: number; point: Vec3 } | null = null;
    if (level.terrain) hit = terrainHit(level, ray);
    else if (this.index) hit = raycastSurface(this.index.main, this.index.level.vertices, ray, Infinity, null);
    // Started once; the frames that ask meanwhile get the world tiles, which
    // need no index over the whole set, or the ground plane.
    else if (!this.building) this.ensureIndex(level, () => {}).catch(() => undefined);
    const tile = raycastTiles(this.tiles, ray, hit ? hit.t : Infinity, null);
    return (tile ?? hit)?.point ?? null;
  }

  /**
   * The ground under a point, whatever stands on it: the ray from above goes on through roofs and trees down to the
   * first surface that is no structure. Where there is none (a bridge over nothing, a level of structures only), the
   * lowest surface it met. Areas of a level's layout lie on it: laid on the surface from above, their hatching went
   * up and down every house (the test level, 2026-12-21: a net over the town).
   */
  groundHit(ray: { origin: Vec3; dir: Vec3 }): Vec3 | null {
    const level = this.level;
    if (level?.kind !== 'model') return this.surfaceHit(ray);
    if (level.terrain) return terrainHit(level, ray)?.point ?? this.surfaceHit(ray);
    if (!this.index && !this.tiles.length) return this.surfaceHit(ray);
    return groundUnder(ray, (down) => {
      const main = this.index ? raycastSurface(this.index.main, this.index.level.vertices, down, Infinity, null) : null;
      const tile = raycastTiles(this.tiles, down, main ? main.t : Infinity, null);
      if (tile) return { ...tile, structure: tile.cls === 'structure' };
      return main ? { ...main, structure: this.index!.main.sets[main.set].name === 'structure' } : null;
    });
  }

  /**
   * The level's surface under a few places only, indexed on its own: what a level's objectives are laid on while the
   * whole level's index is still being built. That index is built in idle time and on a big indoor level takes a minute
   * (4.5 million triangles, most of them in one building); the triangles under a map's bomb sites alone take a fraction
   * of a second, in the frames' own budget. A ray straight down within the places meets the same surface in both.
   * `rects`: min x, min z, max x, max z and the highest a ray starts from for each place, world units (`footprints`).
   * A ray from higher there may miss what lies over that height. Null when there is nothing to index this way: no
   * model level, a terrain (asked without an index), or places that cover much of the level.
   */
  *localSteps(rects: Float32Array): Generator<void, LocalSurface | null, void> {
    const drawn = this.level;
    if (drawn?.kind !== 'model' || drawn.terrain || rects.length < LOCAL_STRIDE) return null;
    // With the placed buildings in it (`placedSurfaceSteps`): the objectives lie on their floors and roofs as on baked ones.
    const level = yield* placedSurfaceSteps(drawn);
    const b = level.bounds;
    const n = LOCAL_GRID;
    const sx = n / Math.max(1e-6, b.maxX - b.minX);
    const sz = n / Math.max(1e-6, b.maxZ - b.minZ);
    const col = (x: number) => Math.min(n - 1, Math.max(0, Math.floor((x - b.minX) * sx)));
    const row = (z: number) => Math.min(n - 1, Math.max(0, Math.floor((z - b.minZ) * sz)));
    // Each column: the highest the ground is asked from in it (a room's top), -Infinity where nothing is asked.
    const top = new Float32Array(n * n).fill(-Infinity);
    let marked = 0;
    for (let i = 0; i + LOCAL_STRIDE - 1 < rects.length; i += LOCAL_STRIDE) {
      for (let r = row(rects[i + 1]); r <= row(rects[i + 3]); r++)
        for (let c = col(rects[i]); c <= col(rects[i + 2]); c++) {
          if (top[r * n + c] === -Infinity) marked++;
          top[r * n + c] = Math.max(top[r * n + c], rects[i + 4]);
        }
      yield;
    }
    if (marked > n * n * LOCAL_MOST) return null;
    // The same at a 32nd of the columns, for the triangles over many of them.
    const k = LOCAL_COARSE;
    const cn = n / k;
    const coarse = new Float32Array(cn * cn).fill(-Infinity);
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const q = ((r / k) | 0) * cn + ((c / k) | 0);
        if (top[r * n + c] > coarse[q]) coarse[q] = top[r * n + c];
      }
      if (r % 64 === 63) yield;
    }
    const v = level.vertices;
    const sets: { name: 'ground' | 'structure' | 'water'; indices: Uint32Array }[] = [];
    for (const [name, indices] of [['ground', level.indices], ['structure', level.structureIndices], ['water', level.waterIndices]] as const) {
      const all = indices ?? new Uint32Array(0);
      let grow = new Uint32Array(Math.min(all.length, 3 << 16));
      let m = 0;
      for (let t = 0; t + 2 < all.length; t += 3) {
        const a = all[t] * 6;
        const bb = all[t + 1] * 6;
        const c = all[t + 2] * 6;
        // Under the highest place the ground is asked from in one of its columns: nothing over a room's top is met.
        const low = Math.min(v[a + 1], v[bb + 1], v[c + 1]);
        const c0 = col(Math.min(v[a], v[bb], v[c]));
        const c1 = col(Math.max(v[a], v[bb], v[c]));
        const r0 = row(Math.min(v[a + 2], v[bb + 2], v[c + 2]));
        const r1 = row(Math.max(v[a + 2], v[bb + 2], v[c + 2]));
        let hit = false;
        if ((c1 - c0 + 1) * (r1 - r0 + 1) > LOCAL_SPAN) {
          // A triangle over many columns (the ground's big ones): asked of the coarse grid.
          for (let r = (r0 / k) | 0; r <= ((r1 / k) | 0) && !hit; r++) for (let q = (c0 / k) | 0; q <= ((c1 / k) | 0); q++) if (coarse[r * cn + q] >= low) { hit = true; break; }
        } else for (let r = r0; r <= r1 && !hit; r++) for (let q = c0; q <= c1; q++) if (top[r * n + q] >= low) { hit = true; break; }
        if (hit) {
          if (m + 3 > grow.length) {
            const bigger = new Uint32Array(Math.min(all.length, grow.length * 2 + 3));
            bigger.set(grow);
            grow = bigger;
          }
          grow[m++] = all[t];
          grow[m++] = all[t + 1];
          grow[m++] = all[t + 2];
        }
        if (t % LOCAL_STEP === 0) yield;
      }
      sets.push({ name, indices: grow.slice(0, m) });
    }
    const steps = buildSurfaceIndex(v, sets, IDLE_SLICE_ROWS);
    for (;;) {
      const r = steps.next();
      if (r.done) return { level, index: r.value };
      yield;
    }
  }

  /** What a ray straight down meets in a surface indexed by `localSteps`: the first surface, or with `under` the ground under what stands on it (`groundHit`). */
  localHit(local: LocalSurface, ray: { origin: Vec3; dir: Vec3 }, under: boolean): Vec3 | null {
    const vertices = local.level.vertices;
    if (!under) {
      const hit = raycastSurface(local.index, vertices, ray, Infinity, null);
      const tile = raycastTiles(this.tiles, ray, hit ? hit.t : Infinity, null);
      return (tile ?? hit)?.point ?? null;
    }
    return groundUnder(ray, (down) => {
      const main = raycastSurface(local.index, vertices, down, Infinity, null);
      const tile = raycastTiles(this.tiles, down, main ? main.t : Infinity, null);
      if (tile) return { ...tile, structure: tile.cls === 'structure' };
      return main ? { ...main, structure: local.index.sets[main.set].name === 'structure' } : null;
    });
  }

  /**
   * The level's surface as the tactics board's ground router asks it
   * (`tactics/groundPath.ts`): what lies under a point and what it is, and
   * whether anything solid lies along a segment. Null for a level with no
   * surface to drive on (a flat map image) or none at all. A model level's
   * index is started when the probe is made; `ready` says when it is there.
   */
  /**
   * How far along the segment from a to b (0..1) the first solid surface of the level lies - no plant, no water -
   * or null: nothing on it, or no surface to ask yet (the index is built in idle time after the level loads). What
   * the follow camera is pulled in front of (`followPull.ts`).
   */
  firstSolid(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number | null {
    if (this.lineProbe?.level !== this.level) this.lineProbe = { level: this.level, probe: this.groundProbe() };
    const p = this.lineProbe.probe;
    return p && p.ready() ? p.first(ax, ay, az, bx, by, bz) : null;
  }
  private lineProbe: { level: Level | null; probe: LineProbe | null } | null = null;

  groundProbe(): LineProbe | null {
    const level = this.level;
    if (level?.kind !== 'model') return null;
    if (!level.terrain && !this.index && !this.building) this.ensureIndex(level, () => {}).catch(() => undefined);
    const tiles = () => this.tiles;
    const index = () => (level === this.level ? this.index : null);
    const isWater = (ix: LevelIndex, set: number) => ix.main.sets[set]?.name === 'water';
    // Trees and bushes are neither ground nor in the way: a tank pushes through them, people walk between them.
    const names = level.partNames ?? [];
    const plants = new Set(names.flatMap((n, i) => (/(trees?|forest|bush(es)?|vegetation|foliage|grass|plants?)/i.test(n) ? [i] : [])));
    const isPlant = (ix: LevelIndex, set: number, triangle: number) => {
      if (!plants.size) return false;
      const cls = ix.main.sets[set]?.name;
      const runs = cls === 'structure' || cls === 'ground' || cls === 'water' ? level.partRuns?.[cls] : null;
      return plants.has(partOfTriangle(runs, triangle));
    };
    /** The nearest surface along a ray within maxT (ray lengths), water or not as asked. */
    const along = (o: Vec3, d: Vec3, maxT: number, water: boolean): { t: number; y: number; water: boolean } | null => {
      let best: { t: number; y: number; water: boolean } | null = null;
      if (level.terrain) {
        const len = Math.hypot(d.x, d.y, d.z) || 1;
        const h = level.terrain.raycast([o.x, o.y, o.z], [d.x / len, d.y / len, d.z / len], maxT * len);
        if (h && h.t / len <= maxT) best = { t: h.t / len, y: h.point[1], water: false };
      } else {
        const ix = index();
        if (ix) {
          let from = 0;
          // Past plants, and water surfaces when only solid things count: a few at most lie on one short segment.
          for (let k = 0; k < 12; k++) {
            const r = raycastSurface(ix.main, ix.level.vertices, { origin: { x: o.x + d.x * from, y: o.y + d.y * from, z: o.z + d.z * from }, dir: d }, maxT - from, null);
            if (!r) break;
            const w = isWater(ix, r.set);
            if (!isPlant(ix, r.set, r.triangle) && (!w || water)) {
              best = { t: from + r.t, y: r.point.y, water: w };
              break;
            }
            from += r.t + 1e-4;
            if (from >= maxT) break;
          }
        }
      }
      const tile = raycastTiles(tiles(), { origin: o, dir: d }, best ? best.t : maxT, null);
      if (tile && (water || tile.cls !== 'water')) best = { t: tile.t, y: tile.point.y, water: tile.cls === 'water' };
      return best;
    };
    return {
      ready: () => !!level.terrain || !!index(),
      down: (x, y, z, reach) => {
        const h = along({ x, y, z }, { x: 0, y: -reach, z: 0 }, 1, true);
        if (!h) return null;
        const ix = index();
        if (!ix?.nav || h.water) return { y: h.y, water: h.water };
        // On the nav mesh: within a little of the surface found (a nav mesh floats a little over its ground).
        const n = raycastSurface(ix.nav, level.vertices, { origin: { x, y: h.y + 0.8, z }, dir: { x: 0, y: -1.6, z: 0 } }, 1, null);
        return { y: h.y, water: false, nav: !!n };
      },
      hits: (ax, ay, az, bx, by, bz) => !!along({ x: ax, y: ay, z: az }, { x: bx - ax, y: by - ay, z: bz - az }, 1, false),
      first: (ax, ay, az, bx, by, bz) => along({ x: ax, y: ay, z: az }, { x: bx - ax, y: by - ay, z: bz - az }, 1, false)?.t ?? null,
      hasWater: () => {
        const ix = index();
        return (!!ix && ix.main.sets.some((st) => st.name === 'water' && st.indices.length > 0)) || tiles().length > 0;
      },
      hasNav: () => !!index()?.nav,
    };
  }

  private ensureIndex(level: ModelLevel, onProgress: (f: number) => void): Promise<LevelIndex | null> {
    if (this.index && this.level === level) return Promise.resolve(this.index);
    if (!this.building) {
      const token = this.buildToken;
      this.buildFraction = 0;
      this.building = runSliced(
        buildLevelIndex(level),
        () => token !== this.buildToken,
        (v) => {
          this.buildFraction = (v as { fraction: number }).fraction;
        },
        10,
        true,
      ).then((index) => {
        if (token !== this.buildToken) return null;
        this.index = index;
        this.building = null;
        return index;
      });
    }
    // Progress for whoever is waiting, on the frame clock rather than per slice.
    const building = this.building;
    let done = false;
    const tick = () => {
      if (done) return;
      onProgress(this.buildFraction);
      setTimeout(tick, 150);
    };
    tick();
    return building.then((index) => {
      done = true;
      return index;
    });
  }
}

/**
 * What a click on a world tile names. The tiles carry no source parts - each is
 * a piece of the earth, not of a level - so the part is the backdrop itself and
 * the kind is the triangle set hit: ground, building or water.
 */
function tileSurface(hit: TileHit): PickedSurface {
  return { part: t('heat.world.button'), cls: hit.cls, approximate: false, nav: null };
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** Where a ray meets a tiled terrain's loaded ground. */
function terrainHit(level: ModelLevel, ray: { origin: Vec3; dir: Vec3 }): { t: number; point: Vec3 } | null {
  const o = ray.origin;
  const d = ray.dir;
  const len = Math.hypot(d.x, d.y, d.z) || 1;
  const hit = level.terrain?.raycast([o.x, o.y, o.z], [d.x / len, d.y / len, d.z / len]);
  if (!hit) return null;
  return { t: hit.t / len, point: { x: hit.point[0], y: hit.point[1], z: hit.point[2] } };
}
