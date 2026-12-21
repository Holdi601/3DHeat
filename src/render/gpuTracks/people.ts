/**
 * People placed by the GPU: a word a key says how the person holds themselves there (`packPerson`, from
 * `figures/personMotion.ts`), and the place pass makes the three words of a person's instance from the two keys either
 * side of the playhead (`figures/personRig.ts`: gait, pose, stance). Thousands of them walk, crouch, lie down and jump
 * at no cost to the page. The words are after the tracks, where a vehicle has its turret and gun (`store.ts` keysAim);
 * tracks with them carry `FLAG_PERSON`.
 *
 * `personInstance` is the shader's arithmetic in JavaScript: what WebGL2 draws its near people by (`near.ts`), and what
 * the shader is tested against.
 */

import { ACTION, AIM_STEP, gaitStride, gaitWord, POSE_MARK, poseWord, speedQ, SPEED_STEPS, STANCE_MARK, stanceWord, GAIT_MARK, type TeamTint } from '../../figures/personRig';
import type { PersonNow } from '../../figures/personMotion';
import { decodeKey, trackFloats, TRACK_U32, type GpuTrackStore } from './store';
import type { TrackPose } from './evaluate';

/** A person's legs, of their figure's longest side (a standing person's height). */
const LEG_OF_HEIGHT = 0.52;
/** The tallest a person's figure counts as (one with a launcher or an aerial is longer). */
const TALLEST = 2;
/** Seconds a person takes to fall over. */
const FALL_S = 0.7;
/** The legs turn to the way walked from this speed on, whole from the second (m/s). */
const TURN_FROM = 0.1;
const TURN_WHOLE = 0.5;

/** A key's word: the stride phase, the stance, on the back, stepping back into this key, in the air, lean, aim pitch. */
export function packPerson(n: PersonNow, back: boolean, pitch: number): number {
  const phase = Math.floor((n.phase - Math.floor(n.phase)) * 1024) & 1023;
  const level = Math.max(0, Math.min(126, Math.round(n.level * 63)));
  const lean = Math.max(0, Math.min(30, Math.round((Math.max(-1, Math.min(1, n.lean)) + 1) * 15)));
  const aim = Math.max(0, Math.min(126, Math.round((Number.isFinite(pitch) ? pitch : 0) / AIM_STEP) + 63));
  return (phase | (level << 10) | (n.supine ? 1 << 17 : 0) | (back ? 1 << 18 : 0) | (n.air > 0.5 ? 1 << 19 : 0) | (lean << 20) | (aim << 25)) >>> 0;
}

const K0 = [0, 0, 0, 0];
const K1 = [0, 0, 0, 0];

/**
 * The instance words of the person on track `i` at the place `pose` has for the playhead; `dead`: seconds since they
 * were killed (negative or NaN: alive). `out`: gait, pose, stance word.
 */
export function personInstance(s: GpuTrackStore, i: number, t: number, pose: TrackPose, tint: TeamTint, dead: number, out: number[]): void {
  const b = i * TRACK_U32;
  const k = pose.key;
  const last = s.trackData[b] + s.trackData[b + 1] - 1;
  const kb = pose.held || k >= last ? k : k + 1;
  const wa = s.keysAim![k];
  const wb = s.keysAim![kb];
  const leg = Math.min(TALLEST, trackFloats(s.trackData)[b + 4]) * LEG_OF_HEIGHT;
  let phase = (wa & 1023) / 1024;
  let sP = 0;
  if (kb !== k) {
    decodeKey(s, b, k, K0);
    decodeKey(s, b, kb, K1);
    const h = Math.max(1e-6, K1[3] - K0[3]);
    sP = Math.max(0, Math.min(1, (t - K0[3]) / h));
    const cx = K1[0] - K0[0];
    const cz = K1[2] - K0[2];
    const l2 = cx * cx + cz * cz;
    if (l2 > 1e-8) {
      const along = Math.max(0, Math.min(1, ((pose.x - K0[0]) * cx + (pose.z - K0[2]) * cz) / l2));
      const chord = Math.sqrt(l2) / s.units;
      const S = gaitStride(speedQ(chord / h) / SPEED_STEPS, leg);
      if (S > 0) phase += ((wb >>> 18) & 1 ? -1 : 1) * ((along * chord) / S);
    }
  }
  const mix = (x: number, y: number) => x + (y - x) * sP;
  const la = ((wa >>> 10) & 127) / 63;
  const lb = ((wb >>> 10) & 127) / 63;
  const alive = !(dead >= 0);
  const speed = alive && !pose.held ? Math.hypot(pose.vx, pose.vz) / s.units : 0;
  let legs = 0;
  if (speed > TURN_FROM) {
    legs = Math.atan2(-pose.f[2] * pose.vx + pose.f[0] * pose.vz, pose.f[0] * pose.vx + pose.f[2] * pose.vz);
    if ((wb >>> 18) & 1) legs -= Math.sign(legs) * Math.PI;
    legs = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, legs)) * Math.min(1, (speed - TURN_FROM) / (TURN_WHOLE - TURN_FROM));
  }
  const fall = alive ? 0 : Math.min(1, dead / FALL_S);
  out[0] = gaitWord(speedQ(speed), phase);
  out[1] = poseWord(tint, mix(((wa >>> 20) & 31) / 15 - 1, ((wb >>> 20) & 31) / 15 - 1), mix((wa >>> 25) - 63, (wb >>> 25) - 63) * AIM_STEP, alive ? 0 : ACTION.dead, fall * fall * (3 - 2 * fall));
  out[2] = stanceWord(mix(la, lb), ((la >= lb ? wa : wb) >>> 17) % 2 === 1, legs, alive ? mix((wa >>> 19) & 1, (wb >>> 19) & 1) : 0);
}

