/**
 * The way every unit of a loaded recording went, as points on the earth: made
 * once from its motion curves (`figures/motion.ts`), a slice a frame, thinned
 * to what cannot be seen, and handed to the graphics card for the stretch of
 * time shown (`unitsGl.ts`).
 *
 * Positions are earth-centred, each axis as two floats whose sum is exact, so
 * a trail stands still beside a figure seen from a few metres. What drives,
 * walks, or flies low goes by the globe's own ground, which is never quite the
 * game's: those points carry how far they are lifted.
 */

import type { MotionModel } from '../figures/motion';
import { emptySample } from '../figures/motion';
import type { EarthPlace } from './earthPlace';
import { lowLift, type Floor, type GameGround } from './gameGround';
import { ecefToGeodetic, WGS84 } from './geodesy';

/** Floats a point: high x y z, low x y z, seconds, metres lifted, a word (colour, then the two bits below). */
export const TRAIL_STRIDE = 9;
/** The word's bits over the colour: a new piece begins here (nothing is drawn to it), and it lies on the ground. */
export const PIECE_BEGINS = 1 << 24;
export const ON_GROUND = 1 << 25;

/** What a unit's trail looks like; null: it has none. */
export interface TrailLook {
  colour: [number, number, number];
  /** It stands on the ground: drawn there up to this high over it, metres; 0: it flies or swims. */
  ground: number;
}

/** How far a thinned trail may be off the curve, metres: no corners can be seen in it from close behind the unit. */
const OFF_AIR = 0.25;
const OFF_GROUND = 0.05;
const WAITING = 48;
/** No piece is longer, metres: what is straight in the recording is not on the round earth (8 cm off over this). */
const PIECE_M = 2000;
/** Over this no ground is looked for, metres: no airfield or mountain is as high. */
export const FLIES_HIGH = 9000;

/** People come down on parachutes; vehicles do not fly, and on a summit the globe's ground can be 200 m lower than the game's. */
export const PERSON_NEAR = 30;
export const VEHICLE_NEAR = 250;

export const colourWord = (c: ArrayLike<number>): number => (Math.round(Math.max(0, Math.min(1, c[0])) * 255) << 16) | (Math.round(Math.max(0, Math.min(1, c[1])) * 255) << 8) | Math.round(Math.max(0, Math.min(1, c[2])) * 255);

/**
 * How high a unit of the ground is drawn: on the globe's ground when the data
 * has it near there (the game's own ground differs by some metres), at its own
 * height when it is well above, in between without a step. `near`: how many
 * metres count as near (`PERSON_NEAR`, `VEHICLE_NEAR`).
 */
export function onGround(height: number, ground: number, flat: boolean, near = PERSON_NEAR): number {
  if (flat) return ground;
  const above = height - ground;
  const k = Math.max(0, Math.min(1, (above - near) / (near * 1.5 + 5)));
  return ground + above * k * k * (3 - 2 * k);
}

export class Trails {
  /** Per unit, its first point; `starts[p + 1]` is where they end. */
  starts: Int32Array;
  data = new Float32Array(0);
  words = new Uint32Array(0);
  /** Each point's height as recorded, metres. */
  heights = new Float32Array(0);
  /** Each point's height of the game's ground under a low flight, and what it is worth (`gameGround.ts`; 0: not known, or high up). */
  floors = new Float32Array(0);
  count = 0;
  /** Per unit, `TrailLook.ground`. */
  private readonly near: Float32Array;
  private staging = new Float32Array(0);
  private stagingWords = new Uint32Array(0);

  private constructor(persons: number) {
    this.starts = new Int32Array(persons + 1);
    this.near = new Float32Array(persons);
  }

  private grow(): void {
    const n = Math.max(4096, this.heights.length * 2);
    const data = new Float32Array(n * TRAIL_STRIDE);
    data.set(this.data);
    const heights = new Float32Array(n);
    heights.set(this.heights);
    const floors = new Float32Array(n * 2);
    floors.set(this.floors);
    this.floors = floors;
    this.data = data;
    this.words = new Uint32Array(data.buffer);
    this.heights = heights;
  }

