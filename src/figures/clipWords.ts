/**
 * Which of a figure's clips it is drawn in at a moment: standing and running mixed by its speed, over them what it
 * does - dying, stunned, using an ability, striking - from the table's own rows. The same at a moment however it was
 * come to: nothing here remembers the last frame.
 */

import { CLIP_KIND, POSE_ROW, POSE_WORDS, type BakedClip, type PoseSet } from './clipFigure';
import { POSE_MARK, STANCE_MARK, type TeamTint } from './personRig';

/** An action a figure has a clip for, going off at `time`; `until`: it lasts to there (a state, a channel). */
export interface ClipAction {
  kind: 'stun' | 'attack' | 'cast' | 'channel';
  time: number;
  until?: number;
  ability?: string;
}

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

/** Seconds an action comes in and goes out over. */
const IN_S = 0.12;
const OUT_S = 0.2;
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
    if (!death || ((death.end === 'stands' || death.end === 'sinks') && t >= death.seconds)) return null;
    out.c = keyAt(death, t, false);
    out.wc = ease(t / IN_S);
    return out;
  }
  // The latest of what outranks the rest: a stunned hero does nothing else, and a cast hides a strike.
  let rank = 0;
  for (const x of s.actions) {
    const clip = x.kind === 'stun' ? has(set, 'stun') : x.kind === 'attack' ? has(set, 'attack') : clipOf(set, x);
    if (!clip) continue;
    const lasts = x.until !== undefined;
    const from = lasts ? x.time : x.time - (clip.eventAt ?? 0);
    const to = lasts ? x.until! : from + clip.seconds;
    if (s.time < from || s.time > to) continue;
    const r = x.kind === 'stun' ? 3 : x.kind === 'attack' ? 1 : 2;
    if (r < rank) continue;
    rank = r;
    const loops = lasts && (clip.loop || to - from > clip.seconds);
    out.c = keyAt(clip, s.time - from, loops);
    const span = to - from;
    out.wc = Math.min(ease((s.time - from) / Math.min(IN_S, span / 2)), ease((to - s.time) / Math.min(OUT_S, span / 2)));
  }
  return out;
}

/** An ability's own clip, else the figure's general one. */
function clipOf(set: PoseSet, x: ClipAction): BakedClip | null {
  const order = x.kind === 'channel' ? [`channel:${x.ability}`, 'channel', `cast:${x.ability}`, 'cast'] : [`cast:${x.ability}`, 'cast'];
  for (const name of order) {
    const c = has(set, name);
    if (c) return c;
  }
  return null;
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

/** What the shaders do, in JavaScript: a vertex (or with `point` false a normal) of a `clipMesh` in its poses. `data` starts at joint 0 of the texture. */
export function clipArticulate(m: Float32Array, p: number, v: readonly number[], up: readonly number[], yaw: number, pitch: number, point: boolean, data: Uint16Array, out: number[]): void {
  out[0] = out[1] = out[2] = 0;
  if (m[p + 12] !== CLIP_KIND) return;
  const h = halfTable();
  const base = up[0] - STANCE_MARK;
  const word = pitch - POSE_MARK;
  const wb = (Math.floor(word / 4) % 1024) / 1023;
  const wc = Math.floor(word / 4096) / 1023;
  const n = m[p + 15];
  const row = (key: number, j: number, i: number) => {
    const k = Math.floor(key);
    const at = ((base + k * n + j) * POSE_WORDS) + i;
    const a = h[data[at]];
    return a + (h[data[at + n * POSE_WORDS]] - a) * (key - k);
  };
  for (let c = 0; c < 4; c++) {
    const w = m[p + 16 + c];
    if (!(w > 0)) continue;
    const ids = m[p + (c < 2 ? 13 : 14)];
    const j = c % 2 ? Math.floor(ids / 256) : ids % 256;
    const M = Array.from({ length: 12 }, (_, i) => row(yaw, j, i));
    if (wb > 0) for (let i = 0; i < 12; i++) M[i] += (row(up[1], j, i) - M[i]) * wb;
    if (wc > 0) {
      const C = Array.from({ length: 12 }, (_, i) => row(up[2], j, i));
      if (C[0] * C[0] + C[1] * C[1] + C[2] * C[2] > 0) for (let i = 0; i < 12; i++) M[i] += (C[i] - M[i]) * wc;
    }
    for (let r = 0; r < 3; r++) out[r] += w * (M[r * 4] * v[0] + M[r * 4 + 1] * v[1] + M[r * 4 + 2] * v[2] + (point ? M[r * 4 + 3] : 0));
  }
}

/** The texel a joint's matrix starts at in the pose texture. */
export function poseTexel(joint: number): [number, number] {
  return [(joint % POSE_ROW) * 3, Math.floor(joint / POSE_ROW)];
}
