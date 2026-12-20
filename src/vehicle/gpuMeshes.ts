/**
 * The Vehicles tab's big surfaces and its marks as the GPU keeps them (`figures/instances.ts`): a surface (the heat
 * painted on the plates, the plates in their colours, a figure's heat) is a figure mesh uploaded once a change and
 * drawn as one instance a frame; the marks are instances of one disc mesh, sixteen floats each. Nothing of them is
 * built or uploaded on a frame that changes nothing (docs/vehicle-hits.md, "Speed").
 *
 * A new surface goes on the GPU a slice a frame (`residency.ts`), and is shown once all of it is there: until then
 * the one before stays drawn - no frame without a surface, none that waits for the upload. While one is on its way,
 * a newer choice waits, and only the newest is made next (a slider dragged makes one mesh, not one a step).
 */

import { INSTANCE_STRIDE, MESH_STRIDE, newMesh, NO_PITCH, type FigureBatch, type FigureMesh } from '../figures/instances';
import { makeResident } from '../figures/residency';
import { TINT_TEAM } from '../figures/tint';
import type { Rgb, Vec3 } from '../race/geometry';

/** A surface shown once it is on the GPU, the one before it until then. */
export class SwapMesh {
  shown: FigureMesh | null = null;
  /** Moves on whenever `shown` does. */
  version = 0;
  private pending: FigureMesh | null = null;
  private wantKey: unknown = undefined;
  private madeKey: unknown = undefined;
  private make: (() => { data: Float32Array; count: number } | null) | null = null;
  private onShown: (() => void) | null = null;

  /**
   * Asks for the surface `key` stands for (`make` builds it, called only when it is made); the same key again does
   * nothing. `shown` (optional) runs when it is shown.
   */
  want(key: unknown, make: () => { data: Float32Array; count: number } | null, shown?: () => void): void {
    if (key === this.wantKey) return;
    this.wantKey = key;
    this.make = make;
    this.onShown = shown ?? null;
    if (!this.pending) this.start();
  }

  /** None: nothing drawn from now on. */
  clear(): void {
    this.wantKey = this.madeKey = undefined;
    this.make = null;
    this.pending = null;
    if (this.shown) this.version++;
    this.shown = null;
  }

  private start(): void {
    const make = this.make;
    const key = this.wantKey;
    const done = this.onShown;
    this.make = null;
    if (!make) return;
    const made = make();
    this.madeKey = key;
    if (!made || !made.count) {
      if (this.shown) this.version++;
      this.shown = null;
      done?.();
      return;
    }
    const m = newMesh(made.data, made.count);
    this.pending = m;
    makeResident([m], () => {
      if (this.pending !== m) return;
      this.pending = null;
      this.shown = m;
      this.version++;
      done?.();
      // A newer choice came while this one went up: made now.
      if (this.wantKey !== this.madeKey && this.make) this.start();
    });
  }
}

/** Triangles of seven floats a vertex (xyz, rgba, lit already) as a figure mesh, unlit. */
export function meshFromTris(data: Float32Array, count: number, lift = 0): Float32Array {
  const out = new Float32Array(count * MESH_STRIDE);
  for (let v = 0; v < count; v++) {
    const i = v * 7, o = v * MESH_STRIDE;
    out[o] = data[i];
    out[o + 1] = data[i + 1] - lift;
    out[o + 2] = data[i + 2];
    out[o + 3] = data[i + 3];
    out[o + 4] = data[i + 4];
    out[o + 5] = data[i + 5];
    out[o + 6] = data[i + 6];
  }
  return out;
}

/** One instance of a surface at the figure's lift, unturned. */
export function surfaceInstance(lift: number, out = new Float32Array(INSTANCE_STRIDE)): Float32Array {
  out.set([0, lift, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 1, 1, 1, NO_PITCH]);
  return out;
}

/**
 * The mark: a disc of radius 1 facing +x (the instance's forward is the surface's normal), white and tinted by
 * its instance's colour, with a dark rim round it so it reads over the heat. Unlit.
 */