  /** Works the trails out, yielding now and then. `session` -1: of every match; `game`: the game's ground, for what flies low. */
  static *make(model: MotionModel, place: EarthPlace, session: number, look: (person: number) => TrailLook | null, game: GameGround | null = null): Generator<void, Trails, void> {
    const persons = model.start.length - 1;
    const out = new Trails(persons);
    const s = emptySample();
    const { sessionId } = model.d;
    const p3 = [0, 0, 0];
    // Points seen since the last one kept, which a straight line may still replace.
    const wait = new Float64Array(WAITING * 7);
    let waiting = 0;
    const kept = [0, 0, 0];
    let word = 0;
    let begin = true;
    let off2 = 0;
    let since = 0;
    /** Whose trail it is, when it flies. */
    let flyer = -1;
    const floor: Floor = { height: 0, share: 0 };
    const put = (x: number, y: number, z: number, t: number, h: number, rx: number, rz: number) => {
      if (out.count >= out.heights.length) out.grow();
      const o = out.count * TRAIL_STRIDE;
      const d = out.data;
      d[o] = x;
      d[o + 1] = y;
      d[o + 2] = z;
      d[o + 3] = x - d[o];
      d[o + 4] = y - d[o + 1];
      d[o + 5] = z - d[o + 2];
      d[o + 6] = t;
      d[o + 7] = 0;
      out.words[o + 8] = (word | (begin ? PIECE_BEGINS : 0)) >>> 0;
      out.heights[out.count] = h;
      if (flyer >= 0 && h < FLIES_HIGH && game!.under(flyer, t, rx, rz, floor)) {
        out.floors[out.count * 2] = floor.height;
        out.floors[out.count * 2 + 1] = floor.share;
      }
      begin = false;
      out.count++;
      kept[0] = x;
      kept[1] = y;
      kept[2] = z;
    };
    const flush = () => {
      if (waiting) {
        const o = (waiting - 1) * 7;
        put(wait[o], wait[o + 1], wait[o + 2], wait[o + 3], wait[o + 4], wait[o + 5], wait[o + 6]);
      }
      waiting = 0;
    };
    /** Whether the points waiting lie on the line from the last one kept to here. */
    const straight = (x: number, y: number, z: number) => {
      const dx = x - kept[0];
      const dy = y - kept[1];
      const dz = z - kept[2];
      const l2 = dx * dx + dy * dy + dz * dz;
      for (let i = 0; i < waiting; i++) {
        const ax = wait[i * 7] - kept[0];
        const ay = wait[i * 7 + 1] - kept[1];
        const az = wait[i * 7 + 2] - kept[2];
        const k = l2 > 0 ? Math.max(0, Math.min(1, (ax * dx + ay * dy + az * dz) / l2)) : 0;
        const ex = ax - dx * k;
        const ey = ay - dy * k;
        const ez = az - dz * k;
        if (ex * ex + ey * ey + ez * ez > off2) return false;
      }
      return true;
    };
    const add = (x: number, y: number, z: number, t: number) => {
      place.ecef(x, y, z, p3);
      const h = place.height(y);
      if (begin) return put(p3[0], p3[1], p3[2], t, h, x, z);
      if (waiting === WAITING || (waiting && !straight(p3[0], p3[1], p3[2]))) flush();
      wait.set([p3[0], p3[1], p3[2], t, h, x, z], waiting++ * 7);
    };
    /** The point handed over before, in the recording. */
    let bx = 0;
    let by = 0;
    let bz = 0;
    let bt = 0;
    const longest = PIECE_M * model.units;
    for (let p = 0; p < persons; p++) {
      out.starts[p] = out.count;
      const a = model.start[p];
      const b = model.start[p + 1];
      const l = b > a ? look(p) : null;
      if (!l) continue;
      out.near[p] = l.ground;
      flyer = game && !l.ground ? p : -1;
      word = colourWord(l.colour) | (l.ground ? ON_GROUND : 0);
      off2 = (l.ground ? OFF_GROUND : OFF_AIR) ** 2;
      waiting = 0;
      begin = true;
      // A stretch of its samples at a time: one unit's whole day in one go would hold a frame.
      for (let k = a; k < b; k += 512) {
        const to = k + 512 >= b ? Infinity : model.times[k + 512];
        const from = model.times[k];
        const first = k === a;
        // As many pieces as the curve bends: any step short enough leaves that to `bends`.
        model.trail(p, from, to, 1e-3, s, (q, t, join) => {
          // The stretch before ended on this very point.
          if (!first && t === from) return true;
          if (sessionId && session >= 0 && sessionId[model.knots[model.knotAt(p, t)]] !== session) {
            flush();
            begin = true;
            return true;
          }
          if (!join) {
            flush();
            begin = true;
          }
          const cuts = begin ? 1 : Math.min(1000, Math.ceil(Math.hypot(q.x - bx, q.y - by, q.z - bz) / longest));
          for (let c = 1; c <= cuts; c++) {
            const f = c / cuts;
            const x = c === cuts ? q.x : bx + (q.x - bx) * f;
            const y = c === cuts ? q.y : by + (q.y - by) * f;
            const z = c === cuts ? q.z : bz + (q.z - bz) * f;
            add(x, y, z, c === cuts ? t : bt + (t - bt) * f);
          }
          bx = q.x;
          by = q.y;
          bz = q.z;
          bt = t;
          return true;
        });
        since += 512;
        if (since >= 2048) {
          since = 0;
          yield;
        }
      }
      flush();
    }
    out.starts[persons] = out.count;
    return out;
  }

  time(i: number): number {
    return this.data[i * TRAIL_STRIDE + 6];
  }

