/**
 * Who sits in what, for the units the graphics card places: every person's rides (`data/riders.ts`) with the vehicle's
 * track and the seat, behind the track table, and each key in one told so (`rideWords.ts`). The place pass puts them
 * where the vehicle is drawn, sitting, or leaves them out where nobody could see them - as the CPU's figures do
 * (`figures/replay.ts` `seatNow`): thousands of people stood in the roofs of their vehicles or were gone from their
 * trucks and boats (2026-12-31).
 */

import type { Dataset } from '../../state/types';
import { looksOut, rideStretches, type Riders } from '../../data/riders';
import type { SliceJob } from '../../data/slices';
import { seatHeight, seatsOf, type Shape } from '../../figures/cabin';
import { ridePlace } from '../../figures/ridePlace';
import { SEAT, sitHeight, USUAL_LEG_M, type SeatCode } from '../../figures/personRig';
import { emptyPose, ownTrack } from './evaluate';
import { aboardWord, RIDE_FREE, RIDE_MORE, RIDE_OPEN, RIDE_PLACES, RIDE_SEAT_SHIFT, RIDE_TRACKS, RIDE_U32 } from './rideWords';
import { FLAG_PERSON, keyTime, TRACK_U32, trackFloats, type GpuTrackStore } from './store';

/** The rides in a store's `trackData`, `RIDE_U32` words each from `at` on, and what their seats are worked out from. */
export interface StoreRides {
  at: number;
  count: number;
  /** The rider's track and the vehicle's. */
  rider: Int32Array;
  vehicle: Int32Array;
  /** Which of the vehicle's places they took, counted from 0. */
  nth: Int16Array;
  /** Whether they look out of the hatch. */
  out: Uint8Array;
  /** Their own place in the vehicle, metres ahead and right; NaN where the recording has none. */
  own: Float32Array;
}

/** What a vehicle's track is drawn as: its shape and its class in words; null while its model is not here, and for a person. */
export type ShapeOfTrack = (track: number) => { shape: Shape; cls: string } | null;

/** A key this near a ride's end is at it (the keys' times are rounded). */
const SOON = 2e-3;

/**
 * The rides of the people of `s` as the words to go behind its `trackData`, and their keys' words in `keysAim` naming
 * them. Null: nobody rides. The seats are still to be worked out (`seatRides`).
 */
