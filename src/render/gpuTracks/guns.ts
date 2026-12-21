/**
 * Every turret of every track for the GPU: the data's rows per gun (`figures/mounts.ts`) in one flat array the
 * figures' vertex shader reads (`figureShaders.ts` `figureWgsl` guns), so a ship of forty turrets is one instance of
 * one draw and each turret stands where its own rows put it at the playhead. Built once a store; nothing a frame.
 *
 * u32 words: [0] the tracks; [1 + i] where track i's block starts (0: it has none). A block: its main guns, its
 * secondaries, then `GUN_U32` words a gun, by weapon and gun index - where its keys start, how many (0: no rows),
 * where its buckets start, how many, its first key's time (f32), buckets a second (f32). A key is its time (f32,
 * dataset seconds), then its yaw and elevation (16 bits each, `packGun`). Bucket b holds the last key at or before
 * its start, so the shader looks at a few keys however long the recording.
 */

import type { GunNow, Mounts } from '../../figures/mounts';
import { SECONDARY_GUN } from '../../figures/mounts';
import type { SliceJob } from '../../data/slices';

export const GUN_U32 = 6;
/** A turret without stops turns on past half a turn: its yaw is kept across this many radians either way. */
export const GUN_YAW_SPAN = 16 * Math.PI;
const KEYS_A_BUCKET = 4;
/** The elevation half of a key without one. */
const NO_PITCH_BITS = 0x8000;

const f = new Float32Array(1);
const u = new Uint32Array(f.buffer);
const bits = (x: number): number => {
  f[0] = x;
  return u[0];
};

/** A yaw (from the turret's rest) and an elevation, radians, in one word; NaN elevation: none. */
export function packGun(yaw: number, pitch: number): number {
  const y = Math.round((Math.max(-GUN_YAW_SPAN, Math.min(GUN_YAW_SPAN, yaw || 0)) / GUN_YAW_SPAN) * 32767) & 0xffff;
  const p = Number.isFinite(pitch) ? Math.round((Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pitch)) / (Math.PI / 2)) * 32767) & 0xffff : NO_PITCH_BITS;
  return (y | (p << 16)) >>> 0;
}

/** The guns of the tracks (`trackOf`: a person's track, -1 none) as the shader reads them; null where no track has any. */
export function* gunWords(mounts: Mounts, trackOf: ArrayLike<number>, tracks: number): SliceJob<Uint32Array | null> {
  const list: { track: number; person: number; n: [number, number] }[] = [];
  let size = 1 + tracks;
  for (let p = 0; p < trackOf.length; p++) {
    if (trackOf[p] < 0 || !mounts.has(p)) continue;
    const n: [number, number] = [0, 0];
    for (const key of mounts.keys(p)) {
      const w = key >= SECONDARY_GUN ? 1 : 0;
      n[w] = Math.max(n[w], key - w * SECONDARY_GUN + 1);
      const c = mounts.rows(p, key)!.length;
      size += c * 2 + buckets(c) + 1;
    }
    size += 2 + (n[0] + n[1]) * GUN_U32;
    list.push({ track: trackOf[p], person: p, n });
  }
  if (!list.length) return null;
  yield;
  const out = new Uint32Array(size);
  out[0] = tracks;
  let at = 1 + tracks;
  let since = 0;
  const now: GunNow = { yaw: 0, pitch: NaN };
  for (const { track, person, n } of list) {
    out[1 + track] = at;
    const head = at;
    out[head] = n[0];
    out[head + 1] = n[1];
    at += 2 + (n[0] + n[1]) * GUN_U32;
    for (const key of mounts.keys(person)) {
      const w = key >= SECONDARY_GUN ? 1 : 0;
      const g = head + 2 + (w * n[0] + key - w * SECONDARY_GUN) * GUN_U32;
      const rows = mounts.rows(person, key)!;
      const time = mounts.time!;
      const c = rows.length;
      const t0 = Math.fround(time[rows[0]]);
      const nb = buckets(c);
      const span = time[rows[c - 1]] - t0;
      out[g] = at;
      out[g + 1] = c;
      out[g + 2] = at + c * 2;
      out[g + 3] = nb;
      out[g + 4] = bits(t0);
      out[g + 5] = bits(span > 0 ? nb / span : 0);
      for (let k = 0; k < c; k++) {
        mounts.value(rows[k], now);
        out[at + k * 2] = bits(time[rows[k]]);
        out[at + k * 2 + 1] = packGun(now.yaw, now.pitch);
      }
      for (let b = 0, k = 0; b <= nb; b++) {
        const from = t0 + (span * b) / nb;
        while (k + 1 < c && time[rows[k + 1]] <= from) k++;
        out[at + c * 2 + b] = k;
      }
      at += c * 2 + nb + 1;
      if ((since += c) > 0x2000) {
        since = 0;
        yield;
      }
    }
  }
  return out;
}

const buckets = (keys: number): number => Math.max(1, Math.ceil(keys / KEYS_A_BUCKET));

