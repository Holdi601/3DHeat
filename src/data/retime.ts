/**
 * A track's sample times evened out where the recording stamped them late or
 * early, and the positions say so.
 *
 * Some recordings stamp a sample with when it arrived, not when it was true: a
 * World of Warships replay's position packets come bunched (0.30 s with none,
 * then two 0.02 s apart) while the ship's steps along the water stay even. A
 * curve through those times has the unit stop and sprint a few times a
 * second: steps the eye sees at the packets' rate. Here each sample's time is
 * worked out afresh from its neighbours (up to `RETIME_SIDE` each side, never
 * across a step of `RETIME_BREAK_S` or more, a gap): the time its distance
 * along the track would have at their pace, a straight line through their
 * times against their distance along. It is taken only where
 *
 * - the neighbours themselves sit on that line (their scatter below
 *   `RETIME_FIT` of their usual step, the one furthest off left out once),
 *   so a unit that speeds up, slows down or stops keeps its own times;
 * - the unit moved between them (`RETIME_MOVING`, metres a step), so one
 *   standing still keeps its own, in even steps (`RETIME_PACE`: sampled at a
 *   steady rate at a steady pace; bunched stamps leave the steps even);
 * - it is off by `RETIME_LEAST` of the usual step or more (a stamp only
 *   rounded keeps its own) and by less than `RETIME_MOST`; and
 * - the times stay in order, a millisecond apart at least (the first and
 *   last sample keep theirs).
 *
 * Two passes (`RETIME_PASSES`): the second sees the first's times, so a run of
 * several bunched samples evens out too. *
 * The positions are never touched, only when the unit was at them. The CPU
 * motion model (`figures/motion.ts`) and the GPU tracks
 * (`render/gpuTracks/store.ts`, web and native) both take their knots' times
 * from here, so every engine draws the same curve.
 */

/** Neighbours each side a time is worked out from. */
export const RETIME_SIDE = 3;
/** A step this long or longer, seconds, is a gap: the neighbours stop there. */
export const RETIME_BREAK_S = 1.5;
/** The neighbours' scatter off their line, at most, times their usual step. */
export const RETIME_FIT = 0.2;
/** A sample's time moves by at most this many times the usual step. */
export const RETIME_MOST = 1.5;
/** ...and only when it is this many times the usual step off or more: times that are only rounded keep theirs. */
export const RETIME_LEAST = 0.25;
/** Metres a step the unit must cover on average between the neighbours. */
export const RETIME_MOVING = 0.05;

/** The longest step along the track among the neighbours is less than this many times the shortest (a steady pace, a steady rate). */
export const RETIME_PACE = 1.5;
/** Passes over a track: the second sees the first's times, so a run of bunched samples evens out too. */
export const RETIME_PASSES = 2;

/**
 * Writes `out[i]` (i from 0 to `n - 1`) the even time of row `rows[i]` (one
 * unit's samples, in time order); `units` data units a metre. Returns how many
 * times moved.
 */
export function retime(rows: ArrayLike<number>, n: number, time: ArrayLike<number>, px: ArrayLike<number>, py: ArrayLike<number>, pz: ArrayLike<number>, units: number, out: Float64Array): number {
  // Distance along the track at each sample.
  const s = new Float64Array(n);
  distances(rows, time, px, py, pz, s, out, 0, n);
  if (n < 2 * RETIME_SIDE + 1) return 0;
  const was = new Float64Array(n);
  for (let pass = 0; pass < RETIME_PASSES; pass++) {
    was.set(out.subarray(0, n));
    evenPass(was, s, n, RETIME_MOVING * units, out, 0, n, -Infinity);
  }
  return movedOf(rows, n, time, out);
}

/** Samples a step of `retimeSteps` works out: well under a millisecond. */
const SAMPLES_A_STEP = 1024;

/**
 * `retime` in steps, for work spread over frames: a track of a hundred thousand samples (a flight of three hours)
 * held one for 50 ms and more.
 */
export function* retimeSteps(rows: ArrayLike<number>, n: number, time: ArrayLike<number>, px: ArrayLike<number>, py: ArrayLike<number>, pz: ArrayLike<number>, units: number, out: Float64Array): Generator<void, number, void> {
  if (n <= SAMPLES_A_STEP) return retime(rows, n, time, px, py, pz, units, out);
  // Distance along the track at each sample.
  const s = new Float64Array(n);
  for (let from = 0; from < n; from += SAMPLES_A_STEP * 8) {
    distances(rows, time, px, py, pz, s, out, from, Math.min(n, from + SAMPLES_A_STEP * 8));
    yield;
  }
  const was = new Float64Array(n);
  for (let pass = 0; pass < RETIME_PASSES; pass++) {
    was.set(out.subarray(0, n));
    let last = -Infinity;
    for (let from = 0; from < n; from += SAMPLES_A_STEP) {
      last = evenPass(was, s, n, RETIME_MOVING * units, out, from, Math.min(n, from + SAMPLES_A_STEP), last);
      yield;
    }
  }
  return movedOf(rows, n, time, out);
}

