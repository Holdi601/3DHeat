/**
 * What a track is besides its sixteen words (`store.ts`), by time: another figure from a moment on (a player on foot,
 * then their helicopter, then on foot again: `looks.ts`), and the vehicles its person rides in (`rides.ts`). Read the
 * same way here, in the place pass (`MORE_WGSL`) and in WebGL2's (`MORE_GLSL`).
 *
 * A track with more has `MORE_ALPHA` in the unused byte of its colour (slot 2). After all tracks, before their chunks,
 * there is a word a track then: where in the same table its head is. A head is `HEAD_U32` words: how many looks and
 * where they are, how many rides and where. A look is the second it holds from and where its words are: sixteen like a
 * track's, of which the model, its longest side, the flags and the symbol are read (slots 3 to 6 and 15), or the
 * track's own. A ride is `RIDE_U32` words: the vehicle's track with the seat and what follows (`RIDE_OPEN` and so on),
 * the place in the vehicle's own frame (metres ahead, up to the feet, right), and from when until when. Both lists are
 * in time order. A look holds from the first key at or after its second on: it is the key's, as the CPU's figures are
 * their row's.
 */

import { packPerson } from './personWord';
import { ACTION, poseWord, POSE_MARK, GAIT_MARK, sitWord, STANCE_MARK, WEAPON, type SeatCode, type TeamTint } from '../../figures/personRig';

/** Words a track. */
export const TRACK_U32 = 16;
/** In a look's flags (slot 5): a person with joints (`store.ts` FLAG_PERSON). */
const PERSON_BIT = 128;
export const MORE_ALPHA = 254;
export const HEAD_U32 = 4;
export const LOOK_U32 = 2;
export const RIDE_U32 = 6;
/** Bits of a ride's first word over the vehicle's track (24 bits): the seat (3 bits), the hands let go of what they hold, to be seen from outside. */
export const RIDE_SEAT_SHIFT = 24;
export const RIDE_FREE = 1 << 27;
export const RIDE_OPEN = 1 << 30;
export const RIDE_TRACKS = 1 << 24;
/** A key this near a look's or a ride's end is at it (the keys' times are rounded). */
export const SOON = 2e-3;
/** The look from before the first key on. */
export const EVER = -1e30;

/** Standing, the aim level: somebody of whom no key says more. */
export const STANDS = packPerson({ level: 0, lean: 0, phase: 0, air: 0, supine: false } as Parameters<typeof packPerson>[0], false, 0);

/** Words of the pointers after `tracks` tracks: one a track, up to a whole chunk span (the chunks after them start at one). */
export const pointerWords = (tracks: number): number => (tracks + 7) & ~7;

/** Where the head of track `i` of `tracks` is in the table `T`; 0: it has no more. */
export function headOf(T: Uint32Array, tracks: number, i: number): number {
  return T[i * TRACK_U32 + 2] >>> 24 === MORE_ALPHA ? T[tracks * TRACK_U32 + i] : 0;
}

/** What `moreAt` found: where the look's words are, the ride (0: on foot), and when either is next another. */
export interface More {
  look: number;
  ride: number;
  turns: number;
}

