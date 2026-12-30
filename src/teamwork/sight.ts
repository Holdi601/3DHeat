/**
 * Straight lines through the level: does anything solid stand between two points. The level's triangles near the
 * people (glass left out), indexed once (`render/pick.ts`), and the door leaves, which only stand in the way while
 * their door is shut.
 */

import { buildSurfaceIndex, finish, rayTriangle, raycastSurface, type SurfaceIndex } from '../render/pick';
import { Slices } from './slices';
import type { Door, V3 } from './types';

/** The level near the people, in metres: position and normal per vertex as the viewer keeps them (normals unused). */
export interface Shape {
  vertices: Float32Array;
  indices: Uint32Array;
  /** Panes: nobody walks through them, one sees through. Triangles of `vertices`. */
  glass?: Uint32Array;
  /** Door leaves: triangles of their own, by door name. */
  leaves: { name: string; tris: Float32Array }[];
}

/** A leaf as it stands: turned this far about its hinge from how the level has it (shut). */
export interface Leaf {
  turn: number;
  hinge?: [number, number];
}
export type Leaves = (leaf: string, t: number, round: number) => Leaf | null;

export class Sight {
  private panes: SurfaceIndex | null = null;
  private slices: Slices | null = null;
  readonly index: SurfaceIndex | null;
  /** How a door leaf stands at a time, null: not in the way; set once the doors are known. */
  leaf: Leaves = () => null;
  private readonly boxes: { name: string; tris: Float32Array; c: V3; r: number; lo: V3; hi: V3 }[];

  constructor(readonly shape: Shape | null) {
    this.index = shape && shape.indices.length ? finish(buildSurfaceIndex(shape.vertices, [{ name: 'structure', indices: shape.indices }])) : null;
    this.boxes = (shape?.leaves ?? []).map((l) => {
      const lo: V3 = [Infinity, Infinity, Infinity];
      const hi: V3 = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < l.tris.length; i++) {
        lo[i % 3] = Math.min(lo[i % 3], l.tris[i]);
        hi[i % 3] = Math.max(hi[i % 3], l.tris[i]);
      }
      return { name: l.name, tris: l.tris, c: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2] as V3, r: Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2, lo, hi };
    });
  }

  /** How far a line from `o` along the unit `d` goes before something solid, at most `max`. */
  reach(o: V3, d: V3, max: number, t: number, round: number): number {
    let best = max;
    if (this.index && this.shape) {
      const h = raycastSurface(this.index, this.shape.vertices, { origin: { x: o[0], y: o[1], z: o[2] }, dir: { x: d[0], y: d[1], z: d[2] } }, max);
      if (h) best = h.t;
    }
    return this.boxes.length ? this.past(o, d, best, t, round) : best;
  }

  /** `reach` for a level line, many times faster; its height is taken to 5 cm. */
  level(o: V3, dx: number, dz: number, max: number, t: number, round: number): number {
    let best = max;
    if (this.index && this.shape) {
      this.slices ??= new Slices(this.shape.vertices, this.shape.indices);
      best = this.slices.reach(o[0], o[1], o[2], dx, dz, max);
    }
    return this.boxes.length ? this.past(o, [dx, 0, dz], best, t, round) : best;
  }

  /** The door leaves on the way. */
  private past(o: V3, d: V3, max: number, t: number, round: number): number {
    let best = max;
    for (const b of this.boxes) {
      let x = b.c[0] - o[0];
      const y = b.c[1] - o[1];
      let z = b.c[2] - o[2];
      // A leaf turns within its own width: nowhere near, no need to ask how it stands.
      if (x * x + y * y + z * z > (best + 4 * b.r) ** 2) continue;
      const how = this.leaf(b.name, t, round);
      if (!how) continue;
      let [ox, oz, dx, dz] = [o[0], o[2], d[0], d[2]];
      if (how.turn && how.hinge) {
        // The line turned back about the hinge meets the leaf as it was built.
        const [c, s] = [Math.cos(how.turn), Math.sin(how.turn)];
        const [px, pz] = [ox - how.hinge[0], oz - how.hinge[1]];
        [ox, oz, dx, dz] = [how.hinge[0] + c * px + s * pz, how.hinge[1] - s * px + c * pz, c * d[0] + s * d[2], -s * d[0] + c * d[2]];
        [x, z] = [b.c[0] - ox, b.c[2] - oz];
      }
      const k = x * dx + y * d[1] + z * dz;
      if (k < -b.r || k > best + b.r || x * x + y * y + z * z - k * k > b.r * b.r) continue;
      // The leaf's own box first: hinges and handles are many triangles.
      let [near, far] = [0, best];
      for (let a = 0; a < 3; a++) {
        const [p, q] = a === 0 ? [ox, dx] : a === 1 ? [o[1], d[1]] : [oz, dz];
        const [u, w] = [(b.lo[a] - 1e-4 - p) / q, (b.hi[a] + 1e-4 - p) / q];
        if (Math.abs(q) < 1e-9) {
          if (p < b.lo[a] || p > b.hi[a]) near = Infinity;
          continue;
        }
        near = Math.max(near, Math.min(u, w));
        far = Math.min(far, Math.max(u, w));
      }
      if (near > far) continue;
      const v = b.tris;
      for (let i = 0; i < v.length; i += 9) {
        const s = rayTriangle(ox, o[1], oz, dx, d[1], dz, v[i], v[i + 1], v[i + 2], v[i + 3], v[i + 4], v[i + 5], v[i + 6], v[i + 7], v[i + 8]);
        if (s > 0 && s < best) best = s;
      }
    }
    return best;
  }

  /** `reach` for somebody walking: panes stand in the way too. */
  walk(o: V3, d: V3, max: number): number {
    const far = this.reach(o, d, max, -Infinity, -1);
    if (!this.shape?.glass?.length) return far;
    this.panes ??= finish(buildSurfaceIndex(this.shape.vertices, [{ name: 'structure', indices: this.shape.glass }]));
    return raycastSurface(this.panes, this.shape.vertices, { origin: { x: o[0], y: o[1], z: o[2] }, dir: { x: d[0], y: d[1], z: d[2] } }, far)?.t ?? far;
  }

  /** Nothing solid between two points. */
  clear(a: V3, b: V3, t: number, round: number): boolean {
    const x = b[0] - a[0];
    const y = b[1] - a[1];
    const z = b[2] - a[2];
    const len = Math.hypot(x, y, z);
    if (len < 1e-3) return true;
    return this.reach(a, [x / len, y / len, z / len], len - 0.02, t, round) >= len - 0.021;
  }
}

const SHUT: Leaf = { turn: 0 };
export interface DoorNote {
  t: number;
  open: boolean;
  turn?: number;
  hinge?: [number, number];
}

/** How each leaf stood, from what was recorded of it; before that, and where nothing was, it is shut. */
export function leavesFrom(doors: readonly Door[], opened: ReadonlyMap<string, DoorNote[]>): Leaves {
  const known = new Set<string>();
  for (const d of doors) for (const l of d.leaves) known.add(l);
  return (leaf, t, round) => {
    const list = known.has(leaf) ? opened.get(`${round}|${leaf}`) : undefined;
    if (!list) return SHUT;
    let last: DoorNote | null = null;
    for (const e of list) {
      if (e.t > t) break;
      last = e;
    }
    if (!last) return SHUT;
    if (last.turn !== undefined && last.hinge) return { turn: last.turn, hinge: last.hinge };
    // Open, and not said how far: out of the way.
    return last.open ? null : SHUT;
  };
}
