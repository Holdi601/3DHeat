/**
 * Formations: several units sent to a point together, in a shape - a column,
 * a line, a wedge or V, an echelon to either side, a box, a spread - at a
 * spacing, facing the way they move. Each unit gets a place (slot) in the
 * shape at every waypoint, turned to the way the group goes there; who takes
 * which place is the assignment with the least driving in all, so nobody
 * crosses the group to get to theirs. "Keep shape" keeps how they stand now.
 *
 * Plain geometry: the routes it makes are then laid on the ground like any
 * other (`groundPath.ts`).
 */

import type { Vec3 } from './plan';

export type FormationKind = 'keep' | 'column' | 'line' | 'wedge' | 'vee' | 'echelonLeft' | 'echelonRight' | 'box' | 'spread';

export const FORMATIONS: FormationKind[] = ['keep', 'column', 'line', 'wedge', 'vee', 'echelonLeft', 'echelonRight', 'box', 'spread'];

/** Each place of a shape for `n` units, `s` apart: right of the way they go (+r) and ahead (+f). The first is the lead's. */
export function slots(kind: FormationKind, n: number, s: number): { r: number; f: number }[] {
  const out: { r: number; f: number }[] = [];
  const cols = Math.max(1, Math.ceil(Math.sqrt(n)));
  for (let i = 0; i < n; i++) {
    const k = Math.ceil(i / 2);
    const side = i % 2 ? -1 : 1;
    switch (kind) {
      case 'column':
        out.push({ r: 0, f: -i * s });
        break;
      case 'line':
        out.push({ r: (i - (n - 1) / 2) * s, f: 0 });
        break;
      case 'wedge':
        out.push({ r: side * k * s, f: -k * s });
        break;
      case 'vee':
        out.push({ r: side * k * s, f: k * s - (Math.ceil((n - 1) / 2) * s) });
        break;
      case 'echelonLeft':
        out.push({ r: -i * s, f: -i * s });
        break;
      case 'echelonRight':
        out.push({ r: i * s, f: -i * s });
        break;
      case 'box': {
        const row = Math.floor(i / cols);
        const c = i % cols;
        out.push({ r: (c - (cols - 1) / 2) * s, f: -row * s });
        break;
      }
      case 'spread':
        // Wide and staggered: twice the spacing across, every other unit half a spacing back.
        out.push({ r: (i - (n - 1) / 2) * s * 2, f: i % 2 ? -s : 0 });
        break;
      default:
        out.push({ r: 0, f: 0 });
    }
  }
  // The shape's middle on the point clicked (a column's lead is on it, the rest behind).
  if (kind !== 'column' && kind !== 'wedge' && kind !== 'echelonLeft' && kind !== 'echelonRight') {
    const mr = out.reduce((a, p) => a + p.r, 0) / n;
    const mf = out.reduce((a, p) => a + p.f, 0) / n;
    for (const p of out) {
      p.r -= mr;
      p.f -= mf;
    }
  }
  return out;
}

/** A heading (box yaw: 0 looks along -z) from a to b; `fallback` when they are on the same spot. */
export function headingOf(a: { x: number; z: number }, b: { x: number; z: number }, fallback = 0): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  return Math.hypot(dx, dz) > 1e-6 ? Math.atan2(dx, -dz) : fallback;
}

/** A place in a shape put down at `at`, turned to `yaw`. */
export function placeSlot(at: Vec3, yaw: number, s: { r: number; f: number }): Vec3 {
  // Forward is (sin yaw, -cos yaw) in x, z; right is (cos yaw, sin yaw).
  const fx = Math.sin(yaw);
  const fz = -Math.cos(yaw);
  return { x: at.x + fx * s.f + Math.cos(yaw) * s.r, y: at.y, z: at.z + fz * s.f + Math.sin(yaw) * s.r };
}

/**
 * Who goes where: for each unit the place it takes, with the least driving in
 * all (Hungarian method; a group is small). `cost[i][j]` is unit i to place j.
 */
export function assign(cost: number[][]): number[] {
  const n = cost.length;
  if (!n) return [];
  const INF = Number.POSITIVE_INFINITY;
  const u = new Array(n + 1).fill(0);
  const v = new Array(n + 1).fill(0);
  const p = new Array(n + 1).fill(0);
  const way = new Array(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array(n + 1).fill(INF);
    const used = new Array(n + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = INF;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0);
  }
  const out = new Array(n).fill(0);
  for (let j = 1; j <= n; j++) if (p[j] > 0) out[p[j] - 1] = j - 1;
  return out;
}

/**
 * Each unit's waypoints for a group move: from where it stands, through the
 * clicked points (after the first, which is the group's middle), at its place
 * in the shape there, the shape turned to the way the group goes on each
 * stretch. `keep` keeps the offsets the units stand at now.
 */
export function formationPoints(kind: FormationKind, starts: Vec3[], points: Vec3[], spacing: number): Vec3[][] {
  const n = starts.length;
  if (!n || points.length < 2) return starts.map((s) => [s]);
  const c = points[0];
  if (kind === 'keep') return starts.map((k) => [{ ...k }, ...points.slice(1).map((p) => ({ x: p.x + k.x - c.x, y: p.y, z: p.z + k.z - c.z }))]);
  const shape = slots(kind, n, spacing);
  // The heading at each clicked point: the way the group came to it.
  const yaws = points.map((p, i) => (i === 0 ? headingOf(p, points[1]) : headingOf(points[i - 1], p)));
  // Who takes which place: by the place at the first stop, least driving in all.
  const first = shape.map((s) => placeSlot(points[1], yaws[1], s));
  const who = assign(starts.map((k) => first.map((q) => Math.hypot(q.x - k.x, q.z - k.z))));
  return starts.map((k, i) => [{ ...k }, ...points.slice(1).map((p, j) => placeSlot(p, yaws[j + 1], shape[who[i]]))]);
}

/** A sensible spacing for units of this size (metres): a few of their own widths, never under 3. */
export function defaultSpacing(size: number): number {
  return Math.max(3, Math.round(size * 3));
}