  /** A unit's last point at or before `t`, -1 for none. */
  pointAt(p: number, t: number): number {
    let lo = this.starts[p];
    let hi = this.starts[p + 1];
    if (lo >= hi || this.time(lo) > t) return -1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (this.time(m) <= t) lo = m;
      else hi = m;
    }
    return lo;
  }

  /** Whether the trail goes on from point `i` to the next one. */
  goesOn(p: number, i: number): boolean {
    return i + 1 < this.starts[p + 1] && (this.words[(i + 1) * TRAIL_STRIDE + 8] & PIECE_BEGINS) === 0;
  }

  /** The runs of points between two moments, first and past the last, two numbers a unit: with one point before and one after. */
  runs(from: number, to: number, shown: Uint8Array | null = null): Int32Array {
    const out: number[] = [];
    for (let p = 0; p + 1 < this.starts.length; p++) {
      if (shown && !shown[p]) continue;
      const a = this.starts[p];
      const b = this.starts[p + 1];
      if (a === b || this.time(a) > to || this.time(b - 1) < from) continue;
      const i = Math.max(a, this.pointAt(p, from));
      const j = Math.min(b, this.pointAt(p, to) + 2);
      if (j - i > 1) out.push(i, j);
    }
    return Int32Array.from(out);
  }

  /** Where each of the runs begins when their points go over one after the other; at the end, how many points they are. */
  places(runs: Int32Array): Int32Array {
    const out = new Int32Array(runs.length / 2 + 1);
    for (let k = 0; k < runs.length; k += 2) out[k / 2 + 1] = out[k / 2] + runs[k + 1] - runs[k];
    return out;
  }

  /**
   * The points `from` to `to` of the runs one after the other (`places`), each run a piece of its own. A million
   * points in one go hold a frame, so they are asked for in parts. Good until the next call.
   */
  packed(runs: Int32Array, places: Int32Array, from: number, to: number): Float32Array {
    const S = TRAIL_STRIDE;
    if (this.staging.length < (to - from) * S) {
      this.staging = new Float32Array(Math.ceil((to - from) * 1.3) * S);
      this.stagingWords = new Uint32Array(this.staging.buffer);
    }
    let lo = 0;
    let hi = places.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (places[mid] <= from) lo = mid;
      else hi = mid;
    }
    for (let r = lo, n = from; n < to; r++) {
      const a = runs[r * 2] + n - places[r];
      const b = Math.min(runs[r * 2 + 1], a + to - n);
      if (b <= a) continue;
      // As words: a colour's bits may be no number a float array would keep.
      this.stagingWords.set(this.words.subarray(a * S, b * S), (n - from) * S);
      if (n === places[r]) this.stagingWords[(n - from) * S + 8] |= PIECE_BEGINS;
      n += b - a;
    }
    return this.staging.subarray(0, (to - from) * S);
  }

  /** What `settle` moved since this was last emptied: which run (by its place in `runs`), its first point moved and the one after the last. */
  readonly moved: number[] = [];

  private at = 0;

  /**
   * Lays points of the ground's units onto the globe's ground, and of low
   * flights as high over it as they were over the game's, some at a time
   * (`budget` ms), going round the runs shown. True when any moved enough to
   * be seen.
   */
  settle(runs: Int32Array, ground: ((lat: number, lon: number) => number | null) | null, budget: number, clock: () => number = () => performance.now()): boolean {
    if (!runs.length) return false;
    const end = clock() + budget;
    const { moved } = this;
    const before = moved.length;
    let k = this.at % runs.length & ~1;
    let i = Math.max(runs[k], Math.min(runs[k + 1], this.within));
    for (let done = 0; done <= runs.length / 2; ) {
      if (i >= runs[k + 1]) {
        k = (k + 2) % runs.length;
        i = runs[k];
        done++;
        if (k === 0) this.rounds++;
        continue;
      }
      const o = i * TRAIL_STRIDE;
      const d = this.data;
      const stands = (this.words[o + 8] & ON_GROUND) !== 0;
      const share = this.floors[i * 2 + 1];
      let g: number | null = stands || share > 0 ? 0 : null;
      if (ground && g !== null) {
        const q = ecefToGeodetic(WGS84, d[o] + d[o + 3], d[o + 1] + d[o + 4], d[o + 2] + d[o + 5]);
        g = ground(q[0], q[1]);
      }
      if (g !== null) {
        const h = this.heights[i];
        const lift = stands ? onGround(h, g, !ground, this.nearAt(i)) - h : lowLift(h, this.floors[i * 2], g, share);
        if (Math.abs(lift - d[o + 7]) > 0.15) {
          d[o + 7] = lift;
          const m = moved.length;
          if (m > before && moved[m - 3] === k) moved[m - 1] = i + 1;
          else moved.push(k, i, i + 1);
        }
      }
      i++;
      if ((i & 31) === 0 && clock() > end) break;
    }
    this.at = k;
    this.within = i;
    return moved.length > before;
  }
  private within = 0;
  private owner = 0;

  /** The `TrailLook.ground` of the unit a point is of. */
  private nearAt(i: number): number {
    const s = this.starts;
    if (!(i >= s[this.owner] && i < s[this.owner + 1])) {
      let lo = 0;
      let hi = s.length - 1;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (s[m] <= i) lo = m;
        else hi = m;
      }
      this.owner = lo;
    }
    return this.near[this.owner];
  }
  /** How often `settle` has gone round all the runs. */
  rounds = 0;

  /** Bytes the points take. */
  get bytes(): number {
    return this.data.byteLength + this.heights.byteLength + this.floors.byteLength + this.staging.byteLength;
  }
}
