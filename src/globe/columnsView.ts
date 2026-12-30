/**
 * Which cell size of columns is on the globe now: follows the zoom one size at
 * a time, asks the worker for the sizes it needs, and finds the column under
 * the pointer. Drawing itself is `columnsGl.ts`.
 */

import type { CameraFrame, GlobeCamera } from './camera';
import { cellCentre, cellOf, cellSize, MAX_ORDER } from './cells';
import { ColumnsGl, FOOT, GpuLevel, type ColumnLook } from './columnsGl';
import type { Measure } from './data';
import type { DataClient } from './dataClient';
import { ecefToGeodetic, geodeticToEcef, rayEllipsoid, WGS84, type Vec3d } from './geodesy';
import type { Gl, Uploads } from './glCommon';

/** How wide a cell is on screen when its size follows the zoom, pixels. */
export const CELL_PX = 10;
/** Metres of height in the ground that may be ignored: below a third of a pixel. */
const GROUND_PX = 0.33;

/** The size (as a number between orders) the zoom asks for. */
export const wantedOrder = (metresPerPixel: number) => Math.log2(cellSize(0) / (CELL_PX * metresPerPixel));

/**
 * The order to go to from the one shown: it changes only once the wanted size
 * is well past half way to the next, so a view resting near a border between
 * two sizes never flips to and fro.
 */
export function autoOrder(wanted: number, shown: number | null, finest: number): number {
  const w = Math.max(0, Math.min(finest, wanted));
  if (shown === null || shown > finest) return Math.round(w);
  return Math.abs(w - shown) > 0.68 ? Math.round(w) : shown;
}

/** Height of a value in cells, as the shader has it. */
export const heightOf = (v: number, scale: readonly [number, number], look: Pick<ColumnLook, 'height' | 'curve'>) =>
  FOOT + look.height * Math.max(0, (v - scale[0]) / (scale[1] - scale[0])) ** look.curve;

/** Where a key is in the sorted list, -1 when it is not. */
export function findKey(keys: Float64Array, key: number): number {
  let lo = 0;
  let hi = keys.length - 1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (keys[m] < key) lo = m + 1;
    else if (keys[m] > key) hi = m - 1;
    else return m;
  }
  return -1;
}

export interface Hit {
  level: GpuLevel;
  index: number;
  key: number;
  value: number;
  colour: number;
  rows: number;
}

export interface ColumnsWant {
  height: Measure;
  colour: Measure;
  /** Null: follow the zoom. */
  order: number | null;
  /** The finest the data bears when following the zoom. */
  finest: number;
  look: ColumnLook;
}

export class ColumnsView {
  readonly gpu: ColumnsGl;
  private readonly levels = new Map<number, GpuLevel>();
  private readonly asked = new Set<number>();
  private shown: GpuLevel | null = null;
  /** 0: the coarser cells' picture, 1: the shown cells' own. */
  private split = 1;
  private target: number | null = null;
  private lastAt = 0;
  private measures: Pick<ColumnsWant, 'height' | 'colour'> | null = null;
  /** Bumped when the rows change: answers from before are dropped. */
  private run = 0;
  /** Bumped when only values change (filter, measure). */
  private version = 0;
  private groundAt = 0;
  mark = -1;
  /** An order asked for that the worker answered with a coarser one. */
  capped = MAX_ORDER;

  constructor(
    gl: Gl,
    uploads: Uploads,
    private readonly client: DataClient,
    private readonly dirty: () => void,
  ) {
    this.gpu = new ColumnsGl(gl, uploads);
  }

  /** Other rows: everything goes. */
  reset(): void {
    this.run++;
    for (const l of this.levels.values()) this.gpu.free(l);
    this.levels.clear();
    this.asked.clear();
    this.shown = null;
    this.target = null;
    this.capped = MAX_ORDER;
    this.split = 1;
    this.mark = -1;
    this.dirty();
  }

  /** Same rows, other values: the shown columns move to them, the rest are asked for again when needed. */
  revalue(): void {
    this.version++;
    for (const [o, l] of this.levels) {
      if (l === this.shown) continue;
      this.gpu.free(l);
      this.levels.delete(o);
    }
    const l = this.shown;
    if (!l || !this.measures) return;
    const run = this.run;
    void this.client
      .latest('values', 'level', { order: l.order, ...this.measures, layout: false })
      .then((a) => {
        if (!a || run !== this.run || this.levels.get(l.order) !== l) return;
        this.gpu.revalue(l, a.values);
        this.dirty();
      })
      .catch(() => undefined);
  }

