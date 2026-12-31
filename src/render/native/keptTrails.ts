/**
 * The replay's trails kept where they are drawn (`SECTION.trails`, `trailkeep.rs`; in the browser `trailLines.ts`).
 *
 * The trails were the bulk of each frame's packet: every unit's curve over the last seconds, two
 * vertices a segment, sent whole every frame (1.3 MB a frame scrubbing 17 matches) though only
 * its newest end and its fading changed. Now the viewport keeps each unit's points (xyz, time,
 * whether it joins the one before) and works out the fading itself from the time; a frame sends
 * per unit how many points to let go at either end, the points added at either end, and the few
 * points of the knot interval the playhead is in, which change every frame and are not kept.
 *
 * A trail's points are the motion curve's (`MotionModel.trail`): the knots, and each interval between
 * two of them cut into equal steps. They depend on the knots alone, not on the playhead, so the page
 * keeps no points: it knows per unit which knots the viewport holds and works out only those missing.
 * Playing backwards takes points off the new end and puts older ones on, as cheap as playing on.
 *
 * There is no most: a trail always reaches its set length. A start (a jump in time, a longer trail)
 * is filled from the unit backwards, `FILL_POINTS` a frame over all units, so it does not hold a
 * frame up; `filling` asks for the next. How many of the points are drawn is decided at the camera,
 * by how far the line would move on screen (`trailLines.ts`).
 *
 * A packet dropped before it went changes nothing the viewport holds, so the next one carries that
 * difference too.
 */

import type { MotionSample } from '../../figures/motion';
import type { PacketWriter } from './framePacket';

/** Floats a point: x, y, z, its time (from `base`), 1 when it joins the point before. */
export const TRAIL_POINT_FLOATS = 5;
/** Points a frame works out at most to fill trails up backwards, over all units; the newest ones always go. */
export const FILL_POINTS = 24_000;
/** Knots passed since the last frame up to which a trail goes on; past them it starts again from the unit. */
const GO_ON_KNOTS = 256;
/** Seconds the times may run from their base before it is set again (float32 keeps a millisecond there). */
const BASE_SPAN = 4096;
/** Frames a unit not drawn is remembered on the page. */
const FORGET_FRAMES = 120;

/** Where the trails are looked at from: a point may be off the line by `perUnit` a unit of distance to `eye`, plus `flat`. */
export interface TrailEye {
  x: number;
  y: number;
  z: number;
  perUnit: number;
  flat: number;
}

/** Every point drawn. */
export const ALL_POINTS: TrailEye = { x: 0, y: 0, z: 0, perUnit: 0, flat: 0 };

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
  /** How many straight pieces draw the curve from knot `k` to the next closely enough; absent: one (it is straight). */
  bends?(k: number): number;
}

/** A curve held in arrays, knots by person from `start` (`MotionModel`). */
export interface ArrayCurve {
  start: Int32Array;
  times: Float64Array;
  end: Uint8Array;
  knotAt(p: number, t: number): number;
  evaluate(k: number, t: number, out: MotionSample): void;
  bends?(k: number): number;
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
      bends: (k) => (c.bends ? c.bends(k) : 32),
    };
    asCurve.set(c, t);
  }
  return t;
}

interface Unit {
  /** The knots the viewport holds the points of, `lo` to `hi` and all between them; `lo` -1: none. */
  lo: number;
  hi: number;
  /** Two knots the unit is known to have moved between, else the knots it is known to have stood still over and their box. */
  movedA: number;
  movedB: number;
  stillA: number;
  stillB: number;
  box: Float64Array;
  /** The last frames that asked for it, and that drew it. */
  seen: number;
  listed: number;
}

/** A unit drawn this frame: its colour and fading, and the knots its trail covers. The same objects frame after frame. */
interface Listed {
  person: number;
  unit: Unit;
  /** Red, green, blue, the newest point's alpha, seconds. */
  look: Float32Array;
  lo: number;
  hi: number;
  other: ((k: number) => boolean) | null;
}