const f = (x: number) => (Number.isInteger(x) ? `${x}.0` : `${x}`);

/**
 * `personInstance` for the place pass: `wa`, `wb` the keys' words, `A0`, `A1` the keys (position, time), `sP` how far
 * between them, `P`, `V`, `fw` where the unit is drawn, its velocity and forward, `longest` its figure's longest side,
 * `units` data units a metre, `tint` the team colour setting, `dead` seconds since its death (below 0: alive).
 */
export const PEOPLE_WGSL = /* wgsl */ `
fn personInstance(wa : u32, wb : u32, A0 : vec4<f32>, A1 : vec4<f32>, sP : f32, P : vec3<f32>, V : vec3<f32>, fw : vec3<f32>, longest : f32, units : f32, tint : u32, dead : f32) -> vec3<f32> {
  let leg = min(${f(TALLEST)}, longest) * ${f(LEG_OF_HEIGHT)};
  let back = ((wb >> 18u) & 1u) == 1u;
  var phase = f32(wa & 1023u) / 1024.0;
  let c = A1.xz - A0.xz;
  let l2 = dot(c, c);
  if (l2 > 1e-8) {
    let along = clamp(dot(P.xz - A0.xz, c) / l2, 0.0, 1.0);
    let chord = sqrt(l2) / units;
    let v = min(floor(chord / max(1e-6, A1.w - A0.w) * ${f(SPEED_STEPS)} + 0.5), 255.0) / ${f(SPEED_STEPS)};
    if (v > 0.0) {
      let S = leg * (1.0 + 0.43 * max(v / leg, 0.5)) * min(1.0, v / leg / 0.5);
      phase = phase + select(1.0, -1.0, back) * along * chord / S;
    }
  }
  let la = f32((wa >> 10u) & 127u) / 63.0;
  let lb = f32((wb >> 10u) & 127u) / 63.0;
  let alive = dead < 0.0;
  let speed = select(0.0, length(V.xz) / units, alive);
  var legs = 0.0;
  if (speed > ${f(TURN_FROM)}) {
    legs = atan2(-fw.z * V.x + fw.x * V.z, fw.x * V.x + fw.z * V.z);
    if (back) { legs = legs - sign(legs) * ${f(Math.PI)}; }
    legs = clamp(legs, ${f(-Math.PI / 2)}, ${f(Math.PI / 2)}) * min(1.0, (speed - ${f(TURN_FROM)}) / ${f(TURN_WHOLE - TURN_FROM)});
  }
  let fall = select(clamp(dead / ${f(FALL_S)}, 0.0, 1.0), 0.0, alive);
  let pr = fall * fall * (3.0 - 2.0 * fall);
  let A = ${f(GAIT_MARK)} + clamp(floor(speed * ${f(SPEED_STEPS)} + 0.5), 0.0, 255.0) + min(fract(phase), 0.9995);
  let lean = u32(clamp(floor(mix(f32((wa >> 20u) & 31u), f32((wb >> 20u) & 31u), sP) + 0.5), 0.0, 30.0));
  let aim = u32(clamp(floor(mix(f32(wa >> 25u), f32(wb >> 25u), sP) + 0.5), 0.0, 126.0));
  let B = ${POSE_MARK}u + (tint & 3u) + 4u * lean + 128u * aim + 16384u * select(${ACTION.dead}u, 0u, alive) + 131072u * u32(pr * 63.0 + 0.5);
  let level = u32(clamp(floor(mix(la, lb, sP) * 511.0 + 0.5), 0.0, 1022.0));
  let supine = (select(wb, wa, la >= lb) >> 17u) & 1u;
  let turn = u32(clamp(floor(legs / ${f(Math.PI / 2)} * 63.0 + 63.5), 0.0, 126.0));
  let air = select(0.0, mix(f32((wa >> 19u) & 1u), f32((wb >> 19u) & 1u), sP), alive);
  let C = ${STANCE_MARK}u + level + 1024u * supine + 2048u * turn + 262144u * u32(air * 31.0 + 0.5);
  return vec3<f32>(A, f32(B), f32(C));
}
`;
