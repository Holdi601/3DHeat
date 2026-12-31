/**
 * People in vehicles on the graphics card: what the keys' words and the track table say of them, read the same way
 * here and in the place pass (`shader.ts`, `RIDE_WGSL`). Built by `rides.ts`.
 *
 * A key in or before a ride has the stance `KEY_ABOARD` (`personWord.ts`), and in its other 25 bits where its two words
 * are in `trackData`, after the tracks and their chunks: the person's own word at that key (0: they ride until the
 * next), and where the first of the rides from there on is. A ride is `RIDE_U32` words: the vehicle's track with the
 * seat and what follows (`RIDE_OPEN` and so on), the place in the vehicle's own frame (metres ahead, up to the feet,
 * right), and from when until when.
 */

import { isAboard, KEY_ABOARD, packPerson } from './personWord';
import { ACTION, poseWord, POSE_MARK, GAIT_MARK, sitWord, STANCE_MARK, WEAPON, type SeatCode, type TeamTint } from '../../figures/personRig';

export const RIDE_U32 = 6;
/** Bits of a ride's first word over the vehicle's track (24 bits): the seat (3 bits), the hands let go of what they hold, to be seen from outside, another ride of theirs follows. */
export const RIDE_SEAT_SHIFT = 24;
export const RIDE_FREE = 1 << 27;
export const RIDE_OPEN = 1 << 30;
export const RIDE_MORE = 0x80000000;
export const RIDE_TRACKS = 1 << 24;
/** Places in `trackData` a key can name (25 bits). */
export const RIDE_PLACES = 1 << 25;

/** A key's word with where its two words are (`RIDE_PLACES`; 0: inside, no more known). */
export const aboardWord = (place: number): number => ((place & 0x3ff) | KEY_ABOARD | ((place >>> 10) << 17)) >>> 0;
export const aboardPlace = (word: number): number => ((word & 0x3ff) | ((word >>> 17) << 10)) >>> 0;

/** Standing, the aim level: somebody of whom no key says more. */
export const STANDS = packPerson({ level: 0, lean: 0, phase: 0, air: 0, supine: false } as Parameters<typeof packPerson>[0], false, 0);

/** Key `k`'s word of the person themselves; 0: they sit in a vehicle all the way to the next. */
export function ownWord(T: Uint32Array, words: Uint32Array, k: number): number {
  const w = words[k];
  if (!isAboard(w)) return w;
  const h = aboardPlace(w);
  return h ? T[h] : 0;
}

/** What `rideAtKey` found: on foot, in a vehicle nobody knows the place of, else where the ride is in `trackData`. */
export const ON_FOOT = 0;
export const UNSEEN = 1;

/** The ride at `t` of the person whose key `k` is the last before it; `f32`: `T` as floats. */
export function rideAtKey(T: Uint32Array, f32: Float32Array, words: Uint32Array, k: number, t: number): number {
  const w = words[k];
  if (!isAboard(w)) return ON_FOOT;
  const h = aboardPlace(w);
  if (!h) return UNSEEN;
  for (let g = T[h + 1], n = 0; n < 64; n++, g += RIDE_U32) {
    if (f32[g + 4] > t) return ON_FOOT;
    if (t <= f32[g + 5]) return g;
    if (!(T[g] & RIDE_MORE)) return ON_FOOT;
  }
  return ON_FOOT;
}

/** The words of a figure that sits (`replay.ts` `personWords`): gait, pose, stance, from a ride's first word. */
export function sitWords(ride: number, tint: TeamTint, out: number[]): void {
  const free = (ride & RIDE_FREE) !== 0;
  out[0] = GAIT_MARK;
  out[1] = poseWord(tint, 0, 0, free ? ACTION.weapon : 0, free ? WEAPON.holstered / 63 : 0);
  out[2] = sitWord(((ride >>> RIDE_SEAT_SHIFT) & 7) as SeatCode);
}

const f = (x: number) => (Number.isInteger(x) ? `${x}.0` : `${x}`);

/** `ownWord`, `rideAtKey` and `sitWords` for the place pass, whose `tracks` has the words after the tracks (\`u.x.y\`). */
export const RIDE_WGSL = /* wgsl */ `
fn aboard(w : u32) -> bool { return (w & ${KEY_ABOARD}u) == ${KEY_ABOARD}u; }
fn aboardPlace(w : u32) -> u32 { return (w & 0x3ffu) | ((w >> 17u) << 10u); }
fn ownWord(k : u32) -> u32 {
  let w = tracks[u.x.y + k];
  if (!aboard(w)) { return w; }
  let h = aboardPlace(w);
  if (h == 0u) { return 0u; }
  return tracks[h];
}
// 0 on foot, 1 in a vehicle nobody knows the place of, else where the ride is in tracks.
fn rideAtKey(k : u32) -> u32 {
  let w = tracks[u.x.y + k];
  if (!aboard(w)) { return 0u; }
  let h = aboardPlace(w);
  if (h == 0u) { return 1u; }
  var g = tracks[h + 1u];
  for (var n = 0u; n < 64u; n = n + 1u) {
    if ((bitcast<f32>(tracks[g + 4u]) - u.cam.w) - tLo > 0.0) { return 0u; }
    if ((bitcast<f32>(tracks[g + 5u]) - u.cam.w) - tLo >= 0.0) { return g; }
    if ((tracks[g] & ${RIDE_MORE}u) == 0u) { return 0u; }
    g = g + ${RIDE_U32}u;
  }
  return 0u;
}
fn sitWords(ride : u32, tint : u32) -> vec3<f32> {
  let arms = select(0u, ${16384 * ACTION.weapon + 131072 * WEAPON.holstered}u, (ride & ${RIDE_FREE}u) != 0u);
  return vec3<f32>(${f(GAIT_MARK)}, f32(${POSE_MARK}u + tint + ${4 * 15 + 128 * 63}u + arms), f32(${STANCE_MARK + 255 + 2048 * 63}u + 262144u * ((ride >> ${RIDE_SEAT_SHIFT}u) & 7u)));
}
`;