const sample = (): MotionSample => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, q: [0, 0, 0, 1], hasAttitude: false });

function emptyBox(b: Float64Array): void {
  b[0] = b[2] = b[4] = Infinity;
  b[1] = b[3] = b[5] = -Infinity;
}

function addTo(b: Float64Array, s: MotionSample): void {
  if (s.x < b[0]) b[0] = s.x;
  if (s.x > b[1]) b[1] = s.x;
  if (s.y < b[2]) b[2] = s.y;
  if (s.y > b[3]) b[3] = s.y;
  if (s.z < b[4]) b[4] = s.z;
  if (s.z > b[5]) b[5] = s.z;
}

/** Whether the box is `still` or more across. */
const wide = (b: Float64Array, still: number) => b[1] - b[0] >= still || b[3] - b[2] >= still || b[5] - b[4] >= still;

export class KeptTrails {
  private units = new Map<number, Unit>();
  private curve: TrailCurve | null = null;
  private key = '';
  private base = NaN;
  private t = 0;
  private step = 1;
  private eye: TrailEye = ALL_POINTS;
  private frame = 0;
  /** The units of the frame: the first `drawn` of the list. */
  private readonly listed: Listed[] = [];
  /** Units drawn this frame. */
  drawn = 0;
  /** The oldest knot each listed unit has with the last `write`, made the viewport's by `sent` (a curve may number them past 32 bits). */
  private pendingLo = new Float64Array(0);
  private written = 0;
  private pendingDropped: Unit[] = [];
  private short = false;
  private readonly s = sample();
  private readonly boxNow = new Float64Array(6);
  private pts = new Float32Array(1024 * TRAIL_POINT_FLOATS);
  private n = 0;

  /** The viewport holds nothing (made again): every unit goes whole with the next packets. */
  reset(): void {
    for (const u of this.units.values()) u.lo = -1;
  }

  /** The data is unloaded: the curve goes, and with it the rows it read. */
  release(): void {
    this.units.clear();
    this.curve = null;
    this.listed.length = 0;
    this.drawn = this.written = 0;
    this.pendingDropped = [];
    this.short = false;
  }

  /** The last packet left trails shorter than set: they go on in the next frame, which is to come. */
  get filling(): boolean {
    return this.short;
  }

  /**
   * A frame's trails begin: at `t`, seen from `eye`, points `step` seconds apart at most where the
   * curve bends. A new curve, step or `key` (the session) starts every unit again.
   */
  begin(curve: TrailCurve, t: number, step: number, key: string, eye: TrailEye = ALL_POINTS): void {
    const k = `${step}|${key}`;
    if (curve !== this.curve || k !== this.key || !(Math.abs(t - this.base) < BASE_SPAN)) {
      this.units.clear();
      this.curve = curve;
      this.key = k;
      this.base = Math.floor(t);
    }
    this.t = t;
    this.step = step;
    this.eye = eye;
    this.frame++;
    this.drawn = 0;
    this.written = 0;
  }

  /**
   * Person `p`'s trail over the last `secs`, drawn in `r g b` fading from `scale` (newest) to 0 over
   * `secs`; `otherSession(k)` breaks it where knot `k` is another session's. `still`: the extent
   * under which the trail is not drawn (the thing stayed put). False when it is not drawn.
   */
  unit(p: number, secs: number, r: number, g: number, b: number, scale: number, still: number, otherSession: ((k: number) => boolean) | null): boolean {
    const c = this.curve;
    if (!c) return false;
    const first = c.first(p);
    const hi = c.knotAt(p, this.t);
    if (first >= c.stop(p) || hi < 0) return false;
    let lo = c.knotAt(p, this.t - secs);
    if (lo < first) lo = first;
    if (lo > hi) return false;
    let u = this.units.get(p);
    if (!u) {
      u = { lo: -1, hi: -1, movedA: -1, movedB: -1, stillA: -1, stillB: -1, box: new Float64Array(6), seen: 0, listed: 0 };
      this.units.set(p, u);
    }
    u.seen = this.frame;
    if (!this.moved(u, lo, hi, still)) return false;
    u.listed = this.frame;
    let l = this.listed[this.drawn];
    if (!l) this.listed.push((l = { person: p, unit: u, look: new Float32Array(5), lo, hi, other: otherSession }));
    this.drawn++;
    l.person = p;
    l.unit = u;
    l.look[0] = r;
    l.look[1] = g;
    l.look[2] = b;
    l.look[3] = scale;
    l.look[4] = secs;
    l.lo = lo;
    l.hi = hi;
    l.other = otherSession;
    return true;
  }

