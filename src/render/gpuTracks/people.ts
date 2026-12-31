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

import { ACTION, AIM_STEP, EMPTY_HANDS, gaitStride, gaitWord, POSE_MARK, poseWord, speedQ, SPEED_STEPS, STANCE_MARK, stanceWord, GAIT_MARK, LEVEL_STEPS, type TeamTint } from '../../figures/personRig';
import { decodeKey, FLAG_GAPS, FLAG_PERSON, GAP_BIT, keyTime, trackDeadAt, trackFloats, TRACK_U32, type GpuTrackStore } from './store';
import { legSpeed, SPEED_HALF_S, STILL_BELOW, TOO_FAST, WALK_FROM } from '../../figures/personMotion';
import type { TrackPose } from './evaluate';

import { KEY_ACT, keyActArms } from './personWord';
import { ownWord, RIDE_WGSL, STANDS } from './rideWords';

export { packPerson } from './personWord';

/** A person's legs, of their figure's longest side (a standing person's height). */
const LEG_OF_HEIGHT = 0.52;
/** The tallest a person's figure counts as (one with a launcher or an aerial is longer). */
const TALLEST = 2;
/** Seconds a person takes to fall over. */
const FALL_S = 0.7;
/** The legs turn to the way walked from this speed on, whole from the second (m/s). */
const TURN_FROM = 0.1;
const TURN_WHOLE = 0.5;
/** The smallest figure size over true size the gait is worked out for (`figureScale` is at least 0.01). */
const MIN_BIG = 0.01;
/** Metres a step may go besides `TOO_FAST` a second and still be walked (`personMotion.ts` `trackSteps`). */
export const LEAP_M = 0.5;
/** Keys a person's speed is taken over at most on either side of the playhead (`pathSpeed`). */
export const PATH_KEYS = 32;

const P0 = [0, 0, 0, 0];
const P1 = [0, 0, 0, 0];

/**
 * A person's metres a second at `t` as the CPU takes it (`PersonTrack.speedAt`): the way gone along the keys of track
 * `i` over `SPEED_HALF_S` either side, within the track; a step faster than anyone runs and a gap add none. The place
 * pass's `pathSpeed`.
 */
export function pathSpeed(s: GpuTrackStore, i: number, k: number, t: number): number {
  const b = i * TRACK_U32;
  const first = s.trackData[b];
  const last = first + s.trackData[b + 1] - 1;
  const gaps = (s.trackData[b + 5] & FLAG_GAPS) !== 0;
  decodeKey(s, b, first, P0);
  const a = Math.max(P0[3], t - SPEED_HALF_S);
  decodeKey(s, b, last, P0);
  const e = Math.min(P0[3], t + SPEED_HALF_S);
  if (e - a < 1e-3) return 0;
  let j = k;
  for (let n = 0; n < PATH_KEYS; n++) {
    decodeKey(s, b, j, P0);
    if (j <= first || P0[3] <= a) break;
    j--;
  }
  decodeKey(s, b, j, P0);
  let gone = 0;
  for (let n = 0; n < 2 * PATH_KEYS && j < last && P0[3] < e; n++, j++) {
    decodeKey(s, b, j + 1, P1);
    const h = P1[3] - P0[3];
    const chord = Math.hypot(P1[0] - P0[0], P1[2] - P0[2]) / s.units;
    const over = Math.min(P1[3], e) - Math.max(P0[3], a);
    if (h > 0 && over > 0 && chord <= LEAP_M + TOO_FAST * h && !(gaps && s.keysB[j] & GAP_BIT)) gone += (chord * over) / h;
    for (let c = 0; c < 4; c++) P0[c] = P1[c];
  }
  return gone / (2 * SPEED_HALF_S);
}

const K0 = [0, 0, 0, 0];
const K1 = [0, 0, 0, 0];

/**
 * The instance words of the person on track `i` at the place `pose` has for the playhead; `dead`: seconds since they
 * were killed (negative or NaN: alive). `out`: gait, pose, stance word. `big`: the figures' size over true size
 * (`figureScale`): a figure three times larger than life walks a third as fast for its legs, as the CPU draws it
 * (`FigureReplay.personWords`). `still`: the living stand and glide. Taken at its true speed, every runner at 3x stood in a split (2026-12-22).
 */
