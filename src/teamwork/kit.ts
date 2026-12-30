/** Small shared measures of the team debrief: a track at a time, eyes, view directions, bodies. */

import type { Sight } from './sight';
import { S_CROUCH, S_CUFFED, S_DOWN, S_PRONE, S_SURRENDERED, type Track, type V3 } from './types';

/** Eyes and chest above the floor, standing, m. */
export const EYE = 1.62;
export const CHEST = 1.25;
/** Eyes above the floor crouched and lying, m. */
const EYE_LOW = 1.15;
const EYE_FLAT = 0.35;
/** Longest gap between two samples a position is worked out across, s. */
const GAP = 1.5;

/** The last sample at or before `t`, -1 before the first. */
export function indexAt(tr: Track, t: number): number {
  let lo = 0;
  let hi = tr.t.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (tr.t[m] <= t) lo = m + 1;
    else hi = m;
  }
  return lo - 1;
}

/** Where a person was: between samples on the line, held over a longer gap; null before the first and after the last. */
export function posAt(tr: Track, t: number): V3 | null {
  const i = indexAt(tr, t);
  if (i < 0) return null;
  const p = tr.p;
  if (i + 1 >= tr.t.length) return t - tr.t[i] > GAP ? null : [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
  const dt = tr.t[i + 1] - tr.t[i];
  const f = dt > 0 && dt <= GAP ? (t - tr.t[i]) / dt : 0;
  const o = i * 3;
  return [p[o] + (p[o + 3] - p[o]) * f, p[o + 1] + (p[o + 4] - p[o + 1]) * f, p[o + 2] + (p[o + 5] - p[o + 2]) * f];
}

export const wrap = (a: number): number => {
  const x = (a + Math.PI) % (2 * Math.PI);
  return (x < 0 ? x + 2 * Math.PI : x) - Math.PI;
};

/** View at a time, the short way round between samples; null where not recorded. */
export function viewAt(tr: Track, t: number): [number, number] | null {
  const i = indexAt(tr, t);
  if (i < 0 || !Number.isFinite(tr.yaw[i])) return null;
  const pitch = Number.isFinite(tr.pitch[i]) ? tr.pitch[i] : 0;
  const j = i + 1;
  if (j >= tr.t.length || !Number.isFinite(tr.yaw[j])) return [tr.yaw[i], pitch];
  const dt = tr.t[j] - tr.t[i];
  if (!(dt > 0 && dt <= GAP)) return [tr.yaw[i], pitch];
  const f = (t - tr.t[i]) / dt;
  return [tr.yaw[i] + wrap(tr.yaw[j] - tr.yaw[i]) * f, pitch + ((Number.isFinite(tr.pitch[j]) ? tr.pitch[j] : pitch) - pitch) * f];
}

export const dirOf = (yaw: number, pitch: number): V3 => [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
export const yawTo = (a: V3, b: V3): number => Math.atan2(b[0] - a[0], -(b[2] - a[2]));
export const flat = (a: V3, b: V3): number => Math.hypot(b[0] - a[0], b[2] - a[2]);

export function stateAt(tr: Track, t: number): number {
  const i = indexAt(tr, t);
  return i < 0 ? 0 : tr.state[i];
}
export function holdAt(tr: Track, t: number): number {
  const i = indexAt(tr, t);
  return i < 0 ? 0 : tr.hold[i];
}
export const isDown = (tr: Track, t: number): boolean => (stateAt(tr, t) & S_DOWN) !== 0;
export const gaveUp = (tr: Track, t: number): boolean => (stateAt(tr, t) & (S_SURRENDERED | S_CUFFED)) !== 0;

/**
 * How high above the floor a recording puts a person's position: games record the feet or the body's middle. Read
 * from the level under it, the middle of many samples; 0 (the feet) without a level or an answer.
 */
export function feetBelow(tracks: readonly Track[], sight: Sight): number {
  if (!sight.index) return 0;
  const seen: number[] = [];
  for (const tr of tracks) {
    const step = Math.max(1, Math.floor(tr.t.length / 24));
    for (let i = 0; i < tr.t.length; i += step) {
      const o: V3 = [tr.p[i * 3], tr.p[i * 3 + 1] + 0.3, tr.p[i * 3 + 2]];
      const h = sight.reach(o, [0, -1, 0], 3, -Infinity, -1);
      if (h < 3) seen.push(h - 0.3);
    }
  }
  if (seen.length < 5) return 0;
  seen.sort((a, b) => a - b);
  const m = seen[seen.length >> 1];
  return m > 0.35 && m < 1.6 ? m : 0;
}

/** The floor under somebody low: a body's middle sinks with the body, so a ray says how high it is. */
function under(sight: Sight, p: V3, feet: number): number {
  const d = feet ? sight.reach(p, [0, -1, 0], 2, -Infinity, -1) : 0;
  return d < 2 ? p[1] - d : p[1] - feet;
}

/** Where somebody's eyes were: over the floor by their stance, where the recording says it. */
export function eyeAt(sight: Sight, tr: Track, t: number, feet: number): V3 | null {
  const p = posAt(tr, t);
  if (!p) return null;
  const s = stateAt(tr, t);
  if (!(s & (S_CROUCH | S_PRONE))) return [p[0], p[1] + EYE - feet, p[2]];
  return [p[0], under(sight, p, feet) + (s & S_PRONE ? EYE_FLAT : EYE_LOW), p[2]];
}

/** Chest, head and hips of somebody: what there is to be seen of them. */
export function bodyAt(sight: Sight, tr: Track, t: number, feet: number): V3[] {
  const p = posAt(tr, t);
  if (!p) return [];
  const s = stateAt(tr, t);
  const low = s & (S_CROUCH | S_PRONE);
  const y = low ? under(sight, p, feet) : p[1] - feet;
  return (s & S_PRONE ? [0.3, 0.15] : low ? [0.8, 1.1, 0.5] : [1.25, 1.6, 0.8]).map((h) => [p[0], y + h, p[2]]);
}

export const lift = (p: V3, h: number): V3 => [p[0], p[1] + h, p[2]];

export function median(a: number[]): number {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}
