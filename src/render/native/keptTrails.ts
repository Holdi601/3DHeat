/**
 * The replay's trails kept in the native viewport (`SECTION.trails`, `trailkeep.rs`).
 *
 * The trails were the bulk of each frame's packet: every unit's curve over the last seconds, two
 * vertices a segment, sent whole every frame (1.3 MB a frame scrubbing 17 matches) though only
 * its newest end and its fading changed. Now the viewport keeps each unit's points (xyz, time,
 * whether it joins the one before) and works out the fading itself from the time; a frame sends
 * per unit the points finished since the packet before, how many old ones to let go, and the few
 * points of the knot interval the playhead is in, which change every frame and are not kept.
 *
 * A trail's points are the motion curve's (`MotionModel.trail`): each interval between two knots
 * cut into equal steps, so a finished interval's points do not change as the playhead moves on.
 * The page mirrors what the viewport holds per unit and the frames' packets carry the difference
 * to it; a packet dropped before it went changes nothing the viewport holds, so the next one
 * carries that difference too. Played backwards, or jumped past its trail, a unit starts again.
 */

import type { MotionSample } from '../../figures/motion';
import type { PacketWriter } from './framePacket';

/** Floats a point: x, y, z, its time (from `base`), 1 when it joins the point before. */
export const TRAIL_POINT_FLOATS = 5;
/** Points kept and sent at most a frame, over all units (the old vertex cap, two vertices a segment). */
export const MAX_TRAIL_POINTS = 1 << 16;
/** Seconds the times may run from their base before it is set again (float32 keeps a millisecond there). */
const BASE_SPAN = 4096;
/** Frames a unit not drawn is remembered on the page. */
const FORGET_FRAMES = 120;

/**
 * What a trail is made from: per person its knots in time order, the curve through them. Knots are
 * numbers, person `p`'s from `first(p)` to before `stop(p)`; a curve may drop old knots and add new ones
 * as the playhead moves (`render/sampleTrailCurve.ts`), the motion model holds all of them (`arrayCurve`).
 */
export interface TrailCurve {
  first(p: number): number;
  stop(p: number): number;
  timeOf(k: number): number;
  /** The track does not go on from knot `k`. */
  endsAt(k: number): boolean;
  /** Person `p`'s last knot at or before `t`; -1 for none. */
  knotAt(p: number, t: number): number;
  evaluate(k: number, t: number, out: MotionSample): void;
}

/** A curve held in arrays, knots by person from `start` (`MotionModel`). */
export interface ArrayCurve {
  start: Int32Array;
  times: Float64Array;
  end: Uint8Array;
  knotAt(p: number, t: number): number;
  evaluate(k: number, t: number, out: MotionSample): void;
}

const asCurve = new WeakMap<ArrayCurve, TrailCurve>();

/** `c` as a `TrailCurve`: the same one for the same arrays (a new curve starts every trail again). */
export function arrayCurve(c: ArrayCurve): TrailCurve {
  let t = asCurve.get(c);
  if (!t) {
    t = {
      first: (p) => c.start[p],
      stop: (p) => c.start[p + 1],
      timeOf: (k) => c.times[k],
      endsAt: (k) => c.end[k] === 1,
      knotAt: (p, at) => c.knotAt(p, at),
      evaluate: (k, at, out) => c.evaluate(k, at, out),
    };
    asCurve.set(c, t);
  }
  return t;
}

interface Unit {
  /** The points, `TRAIL_POINT_FLOATS` each, from `at`; `count` of them. */
  pts: Float32Array;
  at: number;
  count: number;
  /** The running number of the first point (counted since the unit started again). */
  first: number;
  /** The knot whose interval comes next, and whether the last point continues a piece. */
  k: number;
  join: boolean;
  lastT: number;
  /** Bumped each time the unit starts again. */
  epoch: number;
  /** What the viewport holds: its epoch (-1 none), its first and end point numbers. */
  vEpoch: number;
  vFrom: number;
  vTo: number;
  seen: number;
}

/** A unit drawn this frame: its colour, fading and head points (in `heads`). */
interface Listed {
  person: number;
  unit: Unit;
  r: number;
  g: number;
  b: number;
  scale: number;
  secs: number;
  headAt: number;
  headCount: number;
}

const sample = (): MotionSample => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, q: [0, 0, 0, 1], hasAttitude: false });

export class KeptTrails {
  private units = new Map<number, Unit>();
  private curve: TrailCurve | null = null;
  private key = '';
  private base = NaN;
  private t = 0;
  private step = 1;
  private frame = 0;
  private listed: Listed[] = [];
  private heads = new Float32Array(256 * TRAIL_POINT_FLOATS);
  private headCount = 0;
  private total = 0;
  /** What the last `write` put in the packet, made the viewport's by `sent`. */
  private pending: { unit: Unit; epoch: number; from: number; to: number }[] = [];
  private pendingDropped: Unit[] = [];
  private readonly s = sample();

