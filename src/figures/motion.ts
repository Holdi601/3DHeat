/**
 * How a tracked thing moves between its samples, for box replay: along a
 * smooth curve through the samples rather than a straight line from each to
 * the next, turned by the shortest arc from one attitude to the next.
 *
 * Positions: a cubic Hermite curve through the samples, in time, its velocity
 * at each sample the three-point estimate from its neighbours. The curve
 * passes through every kept sample, so nothing real is moved; between two it
 * has no corner, so a track sampled four times a second no longer kinks at
 * every sample. A tangent is held to one and a half times the step it leads
 * into, so a sample that stops or jumps cannot throw a loop.
 *
 * Samples that are not where the thing was are left out:
 * - event rows of things it fired (a shot, a tracer, an impact far away) when
 *   the data has position rows to go by;
 * - a client's dead reckoning. A game client that hears nothing from a distant
 *   unit moves it on in a straight line at its last speed and turning at its
 *   last roll rate, then snaps it to where the next update says it was - a
 *   War Thunder replay records just that, 5 to 75 m snaps after runs of exactly
 *   straight, exactly even steps. The run's own samples are dropped and the
 *   curve goes from the update before to the update after.
 *
 * Attitude: each kept sample's heading, pitch and roll as a rotation, and
 * between two samples the rotation along the shortest arc (slerp), so a roll
 * across 180 degrees turns the short way and nothing spins. Fast movers - over
 * about 35 m/s, aircraft and missiles (never ships or vehicles, `noseOnFlight`) - point their nose along the curve's
 * velocity and keep their data's roll about it: an attitude that comes in
 * bursts (the same heading four samples running, then a jump) cannot then
 * swing the nose away from where the thing is going.
 *
 * Roll's sign is measured, not assumed: in a turn an aircraft banks into the
 * turn, so when most samples in clear turns roll the other way the data's roll
 * counts the other way round (War Thunder's) and is turned over.
 */

import { unitsPerMetreOf } from '../data/worldUnits';
import type { Dataset } from '../state/types';
import type { Frame3, Vec3 } from '../race/geometry';
import { poseFrame } from './kit';
import { markSlicePending, sliced, type SliceJob } from '../data/slices';
import { heightsSettling } from '../state/lineage';
import { sessionIndexSteps } from '../data/sessionIndex';
import { bodiesSoon, bodyAt, type Bodies } from '../data/bodies';
import { GAP_MIN_S, gapFade, markGaps } from '../data/gaps';
import { length2, length3, length4 } from '../data/length';
import { retimeSteps } from '../data/retime';
import { rowReader } from '../data/packed';
import { HELD_S, heldRows, positionRows, type RowValue } from '../data/positionRows';

export { heldRows, positionRows };
import { ANY_MATCH, matchIdsOf, matchOfRow, matchOfSession } from '../data/matchRows';

/** Event labels that end a thing: after one it is gone, not out of sight. */
const END_EVENT = /^(death|dead|died|destroyed|sunk|sinking|crash(ed)?|killed|removed?|despawn(ed)?|deleted?|left|leave|left_?area|disconnect(ed)?|gone|end_of_life|eol|wreck(ed)?|unit_end)$/i;
export interface MotionSample {
  x: number;
  y: number;
  z: number;
  /** Velocity, data units a second. */
  vx: number;
  vy: number;
  vz: number;
  /** Attitude as a rotation from the figure frame (x forward, y up, z right), when the data has one. */
  q: [number, number, number, number];
  hasAttitude: boolean;
}

export function emptySample(): MotionSample {
  return { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, q: [0, 0, 0, 1], hasAttitude: false };
}

/** Rows a step of the model's work goes through, about: well under a millisecond's worth for each pass. */
const ROWS_A_STEP = 1 << 15;

/** A trail's straight pieces leave the curve by no more than this (`bends`). */
const TRAIL_TOLERANCE_M = 0.03;

/**
 * What a model is of: a dataset, whole (`session` -1) or one match of it. Of many matches loaded together the Match tab
 * plays one: a model of them all held 42 bytes of every row and took a minute of frames to work out at 13 million, and
 * past 8 million rows there was none, units going straight from sample to sample.
 */
interface Scope {
  d: Dataset;
  session: number;
}
const cache = new WeakMap<Scope, MotionModel | null>();
const jobs = new WeakMap<Scope, SliceJob<MotionModel | null>>();
/** The scopes asked for of a dataset, the last asked last: the whole one is kept, of the matches the last few. */
const scopes = new WeakMap<Dataset, { of: Map<number, Scope>; last: Scope | null }>();
const MATCHES_KEPT = 3;

function scopeOf(d: Dataset, session: number): Scope {
  let held = scopes.get(d);
  if (!held) scopes.set(d, (held = { of: new Map(), last: null }));
  const { of, last } = held;
  const whole = of.get(-1);
  const s = session >= 0 && d.sessionId && d.sessionLabels.length > 1 && !(whole && cache.has(whole)) ? session : -1;
  if (last?.session === s) return last;
  const hit = of.get(s) ?? { d, session: s };
  of.delete(s);
  of.set(s, hit);
  let over = of.size - (of.has(-1) ? 1 : 0) - MATCHES_KEPT;
  for (const k of over > 0 ? [...of.keys()] : []) if (k >= 0 && over-- > 0) of.delete(k);
  return (held.last = hit);
}

/** An attitude's parts are kept in 16 bits each: a turn of 0.004 degrees. */
const QUAT = 32767;

/** The velocities of a curve's two ends, for the one being evaluated. */
const VEL = new Float64Array(6);