  /**
   * Whether the unit moved `still` or more between knot `lo` and now: its samples may wobble (a burnt-out tram
   * rocked by a shell), no trail for that. What was found is kept, a parked unit's knots are not read again each frame.
   */
  private moved(u: Unit, lo: number, hi: number, still: number): boolean {
    if (u.movedA >= lo && u.movedB <= hi && u.movedA >= 0) return true;
    const c = this.curve!;
    const s = this.s;
    const b = this.boxNow;
    const known = u.stillA >= 0 && u.stillA <= lo && u.stillB <= hi && u.stillB >= lo;
    if (known) {
      b.set(u.box);
      for (let k = u.stillB + 1; k <= hi && !wide(b, still); k++) {
        c.evaluate(k, c.timeOf(k), s);
        addTo(b, s);
      }
      if (!wide(b, still)) {
        u.stillB = hi;
        u.box.set(b);
      }
    }
    if (!known || wide(b, still)) {
      // From the newest back, it stops at the first knot far enough off.
      emptyBox(b);
      let k = hi;
      for (; k >= lo; k--) {
        c.evaluate(k, c.timeOf(k), s);
        addTo(b, s);
        if (wide(b, still)) break;
      }
      if (k >= lo) {
        u.movedA = k;
        u.movedB = hi;
        return true;
      }
      u.stillA = lo;
      u.stillB = hi;
      u.box.set(b);
    }
    // Setting off just now: past its last knot, not at the next one yet.
    c.evaluate(hi, this.t, s);
    addTo(b, s);
    return wide(b, still);
  }

  /** Points of knot `k` and the curve up to the next knot. */
  private countOf(k: number): number {
    const c = this.curve!;
    return c.bends && !c.endsAt(k) ? this.pieces(k, c.timeOf(k + 1) - c.timeOf(k)) : 1;
  }

  private pieces(k: number, seconds: number): number {
    const c = this.curve!;
    return c.bends ? Math.max(1, Math.min(32, Math.ceil(seconds / this.step), c.bends(k))) : 1;
  }

  private put(k: number, t: number, join: boolean): void {
    const F = TRAIL_POINT_FLOATS;
    if ((this.n + 1) * F > this.pts.length) {
      const next = new Float32Array(this.pts.length * 2);
      next.set(this.pts);
      this.pts = next;
    }
    const s = this.s;
    this.curve!.evaluate(k, t, s);
    const o = this.n++ * F;
    this.pts[o] = s.x;
    this.pts[o + 1] = s.y;
    this.pts[o + 2] = s.z;
    this.pts[o + 3] = t - this.base;
    this.pts[o + 4] = join ? 1 : 0;
  }

  private knot(l: Listed, k: number): void {
    const c = this.curve!;
    this.put(k, c.timeOf(k), k > c.first(l.person) && !c.endsAt(k - 1) && !(l.other && l.other(k)));
  }

  /** The points between knot `k` and the next. */
  private between(l: Listed, k: number): void {
    const c = this.curve!;
    const n = this.countOf(k);
    if (n < 2) return;
    const t0 = c.timeOf(k);
    const t1 = c.timeOf(k + 1);
    const join = !(l.other && l.other(k));
    for (let i = 1; i < n; i++) this.put(k, t0 + ((t1 - t0) * i) / n, join);
  }

