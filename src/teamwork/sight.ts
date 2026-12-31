/**
 * Straight lines through the level: does anything solid stand between two points. The level's triangles near the
 * people (glass left out), indexed once (`render/pick.ts`), and the door leaves, which only stand in the way while
 * their door is shut.
 */

import { buildSurfaceIndex, finish, rayTriangle, raycastSurface, type SurfaceIndex } from '../render/pick';
import type { Door, V3 } from './types';

/** The level near the people, in metres: position and normal per vertex as the viewer keeps them (normals unused). */
export interface Shape {
  vertices: Float32Array;
  indices: Uint32Array;
  /** Door leaves: triangles of their own, by door name. */
  leaves: { name: string; tris: Float32Array }[];
}

export class Sight {
  readonly index: SurfaceIndex | null;
  /** Whether a door leaf is shut at a time; set once the doors are known. */
  shut: (leaf: string, t: number, round: number) => boolean = () => false;
  private readonly boxes: { name: string; tris: Float32Array; c: V3; r: number }[];

  constructor(readonly shape: Shape | null) {
    this.index = shape && shape.indices.length ? finish(buildSurfaceIndex(shape.vertices, [{ name: 'structure', indices: shape.indices }])) : null;
    this.boxes = (shape?.leaves ?? []).map((l) => {
      const lo: V3 = [Infinity, Infinity, Infinity];
      const hi: V3 = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < l.tris.length; i++) {
        lo[i % 3] = Math.min(lo[i % 3], l.tris[i]);
        hi[i % 3] = Math.max(hi[i % 3], l.tris[i]);
      }
      return { name: l.name, tris: l.tris, c: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2] as V3, r: Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2 };
    });
  }

  /** How far a line from `o` along the unit `d` goes before something solid, at most `max`. */
  reach(o: V3, d: V3, max: number, t: number, round: number): number {
    let best = max;
    if (this.index && this.shape) {
      const h = raycastSurface(this.index, this.shape.vertices, { origin: { x: o[0], y: o[1], z: o[2] }, dir: { x: d[0], y: d[1], z: d[2] } }, max);
      if (h) best = h.t;
    }
    for (const b of this.boxes) {
      const x = b.c[0] - o[0];
      const y = b.c[1] - o[1];
      const z = b.c[2] - o[2];
      const k = x * d[0] + y * d[1] + z * d[2];
      if (k < -b.r || k > best + b.r || x * x + y * y + z * z - k * k > b.r * b.r) continue;
      if (!this.shut(b.name, t, round)) continue;
      const v = b.tris;
      for (let i = 0; i < v.length; i += 9) {
        const s = rayTriangle(o[0], o[1], o[2], d[0], d[1], d[2], v[i], v[i + 1], v[i + 2], v[i + 3], v[i + 4], v[i + 5], v[i + 6], v[i + 7], v[i + 8]);
        if (s > 0 && s < best) best = s;
      }
    }
    return best;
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

/** When each doorway stood open, from recorded openings, else from the first person through it. */
export function shutFrom(doors: readonly Door[], opened: ReadonlyMap<string, { t: number; open: boolean }[]>): (leaf: string, t: number, round: number) => boolean {
  const known = new Set<string>();
  for (const d of doors) for (const l of d.leaves) known.add(l);
  return (leaf, t, round) => {
    if (!known.has(leaf)) return true;
    const list = opened.get(`${round}|${leaf}`);
    let open = false;
    if (list) for (const e of list) if (e.t <= t) open = e.open;
    return !open;
  };
}