export class MotionModel {
  /** Kept sample rows, grouped by track, in time order within each. */
  knots!: Int32Array;
  /**
   * Per track, where its knots start; `start[i + 1]` is where they end. A person is one track; one who is in several
   * matches loaded together has one in each (they run on one clock), the first under the person's own number, the
   * others after the last person (`trackIn`, `trackOfRow`).
   */
  start!: Int32Array;
  /** Per track, its person. */
  who!: Int32Array;
  /** The match of each person's own track, and the tracks of the others by person and match; null where nobody has two. */
  private more: { home: Int32Array; at: Map<number, number> } | null = null;
  /** Knot times, a copy for the binary search. */
  times!: Float64Array;
  /** 1 where the curve does not go on to the next knot (another session, a shared name, a gap, the end). */
  end!: Uint8Array;
  /** 1 where a gap in the samples follows the knot (`data/gaps.ts`): faded out, hidden till the next. */
  gap!: Uint8Array;
  /** How many gaps there are. */
  gapCount!: number;
  /** Attitude at each knot, x y z w times `QUAT`; null without a heading in the data. */
  quat!: Int16Array | null;
  /** -1 when the data's roll counts left wing down. */
  rollSign!: number;
  /** How many samples were left out as dead reckoning. */
  reckoned!: number;
  /** How many samples were left out for jumping off the track and back. */
  outliers!: number;
  /** How many samples' attitudes were put between their neighbours' as glitches. */
  glitches!: number;
  /** Data units in a metre. */
  units!: number;
  /** Per track, when the same unit goes on as another one (Infinity: it does not). */
  next!: Float64Array;
  /**
   * Per track, the last time the recording heard of it other than as a position or its end (a shot, a hit,
   * damage): -Infinity for never. A unit with such rows after its last position is out of sight, not gone
   * (a World of Warships ship firing from out of view), and fades out as across a gap (`fadeAt`).
   */
  heard!: Float64Array;
  /** Who lies dead where (`data/bodies.ts`), once worked out. */
  bodies: Bodies | null = null;
  /** Whether the rows say which are positions (an event column): a person with none is no moving thing. */
  hasEvents!: boolean;

  /** Whether the model is worked out (or known to be none) for `d`, or for its match `session`. */
  static ready(d: Dataset, session = -1): boolean {
    return cache.has(scopeOf(d, session));
  }

  /** The model of the match `session` of `d` (nothing else has a knot in it), or of all of `d` with -1. */
  static of(d: Dataset, session = -1): MotionModel | null {
    const scope = scopeOf(d, session);
    const hit = cache.get(scope);
    if (hit !== undefined) return hit;
    if (!(d.time && d.personId && d.count > 1)) {
      cache.set(scope, null);
      return null;
    }
    // Heights the ground fit may still hand over as a new dataset (`heightsSettling`): the model reads them, so it
    // waits for them rather than being made twice. Linear motion meanwhile, as while it is made.
    if (!jobs.has(scope) && heightsSettling(d)) {
      markSlicePending();
      return null;
    }
    // A slice a frame in the viewer (`data/slices.ts`): null - linear motion - until it is ready.
    return sliced(cache, jobs, scope, () => MotionModel.steps(scope)) ?? null;
  }

  private static *steps(scope: Scope): SliceJob<MotionModel | null> {
    const m = new MotionModel(scope.d, true);
    const by = scope.session < 0 ? null : yield* sessionIndexSteps(scope.d);
    const of = by && scope.session + 1 < by.start.length ? by.rows.subarray(by.start[scope.session], by.start[scope.session + 1]) : null;
    yield* m.fill(of);
    return m;
  }

  constructor(
    readonly d: Dataset,
    deferred = false,
  ) {
    if (deferred) return;
    const g = this.fill();
    while (!g.next().done);
  }