/** The samples' own times into `out`, and how far along the track each is into `s`, for `from` to `to - 1`. */
function distances(rows: ArrayLike<number>, time: ArrayLike<number>, px: ArrayLike<number>, py: ArrayLike<number>, pz: ArrayLike<number>, s: Float64Array, out: Float64Array, from: number, to: number): void {
  for (let i = from; i < to; i++) {
    const b = rows[i];
    out[i] = time[b];
    if (!i) continue;
    const a = rows[i - 1];
    s[i] = s[i - 1] + Math.hypot(px[b] - px[a], py[b] - py[a], pz[b] - pz[a]);
  }
}

function movedOf(rows: ArrayLike<number>, n: number, time: ArrayLike<number>, out: Float64Array): number {
  let moved = 0;
  for (let i = 0; i < n; i++) if (out[i] !== time[rows[i]]) moved++;
  return moved;
}

/** One pass over the samples `from` to `to - 1` (`last`: the time given to the one before; returned: to the last): `out[i]` from the times `time` (by sample) and distances along `s`. */
function evenPass(time: Float64Array, s: Float64Array, n: number, moving: number, out: Float64Array, from: number, to: number, last: number): number {
  const use = new Uint8Array(2 * RETIME_SIDE + 1);
  for (let i = from; i < to; i++) {
    const own = time[i];
    let t = own;
    // The neighbours: up to RETIME_SIDE each side, not across a gap.
    let a = i, b = i;
    while (a > 0 && i - a < RETIME_SIDE && time[a] - time[a - 1] < RETIME_BREAK_S) a--;
    while (b < n - 1 && b - i < RETIME_SIDE && time[b + 1] - time[b] < RETIME_BREAK_S) b++;
    const count = b - a;
    if (i - a >= 2 && b - i >= 2) {
      const usual = (time[b] - time[a]) / count;
      // Even steps along the track (the times aside): a unit sampled at a steady rate at a steady pace. One speeding
      // up or slowing down, or sampled unevenly, keeps its times.
      let lo = Infinity, hi = 0;
      for (let k = a + 1; k <= b; k++) {
        const step = s[k] - s[k - 1];
        if (step < lo) lo = step;
        if (step > hi) hi = step;
      }
      if (usual > 0 && (s[b] - s[a]) / count > moving && lo > 0 && hi < RETIME_PACE * lo) {
        // Time against distance, a straight line through the neighbours (this sample left out), then once
        // more without the one furthest off it (one more bunched sample among them).
        for (let k = a; k <= b; k++) use[k - a] = k === i ? 0 : 1;
        let fit = line(time, s, a, b, use);
        if (fit && fit.scatter >= RETIME_FIT * usual && count >= 5) {
          use[fit.worst - a] = 0;
          fit = line(time, s, a, b, use);
        }
        if (fit && fit.slope > 0 && fit.scatter < RETIME_FIT * usual) {
          const even = fit.mt + fit.slope * (s[i] - fit.ms);
          const off = Math.abs(even - own);
          if (off >= RETIME_LEAST * usual && off < RETIME_MOST * usual) t = even;
        }
      }
    }
    // In order, a millisecond apart, and before the next sample's time; its own time where the even one would not be.
    if (!(t > last + 1e-3) || (i + 1 < n && !(t < time[i + 1] - 1e-3))) t = own;
    if (!(t > last + 1e-3)) t = last + 1e-3;
    out[i] = t;
    last = t;
  }
  return last;
}

/** The straight line of time against distance through the samples `a..b` marked in `use`: its slope, its means, the scatter off it and the furthest. */
function line(time: Float64Array, s: Float64Array, a: number, b: number, use: Uint8Array): { slope: number; ms: number; mt: number; scatter: number; worst: number } | null {
  let m = 0, ms = 0, mt = 0;
  for (let k = a; k <= b; k++) {
    if (!use[k - a]) continue;
    ms += s[k];
    mt += time[k];
    m++;
  }
  if (m < 3) return null;
  ms /= m;
  mt /= m;
  let sst = 0, sss = 0;
  for (let k = a; k <= b; k++) {
    if (!use[k - a]) continue;
    const ds = s[k] - ms;
    sst += ds * (time[k] - mt);
    sss += ds * ds;
  }
  if (!(sss > 0)) return null;
  const slope = sst / sss;
  let scatter = 0, worst = -1, far = -1;
  for (let k = a; k <= b; k++) {
    if (!use[k - a]) continue;
    const e = Math.abs(time[k] - (mt + slope * (s[k] - ms)));
    scatter += e * e;
    if (e > far) {
      far = e;
      worst = k;
    }
  }
  return { slope, ms, mt, scatter: Math.sqrt(scatter / m), worst };
}