/** Gun `code` (its key plus one, `GUN_AT`) of track `i` at `t`, as `GUN_WGSL` reads it: false where it has no rows. */
export function gunFrom(w: Uint32Array, i: number, code: number, t: number, out: GunNow): boolean {
  const fl = new Float32Array(w.buffer, w.byteOffset, w.length);
  const o = i < w[0] ? w[1 + i] : 0;
  if (!o || code < 1) return false;
  const sec = code > SECONDARY_GUN ? 1 : 0;
  const n = code - 1 - sec * SECONDARY_GUN;
  if (n >= w[o + sec]) return false;
  const g = o + 2 + (sec * w[o] + n) * GUN_U32;
  const c = w[g + 1];
  if (!c) return false;
  const b = Math.min(w[g + 3] - 1, Math.max(0, Math.floor((t - fl[g + 4]) * fl[g + 5])));
  let lo = Math.max(1, w[w[g + 2] + b]) - 1;
  let hi = Math.min(c, w[w[g + 2] + b + 1] + 2);
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (fl[w[g] + mid * 2] <= t) lo = mid;
    else hi = mid;
  }
  const a = w[g] + lo * 2;
  const z = w[g] + Math.min(c - 1, lo + 1) * 2;
  const s = fl[z] > fl[a] ? Math.min(1, Math.max(0, (t - fl[a]) / (fl[z] - fl[a]))) : 0;
  const half = (v: number, sh: number) => ((v << (16 - sh)) >> 16) / 32767;
  out.yaw = (half(w[a + 1], 0) + (half(w[z + 1], 0) - half(w[a + 1], 0)) * s) * GUN_YAW_SPAN;
  const none = (v: number) => v >>> 16 === NO_PITCH_BITS;
  const pa = none(w[a + 1]) ? NaN : half(w[a + 1], 16);
  const pz = none(w[z + 1]) ? pa : half(w[z + 1], 16);
  out.pitch = (pa + (pz - pa) * s) * (Math.PI / 2);
  return true;
}

/** Below this in an instance's turret slot: its track, minus `GUN_TRACK_BASE` minus its index; its turrets are read from the guns' words. */
export const GUN_TRACK_BELOW = -999.5;
export const GUN_TRACK_BASE = 1000;

/** `gunFrom` in WGSL: x the yaw from the rest, y the elevation (`NO_PITCH` none), z 1 where the gun has rows. Reads `guns` and `gunTime`. */
export function gunWgsl(noPitch: number): string {
  return `
fn gunHalf(v : u32, sh : u32) -> f32 { return f32(i32(v << (16u - sh)) >> 16u) / 32767.0; }
fn gunFrom(i : u32, code : u32, t : f32) -> vec3<f32> {
  let none = vec3<f32>(0.0, ${noPitch}.0, 0.0);
  if (code < 1u || i >= guns[0]) { return none; }
  let o = guns[1u + i];
  if (o == 0u) { return none; }
  var sec = 0u;
  if (code > ${SECONDARY_GUN}u) { sec = 1u; }
  let n = code - 1u - sec * ${SECONDARY_GUN}u;
  if (n >= guns[o + sec]) { return none; }
  let g = o + 2u + (sec * guns[o] + n) * ${GUN_U32}u;
  let c = guns[g + 1u];
  if (c == 0u) { return none; }
  let b = u32(clamp(floor((t - bitcast<f32>(guns[g + 4u])) * bitcast<f32>(guns[g + 5u])), 0.0, f32(guns[g + 3u] - 1u)));
  var lo = max(1u, guns[guns[g + 2u] + b]) - 1u;
  var hi = min(c, guns[guns[g + 2u] + b + 1u] + 2u);
  loop {
    if (hi - lo <= 1u) { break; }
    let mid = (lo + hi) >> 1u;
    if (bitcast<f32>(guns[guns[g] + mid * 2u]) <= t) { lo = mid; } else { hi = mid; }
  }
  let a = guns[g] + lo * 2u;
  let z = guns[g] + min(c - 1u, lo + 1u) * 2u;
  let ta = bitcast<f32>(guns[a]);
  let tz = bitcast<f32>(guns[z]);
  var s = 0.0;
  if (tz > ta) { s = clamp((t - ta) / (tz - ta), 0.0, 1.0); }
  let wa = guns[a + 1u];
  let wz = guns[z + 1u];
  let yaw = mix(gunHalf(wa, 0u), gunHalf(wz, 0u), s) * ${GUN_YAW_SPAN};
  if ((wa >> 16u) == ${NO_PITCH_BITS}u) { return vec3<f32>(yaw, none.y, 1.0); }
  let pa = gunHalf(wa, 16u);
  var pz = pa;
  if ((wz >> 16u) != ${NO_PITCH_BITS}u) { pz = gunHalf(wz, 16u); }
  return vec3<f32>(yaw, mix(pa, pz, s) * ${Math.PI / 2}, 1.0);
}`;
}
