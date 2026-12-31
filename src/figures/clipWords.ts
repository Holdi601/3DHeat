/**
 * Which of a figure's clips it is drawn in at a moment: standing and running mixed by its speed, over them what it
 * does - dying, stunned, using an ability, striking - from the table's own rows. The same at a moment however it was
 * come to: nothing here remembers the last frame.
 */

import { actionPose, IN_S, type ClipAction } from './actionClips';
import { CLIP_KIND, JOINT_STEP, POSE_ROW, POSE_WORDS, type BakedClip, type PoseSet } from './clipFigure';
import { POSE_MARK, STANCE_MARK, type TeamTint } from './personRig';

export type { ClipAction };

export interface ClipState {
  time: number;
  /** Metres a second, and metres gone so far. */
  speed: number;
  gone: number;
  /** When it was killed; NaN: it lives. */
  dead: number;
  /** What it does about now, the latest last. */
  actions: readonly ClipAction[];
  /** Keeps figures of one kind from breathing in step. */
  person: number;
  /** How far down in a crouch (0 to 1), and how much of them hangs on a zip line (0 to 1); absent: neither. */
  low?: number;
  /** How far from there down flat (0 to 1); absent: not. */
  flat?: number;
  zip?: number;
}

/** Three poses (keys of the set, with a fraction) and how much of the second and the third is mixed in. */
export interface ClipPoses {
  a: number;
  b: number;
  c: number;
  wb: number;
  wc: number;
}

/** A run whose clip does not say what speed it was made for, m/s. */
const RUN_SPEED = 3;
/** A crawl whose clip does not say it, m/s. */
const CRAWL_SPEED = 0.8;
/** Over this share of their speeds' ratio one gait goes over into the next: narrow, as their steps are not in time. */
const GAIT_BAND = 0.14;
/** Under this share of a clip's own speed the legs are mixed with standing. */
const SLOW = 0.35;
/** Crouched and this fast (m/s) nobody walks any more: they slide; whole from the second. */
const SLIDE = [5, 6] as const;

const ease = (x: number) => {
  const c = Math.max(0, Math.min(1, x));
  return c * c * (3 - 2 * c);
};

function keyAt(c: BakedClip, t: number, loop: boolean): number {
  const s = loop ? ((t % c.seconds) + c.seconds) % c.seconds : Math.max(0, Math.min(c.seconds, t));
  return c.first + (s / c.seconds) * (c.keys - 1);
}

const has = (s: PoseSet, name: string): BakedClip | null => (Object.hasOwn(s.clips, name) ? s.clips[name] : null);

/** The poses to draw; null: no clip for this moment (killed with no such clip, or past one that does not end lying), its built movement is drawn. */
export function clipPoses(set: PoseSet, s: ClipState): ClipPoses | null {
  const idle = has(set, 'idle');
  const run = has(set, 'run');
  const walk = has(set, 'walk');
  const pace = (c: BakedClip) => c.speed ?? RUN_SPEED;
  const gaits = [walk, run, has(set, 'sprint')].filter((c) => c !== null).sort((p, q) => pace(p) - pace(q));
  // The one made for about this speed, and on the border the next one coming in.
  let legs: BakedClip | null = gaits[0] ?? null;
  let next: BakedClip | null = null;
  let into = 0;
  for (let i = 1; i < gaits.length; i++) {
    const w = ease(0.5 + Math.log(Math.max(1e-6, s.speed) / Math.sqrt(pace(gaits[i - 1]) * pace(gaits[i]))) / GAIT_BAND);
    if (w >= 1) legs = gaits[i];
    else if (w > 0) [next, into] = [gaits[i], w];
  }
  const still = idle ?? legs;
  if (!still) return null;
  const about = s.time + 0.37 * s.person;
  const out: ClipPoses = { a: keyAt(still, idle ? about : 0, true), b: 0, c: 0, wb: 0, wc: 0 };
  if (legs && s.speed > 0) {
    // By the metres gone, so the feet stay where they step; `speed` metres a second is what the clip was made for.
    out.b = keyAt(legs, s.gone / pace(legs), true);
    out.wb = ease(s.speed / (SLOW * pace(legs)));
    if (next && out.wb === 1) {
      out.a = out.b;
      out.b = keyAt(next, s.gone / pace(next), true);
      out.wb = into;
    }
  }
  // Another way of moving over that: the nearer of the two poses above and the one it goes to, on the way; there, its own two.
  const over = (key: number, w: number): void => {
    if (out.wb > 0.5) out.a = out.b;
    out.b = key;
    out.wb = w;
  };
  const down = has(set, 'crouch');
  const low = down ? ease(s.low ?? 0) : 0;
  if (down && low > 0) {
    const creep = has(set, 'crouchRun');
    const slide = has(set, 'slide');
    const moves = creep ? ease(s.speed / (SLOW * pace(creep))) : 0;
    const slides = slide ? ease((s.speed - SLIDE[0]) / (SLIDE[1] - SLIDE[0])) : 0;
    const rest = keyAt(down, about, true);
    const go = creep ? keyAt(creep, s.gone / pace(creep), true) : rest;
    const glide = slide ? keyAt(slide, s.time, true) : rest;
    if (low < 1) over(slides > 0.5 ? glide : moves > 0.5 ? go : rest, low);
    else {
      out.a = slides > 0 ? go : rest;
      out.b = slides > 0 ? glide : go;
      out.wb = slides > 0 ? slides : moves;
    }
  }
  const lies = has(set, 'prone');
  const flat = lies ? ease(s.flat ?? 0) : 0;
  if (lies && flat > 0) {
    const crawl = has(set, 'proneRun');
    const pace = crawl?.speed ?? CRAWL_SPEED;
    const moves = crawl ? ease(s.speed / (SLOW * pace)) : 0;
    const rest = keyAt(lies, about, true);
    const go = crawl ? keyAt(crawl, s.gone / pace, true) : rest;
    if (flat < 1) over(moves > 0.5 ? go : rest, flat);
    else [out.a, out.b, out.wb] = [rest, go, moves];
  }
  const line = has(set, 'zipline');
  if (line && (s.zip ?? 0) > 0) over(keyAt(line, s.time, true), ease(s.zip!));
  if (Number.isFinite(s.dead)) {
    const death = has(set, 'death');
    const t = s.time - s.dead;
    // Sunk into the ground it stays there, held in its last pose; one whose clip ends standing lies down as built.
    if (!death || (death.end === 'stands' && t >= death.seconds)) return null;
    out.c = keyAt(death, t, false);
    out.wc = ease(t / IN_S);
    return out;
  }
  const does = actionPose(set, s.actions, s.time);
  if (does) {
    out.c = keyAt(does.clip, does.at, does.loops);
    out.wc = does.share;
  }
  return out;
}