  /** The viewport holds nothing (made again): every unit goes whole with the next packet. */
  reset(): void {
    for (const u of this.units.values()) u.vEpoch = -1;
  }

  /** The data is unloaded: the curve goes, and with it the rows it read. */
  release(): void {
    this.units.clear();
    this.curve = null;
    this.listed = [];
    this.pending = [];
    this.pendingDropped = [];
  }

  /**
   * A frame's trails begin: at `t`, points `step` seconds apart at most. A new curve, step or `key`
   * (the session, the trail's length) starts every unit again.
   */
  begin(curve: TrailCurve, t: number, step: number, key: string): void {
    const k = `${step}|${key}`;
    if (curve !== this.curve || k !== this.key || !(Math.abs(t - this.base) < BASE_SPAN)) {
      this.units.clear();
      this.curve = curve;
      this.key = k;
      this.base = Math.floor(t);
    }
    this.t = t;
    this.step = step;
    this.frame++;
    this.listed = [];
    this.headCount = 0;
    this.total = 0;
  }

  /**
   * Person `p`'s trail over the last `secs`, drawn in `r g b` fading from `scale` (newest) to 0 over
   * `secs`; `otherSession(k)` breaks it where knot `k` is another session's. `still`: the extent
   * under which the trail is not drawn (the thing stayed put). False when it is not drawn.
   */
  unit(p: number, secs: number, r: number, g: number, b: number, scale: number, still: number, otherSession: ((k: number) => boolean) | null): boolean {
    const c = this.curve;
    if (!c) return false;
    const t = this.t;
    const from = t - secs;
    let u = this.units.get(p);
    if (!u) {
      u = { pts: new Float32Array(64 * TRAIL_POINT_FLOATS), at: 0, count: 0, first: 0, k: -1, join: false, lastT: -Infinity, epoch: 0, vEpoch: -1, vFrom: 0, vTo: 0, seen: 0 };
      this.units.set(p, u);
      this.restart(u, p, from);
    } else if (t < u.lastT || (u.k >= 0 && (u.k < c.first(p) || (u.k < c.stop(p) && c.timeOf(u.k) < from)))) {
      // Played backwards, or past all it holds (or the curve let its knots go): the unit starts again.
      this.restart(u, p, from);
    }
    u.lastT = t;
    u.seen = this.frame;
    this.advance(u, p, t, otherSession);
    // The points older than the trail go, but the last of them: the segment into the trail fades in from it.
    const F = TRAIL_POINT_FLOATS;
    while (u.count >= 2 && u.pts[(u.at + 1) * F + 3] + this.base < from) {
      u.at++;
      u.count--;
      u.first++;
    }
    const headAt = this.headCount;
    this.head(u, p, t, otherSession);
    const heads = this.headCount - headAt;
    // Its points may wobble (a burnt-out tram rocked by a shell): no trail for that.
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    const box = (a: Float32Array, i: number) => {
      const x = a[i];
      const y = a[i + 1];
      const z = a[i + 2];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    };
    // Only whether it moved `still` or more is asked: read from the newest point back, it stops there (a box of
    // every point of a thousand units each frame was a millisecond of the frame, capacity benchmark 2026-12-13).
    const moved = () => x1 - x0 >= still || y1 - y0 >= still || z1 - z0 >= still;
    for (let i = headAt; i < this.headCount; i++) box(this.heads, i * F);
    for (let i = u.at + u.count - 1; i >= u.at && !moved(); i--) box(u.pts, i * F);
    const n = u.count + heads;
    if (n < 2 || !moved() || this.total + n > MAX_TRAIL_POINTS) {
      this.headCount = headAt;
      return false;
    }
    this.total += n;
    this.listed.push({ person: p, unit: u, r, g, b, scale, secs, headAt, headCount: heads });
    return true;
  }

  /** Units drawn this frame. */
  get drawn(): number {
    return this.listed.length;
  }

  private restart(u: Unit, p: number, from: number): void {
    const c = this.curve!;
    u.epoch++;
    u.at = 0;
    u.count = 0;
    u.first = 0;
    u.join = false;
    const a = c.first(p);
    const k = c.knotAt(p, from);
    u.k = k >= 0 ? k : a < c.stop(p) ? a : -1;
  }

  private push(u: Unit, x: number, y: number, z: number, t: number, join: boolean): void {
    const F = TRAIL_POINT_FLOATS;
    if ((u.at + u.count + 1) * F > u.pts.length) {
      // Room at the front first (the old points gone), else a bigger buffer.
      if ((u.count + 1) * F * 2 > u.pts.length) {
        const next = new Float32Array(u.pts.length * 2);
        next.set(u.pts.subarray(u.at * F, (u.at + u.count) * F));
        u.pts = next;
      } else u.pts.copyWithin(0, u.at * F, (u.at + u.count) * F);
      u.at = 0;
    }
    const o = (u.at + u.count) * F;
    u.pts[o] = x;
    u.pts[o + 1] = y;
    u.pts[o + 2] = z;
    u.pts[o + 3] = t - this.base;
    u.pts[o + 4] = join ? 1 : 0;
    u.count++;
  }

