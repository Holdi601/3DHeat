/**
 * Near misses in the replay (docs/near-misses.md), with Display -> Near misses on: for a few seconds after each,
 * a line from the shooter to the point of the path closest to the victim and a cross there, where the converter
 * writes that point (`closeX..`); else a line to the one narrowly missed and a ring there, as big as the gap the
 * shot passed by and at the height it passed; a shot that landed short a line to its impact and a cross on the ground there.
 *
 * Lines on the line buffer the trails use (7 floats a vertex: x y z r g b a), like the aim layer
 * (`salvoLines.ts`), so every viewport draws them. Worked out from the playhead alone: only the misses of the last
 * seconds, found by a binary search, no per-row work in the frame.
 */

import type { Dataset } from '../state/types';
import type { Vec3 } from '../race/geometry';
import { gameUnitsPerMetreOf } from '../data/worldUnits';
import { nearMissesSoon, type NearMiss, type NearMissSet } from '../nearmiss/model';

const STRIDE = 7;
/** Seconds a near miss stays drawn, the last `FADE` fading. */
export const HOLD = 3;
const FADE = 1;
const SEGS = 20;
const ORANGE = [1, 0.62, 0.2];
const YELLOW = [1, 0.9, 0.35];

/** The misses drawn at `t` (sorted by time): from `t - HOLD` to `t`. */
export function missesAt(sorted: readonly NearMiss[], t: number): NearMiss[] {
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (sorted[m].time < t - HOLD) lo = m + 1;
    else hi = m;
  }
  const out: NearMiss[] = [];
  for (let i = lo; i < sorted.length && sorted[i].time <= t; i++) out.push(sorted[i]);
  return out;
}

export class NearMissLayer {
  private buf = new Float32Array(0);
  private n = 0;
  private sortedOf: { set: NearMissSet; list: NearMiss[]; session: number } | null = null;

  private reserve(verts: number): void {
    const need = (this.n + verts) * STRIDE;
    if (this.buf.length >= need) return;
    const next = new Float32Array(Math.max(need, this.buf.length * 2, 4096));
    next.set(this.buf.subarray(0, this.n * STRIDE));
    this.buf = next;
  }

  private line(a: Vec3, b: Vec3, c: ArrayLike<number>, alpha: number): void {
    this.reserve(2);
    let o = this.n * STRIDE;
    const B = this.buf;
    B[o++] = a[0]; B[o++] = a[1]; B[o++] = a[2]; B[o++] = c[0]; B[o++] = c[1]; B[o++] = c[2]; B[o++] = alpha;
    B[o++] = b[0]; B[o++] = b[1]; B[o++] = b[2]; B[o++] = c[0]; B[o++] = c[1]; B[o++] = c[2]; B[o++] = alpha;
    this.n += 2;
  }

  /** The lines for time `t` in match `session` (below 0: every match), after `base`'s; null when none are drawn. */
  build(d: Dataset, t: number, session: number, base: Float32Array | null, baseCount: number): { data: Float32Array; count: number } | null {
    const set = nearMissesSoon(d);
    if (!set || !set.misses.length) return null;
    if (this.sortedOf?.set !== set || this.sortedOf.session !== session)
      this.sortedOf = { set, session, list: set.misses.filter((m) => session < 0 || m.session === session).sort((a, b) => a.time - b.time) };
    const shown = missesAt(this.sortedOf.list, t);
    if (!shown.length) return null;
    this.n = 0;
    if (base && baseCount) {
      this.reserve(baseCount);
      this.buf.set(base.subarray(0, baseCount * STRIDE));
      this.n = baseCount;
    }
    const wpm = gameUnitsPerMetreOf(d);
    for (const m of shown) {
      const age = t - m.time;
      const alpha = age > HOLD - FADE ? Math.max(0, (HOLD - age) / FADE) : 1;
      this.miss(m, wpm, alpha, set.limits.near);
    }
    return { data: this.buf, count: this.n };
  }

  /** One near miss's lines (exported for the tests through `build`). */
  private miss(m: NearMiss, wpm: number, alpha: number, near: number): void {
    if ((m.kind === 'short' || m.kind === 'cover') && m.impact) {
      const p = m.impact;
      if (m.from) this.line(m.from, p, ORANGE, 0.7 * alpha);
      const r = Math.min(near, Math.max(0.3, m.distance * 0.25)) * wpm;
      this.line([p[0] - r, p[1], p[2]], [p[0] + r, p[1], p[2]], YELLOW, alpha);
      this.line([p[0], p[1], p[2] - r], [p[0], p[1], p[2] + r], YELLOW, alpha);
      return;
    }
    if (m.close) {
      // The converter's own closest point: the line ends there, a cross marks it.
      const p = m.close;
      if (m.from) this.line(m.from, p, ORANGE, 0.7 * alpha);
      // Never wider than the game's "near": a rocket 40 m off drew a cross over the whole street.
      const r = Math.min(near, Math.max(0.15, m.distance * 0.5)) * wpm;
      this.line([p[0] - r, p[1], p[2]], [p[0] + r, p[1], p[2]], YELLOW, alpha);
      this.line([p[0], p[1] - r, p[2]], [p[0], p[1] + r, p[2]], YELLOW, alpha);
      this.line([p[0], p[1], p[2] - r], [p[0], p[1], p[2] + r], YELLOW, alpha);
      return;
    }
    // Where it passed: at the victim, at the height of the closest approach.
    const up = m.local ? m.local[1] * wpm : 0;
    const c: Vec3 = [m.at[0], m.at[1] + up, m.at[2]];
    if (m.from) this.line(m.from, c, ORANGE, 0.7 * alpha);
    // A ring across the shot's way, as big as the gap.
    const r = Math.max(0.05, m.distance) * wpm;
    let fx = 1, fz = 0;
    if (m.from) {
      const dx = c[0] - m.from[0], dz = c[2] - m.from[2];
      const l = Math.hypot(dx, dz) || 1;
      fx = dx / l;
      fz = dz / l;
    }
    // Across: the level right of the way, and up.
    const rx = -fz, rz = fx;
    let prev: Vec3 | null = null;
    for (let i = 0; i <= SEGS; i++) {
      const a = (i / SEGS) * Math.PI * 2;
      const s = Math.cos(a) * r, u = Math.sin(a) * r;
      const p: Vec3 = [c[0] + rx * s, c[1] + u, c[2] + rz * s];
      if (prev) this.line(prev, p, YELLOW, alpha);
      prev = p;
    }
  }
}