/** An instance's words: the up axis (the set's place in the pose texture, the second and third pose), the yaw slot (the first), the elevation slot (side and shares). */
export function clipWords(base: number, p: ClipPoses, tint: TeamTint): { up: [number, number, number]; yaw: number; pitch: number } {
  const share = (x: number) => Math.round(Math.max(0, Math.min(1, x)) * 1023);
  return { up: [STANCE_MARK + base, p.b, p.c], yaw: p.a, pitch: POSE_MARK + tint + 4 * share(p.wb) + 4096 * share(p.wc) };
}

const HALF = new Float32Array(1 << 16);
let halves = false;
function halfTable(): Float32Array {
  if (!halves) {
    halves = true;
    for (let h = 0; h < 1 << 16; h++) {
      const e = (h >> 10) & 31;
      const m = h & 1023;
      HALF[h] = (h & 0x8000 ? -1 : 1) * (e ? (e === 31 ? NaN : 2 ** (e - 15) * (1 + m / 1024)) : (2 ** -14 * m) / 1024);
    }
  }
  return HALF;
}

/** A joint's matrix (3x4, row-major) in an instance's poses, into `out` at `to`; `n`: joints a pose, `data` from joint 0 of the texture. */
export function clipJoint(data: Uint16Array, n: number, j: number, up: readonly number[], yaw: number, pitch: number, out: Float64Array, to: number): void {
  const h = halfTable();
  const word = pitch - POSE_MARK;
  const wb = (Math.floor(word / 4) % 1024) / 1023;
  const wc = Math.floor(word / 4096) / 1023;
  const first = up[0] - STANCE_MARK + j;
  const next = n * POSE_WORDS;
  let k = Math.floor(yaw);
  let s = yaw - k;
  let at = (first + k * n) * POSE_WORDS;
  // On a key the pose after it is not read: there may be none.
  for (let i = 0; i < 12; i++) {
    const a = h[data[at + i]];
    out[to + i] = s > 0 ? a + (h[data[at + next + i]] - a) * s : a;
  }
  for (let p = 1; p < 3; p++) {
    const w = p === 1 ? wb : wc;
    if (!(w > 0)) continue;
    k = Math.floor(up[p]);
    s = up[p] - k;
    at = (first + k * n) * POSE_WORDS;
    // Zeros: that clip leaves this joint alone.
    if (p === 2 && !((data[at] | data[at + 1] | data[at + 2]) & 0x7fff) && !(s > 0 && (data[at + next] | data[at + next + 1] | data[at + next + 2]) & 0x7fff)) continue;
    for (let i = 0; i < 12; i++) {
      const a = h[data[at + i]];
      const b = s > 0 ? a + (h[data[at + next + i]] - a) * s : a;
      out[to + i] += (b - out[to + i]) * w;
    }
  }
}

const M = new Float64Array(12);

/** What the shaders do, in JavaScript: a vertex (or with `point` false a normal) of a `clipMesh` in its poses. `data` starts at joint 0 of the texture. */
export function clipArticulate(m: Float32Array, p: number, v: readonly number[], up: readonly number[], yaw: number, pitch: number, point: boolean, data: Uint16Array, out: number[]): void {
  out[0] = out[1] = out[2] = 0;
  if (m[p + 12] !== CLIP_KIND) return;
  for (let c = 0; c < 4; c++) {
    const w = m[p + 16 + c];
    if (!(w > 0)) continue;
    const ids = m[p + (c < 2 ? 13 : 14)];
    clipJoint(data, m[p + 15], c % 2 ? Math.floor(ids / JOINT_STEP) : ids % JOINT_STEP, up, yaw, pitch, M, 0);
    for (let r = 0; r < 3; r++) out[r] += w * (M[r * 4] * v[0] + M[r * 4 + 1] * v[1] + M[r * 4 + 2] * v[2] + (point ? M[r * 4 + 3] : 0));
  }
}

/** The texel a joint's matrix starts at in the pose texture. */
export function poseTexel(joint: number): [number, number] {
  return [(joint % POSE_ROW) * 3, Math.floor(joint / POSE_ROW)];
}
