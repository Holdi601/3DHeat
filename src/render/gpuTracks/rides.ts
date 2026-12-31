/**
 * Who sits in what, for the units the graphics card places: every person's rides (`data/riders.ts`) with the vehicle's
 * track and the seat, behind the track table, where each track's head finds them by the playhead (`moreWords.ts`). The
 * place pass puts them where the vehicle is drawn, sitting, or leaves them out where nobody could see them - as the
 * CPU's figures do (`figures/replay.ts` `seatNow`): thousands of people stood in the roofs of their vehicles or were
 * gone from their trucks and boats (2026-12-31).
 */

import type { Dataset } from '../../state/types';
import { looksOut, rideStretches, type Riders } from '../../data/riders';
import type { SliceJob } from '../../data/slices';
import { seatHeight, seatsOf, type Shape } from '../../figures/cabin';
import { ridePlace } from '../../figures/ridePlace';
import { SEAT, sitHeight, USUAL_LEG_M, type SeatCode } from '../../figures/personRig';
import { emptyPose, ownTrack } from './evaluate';
import { lookAt, RIDE_FREE, RIDE_OPEN, RIDE_SEAT_SHIFT, RIDE_TRACKS, RIDE_U32, SOON } from './moreWords';
import { decodeKey, FLAG_PERSON, keyTime, TRACK_U32, trackFloats, type GpuTrackStore } from './store';

/** The rides in a store's `trackData`, `RIDE_U32` words each from `at` on, and what their seats are worked out from. */
export interface StoreRides {
  at: number;
  count: number;
  /** The rider's track and the vehicle's. */
  rider: Int32Array;
  vehicle: Int32Array;
  /** Which of the vehicle's places they took, counted from 0. */
  nth: Int16Array;
  /** The rider's key nearest the ride's middle, where the recording has them then; -1: they have none in it. */
  mid: Int32Array;
  /** Whether they look out of the hatch. */
  out: Uint8Array;
  /** Their own place in the vehicle, metres ahead and right; NaN where the recording has none. */
  own: Float32Array;
}

/** What a vehicle's track is drawn as at a second: its shape and its class in words; null while its model is not here, and for a person. */
export type ShapeOfTrack = (track: number, t: number) => { shape: Shape; cls: string } | null;

/**
 * The rides of the people of `s` as the words to go into its table at `at`, a person's together and in time order.
 * Null: nobody rides. Where they sit is still to be worked out (`ownPlaces`, `seatRides`).
 * `outAt`: whether a track's person looks out of the hatch at a second, for a store whose keys know no rows.
 */
export function* ridesSteps(d: Dataset, s: GpuTrackStore, riders: Riders | null, at: number, outAt?: ((track: number, t: number) => boolean) | null): SliceJob<{ words: Uint32Array; rides: StoreRides } | null> {
  if (!riders?.byRider.size || !d.time) return null;
  const outOf = s.keyRow ? looksOut(d) : null;
  const found: { i: number; v: number; nth: number; mid: number; seat: SeatCode; moves: boolean; t0: number; t1: number }[] = [];
  let since = 0;
  for (let i = 0; i < Math.min(s.extraFrom ?? s.tracks, RIDE_TRACKS); i++) {
    const o = i * TRACK_U32;
    const rides = s.trackData[o + 5] & FLAG_PERSON ? riders.byRider.get(s.personOf[i]) : undefined;
    if (!rides) continue;
    if ((since += rides.length) > 0x400) {
      since = 0;
      yield;
    }
    const from = found.length;
    for (const x of rides) {
      if (!x.key) continue;
      for (const y of rideStretches(riders, x)) {
        const v = s.trackOf[y.carrier] ?? -1;
        if (v >= 0 && v < RIDE_TRACKS) found.push({ i, v, nth: y.nth, mid: midKey(s, o, y.t0, y.t1), seat: SEAT[x.seat || 'any'], moves: x.moves, t0: y.t0, t1: y.t1 });
      }
    }
    if (found.length - from > 1) for (const [k, x] of found.slice(from).sort((a, b) => a.t0 - b.t0).entries()) found[from + k] = x;
  }
  const count = found.length;
  if (!count) return null;
  const words = new Uint32Array(count * RIDE_U32);
  const f32 = new Float32Array(words.buffer);
  for (let n = 0; n < count; n++) {
    const x = found[n];
    words[n * RIDE_U32] = (x.v | (x.seat << RIDE_SEAT_SHIFT)) >>> 0;
    f32[n * RIDE_U32 + 4] = x.t0;
    // Not before its end where that is rounded down: at a recording's last moment they would stand up.
    f32[n * RIDE_U32 + 5] = x.t1 + SOON;
  }
  const rides: StoreRides = {
    at,
    count,
    rider: Int32Array.from(found, (x) => x.i),
    vehicle: Int32Array.from(found, (x) => x.v),
    nth: Int16Array.from(found, (x) => Math.min(x.nth, 0x7fff)),
    mid: Int32Array.from(found, (x) => x.mid),
    out: Uint8Array.from(found, (x) => (outAt?.(x.i, (x.t0 + x.t1) / 2) || (x.mid >= 0 && outOf?.(s.keyRow![x.mid])) ? 1 : 0)),
    // A file without seats has the places of its riders of another moment than their vehicle's (Arma 3).
    own: Float32Array.from({ length: count * 2 }, (_, k) => (riders.seats && found[k >> 1].moves ? 0 : NaN)),
  };
  return { words, rides };
}