export function* ridesSteps(d: Dataset, s: GpuTrackStore, riders: Riders | null): SliceJob<{ words: Uint32Array; rides: StoreRides } | null> {
  const aim = s.keysAim;
  if (!riders?.byRider.size || !aim || !s.keyRow || !d.time) return null;
  const outOf = looksOut(d);
  const session = d.sessionId ?? null;
  const rider: number[] = [];
  const vehicle: number[] = [];
  const nth: number[] = [];
  const out: number[] = [];
  const own: number[] = [];
  /** Six words a ride (`RIDE_U32`) without the seat, and two a key that says more than "until the next". */
  const rideWords: number[] = [];
  const spans: number[] = [];
  const heads: number[] = [];
  const named: { key: number; head: number }[] = [];
  const pose = emptyPose();
  let since = 0;
  for (let i = 0; i < (s.extraFrom ?? s.tracks); i++) {
    const o = i * TRACK_U32;
    const rides = s.trackData[o + 5] & FLAG_PERSON ? riders.byRider.get(s.personOf[i]) : undefined;
    if (!rides || i >= RIDE_TRACKS) continue;
    const first = s.trackData[o];
    const end = first + s.trackData[o + 1];
    const sessions = [...new Set(rides.map((x) => x.session))];
    for (const ses of sessions) {
      const mine: { t0: number; t1: number; carrier: number; nth: number; seat: SeatCode; moves: boolean }[] = [];
      for (const x of rides) if (x.session === ses && x.key) for (const y of rideStretches(riders, x)) if ((s.trackOf[y.carrier] ?? -1) >= 0) mine.push({ ...y, seat: SEAT[x.seat || 'any'], moves: x.moves });
      if (!mine.length) continue;
      const from = rider.length;
      for (let j = 0; j < mine.length; j++) {
        const x = mine[j];
        const v = s.trackOf[x.carrier];
        rider.push(i);
        vehicle.push(v);
        nth.push(Math.min(x.nth, 0x7fff));
        out.push(0);
        own.push(NaN, NaN);
        rideWords.push(((v % RIDE_TRACKS) | (x.seat << RIDE_SEAT_SHIFT) | (j < mine.length - 1 ? RIDE_MORE : 0)) >>> 0);
        spans.push(x.t0, x.t1);
      }
      let j = 0;
      /** The ride looked at, its key nearest its middle and how far off that is: where the recording has them then. */
      const middle = new Map<number, { key: number; off: number }>();
      const plain = new Map<number, number>();
      for (let k = first; k < end; k++) {
        if ((++since & 0x1fff) === 0) yield;
        const row = s.keyRow[k];
        if (session && session[row] !== ses) continue;
        const t = keyTime(s, o, k);
        const last = k === end - 1;
        while (j < mine.length && !(mine[j].t1 > t + SOON || (last && mine[j].t0 <= t + SOON && mine[j].t1 >= t - SOON))) j++;
        if (j >= mine.length) break;
        const next = last ? Infinity : keyTime(s, o, k + 1);
        const x = mine[j];
        if (x.t0 >= next) continue;
        if (x.t0 <= t + SOON) {
          const off = Math.abs(t - (x.t0 + x.t1) / 2);
          const m = middle.get(j);
          if (!m || off < m.off) middle.set(j, { key: k, off });
        }
        // The whole way to the next key: every such key of a ride names the same two words.
        const whole = x.t0 <= t + SOON && x.t1 + SOON >= next;
        let head = whole ? plain.get(j) : undefined;
        if (head === undefined) {
          head = heads.length;
          heads.push(whole ? 0 : aim[k], from + j);
          if (whole) plain.set(j, head);
        }
        named.push({ key: k, head });
      }
      for (const [n, m] of middle) {
        const row = s.keyRow[m.key];
        if (outOf?.(row)) out[from + n] = 1;
        // A file without seats has the places of its riders of another moment than their vehicle's (Arma 3).
        if (!riders.seats || !mine[n].moves || !ownTrack(s, vehicle[from + n], keyTime(s, o, m.key), Infinity, pose)) continue;
        const { f, u } = pose;
        const x = (d.px[row] - pose.x) / s.units;
        const y = (d.py[row] - pose.y) / s.units;
        const z = (d.pz[row] - pose.z) / s.units;
        own[(from + n) * 2] = x * f[0] + y * f[1] + z * f[2];
        own[(from + n) * 2 + 1] = x * (f[1] * u[2] - f[2] * u[1]) + y * (f[2] * u[0] - f[0] * u[2]) + z * (f[0] * u[1] - f[1] * u[0]);
      }
    }
  }
  const count = rider.length;
  if (!count) return null;
  const at = s.trackData.length;
  const words = new Uint32Array(count * RIDE_U32 + heads.length);
  const f32 = new Float32Array(words.buffer);
  for (let n = 0; n < count; n++) {
    words[n * RIDE_U32] = rideWords[n];
    f32[n * RIDE_U32 + 4] = spans[n * 2];
    // Not before its end where that is rounded down: at a recording's last moment they would stand up.
    f32[n * RIDE_U32 + 5] = spans[n * 2 + 1] + SOON;
  }
  const headAt = count * RIDE_U32;
  for (let h = 0; h < heads.length; h += 2) {
    words[headAt + h] = heads[h];
    words[headAt + h + 1] = at + heads[h + 1] * RIDE_U32;
  }
  for (let n = 0; n < named.length; n++) {
    if ((n & 0xffff) === 0xffff) yield;
    const place = at + headAt + named[n].head;
    aim[named[n].key] = aboardWord(place < RIDE_PLACES ? place : 0);
  }
  return { words, rides: { at, count, rider: Int32Array.from(rider), vehicle: Int32Array.from(vehicle), nth: Int16Array.from(nth), out: Uint8Array.from(out), own: Float32Array.from(own) } };
}

const place: [number, number] = [0, 0];
const ownAt = [0, 0, 0];

/** Every ride's seat into `trackData`, by the vehicles' figures as they are here now (`figures/replay.ts` `seatNow`); `free`: whether the rider's hands can let go of what they hold. */
export function* seatRides(trackData: Uint32Array, r: StoreRides, shapeOf: ShapeOfTrack, free: (track: number) => boolean): SliceJob<void> {
  const f32 = new Float32Array(trackData.buffer, trackData.byteOffset, trackData.length);
  const shapes = new Map<number, ReturnType<ShapeOfTrack>>();
  for (let n = 0; n < r.count; n++) {
    if ((n & 255) === 255) yield;
    const o = r.at + n * RIDE_U32;
    trackData[o] = (trackData[o] & ~(RIDE_OPEN | RIDE_FREE)) >>> 0;
    const v = r.vehicle[n];
    let s = shapes.get(v);
    if (s === undefined) shapes.set(v, (s = shapeOf(v)));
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