let disc: FigureMesh | null = null;
export function discMesh(): FigureMesh {
  if (disc) return disc;
  const SEG = 10;
  const verts: number[] = [];
  const v = (y: number, z: number, c: number, tint: number) => {
    const o = new Array(MESH_STRIDE).fill(0);
    o[1] = y;
    o[2] = z;
    o[3] = o[4] = o[5] = c;
    o[6] = 1;
    o[11] = tint;
    verts.push(...o);
  };
  for (let s = 0; s < SEG; s++) {
    const a0 = (s / SEG) * Math.PI * 2, a1 = ((s + 1) / SEG) * Math.PI * 2;
    // The disc, in the instance's colour.
    v(0, 0, 1, TINT_TEAM);
    v(Math.cos(a0), Math.sin(a0), 1, TINT_TEAM);
    v(Math.cos(a1), Math.sin(a1), 1, TINT_TEAM);
    // The rim: a dark ring from 1 to 1.25, two triangles a segment.
    const at = (r: number, a: number): [number, number] => [Math.cos(a) * r, Math.sin(a) * r];
    for (const [p, q, w] of [
      [at(1, a0), at(1.25, a0), at(1.25, a1)],
      [at(1, a0), at(1.25, a1), at(1, a1)],
    ]) {
      v(p[0], p[1], 0.08, 0);
      v(q[0], q[1], 0.08, 0);
      v(w[0], w[1], 0.08, 0);
    }
  }
  disc = newMesh(Float32Array.from(verts), verts.length / MESH_STRIDE);
  return disc;
}

/** A mark as the instances take it. */
export interface MarkPlace {
  p: Vec3;
  n: Vec3;
  colour: Rgb;
  /** Radius, m. */
  r: number;
}

/**
 * The marks as disc instances: each a hair off the surface along its normal (a fiftieth of its radius, at most a
 * centimetre), at `lift`; `selected` (an index) drawn a size larger.
 */
export function markInstances(marks: readonly MarkPlace[], lift: number, out?: Float32Array): Float32Array {
  const need = marks.length * INSTANCE_STRIDE;
  const d = out && out.length >= need ? out : new Float32Array(need);
  for (let i = 0; i < marks.length; i++) {
    const m = marks[i];
    let [nx, ny, nz] = m.n;
    const l = Math.hypot(nx, ny, nz);
    if (!(l > 1e-6)) [nx, ny, nz] = [0, 1, 0];
    else [nx, ny, nz] = [nx / l, ny / l, nz / l];
    // Up: across the normal (world up, or forward where the normal is upright).
    const t: Vec3 = Math.abs(ny) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const d0 = t[0] * nx + t[1] * ny + t[2] * nz;
    let ux = t[0] - d0 * nx, uy = t[1] - d0 * ny, uz = t[2] - d0 * nz;
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul;
    uy /= ul;
    uz /= ul;
    const off = Math.min(0.01, m.r * 0.02) + 0.002;
    const o = i * INSTANCE_STRIDE;
    d[o] = m.p[0] + nx * off;
    d[o + 1] = m.p[1] + lift + ny * off;
    d[o + 2] = m.p[2] + nz * off;
    d[o + 3] = m.r;
    d[o + 4] = nx;
    d[o + 5] = ny;
    d[o + 6] = nz;
    d[o + 7] = 1;
    d[o + 8] = ux;
    d[o + 9] = uy;
    d[o + 10] = uz;
    d[o + 11] = 0;
    d[o + 12] = m.colour[0];
    d[o + 13] = m.colour[1];
    d[o + 14] = m.colour[2];
    d[o + 15] = NO_PITCH;
  }
  return d;
}

/** The batches a frame draws: the surface (when shown) and the marks (when any). */
export function batchesOf(surface: FigureMesh | null, surfaceAt: Float32Array, marks: Float32Array | null, markCount: number, out: FigureBatch[] = []): FigureBatch[] {
  out.length = 0;
  if (surface) out.push({ mesh: surface, data: surfaceAt, count: 1 });
  if (marks && markCount > 0) out.push({ mesh: discMesh(), data: marks, count: markCount });
  return out;
}
