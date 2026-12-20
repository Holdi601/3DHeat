/**
 * A unit's pose for the marks on it: where its track puts it at `t`, and past
 * its last sample (dead, gone from the data) where it was last - the marks on
 * a sunk ship or a shot-down aircraft stay on the wreck's last place instead of
 * jumping back to where they were drawn. Before its first sample: none.
 */

import { evaluateTrack, type TrackPose } from '../render/gpuTracks/evaluate';
import { keyTime, TRACK_U32, type GpuTrackStore } from '../render/gpuTracks/store';

export function poseHeld(store: GpuTrackStore, i: number, t: number, out: TrackPose): boolean {
  if (evaluateTrack(store, i, t, Infinity, out)) return true;
  const T = store.trackData;
  const b = i * TRACK_U32;
  const n = T[b + 1];
  if (n === 0) return false;
  const last = keyTime(store, b, T[b] + n - 1);
  return t > last && evaluateTrack(store, i, last, Infinity, out);
}