/** The key of the track at `o` nearest the middle of `t0` to `t1`, -1 where none is in it. */
function midKey(s: GpuTrackStore, o: number, t0: number, t1: number): number {
  const first = s.trackData[o];
  const t = (t0 + t1) / 2;
  let lo = first - 1;
  let hi = first + s.trackData[o + 1];
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (keyTime(s, o, m) <= t) lo = m;
    else hi = m;
  }
  let best = -1;
  let off = (t1 - t0) / 2 + SOON;
  for (const k of [lo, lo + 1])
    if (k >= first && k < first + s.trackData[o + 1] && Math.abs(keyTime(s, o, k) - t) <= off) {
      best = k;
      off = Math.abs(keyTime(s, o, k) - t);
    }
  return best;
}

/** Metres keys may be left out by for a rider's own key to say their place in the vehicle. */
const SEEN_TOLERANCE = 0.25;

/** The riders' own places in their vehicles where the recording has them (`StoreRides.own` not NaN), by the tracks of `s` as they are. */
export function* ownPlaces(s: GpuTrackStore, r: StoreRides): SliceJob<void> {
  const pose = emptyPose();
  const me = [0, 0, 0, 0];
  for (let n = 0; n < r.count; n++) {
    if ((n & 1023) === 1023) yield;
    if (Number.isNaN(r.own[n * 2])) continue;
    // Keys left out along the way: the one there is says too little of a place in a vehicle.
    const k = s.keyRow || s.tolerance <= SEEN_TOLERANCE ? r.mid[n] : -1;
    if (k < 0 || !ownTrack(s, r.vehicle[n], keyTime(s, r.rider[n] * TRACK_U32, k), Infinity, pose)) {
      r.own[n * 2] = r.own[n * 2 + 1] = NaN;
      continue;
    }
    decodeKey(s, r.rider[n] * TRACK_U32, k, me);
    const { f, u } = pose;
    const x = (me[0] - pose.x) / s.units;
    const y = (me[1] - pose.y) / s.units;
    const z = (me[2] - pose.z) / s.units;
    r.own[n * 2] = x * f[0] + y * f[1] + z * f[2];
    r.own[n * 2 + 1] = x * (f[1] * u[2] - f[2] * u[1]) + y * (f[2] * u[0] - f[0] * u[2]) + z * (f[0] * u[1] - f[1] * u[0]);
  }
}

const place: [number, number] = [0, 0];
const ownAt = [0, 0, 0];

/** Every ride's seat into `trackData`, by the vehicles' figures as they are here now (`figures/replay.ts` `seatNow`); `free`: whether the rider's hands can let go of what they hold. */
export function* seatRides(trackData: Uint32Array, r: StoreRides, shapeOf: ShapeOfTrack, free: (track: number) => boolean): SliceJob<void> {
  const f32 = new Float32Array(trackData.buffer, trackData.byteOffset, trackData.length);
  for (let n = 0; n < r.count; n++) {
    if ((n & 255) === 255) yield;
    const o = r.at + n * RIDE_U32;
    trackData[o] = (trackData[o] & ~(RIDE_OPEN | RIDE_FREE)) >>> 0;
    const s = shapeOf(r.vehicle[n], (f32[o + 4] + f32[o + 5]) / 2);
    if (!s) continue;
    const { shape: t, cls } = s;
    const has = Number.isFinite(r.own[n * 2]);
    ownAt[0] = r.own[n * 2];
    ownAt[2] = r.own[n * 2 + 1];
    if (!ridePlace({ o: [0, 0, 0], f: [1, 0, 0], r: [0, 0, 1], min: t.min, max: t.max, scale: 1 }, has ? ownAt : null, r.nth[n], seatsOf(t, cls), place)) continue;
    const out = r.out[n] === 1;
    const seat = out ? SEAT.gunner : (((trackData[o] >>> RIDE_SEAT_SHIFT) & 7) as SeatCode);
    const up = seatHeight(t, cls, place[0], place[1], sitHeight(seat, USUAL_LEG_M), out);
    if (up === null) continue;
    f32[o + 1] = place[0];
    f32[o + 2] = up;
    f32[o + 3] = place[1];
    trackData[o] = ((trackData[o] & ~(7 << RIDE_SEAT_SHIFT)) | (seat << RIDE_SEAT_SHIFT) | RIDE_OPEN | (free(r.rider[n]) ? RIDE_FREE : 0)) >>> 0;
  }
}

/** The people who sit where nobody sees them at `t`, by the person whose track the vehicle is, and the other way (`FigureReplay.inside`). */
export function ridersInsideAt(s: GpuTrackStore, t: number): { inside: Map<number, number[]>; insideOf: Map<number, number> } {
  const inside = new Map<number, number[]>();
  const insideOf = new Map<number, number>();
  const r = s.rides;
  if (r) {
    const f32 = trackFloats(s.trackData);
    for (let n = 0; n < r.count; n++) {
      const o = r.at + n * RIDE_U32;
      if (s.trackData[o] & RIDE_OPEN || f32[o + 4] > t || f32[o + 5] < t) continue;
      // Who drives it is on foot (or it is somebody's name only): nobody is in anything.
      if (s.trackData[lookAt(s.trackData, f32, s.tracks, r.vehicle[n], t) + 5] & FLAG_PERSON) continue;
      const p = s.personOf[r.rider[n]];
      const v = s.personOf[r.vehicle[n]];
      if (insideOf.has(p)) continue;
      insideOf.set(p, v);
      const l = inside.get(v);
      if (l) l.push(p);
      else inside.set(v, [p]);
    }
  }
  return { inside, insideOf };
}