  /** Works the model out of the rows `of` (all without), yielding now and then so it can go a slice a frame. */
  private *fill(of: Int32Array | null = null): Generator<void, void, void> {
    const d = this.d;
    const { time, personId, px, py, pz } = d;
    const count = of ? of.length : d.count;
    const rowAt = of ? (i: number) => of[i] : (i: number) => i;
    const t = time!;
    const pid = personId!;
    this.units = unitsPerMetreOf(d);
    const people = Math.max(1, d.personLabels.length);
    // Whose track each row is on (`start`).
    const matches = matchIdsOf(d);
    let track: ArrayLike<number> = pid;
    let persons = people;
    // One match's rows: everybody has one track in it.
    if (matches.count && !of) {
      const home = new Int32Array(people).fill(ANY_MATCH);
      const at = new Map<number, number>();
      const on = new Int32Array(count);
      for (let r = 0; r < count; r++) {
        if ((r & 0xffff) === 0) yield;
        const p = pid[r];
        const m = matches.at(r);
        if (home[p] === ANY_MATCH) home[p] = m;
        if (home[p] === m) on[r] = p;
        else {
          const key = p + people * m;
          let i = at.get(key);
          if (i === undefined) at.set(key, (i = persons++));
          on[r] = i;
        }
      }
      if (at.size) {
        track = on;
        this.more = { home, at };
      }
    }
    const who = Int32Array.from({ length: persons }, (_, i) => i);
    if (this.more) for (const [key, i] of this.more.at) who[i] = key % people;
    this.who = who;

    // Which rows are the thing's own positions.
    const { own, ids } = positionRows(d);
    this.hasEvents = !!own;
    const take = (r: number) => (!own || own[ids!(r)] === 1) && Number.isFinite(px[r]) && Number.isFinite(t[r]);

    // Rows per person, in time order (the rows are in time order already).
    const counts = new Int32Array(persons + 1);
    for (let i = 0; i < count; i++) {
      if ((i & 0xffff) === 0) yield;
      const r = rowAt(i);
      if (take(r)) counts[track[r] + 1]++;
    }
    for (let p = 0; p < persons; p++) counts[p + 1] += counts[p];
    const raw = new Int32Array(counts[persons]);
    const fill = counts.slice(0, persons);
    for (let i = 0; i < count; i++) {
      if ((i & 0xffff) === 0) yield;
      const r = rowAt(i);
      if (take(r)) raw[fill[track[r]]++] = r;
    }

    // Drop samples at the same time as the one before (a re-timed or doubled row), and dead reckoning.
    const keep = new Uint8Array(raw.length);
    const eps = 0.03 * this.units;
    const moving = 0.5 * this.units;
    let reckoned = 0;
    const slow = new Float64Array(3);
    const fast = new Float64Array(3);
    const session = d.sessionId;
    // A converter that knows which samples were the client's guesses says so.
    const guessCol = d.attrs.find((a) => a.kind !== 'category' && /^extrapolated$/i.test(a.name.trim()));
    const guessed = guessCol ? rowReader(guessCol) : null;
    const held = heldRows(d);
    let since = 0;
    for (let p = 0; p < persons; p++) {
      const a = counts[p];
      const b = counts[p + 1];
      since += b - a;
      if (since > 0x4000) {
        since = 0;
        yield;
      }
      let last = -1;
      /** The held row (`heldRows`) before this one, not kept so far. */
      let still = -1;
      for (let k = a; k < b; k++) {
        // Within a track too: one of a long recording's tracks has tens of thousands of samples.
        if (((k - a) & 0x3fff) === 0x3fff) yield;
        const r = raw[k];
        if (last >= 0 && t[r] - t[last] < 1e-3 && (!session || session[r] === session[last])) continue;
        if (held?.(r) && last >= 0 && k + 1 < b && (!session || session[r] === session[last])) {
          // Heard nothing for a while: it does stand there. The rows of a single update's wait do not say so.
          if (t[r] - t[last] < HELD_S) {
            still = k;
            continue;
          }
          still = -1;
        } else if (still >= 0 && t[r] - t[raw[still]] < HELD_S && t[raw[still]] - t[last] > HELD_S / 2) {
          // It moves on from there now, not from the last row kept while it stood.
          keep[still] = 1;
          still = -1;
        } else still = -1;
        keep[k] = guessed && guessed(r) > 0.5 ? 2 : 1;
        if (keep[k] === 2) reckoned++;
        last = r;
      }
      // Runs of exactly straight, exactly even steps: k is inside one when k-1, k, k+1 are on one line
      // at one speed. Its samples after the first are the client's guesses; the first is the update.
      // Three in a row are on a line on any gentle bend too (a soldier walking round a square, a ship turning, ten
      // samples a second), so a run also has to stay on one line from its first sample: `slow`..`fast` are the
      // speeds that pass every sample of it within `eps`. Off that line a new run begins at the sample before.
      let prev2 = -1;
      let prev1 = -1;
      let inRun = false;
      let first = -1;
      /** Narrows the run's speeds by the sample `r`; false, and nothing changed, when none is left. */
      const onLine = (r: number): boolean => {
        const h = t[r] - t[first];
        const vx = (px[r] - px[first]) / h;
        const vy = (py[r] - py[first]) / h;
        const vz = (pz[r] - pz[first]) / h;
        if (vx < slow[0] || vx > fast[0] || vy < slow[1] || vy > fast[1] || vz < slow[2] || vz > fast[2]) return false;
        const e = eps / h;
        slow[0] = Math.max(slow[0], vx - e);
        slow[1] = Math.max(slow[1], vy - e);
        slow[2] = Math.max(slow[2], vz - e);
        fast[0] = Math.min(fast[0], vx + e);
        fast[1] = Math.min(fast[1], vy + e);
        fast[2] = Math.min(fast[2], vz + e);
        return true;
      };
      const begin = (r: number) => {
        first = r;
        slow.fill(-Infinity);
        fast.fill(Infinity);
      };
      // (Not where the data itself says which rows are updates.)
      for (let k = guessed || held ? b : a; k < b; k++) {
        if (((k - a) & 0x1fff) === 0x1fff) yield;
        if (!keep[k]) continue;
        const r = raw[k];
        if (prev2 >= 0) {
          const r1 = raw[prev1];
          const r0 = raw[prev2];
          const h0 = t[r1] - t[r0];
          const h1 = t[r] - t[r1];
          const sx = px[r1] - px[r0];
          const sy = py[r1] - py[r0];
          const sz = pz[r1] - pz[r0];
          const even = Math.abs(h0 - h1) < 0.02 * Math.max(h0, h1);
          const k1 = h1 / h0;
          const ex = px[r] - px[r1] - sx * k1;
          const ey = py[r] - py[r1] - sy * k1;
          const ez = pz[r] - pz[r1] - sz * k1;
          const straight = even && length3(ex, ey, ez) < eps && length3(sx, sy, sz) > moving * h0;
          const same = !session || (session[r] === session[r1] && session[r1] === session[raw[prev2]]);
          if (straight && same) {
            if (!inRun) {
              begin(r0);
              onLine(r1);
            }
            const goesOn = onLine(r);
            if (!goesOn) {
              begin(r1);
              onLine(r);
            }
            // prev1 and this one are guesses; prev2 (the run's first) is the update.
            if (goesOn && keep[prev1] === 1) {
              keep[prev1] = 2;
              reckoned++;
            } else if (!goesOn && keep[prev1] === 2) {
              keep[prev1] = 1;
              reckoned--;
            }
            keep[k] = 2;
            reckoned++;
            inRun = true;
          } else if (inRun) {
            inRun = false;
          }
        }
        prev2 = prev1;
        prev1 = k;
      }
    }
    // The last sample of a track is kept even if it was a guess, so the track does not end early.
    for (let p = 0; p < persons; p++) {
      for (let k = counts[p + 1] - 1; k >= counts[p]; k--) {
        if (keep[k] === 0) continue;
        if (keep[k] === 2) {
          keep[k] = 1;
          reckoned--;
        }
        break;
      }
    }
    // Gaps in the samples (all of them, a client's guesses too: it heard from the unit then). The samples either side
    // of one are updates whatever they look like: a ship going straight at an even speed into a gap had its last sample
    // before it taken for a guess and dropped, and the gap went onto the run's first knot - seconds before it was out
    // of sight, the unit faded out (fog of war, 2026-12-20).
    const gapRaw = new Uint8Array(raw.length);
    let rawGaps = 0;
    for (let p = 0; p < persons; p++) {
      // By rows, not persons: a battle's few dozen tracks of a million rows held a frame for a tenth of a second.
      if ((since += counts[p + 1] - counts[p]) > ROWS_A_STEP) {
        since = 0;
        yield;
      }
      rawGaps += markGaps(raw, counts[p], counts[p + 1], t, px, py, pz, this.units, gapRaw);
    }
    if (rawGaps) {
      for (let k = 0; k < raw.length; k++) {
        if ((k & (ROWS_A_STEP - 1)) === 0) yield;
        if (!gapRaw[k]) continue;
        for (const j of [k, k + 1]) {
          if (j < raw.length && keep[j] === 2) {
            keep[j] = 1;
            reckoned--;
          }
        }
      }
    }
    this.reckoned = reckoned;

    // Samples that jump off the track and back: a fast mover's position more than a few metres off the
    // curve its neighbours either side describe (War Thunder's received samples now and then step
    // 30 m back along the track for one sample). Left out; the curve goes from the one before to the one after.
    let outliers = 0;
    const fastMover = 30 * this.units;
    const lim = 6 * this.units;
    const list: number[] = [];
    for (let p = 0; p < persons; p++) {
      since += counts[p + 1] - counts[p];
      if (since > 0x2000) {
        since = 0;
        yield;
      }
      list.length = 0;
      for (let k = counts[p]; k < counts[p + 1]; k++) if (keep[k] === 1) list.push(k);
      const devs = new Float64Array(list.length);
      for (let j = 2; j + 2 < list.length; j++) {
        // Within a track too (a step of a long track's samples held a frame for 7 ms).
        if ((j & 0xfff) === 0) yield;
        const r0 = raw[list[j - 2]];
        const r1 = raw[list[j - 1]];
        const r = raw[list[j]];
        const r3 = raw[list[j + 1]];
        const r4 = raw[list[j + 2]];
        if (session && (session[r0] !== session[r4])) continue;
        const h = t[r3] - t[r1];
        const ha = t[r1] - t[r0];
        const hb = t[r4] - t[r3];
        if (!(h > 0 && ha > 0 && hb > 0) || h > 3) continue;
        const chord = length3(px[r3] - px[r1], py[r3] - py[r1], pz[r3] - pz[r1]);
        if (chord / h < fastMover) continue;
        // The curve from r1 to r3 with the tangents of the steps outside them, at r's time.
        const s = (t[r] - t[r1]) / h;
        const s2 = s * s;
        const s3 = s2 * s;
        const h00 = 2 * s3 - 3 * s2 + 1;
        const h10 = s3 - 2 * s2 + s;
        const h01 = -2 * s3 + 3 * s2;
        const h11 = s3 - s2;
        const pred = (a: Float32Array) => h00 * a[r1] + h10 * ((a[r1] - a[r0]) / ha) * h + h01 * a[r3] + h11 * ((a[r4] - a[r3]) / hb) * h;
        const dev = length3(px[r] - pred(px), py[r] - pred(py), pz[r] - pred(pz));
        devs[j] = dev / Math.max(lim, 0.25 * chord);
      }
      // The worst of neighbours that all look off: one bad sample bends the prediction for those beside it.
      for (let j = 2; j + 2 < list.length; j++) {
        if (devs[j] > 1 && devs[j] >= devs[j - 1] && devs[j] >= devs[j + 1]) {
          keep[list[j]] = 3;
          outliers++;
        }
      }
    }
    this.outliers = outliers;

    const start = new Int32Array(persons + 1);
    let n = 0;
    for (let p = 0; p < persons; p++) {
      if ((since += counts[p + 1] - counts[p]) > ROWS_A_STEP) {
        since = 0;
        yield;
      }
      start[p] = n;
      for (let k = counts[p]; k < counts[p + 1]; k++) if (keep[k] === 1) n++;
    }
    start[persons] = n;
    const knots = new Int32Array(n);
    n = 0;
    for (let k = 0; k < raw.length; k++) {
      if ((k & (ROWS_A_STEP - 1)) === 0) yield;
      if (keep[k] === 1) knots[n++] = raw[k];
    }
    yield;
    this.knots = knots;
    this.start = start;
    const times = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      if ((k & (ROWS_A_STEP - 1)) === 0) yield;
      times[k] = t[knots[k]];
    }
    // Each knot's time evened out where the recording stamped it late or early (`data/retime.ts`); the positions as they are.
    let even = new Float64Array(256);
    for (let p = 0; p < persons; p++) {
      const a = start[p];
      const b = start[p + 1];
      if ((since += b - a) > ROWS_A_STEP) {
        since = 0;
        yield;
      }
      if (b - a < 7) continue;
      if (even.length < b - a) even = new Float64Array(Math.max(b - a, even.length * 2));
      if (yield* retimeSteps(knots.subarray(a, b), b - a, t, px, py, pz, this.units, even)) times.set(even.subarray(0, b - a), a);
    }
    this.times = times;