export function personInstance(s: GpuTrackStore, i: number, t: number, pose: TrackPose, tint: TeamTint, dead: number, out: number[], big = 1, still = false): void {
  const b = i * TRACK_U32;
  const k = pose.key;
  const last = s.trackData[b] + s.trackData[b + 1] - 1;
  const kb = pose.held || k >= last ? k : k + 1;
  // Getting in or out before the next key (`rideWords.ts`): as the one key that says it, until then.
  const own = ownWord(s.trackData, s.keysAim!, kb);
  const wa = ownWord(s.trackData, s.keysAim!, k) || own || STANDS;
  const wb = own || wa;
  const leg = Math.min(TALLEST, trackFloats(s.trackData)[b + 4]) * LEG_OF_HEIGHT;
  let phase = ((wa >>> 4) & 63) / 64;
  let sP = 0;
  // A step between the keys faster than anyone runs is a jump in the recording, no walk (`personMotion.ts` TOO_FAST):
  // the CPU's person stands there and its stride goes no further. Taken as a run, every person of a recording in another
  // unit than metres (a million rows of 250 "metres" a second) stood in a split on the GPU, upright on the CPU (2026-12-22).
  let leap = false;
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
      leap = chord > LEAP_M + TOO_FAST * h;
      const S = gaitStride(speedQ(chord / h) / SPEED_STEPS, leg);
      if (S > 0 && !leap) phase += ((wb >>> 18) & 1 ? -1 : 1) * ((along * chord) / S);
    }
  }
  const mix = (x: number, y: number) => x + (y - x) * sP;
  const la = ((wa >>> 10) & 127) / 63;
  const lb = ((wb >>> 10) & 127) / 63;
  const alive = !(dead >= 0);
  // The legs' speed as the CPU's: the way gone about now (`pathSpeed`), none for a recording's jitter (`legSpeed`).
  const speed = alive && !pose.held ? legSpeed(pathSpeed(s, i, k, t)) : 0;
  let legs = 0;
  if (speed > TURN_FROM) {
    legs = Math.atan2(-pose.f[2] * pose.vx + pose.f[0] * pose.vz, pose.f[0] * pose.vx + pose.f[2] * pose.vz);
    if ((wb >>> 18) & 1) legs -= Math.sign(legs) * Math.PI;
    legs = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, legs)) * Math.min(1, (speed - TURN_FROM) / (TURN_WHOLE - TURN_FROM));
  }
  if (still && alive) {
    // Everybody stands and glides (`ui/peopleMove.ts`).
    out[0] = gaitWord(0, 0);
    out[1] = poseWord(tint, 0, mix((wa >>> 25) - 63, (wb >>> 25) - 63) * AIM_STEP, 0, 0);
    out[2] = stanceWord(0, false, 0, 0);
    return;
  }
  const fall = alive ? 0 : Math.min(1, dead / FALL_S);
  out[0] = gaitWord(speedQ(speed / Math.max(MIN_BIG, big)), phase);
  // The arms as the key before says (hands up, cuffed, how the weapon is held); a dead person falls.
  const [act, pr] = alive ? keyActArms(wa & 15) : [ACTION.dead, fall * fall * (3 - 2 * fall)];
  out[1] = poseWord(tint, mix(((wa >>> 20) & 31) / 15 - 1, ((wb >>> 20) & 31) / 15 - 1), mix((wa >>> 25) - 63, (wb >>> 25) - 63) * AIM_STEP, act, pr);
  out[2] = stanceWord(mix(la, lb), ((la >= lb ? wa : wb) >>> 17) % 2 === 1, legs, alive ? mix((wa >>> 19) & 1, (wb >>> 19) & 1) : 0);
}

/** Whether the person on track `i` is in a vehicle at `pose`: not drawn. */
export const personAboard = (s: GpuTrackStore, i: number, pose: TrackPose): boolean => (s.trackData[i * TRACK_U32 + 5] & FLAG_PERSON) !== 0 && !!s.keysAim && pose.key >= 0 && isAboard(s.keysAim[pose.key]);

/**
 * How the person on track `i` is drawn at `t`, for what goes with their limbs (hit marks, `figures/limbMarks.ts`):
 * the words of their instance into `out`. False: the track is no person who moves, it is drawn as built.
 */
export function personWordsNow(s: GpuTrackStore, i: number, t: number, pose: TrackPose, out: number[], big: number, still: boolean): boolean {
  const b = i * TRACK_U32;
  const flags = s.trackData[b + 5];
  if (!(flags & FLAG_PERSON) || !s.keysAim || pose.key < 0) return false;
  const from = keyTime(s, b, s.trackData[b]);
  const span = Math.max(keyTime(s, b, s.trackData[b] + s.trackData[b + 1] - 1) - from, 1e-6);
  const died = flags >>> 16;
  const dead = died && trackDeadAt(s.trackData, i, (t - from) / span) ? t - from - ((died - 1) / 65534) * span : NaN;
  personInstance(s, i, t, pose, 1, dead, out, big, still);
  return true;
}

const f = (x: number) => (Number.isInteger(x) ? `${x}.0` : `${x}`);

/**
 * `personInstance` for the place pass: `wa`, `wb` the keys' words, `A0`, `A1` the keys (position, time), `sP` how far
 * between them, `P`, `V`, `fw` where the unit is drawn, its velocity and forward, `longest` its figure's longest side,
 * `units` data units a metre, `tint` the team colour setting (bit 3: the living stand and glide), `dead` seconds since its death (below 0: alive), `big`
 * the figures' size over true size, `walk` its metres a second about now (`pathSpeed`, 0 where it is held).
 */