  get order(): number | null {
    return this.shown?.order ?? null;
  }
  /** Where a cell is among the columns drawn; -1 when they are of another size, or it has none. */
  indexOf(order: number, key: number): number {
    const l = this.shown;
    return l && l.order === order ? findKey(l.layout.keys, key) : -1;
  }
  get level(): GpuLevel | null {
    return this.shown;
  }
  get settled(): boolean {
    return !this.asked.size && !!this.shown?.ready && this.shown.order === this.target && this.split === 1;
  }

  private ask(order: number): void {
    if (this.asked.has(order) || this.levels.has(order) || !this.measures) return;
    this.asked.add(order);
    const run = this.run;
    const version = this.version;
    void this.client
      .ask('level', { order, ...this.measures, layout: true })
      .then((a) => {
        if (run !== this.run) return;
        this.asked.delete(order);
        if (!a || !a.layout) return;
        if (a.values.order < order) {
          this.capped = Math.min(this.capped, a.values.order);
          if (this.levels.has(a.values.order)) return this.dirty();
        }
        // Values from before a change are never shown: asked for again.
        if (version !== this.version) return this.dirty();
        this.levels.set(a.values.order, this.gpu.level(a.layout, a.values));
        this.dirty();
      })
      .catch(() => {
        if (run === this.run) this.asked.delete(order);
      });
  }

  /** Moves on by a frame; true while something still moves. */
  step(f: CameraFrame, cam: GlobeCamera, want: ColumnsWant, now: number): boolean {
    const m = this.measures;
    if (!m || m.height.kind !== want.height.kind || m.height.column !== want.height.column || m.colour.kind !== want.colour.kind || m.colour.column !== want.colour.column) {
      this.measures = { height: want.height, colour: want.colour };
      if (m) this.revalue();
    }
    const finest = Math.min(this.capped, MAX_ORDER);
    const target = want.order !== null ? Math.min(want.order, finest) : autoOrder(wantedOrder(cam.range / f.pixelScale), this.target, Math.min(finest, want.finest));
    this.target = target;
    const dt = Math.min(50, this.lastAt ? now - this.lastAt : 16);
    this.lastAt = now;
    let moving = false;
    if (!this.shown) {
      const l = this.levels.get(target);
      if (!l) this.ask(target);
      else if (l.ready) {
        this.shown = l;
        this.split = 1;
      }
      moving = true;
    } else {
      const at = this.shown.order;
      // One size takes a third of a second; several in a row hurry.
      const speed = dt / Math.max(90, 320 / Math.max(1, Math.abs(target - at)));
      if (this.split < 1 && target >= at) {
        this.split = Math.min(1, this.split + speed);
        moving = true;
      } else if (target > at) {
        const l = this.levels.get(at + 1);
        if (!l) this.ask(at + 1);
        else if (l.ready) {
          this.groundFrom(this.shown, l);
          this.shown = l;
          this.split = 0;
        }
        moving = true;
      } else if (target < at) {
        // The coarser one is there before the columns join into it.
        const l = this.levels.get(at - 1);
        if (!l) this.ask(at - 1);
        else if (l.ready) {
          this.split = Math.max(0, this.split - speed);
          if (this.split === 0) {
            this.groundFrom(this.shown, l);
            this.shown = l;
            this.split = 1;
          }
        }
        moving = true;
      }
      if (this.gpu.moving(this.shown, now) || this.shown.next) moving = true;
    }
    // Kept: the shown size and its neighbours.
    const keep = this.shown?.order ?? target;
    for (const [o, l] of this.levels) {
      if (l !== this.shown && Math.abs(o - keep) > 1 && Math.abs(o - target) > 1) {
        this.gpu.free(l);
        this.levels.delete(o);
      }
    }
    return moving;
  }

  private groundFrom(a: GpuLevel, b: GpuLevel): void {
    // The ground's height under the columns is taken along, so they never jump when they split or join.
    const fine = b.order > a.order;
    const k = fine ? 1 / 4 : 4;
    let i = 0;
    for (let j = 0; j < b.layout.keys.length; j++) {
      const key = b.layout.keys[j] * k;
      while (i < a.layout.keys.length && a.layout.keys[i] < Math.floor(key)) i++;
      const hit = fine ? a.layout.keys[i] === Math.floor(key) : a.layout.keys[i] < key + 4;
      b.ground[j] = hit ? a.ground[i] : 0;
    }
    b.groundTop = a.groundTop;
    this.gpu.groundChanged(b, 0, b.ground.length);
  }