    const end = new Uint8Array(n);
    const shared = d.personShared;
    for (let p = 0; p < persons; p++) {
      const a = start[p];
      const b = start[p + 1];
      if ((since += b - a) > ROWS_A_STEP) {
        since = 0;
        yield;
      }
      for (let k = a; k < b; k++) {
        const last = k === b - 1;
        end[k] = last || (shared && shared[who[p]]) || (session && session[knots[k]] !== session[knots[k + 1]]) ? 1 : 0;
      }
    }
    // Gaps in the samples: on the knot before each (kept above), the curve does not cross them.
    const gap = new Uint8Array(n);
    let gaps = 0;
    if (rawGaps) {
      let kn = 0;
      for (let p = 0; p < persons; p++) {
        if ((since += counts[p + 1] - counts[p]) > ROWS_A_STEP) {
          since = 0;
          yield;
        }
        let cur = -1;
        for (let k = counts[p]; k < counts[p + 1]; k++) {
          if (keep[k] === 1) cur = kn++;
          if (gapRaw[k] && cur >= 0 && cur < start[p + 1] - 1 && !gap[cur]) {
            gap[cur] = 1;
            end[cur] = 1;
            gaps++;
          }
        }
      }
    }
    this.end = end;
    this.gap = gap;
    this.gapCount = gaps;

    // When the same unit goes on as another track (a converter cuts a unit's life into tracks), the
    // track before ends there: it is not held at its last place beside its successor.
    const next = new Float64Array(persons).fill(Infinity);
    const unitCol = d.attrs.find((a) => a.kind === 'category' && a.categories && /^(player|unit|unit.?id)$/i.test(a.name.trim()));
    if (unitCol) {
      const ids = rowReader(unitCol);
      const groups = new Map<number, number[]>();
      const names = unitCol.categories!.length;
      for (let p = 0; p < persons; p++) {
        if (start[p] >= start[p + 1]) continue;
        const name = ids(knots[start[p]]);
        if (!unitCol.categories![name]) continue;
        // Of its match: the same player in another one loaded with it is no more of this unit.
        const key = name + names * Math.max(0, matches.at(knots[start[p]]));
        const g = groups.get(key);
        if (g) g.push(p);
        else groups.set(key, [p]);
      }
      for (const g of groups.values()) {
        if (g.length < 2) continue;
        g.sort((a, b) => times[start[a]] - times[start[b]]);
        for (let i = 0; i + 1 < g.length; i++) {
          const last = times[start[g[i] + 1] - 1];
          for (let j = i + 1; j < g.length; j++) {
            const first = times[start[g[j]]];
            if (first >= last - 0.5) {
              next[g[i]] = Math.max(first, last);
              break;
            }
          }
        }
      }
    }
    this.next = next;

