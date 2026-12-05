/**
 * The debrief on the board: each matched unit's real track from the replay,
 * where it left the planned path marked, where it really is at the moment
 * shown next to where the plan had it, and where it was lost. Built once a
 * comparison (`debrief.ts`); read every frame at the board's time.
 */

import type { Rgb } from '../race/geometry';
import type { Plan, Vec3 } from './plan';
import type { DebriefResult, ReplayUnit } from './debrief';
import type { PlanDebrief } from './debriefModel';
import { unitsPerMetre } from './timing';
import { moveClassOf } from './speeds';

export interface DebriefTrack {
  figure: string;
  kind: string;
  team: string;
  /** Plan seconds of each kept point, and the points (x, y, z). */
  t: Float64Array;
  pts: Float32Array;
  /** Per point: 1 where the unit was off its planned path. */
  off: Uint8Array;
  /** Plan seconds it was lost, or null. */
  death: number | null;
}

export interface DebriefOverlay {
  tracks: DebriefTrack[];
  /** Plan seconds the comparison covers: how far the board plays. */
  end: number;
}

/** Metres a point must move to be kept: a track of thousands of samples drawn as the few hundred it needs. */
function keepStep(kind: string): number {
  const c = moveClassOf(kind);
  return c === 'air' ? 60 : c === 'sea' ? 30 : c === 'heli' ? 15 : c === 'infantry' ? 1 : 3;
}

export function debriefOverlay(plan: Plan, units: ReplayUnit[], deb: PlanDebrief, result: DebriefResult): DebriefOverlay {
  const upm = unitsPerMetre(plan);
  const byKey = new Map(units.map((u) => [u.key, u]));
  const tracks: DebriefTrack[] = [];
  for (const r of result.units) {
    const u = r.unit ? byKey.get(r.unit) : undefined;
    const f = plan.figures.find((x) => x.id === r.figure);
    if (!u || !f) continue;
    const step = keepStep(f.kind) * upm;
    const keep: number[] = [];
    let lx = Infinity;
    let lz = Infinity;
    for (let k = 0; k < u.t.length; k++) {
      const last = k === u.t.length - 1;
      if (last || Math.hypot(u.x[k] - lx, u.z[k] - lz) >= step) {
        keep.push(k);
        lx = u.x[k];
        lz = u.z[k];
      }
    }
    const kept = simplify(u, keep, step);
    const t = Float64Array.from(kept, (k) => u.t[k] - deb.offset);
    const pts = new Float32Array(kept.length * 3);
    kept.forEach((k, i) => {
      pts[i * 3] = u.x[k];
      pts[i * 3 + 1] = u.y[k];
      pts[i * 3 + 2] = u.z[k];
    });
    const off = Uint8Array.from(t, (s) => (r.offRoute.some((o) => s >= o.from && s <= o.to) ? 1 : 0));
    tracks.push({ figure: f.id, kind: f.kind, team: f.team, t, pts, off, death: r.death?.t ?? null });
  }
  return { tracks, end: result.end };
}

/**
 * The samples a track needs to look the same within `tol` (Ramer-Douglas-Peucker in 3D): a straight hour of
 * flight is two points, a dogfight keeps its turns - so the board copies thousands of lines a frame, not millions.
 */
function simplify(u: ReplayUnit, idx: number[], tol: number): number[] {
  if (idx.length < 3) return idx;
  const keep = new Uint8Array(idx.length);
  keep[0] = keep[idx.length - 1] = 1;
  const stack: [number, number][] = [[0, idx.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ia = idx[a];
    const ib = idx[b];
    const dx = u.x[ib] - u.x[ia];
    const dy = u.y[ib] - u.y[ia];
    const dz = u.z[ib] - u.z[ia];
    const l2 = dx * dx + dy * dy + dz * dz;
    let far = -1;
    let fd = tol * tol;
    for (let i = a + 1; i < b; i++) {
      const k = idx[i];
      const px = u.x[k] - u.x[ia];
      const py = u.y[k] - u.y[ia];
      const pz = u.z[k] - u.z[ia];
      const s = l2 > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy + pz * dz) / l2)) : 0;
      const ex = px - dx * s;
      const ey = py - dy * s;
      const ez = pz - dz * s;
      const d = ex * ex + ey * ey + ez * ez;
      if (d > fd) {
        fd = d;
        far = i;
      }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  return idx.filter((_, i) => keep[i]);
}

/** Where a track is at plan second `s`, and which way it heads (box yaw); null before its first point or after its last. */
export function trackAt(tr: DebriefTrack, s: number): (Vec3 & { yaw: number }) | null {
  const n = tr.t.length;
  if (!n || s < tr.t[0] || s > tr.t[n - 1] + 1) return null;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (tr.t[m] <= s) lo = m;
    else hi = m;
  }
  const dt = tr.t[hi] - tr.t[lo];
  const k = dt > 0 ? Math.max(0, Math.min(1, (s - tr.t[lo]) / dt)) : 0;
  const p = tr.pts;
  const x = p[lo * 3] + (p[hi * 3] - p[lo * 3]) * k;
  const y = p[lo * 3 + 1] + (p[hi * 3 + 1] - p[lo * 3 + 1]) * k;
  const z = p[lo * 3 + 2] + (p[hi * 3 + 2] - p[lo * 3 + 2]) * k;
  const dx = p[hi * 3] - p[lo * 3];
  const dz = p[hi * 3 + 2] - p[lo * 3 + 2];
  // Box yaw, as the board's routes turn their figures (`along` in plan.ts).
  const yaw = dx || dz ? Math.atan2(dx, -dz) : 0;
  return { x, y, z, yaw };
}

/** Off-route colour: the stretch the unit was not where the plan had it. */
export const OFF_ROUTE: Rgb = [1, 0.35, 0.15];
export const LOST: Rgb = [1, 0.15, 0.1];