  /**
   * Sets columns onto the hills under them, a few a frame: a row of the
   * visible cells is looked up, and each goes a part of the way there.
   */
  settleGround(f: CameraFrame, cam: GlobeCamera, runs: number[], heightAt: ((lat: number, lon: number) => number | null) | null, now: () => number): boolean {
    const l = this.shown;
    if (!l || !l.ready || !runs.length) return false;
    const use = heightAt && cam.range / f.pixelScale < 2500;
    if (!use && !l.groundTop) return false;
    const end = now() + 0.8;
    const slack = Math.max(0.5, (cam.range / f.pixelScale) * GROUND_PX);
    const c: [number, number] = [0, 0];
    let changed = false;
    for (let n = 0; n < runs.length; n++) {
      const r = l.layout.runs[runs[(this.groundAt + n) % runs.length]];
      let lo = Infinity;
      let hi = -1;
      for (let i = r.first; i < r.first + r.count; i++) {
        let want = 0;
        if (use) {
          cellCentre(l.order, l.layout.keys[i], c);
          const h = heightAt(c[0], c[1]);
          if (h === null) continue;
          want = Math.max(0, h);
        }
        const d = want - l.ground[i];
        if (Math.abs(d) <= slack) continue;
        l.ground[i] += Math.abs(d) < slack * 3 ? d : d * 0.35;
        if (l.ground[i] > l.groundTop) l.groundTop = l.ground[i];
        lo = Math.min(lo, i);
        hi = i;
        if ((i & 31) === 0 && now() > end) break;
      }
      if (hi >= 0) {
        this.gpu.groundChanged(l, lo, hi - lo + 1);
        changed = true;
      }
      if (now() > end) {
        this.groundAt = (this.groundAt + n + (changed ? 0 : 1)) % runs.length;
        return true;
      }
    }
    return changed;
  }

  draw(f: CameraFrame, look: ColumnLook, now: number, runs: number[]): void {
    if (this.shown) this.gpu.draw(this.shown, f, look, this.split, now, this.mark, runs);
  }
  runs(f: CameraFrame, look: ColumnLook): number[] {
    return this.shown?.ready ? this.gpu.visibleRuns(this.shown, f, look, this.split) : [];
  }

  /**
   * The column a ray from the eye meets first: it is followed from where it
   * comes down to the tallest column's height to the ground, a third of a
   * cell at a time.
   */
  hit(eye: Vec3d, dir: Vec3d, look: ColumnLook, ground = 0): Hit | null {
    const l = this.shown;
    if (!l) return null;
    const size = cellSize(l.order);
    const rise = this.gpu.riseOf(l, look, size) + Math.max(ground, l.groundTop);
    const reach = size * look.width * 0.5;
    const p: Vec3d = [0, 0, 0];
    const eyeUp = ecefToGeodetic(WGS84, eye[0], eye[1], eye[2])[2];
    const start = eyeUp <= rise ? 0 : rayEllipsoid(WGS84, eye, dir, rise);
    if (start === null) return null;
    const down = rayEllipsoid(WGS84, eye, dir, ground);
    const stop = down ?? start + 2 * Math.sqrt(2 * WGS84.a * Math.max(1, rise));
    const step = Math.max(size * 0.3, (stop - start) / 4000);
    const c: [number, number] = [0, 0];
    const v = l.values.values;
    for (let t = start; ; t += step) {
      const last = t >= stop;
      if (last) t = stop;
      for (let k = 0; k < 3; k++) p[k] = eye[k] + dir[k] * t;
      const g = ecefToGeodetic(WGS84, p[0], p[1], p[2]);
      const key = cellOf(l.order, g[0], g[1]);
      const i = findKey(l.layout.keys, key);
      if (i >= 0 && v[i * 4] > -1e29) {
        const h = heightOf(v[i * 4], l.values.scale.h, look) * size + l.ground[i];
        cellCentre(l.order, key, c);
        const q = geodeticToEcef(WGS84, c[0], c[1], g[2]);
        if ((g[2] <= h && Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) <= reach) || (last && down !== null)) return { level: l, index: i, key, value: v[i * 4], colour: v[i * 4 + 1], rows: l.values.rows[i] };
      }
      if (last) return null;
    }
  }

  dispose(): void {
    this.run++;
    for (const l of this.levels.values()) this.gpu.free(l);
    this.levels.clear();
    this.shown = null;
    this.gpu.dispose();
  }
}

/** The finest size worth drawing for rows with a known grid of their own, else the finest there is. */
export const finestFor = (order: number | null) => (order === null ? MAX_ORDER : order);