export const PEOPLE_WGSL = /* wgsl */ `${RIDE_WGSL}
fn personInstance(wa : u32, wb : u32, A0 : vec4<f32>, A1 : vec4<f32>, sP : f32, P : vec3<f32>, V : vec3<f32>, fw : vec3<f32>, longest : f32, units : f32, tint : u32, dead : f32, big : f32, walk : f32) -> vec3<f32> {
  let leg = min(${f(TALLEST)}, longest) * ${f(LEG_OF_HEIGHT)};
  let back = ((wb >> 18u) & 1u) == 1u;
  var phase = f32((wa >> 4u) & 63u) / 64.0;
  let c = A1.xz - A0.xz;
  let l2 = dot(c, c);
  var leap = false;
  if (l2 > 1e-8) {
    let along = clamp(dot(P.xz - A0.xz, c) / l2, 0.0, 1.0);
    let chord = sqrt(l2) / units;
    leap = chord > ${f(LEAP_M)} + ${f(TOO_FAST)} * max(0.0, A1.w - A0.w);
    let v = min(floor(chord / max(1e-6, A1.w - A0.w) * ${f(SPEED_STEPS)} + 0.5), 255.0) / ${f(SPEED_STEPS)};
    if (v > 0.0 && !leap) {
      let S = leg * (1.0 + 0.43 * max(v / leg, 0.5)) * min(1.0, v / leg / 0.5);
      phase = phase + select(1.0, -1.0, back) * along * chord / S;
    }
  }
  let la = f32((wa >> 10u) & 127u) / 63.0;
  let lb = f32((wb >> 10u) & 127u) / 63.0;
  let alive = dead < 0.0;
  var speed = select(walk, walk * (walk - ${f(STILL_BELOW)}) / ${f(WALK_FROM - STILL_BELOW)}, walk < ${f(WALK_FROM)});
  speed = select(0.0, speed, alive && walk > ${f(STILL_BELOW)});
  var legs = 0.0;
  if (speed > ${f(TURN_FROM)}) {
    legs = atan2(-fw.z * V.x + fw.x * V.z, fw.x * V.x + fw.z * V.z);
    if (back) { legs = legs - sign(legs) * ${f(Math.PI)}; }
    legs = clamp(legs, ${f(-Math.PI / 2)}, ${f(Math.PI / 2)}) * min(1.0, (speed - ${f(TURN_FROM)}) / ${f(TURN_WHOLE - TURN_FROM)});
  }
  let aim = u32(clamp(floor(mix(f32(wa >> 25u), f32(wb >> 25u), sP) + 0.5), 0.0, 126.0));
  if ((tint & 8u) != 0u && alive) {
    return vec3<f32>(${f(GAIT_MARK)}, f32(${POSE_MARK}u + (tint & 3u) + 4u * 15u + 128u * aim), f32(${STANCE_MARK}u + 2048u * 63u));
  }
  let fall = select(clamp(dead / ${f(FALL_S)}, 0.0, 1.0), 0.0, alive);
  let pr = fall * fall * (3.0 - 2.0 * fall);
  let A = ${f(GAIT_MARK)} + clamp(floor(speed / max(big, ${f(MIN_BIG)}) * ${f(SPEED_STEPS)} + 0.5), 0.0, 255.0) + min(fract(phase), 0.9995);
  let lean = u32(clamp(floor(mix(f32((wa >> 20u) & 31u), f32((wb >> 20u) & 31u), sP) + 0.5), 0.0, 30.0));
  let code = wa & 15u;
  var act = ${ACTION.dead}u;
  var q = u32(pr * 63.0 + 0.5);
  if (alive) {
    act = select(select(select(0u, ${ACTION.weapon}u, code > 0u), ${ACTION.surrender}u, code == ${KEY_ACT.surrender}u), ${ACTION.cuffed}u, code == ${KEY_ACT.cuffed}u);
    q = select(select(0u, code, code > 0u), 63u, code >= ${KEY_ACT.surrender}u);
    // Hands that hold no item (personWord.ts KEY_ACT.empty): the state with EMPTY_HANDS over it.
    if (code >= ${KEY_ACT.empty}u) {
      act = ${ACTION.weapon}u;
      q = code - ${KEY_ACT.empty}u + ${EMPTY_HANDS}u;
    }
  }
  let B = ${POSE_MARK}u + (tint & 3u) + 4u * lean + 128u * aim + 16384u * act + 131072u * q;
  let level = u32(clamp(floor(mix(la, lb, sP) * ${f(LEVEL_STEPS)} + 0.5), 0.0, ${f(2 * LEVEL_STEPS)}));
  let supine = (select(wb, wa, la >= lb) >> 17u) & 1u;
  let turn = u32(clamp(floor(legs / ${f(Math.PI / 2)} * 63.0 + 63.5), 0.0, 126.0));
  let air = select(0.0, mix(f32((wa >> 19u) & 1u), f32((wb >> 19u) & 1u), sP), alive);
  let C = ${STANCE_MARK}u + level + 1024u * supine + 2048u * turn + 262144u * u32(air * 7.0 + 0.5);
  return vec3<f32>(A, f32(B), f32(C));
}
`;