  /** The points worked out since `n` was 0 into the packet, their number before them. */
  private flush(w: PacketWriter): void {
    w.word(this.n);
    w.floats(this.pts, this.n * TRAIL_POINT_FLOATS);
    this.n = 0;
  }

  /**
   * The frame's section: the units drawn, the time (from the base), the eye, then each unit: its
   * person, whether it starts again, its colour, alpha and seconds, the points to let go at the old and
   * at the new end, the points to add at the old end, at the new end, and those up to the playhead.
   * Units the viewport holds and the section does not name are let go.
   */
  write(w: PacketWriter): void {
    const c = this.curve;
    this.short = false;
    w.word(this.drawn);
    w.float(this.t - this.base);
    w.float(this.eye.x);
    w.float(this.eye.y);
    w.float(this.eye.z);
    w.float(this.eye.perUnit);
    w.float(this.eye.flat);
    let room = FILL_POINTS;
    let left = this.drawn;
    this.written = this.drawn;
    if (this.pendingLo.length < this.drawn) this.pendingLo = new Float64Array(this.drawn * 2);
    for (let i = 0; i < this.drawn; i++) {
      const l = this.listed[i];
      const u = l.unit;
      const again = u.lo < 0 || l.hi < u.lo || l.lo > u.hi || l.hi - u.hi > GO_ON_KNOTS;
      let front = 0;
      let back = 0;
      if (!again) {
        for (let k = u.lo; k < l.lo; k++) front += this.countOf(k);
        for (let k = l.hi; k < u.hi; k++) back += this.countOf(k);
      }
      w.word(l.person);
      w.word(again ? 1 : 0);
      w.floats(l.look, 5);
      w.word(front);
      w.word(back);
      // The older points: as many knots back as this unit's share of the frame fills, one at least.
      const top = again ? l.hi : Math.max(u.lo, l.lo);
      let lo = top;
      const share = Math.max(1, Math.floor(room / left--));
      for (let had = 0; lo > l.lo && had < share; ) {
        const n = this.countOf(--lo);
        had += n;
        room -= n;
      }
      room = Math.max(0, room);
      if (lo > l.lo) this.short = true;
      for (let k = lo; k < top; k++) {
        this.knot(l, k);
        this.between(l, k);
      }
      this.flush(w);
      if (again) this.knot(l, l.hi);
      else
        for (let k = u.hi; k < l.hi; k++) {
          this.between(l, k);
          this.knot(l, k + 1);
        }
      this.flush(w);
      // The interval the playhead is in, up to it: sent every frame, not kept.
      if (l.hi + 1 < c!.stop(l.person) && !c!.endsAt(l.hi)) {
        const tk = c!.timeOf(l.hi);
        const n = this.pieces(l.hi, this.t - tk);
        const join = !(l.other && l.other(l.hi));
        if (this.t > tk) for (let j = 1; j <= n; j++) this.put(l.hi, tk + ((this.t - tk) * j) / n, join);
      }
      this.flush(w);
      this.pendingLo[i] = lo;
    }
    // The units the viewport lets go with this packet: drawn before, not now.
    this.pendingDropped.length = 0;
    for (const [p, u] of this.units) {
      if (u.listed !== this.frame) {
        if (u.lo >= 0) this.pendingDropped.push(u);
        if (this.frame - u.seen > FORGET_FRAMES) this.units.delete(p);
      }
    }
  }

  /** The packet `write` filled went to the viewport: what it holds now. */
  sent(): void {
    for (let i = 0; i < this.written; i++) {
      const l = this.listed[i];
      l.unit.lo = this.pendingLo[i];
      l.unit.hi = l.hi;
    }
    for (const u of this.pendingDropped) u.lo = -1;
    this.written = 0;
    this.pendingDropped.length = 0;
  }
}