    // Heard of after its last position (`heard`): its rows that are neither positions nor its end.
    const heard = new Float64Array(persons).fill(-Infinity);
    if (own && ids) {
      const evCol = d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?$/i.test(a.name.trim()));
      const ending = evCol ? evCol.categories!.map((c) => END_EVENT.test(c.trim())) : [];
      for (let i = 0; i < count; i++) {
        if ((i & 0xffff) === 0) yield;
        const r = rowAt(i);
        const e = ids(r);
        if (own[e] || ending[e]) continue;
        const p = track[r];
        if (t[r] > heard[p]) heard[p] = t[r];
      }
    }
    this.heard = heard;

    const rollCol = d.attrs.find((a) => a.kind !== 'category' && /^roll$/i.test(a.name.trim()));
    const roll = rollCol ? rowReader(rollCol) : null;
    this.rollSign = roll ? yield* rollSignOf(this, roll) : 1;
    yield;

    let glitches = 0;
    if (d.yaw) {
      const quat = new Int16Array(n * 4);
      const q: [number, number, number, number] = [0, 0, 0, 1];
      for (let k = 0; k < n; k++) {
        if ((k & 0x7ff) === 0) yield;
        const r = knots[k];
        const rl = roll ? (roll(r) * Math.PI) / 180 : 0;
        const fr = poseFrame({ x: 0, y: 0, z: 0, yaw: Math.PI - d.yaw[r], pitch: d.pitch ? d.pitch[r] || 0 : 0, roll: Number.isFinite(rl) ? this.rollSign * rl : 0 });
        quatOfFrame(fr, q);
        // Keep each knot on the same side as the one before, so a slerp between them takes the short arc.
        if (k > 0 && pid[knots[k - 1]] === pid[r]) {
          const o = (k - 1) * 4;
          if (quat[o] * q[0] + quat[o + 1] * q[1] + quat[o + 2] * q[2] + quat[o + 3] * q[3] < 0) for (let i = 0; i < 4; i++) q[i] = -q[i];
        }
        for (let i = 0; i < 4; i++) quat[k * 4 + i] = Math.round(q[i] * QUAT);
      }
      // One sample's attitude far off the way between its neighbours, turned to it faster than any
      // aircraft rolls (400 deg/s): a glitch (a roll of -38, -172, -118), put between them.
      const angle = (a: number, b: number) => 2 * Math.acos(Math.min(1, Math.abs(quat[a] * quat[b] + quat[a + 1] * quat[b + 1] + quat[a + 2] * quat[b + 2] + quat[a + 3] * quat[b + 3]) / (QUAT * QUAT)));
      const fastest = (400 * Math.PI) / 180;
      const off = (60 * Math.PI) / 180;
      const mid = new Float32Array(4);
      for (let k = 1; k + 1 < n; k++) {
        // acos twice a knot: a step of 16k knots held a frame for 30 ms.
        if ((k & 0x3ff) === 0) yield;
        if (end[k - 1] || end[k]) continue;
        const a = (k - 1) * 4;
        const b = k * 4;
        const c = (k + 1) * 4;
        const h0 = times[k] - times[k - 1];
        const h1 = times[k + 1] - times[k];
        if (!(angle(a, b) / h0 > fastest || angle(b, c) / h1 > fastest)) continue;
        slerp(quat, a, c, h0 / (h0 + h1), q);
        mid.set(q);
        const dev = 2 * Math.acos(Math.min(1, Math.abs(mid[0] * quat[b] + mid[1] * quat[b + 1] + mid[2] * quat[b + 2] + mid[3] * quat[b + 3]) / QUAT));
        if (dev < off) continue;
        const sign = quat[a] * q[0] + quat[a + 1] * q[1] + quat[a + 2] * q[2] + quat[a + 3] * q[3] < 0 ? -1 : 1;
        for (let i = 0; i < 4; i++) quat[b + i] = Math.round(sign * q[i] * QUAT);
        glitches++;
      }
      this.quat = quat;
    } else this.quat = null;
    this.glitches = glitches;
  }

  /**
   * Velocity at knot `k`, data units a second: the three-point estimate where both neighbours join, else the one step
   * there is. Worked out when asked, by the two or three knots a unit is drawn from: kept for all, 12 bytes a knot.
   */
  velocity(k: number, out: Float64Array, o = 0): void {
    const { knots, times, end } = this;
    const { px, py, pz } = this.d;
    const r = knots[k];
    // The last knot of a person ends its track, so the one before is of the same.
    const before = k > 0 && !end[k - 1];
    const after = !end[k];
    let w0 = 0;
    let w1 = 0;
    let r0 = r;
    let r2 = r;
    if (before) {
      r0 = knots[k - 1];
      w0 = 1 / (times[k] - times[k - 1]);
    }
    if (after) {
      r2 = knots[k + 1];
      w1 = 1 / (times[k + 1] - times[k]);
    }
    if (before && after) {
      const h0 = times[k] - times[k - 1];
      const h1 = times[k + 1] - times[k];
      w0 *= h1 / (h0 + h1);
      w1 *= h0 / (h0 + h1);
    }
    out[o] = (px[r] - px[r0]) * w0 + (px[r2] - px[r]) * w1;
    out[o + 1] = (py[r] - py[r0]) * w0 + (py[r2] - py[r]) * w1;
    out[o + 2] = (pz[r] - pz[r0]) * w0 + (pz[r2] - pz[r]) * w1;
  }

  /** The person's track in the match (`start`); -1 when they have none there. In no match in particular: their own. */
  trackIn(p: number, match: number): number {
    const more = this.more;
    if (!more || match === ANY_MATCH || more.home[p] === match) return p;
    return more.at.get(p + Math.max(1, this.d.personLabels.length) * match) ?? -1;
  }

  /** The track a row is on. */
  trackOfRow(row: number): number {
    const p = this.d.personId![row];
    return this.more ? this.trackIn(p, matchOfRow(this.d, row)) : p;
  }

  /** The track's last knot at or before `t`, or -1 when it has none yet. */
  knotAt(p: number, t: number): number {
    let lo = this.start[p];
    let hi = this.start[p + 1];
    if (lo >= hi || this.times[lo] > t) return -1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.times[mid] <= t) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  /**
   * How much of the thing on track `p` shows at `t`: 1, less once an update is late
   * across a gap in its samples, 0 while it is hidden in one (`data/gaps.ts`).
   */
  fadeAt(p: number, t: number, fogOff = false): number {
    if (fogOff) return 1;
    const k = this.unseenKnot(p, t);
    if (k < 0) return 1;
    const before = k > this.start[p] && !this.end[k - 1] ? this.times[k] - this.times[k - 1] : NaN;
    // Nothing more of them because they died: the body lies there a while (`data/bodies.ts`).
    this.bodies ??= bodiesSoon(this.d);
    return Math.max(gapFade(t - this.times[k], before), this.bodies ? bodyAt(this.bodies, this.who[p], t, matchOfRow(this.d, this.knots[k])) : 0);
  }

  /**
   * The knot the thing on track `p` was last seen at, when at `t` it is out of sight: in a gap in its samples, or past its
   * last position while the recording still heard of it after (`heard`); -1 when it is not out of sight.
   */
  unseenKnot(p: number, t: number): number {
    const k = this.knotAt(p, t);
    if (k < 0) return -1;
    if (this.gapCount && this.gap[k]) return k;
    const last = this.start[p + 1] - 1;
    if (k === last && this.heard && this.heard[p] > this.times[k] + GAP_MIN_S && t > this.times[k]) return k;
    return -1;
  }

  /**
   * Where person `p` is at `t`, on the curve, and how it is turned; false when
   * it has no knot by then, or (with `session` >= 0) its knot is another
   * session's. `match` where no session is meant but the match is known.
   */
  at(p: number, t: number, session: number, out: MotionSample, match = this.more ? matchOfSession(this.d, session) : ANY_MATCH): boolean {
    const i = this.trackIn(p, match);
    const k = i < 0 ? -1 : this.knotAt(i, t);
    if (k < 0) return false;
    const d = this.d;
    if (session >= 0 && d.sessionId && d.sessionId[this.knots[k]] !== session) return false;
    this.evaluate(k, t, out);
    return true;
  }

  /** The curve at `t` from knot `k` (held at `k` when the curve does not go on). */
  evaluate(k: number, t: number, out: MotionSample): void {
    const { px, py, pz } = this.d;
    const r0 = this.knots[k];
    const vel = VEL;
    this.velocity(k, vel);
    if (this.end[k] || t <= this.times[k]) {
      out.x = px[r0];
      out.y = py[r0];
      out.z = pz[r0];
      out.vx = vel[0];
      out.vy = vel[1];
      out.vz = vel[2];
      this.attitude(k, k, 0, out);
      return;
    }
    const r1 = this.knots[k + 1];
    const h = this.times[k + 1] - this.times[k];
    const s = Math.min(1, (t - this.times[k]) / h);
    const cx = px[r1] - px[r0];
    const cy = py[r1] - py[r0];
    const cz = pz[r1] - pz[r0];
    const chord = length3(cx, cy, cz);
    // Tangents, in units of the step, held to 1.5 chords.
    this.velocity(k + 1, vel, 3);
    let m0x = vel[0] * h;
    let m0y = vel[1] * h;
    let m0z = vel[2] * h;
    let m1x = vel[3] * h;
    let m1y = vel[4] * h;
    let m1z = vel[5] * h;
    const l0 = length3(m0x, m0y, m0z);
    const l1 = length3(m1x, m1y, m1z);
    const cap = 1.5 * chord;
    if (l0 > cap) {
      const f = cap / l0;
      m0x *= f;
      m0y *= f;
      m0z *= f;
    }
    if (l1 > cap) {
      const f = cap / l1;
      m1x *= f;
      m1y *= f;
      m1z *= f;
    }
    const s2 = s * s;
    const s3 = s2 * s;
    const h00 = 2 * s3 - 3 * s2 + 1;
    const h10 = s3 - 2 * s2 + s;
    const h01 = -2 * s3 + 3 * s2;
    const h11 = s3 - s2;
    out.x = h00 * px[r0] + h10 * m0x + h01 * px[r1] + h11 * m1x;
    out.y = h00 * py[r0] + h10 * m0y + h01 * py[r1] + h11 * m1y;
    out.z = h00 * pz[r0] + h10 * m0z + h01 * pz[r1] + h11 * m1z;
    const d00 = 6 * s2 - 6 * s;
    const d10 = 3 * s2 - 4 * s + 1;
    const d11 = 3 * s2 - 2 * s;
    out.vx = (d00 * -cx + d10 * m0x + d11 * m1x) / h;
    out.vy = (d00 * -cy + d10 * m0y + d11 * m1y) / h;
    out.vz = (d00 * -cz + d10 * m0z + d11 * m1z) / h;
    this.attitude(k, k + 1, s, out);
  }

  /**
   * The curve of track `p` from `from` to `to`, as points `step` seconds or
   * less apart and on every kept sample, in time order - fewer where the curve runs straight between two
   * samples (`bends`), as a line drawn through them is the same; `emit` returns false
   * to stop. A break in the track (another session, a gap the track does not
   * cross) starts a new piece: `emit`'s `join` is false for its first point.
   */
  trail(p: number, from: number, to: number, step: number, out: MotionSample, emit: (s: MotionSample, t: number, join: boolean) => boolean): void {
    const a = this.start[p];
    const b = this.start[p + 1];
    if (a >= b || to < this.times[a]) return;
    let k = this.knotAt(p, from);
    let t = from;
    if (k < 0) {
      k = a;
      t = this.times[a];
    }
    let join = false;
    while (k < b && t <= to) {
      if (this.end[k]) {
        // The track does not go on from here: its last point, if a piece did not just end on it.
        if (!join) {
          this.evaluate(k, this.times[k], out);
          if (!emit(out, this.times[k], false)) return;
        }
        join = false;
        k++;
        if (k < b) t = this.times[k];
        continue;
      }
      const t1 = Math.min(to, this.times[k + 1]);
      const n = Math.min(32, Math.max(1, Math.ceil((t1 - t) / step)), this.bends(k));
      for (let i = 0; i <= n; i++) {
        if (i === 0 && join) continue;
        const ti = t + ((t1 - t) * i) / n;
        this.evaluate(k, ti, out);
        if (!emit(out, ti, i > 0 || join)) return;
      }
      join = true;
      if (t1 >= to) return;
      k++;
      t = this.times[k];
    }
  }

  /**
   * How many straight pieces draw the curve from knot `k` to the next within 3 cm (`TRAIL_TOLERANCE_M`). A soldier
   * standing or walking on is one piece, not 25 a second: at a few hundred units' trails the points were most of
   * the frame (Arma, 25 ms in the worst one).
   */
  bends(k: number): number {
    const { px, py, pz } = this.d;
    const vel = VEL;
    const r0 = this.knots[k];
    const r1 = this.knots[k + 1];
    const cx = px[r1] - px[r0];
    const cy = py[r1] - py[r0];
    const cz = pz[r1] - pz[r0];
    const chord = length3(cx, cy, cz);
    const tol = TRAIL_TOLERANCE_M * this.units;
    // The tangents are held to 1.5 chords (`evaluate`): the curve cannot leave it further than this.
    if (chord * 2.5 <= tol) return 1;
    const h = this.times[k + 1] - this.times[k];
    let off = 0;
    this.velocity(k, vel);
    this.velocity(k + 1, vel, 3);
    for (let o = 0; o <= 3; o += 3) {
      const x = vel[o] * h;
      const y = vel[o + 1] * h;
      const z = vel[o + 2] * h;
      const l = length3(x, y, z);
      const f = l > 1.5 * chord ? (1.5 * chord) / l : 1;
      const along = ((x * cx + y * cy + z * cz) * f) / chord;
      const side = Math.sqrt(Math.max(0, l * f * l * f - along * along));
      // Setting off backwards counts whole: the piece would cut the turn off.
      off += along < 0 ? side + chord - along : side;
    }
    // A chord of a curve is off it by an eighth of its second derivative, here at most four times `off`.
    return Math.max(1, Math.ceil(Math.sqrt(off / (2 * tol))));
  }

  private attitude(a: number, b: number, s: number, out: MotionSample): void {
    const q = this.quat;
    if (!q) {
      out.hasAttitude = false;
      return;
    }
    out.hasAttitude = true;
    slerp(q, a * 4, b * 4, s, out.q);
  }
}

