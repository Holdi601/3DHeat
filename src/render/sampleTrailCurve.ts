/**
 * The replay's trails from sample to sample, as a curve the native viewport keeps (`keptTrails.ts`).
 *
 * A load too large for the motion model (`figures/motion.ts`, over 8 million rows: the figure overlay of
 * 20 million rows and more) had its trails built sample to sample every frame (two vertices a pair)
 * and sent whole: about 800 kB a frame at 20 million rows (capacity benchmark 2026-12-13). The same
 * trails are a curve whose knots are the samples, straight from one to the next: kept by the viewport
 * like the motion model's, a frame sends only the samples passed since the frame before and the
 * playhead's point.
 *
 * The curve holds only the knots of the trail's seconds, each person's in a ring, and takes the rows
 * the playhead passes as it moves (the load is in time order): a frame's work is the rows it played,
 * not the load's. Knots closer than `minGap` seconds to the one before are left out (a load with the
 * same rows many times over, or more samples than a trail can show), so a trail's points stay bounded.
 * A jump, a step back or another session starts it afresh (a new curve: the trails are sent again).
 */

import { unitsPerMetreOf } from '../data/worldUnits';
import type { MotionSample } from '../figures/motion';
import type { Dataset } from '../state/types';
import type { TrailCurve } from './native/keptTrails';

/** A knot number: its person times this, plus its place in the person's ring (counted from the start). */
const SEQ = 2 ** 32;
/** Seconds read past the playhead: the next knot of each piece the playhead is in. */
const AHEAD_S = 2;
/** Rows a frame reads at most (a few milliseconds): a start in dense data fills in over the frames after. */
const STEP_ROWS = 1 << 18;