/** The last of `n` entries of `size` words from `at` on whose second (word `sec` of it) is at or before `t`; -1: none. */
function lastBefore(f32: Float32Array, at: number, n: number, size: number, sec: number, t: number): number {
  let lo = -1;
  let hi = n;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (f32[at + mid * size + sec] <= t) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** The look of the track with the head `h` (its own words at `b`) at its key at `tk`, and its ride at the playhead `t`; `f32`: `T` as floats. */
export function moreAt(T: Uint32Array, f32: Float32Array, h: number, b: number, tk: number, t: number, out: More): void {
  out.look = b;
  out.ride = 0;
  out.turns = Infinity;
  const looks = T[h];
  if (looks) {
    const at = T[h + 1];
    const n = lastBefore(f32, at, looks, LOOK_U32, 0, tk + SOON);
    if (n >= 0) out.look = T[at + n * LOOK_U32 + 1];
    if (n + 1 < looks) out.turns = f32[at + (n + 1) * LOOK_U32];
  }
  const rides = T[h + 2];
  if (rides) {
    const at = T[h + 3];
    const n = lastBefore(f32, at, rides, RIDE_U32, 4, t);
    if (n >= 0 && t <= f32[at + n * RIDE_U32 + 5]) out.ride = at + n * RIDE_U32;
    if (n + 1 < rides) out.turns = Math.min(out.turns, f32[at + (n + 1) * RIDE_U32 + 4]);
  }
}

/** A track's look by its second alone, for what has no key at hand (`rides.ts`, the counts): where its words are. */
export function lookAt(T: Uint32Array, f32: Float32Array, tracks: number, i: number, t: number): number {
  const h = headOf(T, tracks, i);
  if (!h || !T[h]) return i * TRACK_U32;
  const n = lastBefore(f32, T[h + 1], T[h], LOOK_U32, 0, t + SOON);
  return n < 0 ? i * TRACK_U32 : T[T[h + 1] + n * LOOK_U32 + 1];
}

/** The longest any of a track's looks is, metres (0: none has a figure), for the quick tests of what is near enough. */
export function longestLook(T: Uint32Array, f32: Float32Array, tracks: number, i: number): number {
  const b = i * TRACK_U32;
  let out = T[b + 3] ? f32[b + 4] : 0;
  const h = headOf(T, tracks, i);
  if (h)
    for (let n = 0; n < T[h]; n++) {
      const l = T[T[h + 1] + n * LOOK_U32 + 1];
      if (T[l + 3]) out = Math.max(out, f32[l + 4]);
    }
  return out;
}

/** Whether a track's person rides at any time: its place is not always its own keys'. */
export function ridesEver(T: Uint32Array, tracks: number, i: number): boolean {
  const h = headOf(T, tracks, i);
  return h > 0 && T[h + 2] > 0;
}

/** The looks (their seconds, and where their words are) and rides (`RIDE_U32` words each, `at` in the table) of one track. */
export interface TrackMore {
  track: number;
  looks: { from: number; words: number }[];
  rides: { n: number; at: number };
}

/**
 * The heads and looks of `list` as words to go into the table at `at`, their tracks marked and pointed to them
 * (`T`: the table as far as it is, its pointers after `tracks` tracks).
 */
export function writeHeads(T: Uint32Array, tracks: number, list: readonly TrackMore[], at: number): Uint32Array {
  let size = 0;
  for (const m of list) size += HEAD_U32 + m.looks.length * LOOK_U32;
  const out = new Uint32Array(size);
  const f32 = new Float32Array(out.buffer);
  let o = 0;
  for (const m of list) {
    T[tracks * TRACK_U32 + m.track] = at + o;
    markMore(T, m.track * TRACK_U32);
    out[o] = m.looks.length;
    out[o + 1] = at + o + HEAD_U32;
    out[o + 2] = m.rides.n;
    out[o + 3] = m.rides.at;
    o += HEAD_U32;
    for (const l of m.looks) {
      f32[o] = l.from;
      out[o + 1] = l.words;
      o += LOOK_U32;
    }
  }
  return out;
}

/** The track whose words are at `b` has more than them. */
export function markMore(T: Uint32Array, b: number): void {
  T[b + 2] = ((T[b + 2] & 0xffffff) | (MORE_ALPHA << 24)) >>> 0;
}

/** The words of a figure that sits (`replay.ts` `personWords`): gait, pose, stance, from a ride's first word. */
export function sitWords(ride: number, tint: TeamTint, out: number[]): void {
  const free = (ride & RIDE_FREE) !== 0;
  out[0] = GAIT_MARK;
  out[1] = poseWord(tint, 0, 0, free ? ACTION.weapon : 0, free ? WEAPON.holstered / 63 : 0);
  out[2] = sitWord(((ride >>> RIDE_SEAT_SHIFT) & 7) as SeatCode);
}

const f = (x: number) => (Number.isInteger(x) ? `${x}.0` : `${x}`);

/** `moreAt` and `sitWords` for the place pass: `moreLook`, `moreRide` and `moreTurns` are what it found, times from the playhead. */
export const MORE_WGSL = /* wgsl */ `
var<private> moreLook : u32;
var<private> moreRide : u32;
var<private> moreTurns : f32;
fn hasMore(b : u32) -> bool { return (tracks[b + 2u] >> 24u) == ${MORE_ALPHA}u; }
fn fromNow(o : u32) -> f32 { return (bitcast<f32>(tracks[o]) - u.cam.w) - tLo; }
fn lastBefore(at : u32, n : u32, size : u32, t : f32) -> u32 {
  // One more than the last entry whose second is at or before t; 0: none.
  var lo = 0u;
  var hi = n + 1u;
  loop {
    if (hi - lo <= 1u) { break; }
    let mid = (lo + hi) >> 1u;
    if (fromNow(at + (mid - 1u) * size) <= t) { lo = mid; } else { hi = mid; }
  }
  return lo;
}
fn moreAt(i : u32, tk : f32) {
  moreLook = i * ${TRACK_U32}u;
  moreRide = 0u;
  moreTurns = 1e30;
  if (!hasMore(moreLook)) { return; }
  let h = tracks[u.n.x * ${TRACK_U32}u + i];
  let looks = tracks[h];
  if (looks != 0u) {
    let at = tracks[h + 1u];
    let n = lastBefore(at, looks, ${LOOK_U32}u, tk + ${f(SOON)});
    if (n != 0u) { moreLook = tracks[at + (n - 1u) * ${LOOK_U32}u + 1u]; }
    if (n < looks) { moreTurns = fromNow(at + n * ${LOOK_U32}u); }
  }
  let rides = tracks[h + 2u];
  if (rides != 0u) {
    let at = tracks[h + 3u];
    let n = lastBefore(at + 4u, rides, ${RIDE_U32}u, 0.0);
    if (n != 0u && fromNow(at + (n - 1u) * ${RIDE_U32}u + 5u) >= 0.0) { moreRide = at + (n - 1u) * ${RIDE_U32}u; }
    if (n < rides) { moreTurns = min(moreTurns, fromNow(at + n * ${RIDE_U32}u + 4u)); }
  }
}
fn sitWords(ride : u32, tint : u32) -> vec3<f32> {
  let arms = select(0u, ${16384 * ACTION.weapon + 131072 * WEAPON.holstered}u, (ride & ${RIDE_FREE}u) != 0u);
  return vec3<f32>(${f(GAIT_MARK)}, f32(${POSE_MARK}u + tint + ${4 * 15 + 128 * 63}u + arms), f32(${STANCE_MARK + 255 + 2048 * 63}u + 262144u * ((ride >> ${RIDE_SEAT_SHIFT}u) & 7u)));
}
`;

/** `moreAt` for WebGL2's pass, which draws nobody who rides (their figures are the CPU's, `near.ts`): the look's words' first texel, and whether they ride. */
export const MORE_GLSL = `uniform int uTrackCount;   // tracks in the table: the pointers follow them
uint tableWord(int o) { return texelFetch(uTracks, at(o >> 2), 0)[o & 3]; }
float fromNow(int o) { return (uintBitsToFloat(tableWord(o)) - uCam.w) - uTLo; }
int lastBefore(int at0, int n, int size, float t) {
  int lo = 0;
  int hi = n + 1;
  for (int it = 0; it < 32; it++) {
    if (hi - lo <= 1) break;
    int mid = (lo + hi) >> 1;
    if (fromNow(at0 + (mid - 1) * size) <= t) lo = mid; else hi = mid;
  }
  return lo;
}
int lookOf(int i, float tk) {
  int h = int(tableWord(uTrackCount * ${TRACK_U32} + i));
  int looks = int(tableWord(h));
  if (looks == 0) return i * 4;
  int at0 = int(tableWord(h + 1));
  int n = lastBefore(at0, looks, ${LOOK_U32}, tk + ${f(SOON)});
  return n == 0 ? i * 4 : int(tableWord(at0 + (n - 1) * ${LOOK_U32} + 1)) / 4;
}
// Whether they ride now in a vehicle that is there, and not on foot itself; the spans are the vehicle's afterwards.
bool rides(int i) {
  int h = int(tableWord(uTrackCount * ${TRACK_U32} + i));
  int n = int(tableWord(h + 2));
  if (n == 0) return false;
  int at0 = int(tableWord(h + 3));
  int k = lastBefore(at0 + 4, n, ${RIDE_U32}, 0.0);
  if (k == 0 || fromNow(at0 + (k - 1) * ${RIDE_U32} + 5) < 0.0) return false;
  int v = int(tableWord(at0 + (k - 1) * ${RIDE_U32}) & 0xffffffu);
  uvec4 v0 = texelFetch(uTracks, at(v * 4), 0);
  spanTrack = v * 4;
  spanFirst = int(v0.x);
  spanChunks = int(texelFetch(uTracks, at(v * 4 + 1), 0).w) / 4;
  if (v0.y == 0u || timeAt(spanFirst) > 0.0) return false;
  float hold = uintBitsToFloat(texelFetch(uTracks, at(v * 4 + 3), 0).z);
  if (hold < 1e8 && -timeAt(spanFirst + int(v0.y) - 1) > (hold > 0.5 ? min(uPx.w, hold - 1.0) : uPx.w)) return false;
  int l = (v0.z >> 24u) == ${MORE_ALPHA}u ? lookOf(v, 0.0) : v * 4;
  return (texelFetch(uTracks, at(l + 1), 0).y & ${PERSON_BIT}u) == 0u;
}
`;