/**
 * +1 when the data's roll is right wing down, -1 when it counts the other way:
 * in samples that are clearly turning, at speed, with a clear bank, whether the
 * bank is into the turn. Too few such samples: +1.
 */
function* rollSignOf(m: MotionModel, roll: RowValue): Generator<void, number, void> {
  const { knots, end } = m;
  const v = new Float64Array(9);
  const fast = 40 * m.units;
  let agree = 0;
  let n = 0;
  for (let k = 1; k + 1 < knots.length; k++) {
    // A step at a time: millions of knots in one went 10 ms over a frame's slice.
    if ((k & (ROWS_A_STEP - 1)) === 0) yield;
    if (end[k - 1] || end[k]) continue;
    const r = knots[k];
    const rl = roll(r);
    if (!(Math.abs(rl) > 25 && Math.abs(rl) < 85)) continue;
    m.velocity(k, v);
    const vx = v[0];
    const vz = v[2];
    const sp = length2(vx, vz);
    if (sp < fast) continue;
    // Turn rate from the velocities either side: + is clockwise seen from above, the right-hand turn in this world.
    m.velocity(k - 1, v, 3);
    m.velocity(k + 1, v, 6);
    const ax = v[3];
    const az = v[5];
    const bx = v[6];
    const bz = v[8];
    const dt = m.times[k + 1] - m.times[k - 1];
    const turn = Math.atan2(ax * bz - az * bx, ax * bx + az * bz);
    // With forward (sin y, -cos y) and right (cos y, sin y), a right turn makes a.x b.z - a.z b.x positive.
    const rate = (turn / dt) * (180 / Math.PI);
    if (Math.abs(rate) < 6) continue;
    n++;
    if (Math.sign(rate) === Math.sign(rl)) agree++;
  }
  return n >= 40 && agree / n < 0.3 ? -1 : 1;
}

