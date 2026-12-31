/**
 * The unit under the pointer where the graphics card places the units: every unit placed on the CPU at the playhead
 * (`evaluate.ts`, the shader's arithmetic), the nearest whose drawn size the ray passes within.
 */

import type { GpuTracksParams } from '../types';
import { emptyPose, evaluateTrack, heldFor } from './evaluate';
import { ridesEver, RIDE_TRACKS } from './moreWords';
import { FLAG_PERSON, keyTime, TRACK_U32, trackFloats, type GpuTrackStore } from './store';
import { isShown, rayNearTrack } from './visibility';

/** A pass through the units for the one under the pointer: where it is, and the nearest so far. */
export interface PickScan {
  store: GpuTrackStore;
  next: number;
  best: number;
  bestT: number;
  /** Whoever is seen on a vehicle and is under the pointer: their track, the vehicle's, how far along the ray. */
  riders: [number, number, number][];
}

export const pickScan = (store: GpuTrackStore): PickScan => ({ store, next: 0, best: -1, bestT: Infinity, riders: [] });

const pose = emptyPose();
const oa = [0, 0, 0];
const da = [0, 0, 0];

/** The ball a unit of `size` world units is clicked by: how far its middle is over its place, and its radius. */
export function pickBall(size: number, least: number, person: boolean, sits: boolean): [number, number] {
  // Whoever sits: from the waist to the crown.
  if (sits) return [0.55 * size, 0.27 * size];
  const half = Math.max(size, least) / 2;
  return [person ? half : 0, half];
}

/** Tracks `scan.next` up to `to` looked at for the unit under the ray, `scan` kept up to date. */
export function pickRange(p: GpuTracksParams, ray: { origin: { x: number; y: number; z: number }; dir: { x: number; y: number; z: number } }, scan: PickScan, to: number): void {
  const st = scan.store;
  const o = ray.origin;
  const dir = ray.dir;
  const f32 = trackFloats(st.trackData);
  const T = st.trackData;
  oa[0] = o.x;
  oa[1] = o.y;
  oa[2] = o.z;
  da[0] = dir.x;
  da[1] = dir.y;
  da[2] = dir.z;
  // Near enough to matter: the longest figure at true size, or the pixel minimum at the box's distance.
  const fixed = 200 * p.scale + (p.focalPx > 0 ? 0 : Math.max(p.minPixels, 8) * p.orthoPx);
  const perDistance = p.focalPx > 0 ? Math.max(p.minPixels, 8) / p.focalPx : 0;
  const visible = p.visible ?? null;
  let i = scan.next;
  for (; i < to; i++) {
    if (!isShown(visible, i)) continue;
    const b = i * TRACK_U32;
    const n = T[b + 1];
    if (n === 0 || p.t < keyTime(st, b, T[b])) continue;
    // Who rides in a vehicle is where it is, whatever their own keys say.
    if (!ridesEver(T, st.tracks, i)) {
      // Held past its last key as the drawing holds it: a still unit's one key for good.
      if (p.t > keyTime(st, b, T[b] + n - 1) + heldFor(f32, b, p.stale)) continue;
      if (!rayNearTrack(st, i, oa, da, fixed, perDistance)) continue;
    }
    // Somebody inside a closed vehicle is not to be seen: the click is the vehicle's.
    if (!evaluateTrack(st, i, p.t, p.stale, pose, undefined, false, !!p.fogOff, p.scale) || pose.inside) continue;
    // Its drawn length: true size, or the pixel minimum at that distance; whoever rides is drawn at the vehicle's size.
    const far = (pose.x - o.x) * dir.x + (pose.y - o.y) * dir.y + (pose.z - o.z) * dir.z;
    const px = p.focalPx > 0 ? Math.max(0, far) / p.focalPx : p.orthoPx;
    const [up, half] = pickBall(f32[pose.look + 4] * p.scale, p.minPixels * px, (T[pose.look + 5] & FLAG_PERSON) !== 0, pose.ride > 0);
    const dx = pose.x - o.x;
    const dy = pose.y + up - o.y;
    const dz = pose.z - o.z;
    const along = dx * dir.x + dy * dir.y + dz * dir.z;
    if (along <= 0 || (along > scan.bestT && !pose.ride)) continue;
    const off = Math.hypot(dx - dir.x * along, dy - dir.y * along, dz - dir.z * along);
    if (off > Math.max(half, 4 * px)) continue;
    if (pose.ride) scan.riders.push([i, T[pose.ride] % RIDE_TRACKS, along]);
    if (along <= scan.bestT) {
      scan.bestT = along;
      scan.best = i;
    }
  }
  scan.next = i;
}

/** The track a whole pass found, -1 for none: whoever sits on the vehicle it found and is under the pointer too, before the vehicle, whose size reaches over its open bed. */
export function pickedTrack(scan: PickScan): number {
  let best = scan.best;
  let t = Infinity;
  for (const [i, v, along] of scan.riders)
    if (v === scan.best && along < t) {
      t = along;
      best = i;
    }
  return best;
}
