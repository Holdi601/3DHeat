/**
 * Where a unit out of sight was last seen (fog of war, every game): a dashed ring on its last known position with an
 * arrow the way it was heading, in its side's colour, fading as the time since grows. A unit in a gap in its samples
 * (an enemy the recording player lost sight of) or past its last position while the recording still heard of it (a
 * World of Warships ship firing from out of view) fades out where it was (`MotionModel.fadeAt`) and, with the "Last
 * known" setting, leaves this mark there until it is seen again - then it shows at its true position at once, never
 * sliding over from the old one (user test 2026-12-20: a New York seen and unseen flipped about the scene).
 */

import type { VertexBuffer } from '../race/geometry';
import type { Dataset } from '../state/types';
import { emptySample, type MotionModel } from './motion';

/** Metres across a last-known mark at true size (a ship's, a tank's few lengths), and a person's: kept `LAST_KNOWN_PX` big on screen far off. */
export const LAST_KNOWN_M = 12;
export const LAST_KNOWN_PERSON_M = 1.6;
export const LAST_KNOWN_PX = 9;
/** Seconds over which a last-known mark fades to `LAST_KNOWN_FLOOR` of its opacity (it stays that faint until seen again). */
export const LAST_KNOWN_FADE_S = 90;
export const LAST_KNOWN_FLOOR = 0.35;
const ALPHA = 0.8;
const SEGMENTS = 24;

export interface LastKnownView {
  t: number;
  /** The session on show, -1 for all. */
  session: number;
  /** Data units a pixel covers at a point. */
  pixelSize: (x: number, y: number, z: number) => number;
  /** Data units a metre. */
  units: number;
  /** The persons shown (null: all). */
  shown?: ((p: number) => boolean) | null;
  colourOf: (p: number) => readonly number[];
  /** Whether a person last seen at `at` in session `session` is not out of sight but gone: dead, or of a round that is over. */
  over?: (p: number, at: number, session: number) => boolean;
  /** Whether it is a person on foot, whose mark is a person's size. */
  onFoot?: (p: number, row: number) => boolean;
}

/** One last-known mark, for the card and the tests: who, where, how long ago. */
export interface LastKnownMark {
  person: number;
  x: number;
  y: number;
  z: number;
  since: number;
}

/** A flat ring round a place: dashed, every other piece of it, the mark of a place and not a unit. `w` its line's width. */
export function dashedRing(out: VertexBuffer, x: number, y: number, z: number, r: number, w: number, col: readonly number[], alpha: number): void {
  const [cr, cg, cb] = col;
  for (let i = 0; i < SEGMENTS; i += 2) {
    const a0 = (i / SEGMENTS) * Math.PI * 2;
    const a1 = ((i + 1) / SEGMENTS) * Math.PI * 2;
    const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
    const ri = r - w / 2, ro = r + w / 2;
    const p0x = x + c0 * ri, p0z = z + s0 * ri;
    const p1x = x + c0 * ro, p1z = z + s0 * ro;
    const p2x = x + c1 * ro, p2z = z + s1 * ro;
    const p3x = x + c1 * ri, p3z = z + s1 * ri;
    out.vertex(p0x, y, p0z, cr, cg, cb, alpha);
    out.vertex(p1x, y, p1z, cr, cg, cb, alpha);
    out.vertex(p2x, y, p2z, cr, cg, cb, alpha);
    out.vertex(p0x, y, p0z, cr, cg, cb, alpha);
    out.vertex(p2x, y, p2z, cr, cg, cb, alpha);
    out.vertex(p3x, y, p3z, cr, cg, cb, alpha);
  }
}

export class LastKnownLayer {
  private readonly s = emptySample();
  /** The marks drawn last build (the person, where, seconds since seen). */
  readonly marks: LastKnownMark[] = [];

  /** The marks of the persons of `d` out of sight at `v.t` into `out`; returns how many. */
  build(d: Dataset, m: MotionModel, v: LastKnownView, out: VertexBuffer): number {
    this.marks.length = 0;
    const persons = Math.max(0, d.personLabels.length);
    const sid = d.sessionId;
    for (let p = 0; p < persons; p++) {
      if (v.shown && !v.shown(p)) continue;
      const k = m.unseenKnot(p, v.t);
      if (k < 0) continue;
      // Shown as the figure fades: the mark comes in as the unit goes.
      const gone = 1 - m.fadeAt(p, v.t);
      if (gone <= 0) continue;
      if (v.session >= 0 && sid && sid[m.knots[k]] !== v.session) continue;
      const at = m.times[k];
      if (v.over?.(p, at, sid ? sid[m.knots[k]] : -1)) continue;
      m.evaluate(k, at, this.s);
      const since = v.t - at;
      const age = Math.min(1, Math.max(0, since / LAST_KNOWN_FADE_S));
      const alpha = ALPHA * gone * (1 - (1 - LAST_KNOWN_FLOOR) * age);
      this.mark(out, this.s.x, this.s.y, this.s.z, this.heading(), v, v.colourOf(p), alpha, v.onFoot?.(p, m.knots[k]) ? LAST_KNOWN_PERSON_M : LAST_KNOWN_M);
      this.marks.push({ person: p, x: this.s.x, y: this.s.y, z: this.s.z, since });
    }
    return this.marks.length;
  }

  /** The level way it was heading, unit (x, z); NaN when it had none (standing, no attitude). */
  private heading(): [number, number] {
    const s = this.s;
    let fx: number;
    let fz: number;
    if (s.hasAttitude) {
      const [x, y, z, w] = s.q;
      fx = 1 - 2 * (y * y + z * z);
      fz = 2 * (x * z - w * y);
    } else {
      fx = s.vx;
      fz = s.vz;
    }
    const l = Math.hypot(fx, fz);
    return l > 1e-6 ? [fx / l, fz / l] : [NaN, NaN];
  }

  private mark(out: VertexBuffer, x: number, y: number, z: number, h: [number, number], v: LastKnownView, col: readonly number[], alpha: number, metres: number): void {
    const ps = v.pixelSize(x, y, z);
    const r = Math.max((metres / 2) * v.units, (LAST_KNOWN_PX / 2) * ps);
    const w = Math.max(r * 0.12, ps * 1.2);
    const [cr, cg, cb] = col;
    dashedRing(out, x, y, z, r, w, col, alpha);
    if (!Number.isFinite(h[0])) return;
    // The arrow: from the ring out the way it was heading.
    const [fx, fz] = h;
    const sx = -fz, sz = fx;
    const base = r * 1.05, tip = r * 1.75, half = r * 0.32;
    out.vertex(x + fx * tip, y, z + fz * tip, cr, cg, cb, alpha);
    out.vertex(x + fx * base + sx * half, y, z + fz * base + sz * half, cr, cg, cb, alpha);
    out.vertex(x + fx * base - sx * half, y, z + fz * base - sz * half, cr, cg, cb, alpha);
  }
}