/** The rotation taking the figure frame (x forward, y up, z right) to `fr`, as x y z w. */
export function quatOfFrame(fr: Frame3, out: [number, number, number, number]): void {
  // Columns: local x -> f, local y -> u, local z -> r.
  const m00 = fr.f[0], m01 = fr.u[0], m02 = fr.r[0];
  const m10 = fr.f[1], m11 = fr.u[1], m12 = fr.r[1];
  const m20 = fr.f[2], m21 = fr.u[2], m22 = fr.r[2];
  const tr = m00 + m11 + m22;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    out[3] = 0.25 * s;
    out[0] = (m21 - m12) / s;
    out[1] = (m02 - m20) / s;
    out[2] = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    out[3] = (m21 - m12) / s;
    out[0] = 0.25 * s;
    out[1] = (m01 + m10) / s;
    out[2] = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    out[3] = (m02 - m20) / s;
    out[0] = (m01 + m10) / s;
    out[1] = 0.25 * s;
    out[2] = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    out[3] = (m10 - m01) / s;
    out[0] = (m02 + m20) / s;
    out[1] = (m12 + m21) / s;
    out[2] = 0.25 * s;
  }
}

/** Rotates `v` by the quaternion `q`. */
export function rotate(q: ArrayLike<number>, v: Vec3): Vec3 {
  const [x, y, z, w] = [q[0], q[1], q[2], q[3]];
  // t = 2 q.xyz x v; v' = v + w t + q.xyz x t
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

/** The frame a quaternion turns the figure frame into, at `o`. */
export function frameOfQuat(q: ArrayLike<number>, o: Vec3): Frame3 {
  return { o, f: rotate(q, [1, 0, 0]), u: rotate(q, [0, 1, 0]), r: rotate(q, [0, 0, 1]) };
}

/** Shortest-arc slerp between quaternions at offsets `a` and `b` of `q` (times `QUAT`). */
function slerp(q: ArrayLike<number>, a: number, b: number, s: number, out: [number, number, number, number]): void {
  let bx = q[b], by = q[b + 1], bz = q[b + 2], bw = q[b + 3];
  const ax = q[a], ay = q[a + 1], az = q[a + 2], aw = q[a + 3];
  let cos = (ax * bx + ay * by + az * bz + aw * bw) / (QUAT * QUAT);
  if (cos < 0) {
    cos = -cos;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  let k0: number;
  let k1: number;
  if (s <= 0 || a === b) {
    k0 = 1;
    k1 = 0;
  } else if (cos > 0.9995) {
    k0 = 1 - s;
    k1 = s;
  } else {
    const th = Math.acos(cos);
    const sn = Math.sin(th);
    k0 = Math.sin((1 - s) * th) / sn;
    k1 = Math.sin(s * th) / sn;
  }
  const x = ax * k0 + bx * k1;
  const y = ay * k0 + by * k1;
  const z = az * k0 + bz * k1;
  const w = aw * k0 + bw * k1;
  const l = length4(x, y, z, w) || 1;
  out[0] = x / l;
  out[1] = y / l;
  out[2] = z / l;
  out[3] = w / l;
}

/**
 * Turns `q` by the least rotation that puts its forward axis along `dir`
 * (a unit vector), keeping its roll about it.
 */
export function alignNose(q: [number, number, number, number], dir: Vec3, weight: number): void {
  if (weight <= 0) return;
  const f = rotate(q, [1, 0, 0]);
  const c = f[0] * dir[0] + f[1] * dir[1] + f[2] * dir[2];
  // Axis f x dir, angle acos(c), scaled by the weight.
  let ax = f[1] * dir[2] - f[2] * dir[1];
  let ay = f[2] * dir[0] - f[0] * dir[2];
  let az = f[0] * dir[1] - f[1] * dir[0];
  const sn = length3(ax, ay, az);
  if (sn < 1e-6) return;
  ax /= sn;
  ay /= sn;
  az /= sn;
  const angle = Math.atan2(sn, c) * Math.min(1, weight);
  const h = angle / 2;
  const s = Math.sin(h);
  const rx = ax * s, ry = ay * s, rz = az * s, rw = Math.cos(h);
  // r * q
  const [qx, qy, qz, qw] = q;
  q[0] = rw * qx + rx * qw + ry * qz - rz * qy;
  q[1] = rw * qy - rx * qz + ry * qw + rz * qx;
  q[2] = rw * qz + rx * qy - ry * qx + rz * qw;
  q[3] = rw * qw - rx * qx - ry * qy - rz * qz;
}

/** The weight a speed (data units a second) gives the velocity over the data's heading: 0 below 25 m/s, 1 above 40. */
export function noseWeight(speed: number, units: number): number {
  const v = speed / units;
  if (v <= 25) return 0;
  if (v >= 40) return 1;
  const x = (v - 25) / 15;
  return x * x * (3 - 2 * x);
}

/**
 * Puts the cursor's live boxes on their curves: rewrites each box's position,
 * heading and pitch (x, y, z, ..., yaw, pitch in the cube layout) and keeps
 * its attitude in `poses` (x y z w a box, `posed` 1 where it has one) for the
 * figures. A box the model has nothing for keeps the cursor's straight line.
 */
export class MotionRefiner {
  poses = new Float32Array(0);
  posed = new Uint8Array(0);
  /**
   * Each box's position as the model placed it, x y z in double precision.
   *
   * The cube layout is 32-bit, which steps by 6 cm a few hundred kilometres
   * from the origin - a theatre's distance - and the figures drawn from it shook
   * by as much every frame. Read from here they keep every digit; boxes the
   * model has nothing for carry their cube's own position.
   */
  exact = new Float64Array(0);
  /** How many boxes are left after the last refine. */
  count = 0;
  private readonly s = emptySample();

  /**
   * `nose(row)` says whether the box's thing turns its nose onto its flight when fast (`noseOnFlight`, by what
   * it is); without it every fast box does.
   */
  refine(d: Dataset, cubes: Float32Array, stride: number, count: number, rows: Int32Array, t: number, session: number, nose?: (row: number) => boolean, fogOff = false): MotionModel | null {
    if (this.posed.length < count) {
      this.poses = new Float32Array(Math.max(count, 64) * 4);
      this.posed = new Uint8Array(Math.max(count, 64));
      this.exact = new Float64Array(Math.max(count, 64) * 3);
    }
    this.posed.fill(0, 0, count);
    this.count = count;
    const m = MotionModel.of(d, session);
    if (!m || !d.personId) return m;
    const s = this.s;
    // A "track" with no position of its own - a converter's row of moments (explosions, flak) under one
    // empty name - is not a thing that moves: its box is left out.
    let w = 0;
    for (let r = 0; r < count; r++) {
      const row = rows[r];
      const p = row >= 0 ? m.trackOfRow(row) : -1;
      if (p >= 0 && m.hasEvents && m.start[p] === m.start[p + 1]) continue;
      // Not seen yet: its rows so far are what it fired and where that struck (a World of Warships ship out of
      // sight fires on the recording player), never where it is. Left out until its first position.
      if (p >= 0 && m.hasEvents && t < m.times[m.start[p]]) continue;
      // Over and gone on as another track of the same unit.
      if (p >= 0 && t >= m.next[p]) continue;
      // Out of sight - in a gap in its samples, or past its last position while still heard of - once faded out
      // (`data/gaps.ts`); with the fog off, held where it was last seen.
      if (p >= 0 && !fogOff && m.fadeAt(p, t) <= 0) continue;
      if (w !== r) {
        cubes.copyWithin(w * stride, r * stride, r * stride + stride);
        rows[w] = row;
      }
      w++;
    }
    count = w;
    this.count = w;
    for (let i = 0; i < count; i++) {
      this.exact[i * 3] = cubes[i * stride];
      this.exact[i * 3 + 1] = cubes[i * stride + 1];
      this.exact[i * 3 + 2] = cubes[i * stride + 2];
    }
    for (let i = 0; i < count; i++) {
      const row = rows[i];
      if (row < 0) continue;
      const p = d.personId[row];
      if (d.personShared && d.personShared[p]) continue;
      if (!m.at(p, t, session, s, matchOfRow(d, row))) continue;
      const c = i * stride;
      cubes[c] = s.x;
      cubes[c + 1] = s.y;
      cubes[c + 2] = s.z;
      this.exact[i * 3] = s.x;
      this.exact[i * 3 + 1] = s.y;
      this.exact[i * 3 + 2] = s.z;
      const speed = length3(s.vx, s.vy, s.vz);
      if (s.hasAttitude) {
        const w = !nose || nose(row) ? noseWeight(speed, m.units) : 0;
        if (w > 0) alignNose(s.q, [s.vx / speed, s.vy / speed, s.vz / speed], w);
        this.poses.set(s.q, i * 4);
        this.posed[i] = 1;
        const f = rotate(s.q, [1, 0, 0]);
        cubes[c + 6] = Math.atan2(f[0], -f[2]);
        cubes[c + 7] = Math.asin(Math.max(-1, Math.min(1, f[1])));
      } else if (!d.yaw && speed > 0.2 * m.units) {
        // No heading in the data: the way the curve goes.
        cubes[c + 6] = Math.atan2(s.vx, -s.vz);
        cubes[c + 7] = speed > 25 * m.units ? Math.asin(Math.max(-1, Math.min(1, s.vy / speed))) : 0;
      }
    }
    return m;
  }
}
