/**
 * Follow my floor: which storey the cut shows while the camera follows someone. It changes near the top of the stairs
 * going up and well down them going down, after a moment there, so a landing or a jump never makes it flick; a jump
 * in time takes it along at once. Out of the house they are on no storey whatever their height (`outside`, where the
 * data tells): that takes a second, so a step out of a door changes nothing.
 */

import { storeyAt, type Storey } from './storeys';

/** Going up: within this of the upper floor, metres. */
export const UP_M = 0.3;
/** Going down: this far under the floor left, metres. */
export const DOWN_M = 1.2;
/** Seconds of match time there before the cut goes along. */
export const WAIT_S = 0.4;
/** Seconds of match time out of the house before the cut opens. */
export const OUT_S = 1;
/** A step in time longer than this, or backwards, is a jump. */
export const JUMP_S = 2;

export interface FloorFollow {
  /** The storey shown; -1 before the first look. */
  at: number;
  /** The storey they seem to have gone to, and since when (match time). */
  next: number;
  since: number;
  /** Out of the house, on no storey; since when it seems to be the other way about, null while it does not. */
  out: boolean;
  turned: number | null;
  /** Match time of the last look. */
  t: number;
}

export const noFollow = (): FloorFollow => ({ at: -1, next: -1, since: 0, out: false, turned: null, t: -Infinity });

/** One look: where they are at `t`. `jumped` says the storey was taken with a jump in time (nothing to announce). */
export function followStep(f: FloorFollow, list: readonly Storey[], y: number, t: number, unitsPerMetre: number, outside = false): { state: FloorFollow; changed: boolean; jumped: boolean } {
  if (!list.length || !Number.isFinite(y)) return { state: f, changed: false, jumped: false };
  if (f.at < 0 || f.at >= list.length || t < f.t - 1e-6 || t - f.t > JUMP_S) {
    const at = storeyAt(list, y);
    return { state: { at, next: at, since: t, out: outside, turned: null, t }, changed: at !== f.at || outside !== f.out, jumped: true };
  }
  if (outside !== f.out) {
    const turned = f.turned ?? t;
    if (t - turned < (outside ? OUT_S : WAIT_S)) return { state: { ...f, turned, t }, changed: false, jumped: false };
    const at = storeyAt(list, y);
    return { state: { at, next: at, since: t, out: outside, turned: null, t }, changed: true, jumped: false };
  }
  if (f.out) return { state: { ...f, turned: null, t }, changed: false, jumped: false };
  f = { ...f, turned: null };
  const u = unitsPerMetre;
  let next = f.at;
  while (next + 1 < list.length && y >= list[next + 1].floor - UP_M * u) next++;
  if (next === f.at) while (next > 0 && y < list[next].floor - DOWN_M * u) next--;
  if (next === f.at) return { state: { ...f, next, since: t, t }, changed: false, jumped: false };
  // The wait runs from when they first left for that side: a fall through two storeys is one change.
  const since = f.next === f.at || Math.sign(f.next - f.at) !== Math.sign(next - f.at) ? t : f.since;
  if (t - since >= WAIT_S) return { state: { ...f, at: next, next, since: t, t }, changed: true, jumped: false };
  return { state: { ...f, next, since, t }, changed: false, jumped: false };
}