  /** The knot intervals finished by `t`, as `MotionModel.trail` cuts them, into the kept points. */
  private advance(u: Unit, p: number, t: number, otherSession: ((k: number) => boolean) | null): void {
    const c = this.curve!;
    const b = c.stop(p);
    const s = this.s;
    while (u.k >= 0 && u.k < b) {
      const k = u.k;
      const tk = c.timeOf(k);
      if (tk > t) return;
      if (c.endsAt(k)) {
        // The track does not go on from here: its last point, if a piece did not just end on it.
        if (!u.join) {
          c.evaluate(k, tk, s);
          this.push(u, s.x, s.y, s.z, tk, false);
        }
        u.join = false;
        u.k++;
        continue;
      }
      if (k + 1 >= b) return;
      const t1 = c.timeOf(k + 1);
      if (t1 > t) return;
      const n = Math.min(32, Math.max(1, Math.ceil((t1 - tk) / this.step)));
      for (let i = 0; i <= n; i++) {
        if (i === 0 && u.join) continue;
        const ti = tk + ((t1 - tk) * i) / n;
        c.evaluate(k, ti, s);
        let join = i > 0 || u.join;
        if (join && otherSession && otherSession(c.knotAt(p, ti))) join = false;
        this.push(u, s.x, s.y, s.z, ti, join);
      }
      u.join = true;
      u.k++;
    }
  }

  /** The points of the interval the playhead is in, up to it: sent every frame, not kept. */
  private head(u: Unit, p: number, t: number, otherSession: ((k: number) => boolean) | null): void {
    const c = this.curve!;
    const k = u.k;
    if (k < 0 || k + 1 >= c.stop(p) || c.endsAt(k)) return;
    const tk = c.timeOf(k);
    if (tk > t) return;
    const n = Math.min(32, Math.max(1, Math.ceil((t - tk) / this.step)));
    const F = TRAIL_POINT_FLOATS;
    if ((this.headCount + n + 1) * F > this.heads.length) {
      const next = new Float32Array(Math.max(this.heads.length * 2, (this.headCount + n + 1) * F * 2));
      next.set(this.heads.subarray(0, this.headCount * F));
      this.heads = next;
    }
    const s = this.s;
    for (let i = 0; i <= n; i++) {
      if (i === 0 && u.join) continue;
      const ti = tk + ((t - tk) * i) / n;
      c.evaluate(k, ti, s);
      let join = i > 0 || u.join;
      if (join && otherSession && otherSession(c.knotAt(p, ti))) join = false;
      const o = this.headCount * F;
      this.heads[o] = s.x;
      this.heads[o + 1] = s.y;
      this.heads[o + 2] = s.z;
      this.heads[o + 3] = ti - this.base;
      this.heads[o + 4] = join ? 1 : 0;
      this.headCount++;
    }
  }

  /**
   * The frame's section: the time (from the base), the units drawn, each its person, whether it
   * starts again, its colour, alpha and seconds, the old points to let go, the new kept points and
   * the head points. Units the viewport holds and the section does not name are let go.
   */
  write(w: PacketWriter): void {
    const F = TRAIL_POINT_FLOATS;
    this.pending = [];
    w.word(this.listed.length);
    w.float(this.t - this.base);
    for (const l of this.listed) {
      const u = l.unit;
      const again = u.vEpoch !== u.epoch;
      const end = u.first + u.count;
      const from = again ? u.first : Math.max(u.vTo, u.first);
      w.word(l.person);
      w.word(again ? 1 : 0);
      w.float(l.r);
      w.float(l.g);
      w.float(l.b);
      w.float(l.scale);
      w.float(l.secs);
      w.word(again ? 0 : u.first - u.vFrom);
      w.word(end - from);
      const at = u.at + (from - u.first);
      w.reserveFloats((end - from) * F).set(u.pts.subarray(at * F, (u.at + u.count) * F));
      w.word(l.headCount);
      w.reserveFloats(l.headCount * F).set(this.heads.subarray(l.headAt * F, (l.headAt + l.headCount) * F));
      this.pending.push({ unit: u, epoch: u.epoch, from: u.first, to: end });
    }
    // The units the viewport lets go with this packet: drawn before, not now.
    const named = new Set(this.listed.map((l) => l.unit));
    this.pendingDropped = [];
    for (const [p, u] of this.units) {
      if (!named.has(u)) {
        if (u.vEpoch >= 0) this.pendingDropped.push(u);
        if (this.frame - u.seen > FORGET_FRAMES) this.units.delete(p);
      }
    }
  }

  /** The packet `write` filled went to the viewport: what it holds now. */
  sent(): void {
    for (const s of this.pending) {
      s.unit.vEpoch = s.epoch;
      s.unit.vFrom = s.from;
      s.unit.vTo = s.to;
    }
    for (const u of this.pendingDropped) u.vEpoch = -1;
    this.pending = [];
    this.pendingDropped = [];
  }
}