/** First index in `a[lo, hi)` with a value at or past `x`. */
function lowerBound(a: ArrayLike<number>, x: number, lo: number, hi: number): number {
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    if (a[m] < x) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/** A person's knots: a ring of the latest, numbered `head` to before `next`. */
interface Ring {
  t: Float64Array;
  xyz: Float32Array;
  end: Uint8Array;
  /** The row each knot is (its session). */
  row: Int32Array;
  mask: number;
  head: number;
  next: number;
}

function ring(cap = 16): Ring {
  return { t: new Float64Array(cap), xyz: new Float32Array(cap * 3), end: new Uint8Array(cap), row: new Int32Array(cap), mask: cap - 1, head: 0, next: 0 };
}

/** A curve of the samples near the playhead. */
export class SampleCurve implements TrailCurve {
  private rings: (Ring | undefined)[] = [];
  /** The next row to read, and the time read up to. */
  private row: number;
  /** Data units a metre: under this extent a trail is not drawn (the thing stayed put). */
  readonly units: number;

  constructor(
    readonly d: Dataset,
    /** The session followed (-1 all): rows of others are left out. */
    readonly session: number,
    /** Seconds the trail reaches back, and the least time between two knots. */
    readonly seconds: number,
    readonly minGap: number,
    t: number,
  ) {
    this.units = unitsPerMetreOf(d);
    this.row = d.time ? lowerBound(d.time, t - seconds - 1, 0, d.count) : d.count;
  }

  /** Reads the rows up to `t` (and a little past it), `STEP_ROWS` at most; false while rows are left (read next frame). */
  advance(t: number): boolean {
    const { time, personId, px, py, pz, personShared, sessionId, lifetime, count } = this.d;
    if (!time || !personId) return true;
    const until = t + AHEAD_S;
    const keepFrom = t - this.seconds - 1;
    const stop = Math.min(count, this.row + STEP_ROWS);
    let i = this.row;
    for (; i < stop && time[i] < until; i++) {
      const p = personId[i];
      if (personShared && personShared[p]) continue;
      if (this.session >= 0 && sessionId && sessionId[i] !== this.session) continue;
      const r = (this.rings[p] ??= ring());
      const ti = time[i];
      const n = r.next - r.head;
      const lastAt = (r.next - 1) & r.mask;
      const otherSession = n > 0 && !!sessionId && sessionId[r.row[lastAt]] !== sessionId[i];
      // Too close to the knot before (the same row again, or more samples than a trail shows): left out.
      if (n > 0 && !otherSession && !r.end[lastAt] && ti - r.t[lastAt] < this.minGap && !(lifetime && lifetime[i] < 0)) continue;
      if (otherSession) r.end[lastAt] = 1;
      // The knots older than the trail go, but the last of them.
      while (r.next - r.head > 1 && r.t[(r.head + 1) & r.mask] < keepFrom) r.head++;
      if (r.next - r.head > r.mask) grow(r);
      const at = r.next & r.mask;
      r.t[at] = ti;
      r.xyz[at * 3] = px[i];
      r.xyz[at * 3 + 1] = py[i];
      r.xyz[at * 3 + 2] = pz[i];
      // Its last sample: the track does not go on.
      r.end[at] = lifetime && lifetime[i] < 0 ? 1 : 0;
      r.row[at] = i;
      r.next++;
    }
    this.row = i;
    return i >= count || time[i] >= until;
  }

  first(p: number): number {
    const r = this.rings[p];
    return r ? p * SEQ + r.head : p * SEQ;
  }

  stop(p: number): number {
    const r = this.rings[p];
    return r ? p * SEQ + r.next : p * SEQ;
  }

  /** A knot let go answers -Infinity (older than any trail: its unit starts again). */
  timeOf(k: number): number {
    const p = Math.floor(k / SEQ);
    const r = this.rings[p];
    const s = k - p * SEQ;
    return r && s >= r.head && s < r.next ? r.t[s & r.mask] : -Infinity;
  }

  endsAt(k: number): boolean {
    const p = Math.floor(k / SEQ);
    const r = this.rings[p];
    return !!r && r.end[(k - p * SEQ) & r.mask] === 1;
  }

  /** The row knot `k` is. */
  rowOf(k: number): number {
    const p = Math.floor(k / SEQ);
    const r = this.rings[p];
    return r ? r.row[(k - p * SEQ) & r.mask] : -1;
  }

  knotAt(p: number, t: number): number {
    const r = this.rings[p];
    if (!r) return -1;
    let lo = r.head;
    let hi = r.next;
    // The first knot past `t`; the one before it is the answer.
    while (lo < hi) {
      const m = Math.floor((lo + hi) / 2);
      if (r.t[m & r.mask] <= t) lo = m + 1;
      else hi = m;
    }
    return lo - 1 >= r.head ? p * SEQ + lo - 1 : -1;
  }

  /** Where the piece from knot `k` is at `t`: straight to the next knot (at the knot where none follows yet). */
  evaluate(k: number, t: number, out: MotionSample): void {
    const p = Math.floor(k / SEQ);
    const r = this.rings[p]!;
    const s = k - p * SEQ;
    const a = s & r.mask;
    const b = s + 1 < r.next && !r.end[a] ? (s + 1) & r.mask : a;
    const t0 = r.t[a];
    const t1 = r.t[b];
    const u = t1 > t0 ? Math.max(0, Math.min(1, (t - t0) / (t1 - t0))) : 0;
    out.x = r.xyz[a * 3] + (r.xyz[b * 3] - r.xyz[a * 3]) * u;
    out.y = r.xyz[a * 3 + 1] + (r.xyz[b * 3 + 1] - r.xyz[a * 3 + 1]) * u;
    out.z = r.xyz[a * 3 + 2] + (r.xyz[b * 3 + 2] - r.xyz[a * 3 + 2]) * u;
  }
}

/** Twice the ring, its knots kept in order at the same numbers. */
function grow(r: Ring): void {
  const cap = (r.mask + 1) * 2;
  const n = ring(cap);
  for (let s = r.head; s < r.next; s++) {
    const a = s & r.mask;
    const b = s & (cap - 1);
    n.t[b] = r.t[a];
    n.xyz[b * 3] = r.xyz[a * 3];
    n.xyz[b * 3 + 1] = r.xyz[a * 3 + 1];
    n.xyz[b * 3 + 2] = r.xyz[a * 3 + 2];
    n.end[b] = r.end[a];
    n.row[b] = r.row[a];
  }
  r.t = n.t;
  r.xyz = n.xyz;
  r.end = n.end;
  r.row = n.row;
  r.mask = cap - 1;
}

/** The sample curve for the playhead: the same one while play goes on, a new one after a jump, a step back or a change. */
export class SampleCurves {
  private curve: SampleCurve | null = null;
  private lastT = NaN;
  /** The last frame did not read all the rows of its trails: they go on in the next one. */
  reading = false;

  at(d: Dataset, t: number, seconds: number, session: number, minGap: number): SampleCurve {
    let c = this.curve;
    if (!c || c.d !== d || c.session !== session || c.seconds !== seconds || c.minGap !== minGap || !(t >= this.lastT) || t - this.lastT > seconds) {
      c = this.curve = new SampleCurve(d, session, seconds, minGap, t);
    }
    this.lastT = t;
    // More rows than a frame reads (a start where many rows a second are played): the rest in the frames after.
    this.reading = !c.advance(t);
    return c;
  }

  /** The data is unloaded: the curve goes, and with it the rows it read. */
  release(): void {
    this.curve = null;
    this.lastT = NaN;
    this.reading = false;
  }
}
