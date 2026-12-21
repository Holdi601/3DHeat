/**
 * People in motion: a person figure (a built one or a game's model) walks, runs, crouches, aims, fires, reloads,
 * kneels to plant or defuse, jumps and falls when killed, all from the data, drawn by the GPU without bones.
 *
 * The rig. A person's mesh is split once into segments by its joints (`PersonRig`: a game's skeleton as its
 * extractor wrote it in `model-pack.json`, else points from the figure's own proportions, `syntheticRig`): the
 * thighs and shins, the upper arms and forearms, the torso and the head. Each vertex gets its segment and how far it
 * follows the joint above it and the one below (a smooth blend at the hip, knee, shoulder, elbow, waist and neck),
 * written into the mesh's articulation floats as vertex kind `PERSON_KIND` (`rigMesh`). A game model in a T or A pose
 * (Counter-Strike's agents, Siege's operators) has its arms lowered there once.
 *
 * The pose. Two instance floats carry it (`instances.ts`): the turret yaw slot holds the gait word (`gaitWord`:
 * speed in 1/16 m/s, crouch, and the stride phase as its fraction), the gun elevation slot the pose word
 * (`poseWord`: team colour strength, lean, aim pitch, an action and its progress). The shaders
 * (`figureShaders.ts`) and `personArticulate` (the same arithmetic in JavaScript) turn them into the legs' angles by
 * two-bone IK on a foot path that stands still on the ground while it carries the body (the stride phase advances
 * with the distance the person moves, `GaitTracker`, by the same `gaitStride` the shader sweeps the feet by), the
 * hips lowered so the standing leg reaches the ground, the arms swung against the legs where no weapon is held, the
 * upper body and head turned to the aim, and the whole body fallen, lying or crouched as the action says.
 *
 * Far off nothing of this is done: the far and tiny builds keep no rig.
 */

import type { Template } from './kit';

type Vec3 = [number, number, number];

/** The vertex kind of a person's mesh (`instances.ts`: 0 fixed, 1-3 turret and guns, 4 spin, 5 gear). */
export const PERSON_KIND = 6;

/** Limbs, the integer part of a person vertex's limb code. */
export const LIMB = { base: 0, upper: 1, legL: 2, legR: 3, armL: 4, armR: 5, upperFree: 6 } as const;

export type RigPointName =
  | 'pelvis'
  | 'spine'
  | 'neck'
  | 'head'
  | 'hip_l'
  | 'knee_l'
  | 'ankle_l'
  | 'hip_r'
  | 'knee_r'
  | 'ankle_r'
  | 'shoulder_l'
  | 'elbow_l'
  | 'wrist_l'
  | 'shoulder_r'
  | 'elbow_r'
  | 'wrist_r';

/** A person's joints in its figure's frame (metres; x forward, y up, z right, the person's left at -z). */
export interface PersonRig {
  points: Partial<Record<RigPointName, Vec3>>;
  /** Holds a weapon in both hands: the arms stay with the upper body (which takes half the aim) and do not swing. */
  armed: boolean;
  /** The pose the mesh is in: 'tpose' and 'apose' have their arms lowered by `rigMesh`. */
  pose?: string;
}

const NAMES: RigPointName[] = ['pelvis', 'spine', 'neck', 'head', 'hip_l', 'knee_l', 'ankle_l', 'hip_r', 'knee_r', 'ankle_r', 'shoulder_l', 'elbow_l', 'wrist_l', 'shoulder_r', 'elbow_r', 'wrist_r'];
const NEED: RigPointName[] = ['hip_l', 'hip_r', 'knee_l', 'knee_r', 'neck'];

/** A model pack unit's `rig` (the extractors' contract, format 1), checked; null for none or one that does not do. */
export function parseRig(x: unknown): PersonRig | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as { format?: unknown; points?: unknown; armed?: unknown; pose?: unknown };
  if (r.format !== 1 || !r.points || typeof r.points !== 'object') return null;
  const points: PersonRig['points'] = {};
  for (const n of NAMES) {
    const p = (r.points as Record<string, unknown>)[n];
    if (Array.isArray(p) && p.length === 3 && p.every((v) => typeof v === 'number' && Number.isFinite(v))) points[n] = [p[0], p[1], p[2]];
  }
  if (!NEED.every((n) => points[n])) return null;
  // Legs below the hips, the neck above them: anything else is no standing person (a rider, a serpent).
  const hipY = (points.hip_l![1] + points.hip_r![1]) / 2;
  if (!(points.knee_l![1] < hipY && points.knee_r![1] < hipY && points.neck![1] > hipY)) return null;
  return { points, armed: r.armed === true, ...(typeof r.pose === 'string' ? { pose: r.pose } : {}) };
}

/**
 * A rig from a standing figure's own proportions (a built person: legs below the hips at the sides, the rest
 * above), for figures without a skeleton. The arms stay with the upper body (`armed`): a built person holds its
 * weapon, its tool or nothing close to the body. Null for a figure that does not stand (lying, crouched builds).
 */
export function syntheticRig(t: Template): PersonRig | null {
  const H = t.max[1] - t.min[1];
  const y0 = t.min[1];
  if (!(H > 0.3) || t.anchor !== 'ground' || H < 0.72 * Math.max(t.max[0] - t.min[0], t.max[2] - t.min[2])) return null;
  // The feet: where the lowest fifth of the figure is, each side. Spread wide (a horse's legs, a serpent's body, a
  // robe) it stands on no two legs.
  let sx = 0, sz = 0, n = 0;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const d of [t.team, t.fixed])
    for (let o = 0; o < d.length; o += 7)
      if (d[o + 1] < y0 + 0.2 * H) {
        sx += d[o];
        sz += Math.abs(d[o + 2]);
        n++;
        x0 = Math.min(x0, d[o]);
        x1 = Math.max(x1, d[o]);
        z0 = Math.min(z0, d[o + 2]);
        z1 = Math.max(z1, d[o + 2]);
      }
  if (!n || x1 - x0 > 0.45 * H || z1 - z0 > 0.4 * H) return null;
  const fx = sx / n;
  const fz = Math.min(0.12 * H, Math.max(0.04 * H, sz / n));
  const at = (x: number, k: number, z: number): Vec3 => [x, y0 + k * H, z];
  return {
    armed: true,
    points: {
      pelvis: at(fx, 0.53, 0),
      spine: at(fx * 0.5, 0.63, 0),
      neck: at(0, 0.85, 0),
      head: at(0, 0.93, 0),
      hip_l: at(fx, 0.52, -fz),
      hip_r: at(fx, 0.52, fz),
      knee_l: at(fx, 0.28, -fz),
      knee_r: at(fx, 0.28, fz),
      ankle_l: at(fx, 0.05, -fz),
      ankle_r: at(fx, 0.05, fz),
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Instance words

/** Speed steps a metre a second in the gait word. */
export const SPEED_STEPS = 16;
const SPEED_MAX = 255;
/** Aim pitch steps in the pose word, radians (2 degrees). */
export const AIM_STEP = Math.PI / 90;
/** The upper body's lean at a full lean, radians (as `posture.ts` `LEAN_MAX`). */
export const PERSON_LEAN_MAX = (25 * Math.PI) / 180;

export const ACTION = { none: 0, fire: 1, reload: 2, use: 3, air: 4, dead: 5, prone: 6, supine: 7 } as const;
export type ActionCode = (typeof ACTION)[keyof typeof ACTION];

/** Team colour on a person: 0 off (its own colours), 1 subtle, 2 strong, 3 as the mesh has it. */
export type TeamTint = 0 | 1 | 2 | 3;
/** How much of a person's own colours is the team's at each strength (`TINT_WASH` amounts, `tint.ts`). */
export const TEAM_WASH = [0, 0.3, 0.55] as const;

/**
 * Marks on the two words: a slot below them is no word (the GPU place pass's turret yaw and gun elevation, `NO_PITCH`)
 * and draws the person standing still in the mesh's own colours.
 */
export const GAIT_MARK = 4096;
export const POSE_MARK = 1048576;

/** A speed (template metres a second) as the gait word has it. */
export function speedQ(v: number): number {
  return Math.max(0, Math.min(SPEED_MAX, Math.round(v * SPEED_STEPS)));
}

/** The gait word (instance turret-yaw slot): speed steps, crouch 0..1, stride phase 0..1. */
export function gaitWord(speedSteps: number, crouch: number, phase: number): number {
  const c = Math.max(0, Math.min(7, Math.round(crouch * 7)));
  const f = phase - Math.floor(phase);
  // Kept below the next integer: a phase of 0.99999 must not carry into the speed.
  return GAIT_MARK + Math.max(0, Math.min(SPEED_MAX, speedSteps | 0)) + 256 * c + Math.min(f, 0.9995);
}

/** The pose word (instance gun-elevation slot): team colour strength, lean -1..1, aim pitch (radians), action, progress 0..1. */
export function poseWord(team: TeamTint, lean: number, aim: number, action: number, progress: number): number {
  const l = Math.max(0, Math.min(30, Math.round((Math.max(-1, Math.min(1, lean)) + 1) * 15)));
  const a = Math.max(0, Math.min(62, Math.round(aim / AIM_STEP) + 31));
  const p = Math.max(0, Math.min(15, Math.round(progress * 15)));
  return POSE_MARK + (team & 3) + 4 * l + 128 * a + 8192 * (action & 7) + 65536 * p;
}

export interface PoseParts {
  team: TeamTint;
  lean: number;
  aim: number;
  action: number;
  progress: number;
}

/** A pose word's parts; a slot without one (`POSE_MARK`) is standing still, the mesh's own colours. */
export function poseParts(B: number): PoseParts {
  if (!(B >= POSE_MARK - 0.5)) return { team: 3, lean: 0, aim: 0, action: 0, progress: 0 };
  const b = Math.floor(B + 0.5) - POSE_MARK;
  return {
    team: (b & 3) as TeamTint,
    lean: ((b >> 2) & 31) / 15 - 1,
    aim: (((b >> 7) & 63) - 31) * AIM_STEP,
    action: (b >> 13) & 7,
    progress: ((b >> 16) & 15) / 15,
  };
}

/** A leg length as a person vertex stores it (whole millimetres). */
export function legQ(L: number): number {
  return Math.round(L * 1000) / 1000;
}

/**
 * The stride (one cycle, two steps) at a speed, template metres, for a leg `L` long: about 1.6 leg lengths walking,
 * 3 running, shorter steps (the feet sweeping less) below half a leg length a second; 0 standing.
 */
export function gaitStride(v: number, L: number): number {
  if (!(v > 0) || !(L > 0)) return 0;
  const vn = v / L;
  return L * (1 + 0.43 * Math.max(vn, 0.5)) * Math.min(1, vn / 0.5);
}

// ---------------------------------------------------------------------------------------------------------------
// The mesh

const MESH_STRIDE = 24;
const KIND_AT = 12;

interface Segment {
  a: Vec3;
  b: Vec3;
  limb: number;
  part: 'thigh' | 'shin' | 'upperarm' | 'forearm' | 'torso' | 'head';
  /** Upper and lower pivots written for its vertices. */
  P: Vec3;
  Q: Vec3;
}

const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: readonly number[], k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: readonly number[]) => Math.hypot(a[0], a[1], a[2]);
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Rotates `v` about the unit axis `k` by `a` (Rodrigues). */
function rotate(v: Vec3, k: Vec3, a: number): Vec3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  const kv = dot(k, v);
  const x: Vec3 = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]];
  return [v[0] * c + x[0] * s + k[0] * kv * (1 - c), v[1] * c + x[1] * s + k[1] * kv * (1 - c), v[2] * c + x[2] * s + k[2] * kv * (1 - c)];
}

/** Where along a segment a point is (0 at `a`, 1 at `b`) and how far from it. */
function along(p: Vec3, s: Segment): { t: number; d: number } {
  const ab = sub(s.b, s.a);
  const l2 = Math.max(1e-9, dot(ab, ab));
  const t = dot(sub(p, s.a), ab) / l2;
  const c = add(s.a, mul(ab, Math.max(0, Math.min(1, t))));
  return { t, d: len(sub(p, c)) };
}

/** The arms' direction hanging at the side, from the shoulder: down, a little forward and out. */
function hangDir(side: number): Vec3 {
  const d: Vec3 = [0.12, -1, 0.16 * side];
  return mul(d, 1 / len(d));
}

/**
 * Writes a person's rig into a figure mesh (`MESH_STRIDE` floats a vertex, as `meshOf` made it): every vertex
 * becomes a `PERSON_KIND` vertex of its limb, and a T or A pose has its arms lowered. Returns false (the mesh left
 * as it was) where the rig does not fit the mesh.
 */
export function rigMesh(data: Float32Array, count: number, rig: PersonRig): boolean {
  if (!count) return false;
  const pts = rig.points;
  let minY = Infinity;
  for (let v = 0; v < count; v++) minY = Math.min(minY, data[v * MESH_STRIDE + 1]);
  const hip_l = pts.hip_l!, hip_r = pts.hip_r!, knee_l = pts.knee_l!, knee_r = pts.knee_r!, neck = pts.neck!;
  const L = legQ((hip_l[1] + hip_r[1]) / 2 - minY);
  if (!(L > 0.05)) return false;
  const kneeH = ((knee_l[1] + knee_r[1]) / 2 - minY) / L;
  const kr = Math.max(0.2, Math.min(0.8, kneeH));
  const pelvis = pts.pelvis ?? ([(hip_l[0] + hip_r[0]) / 2, (hip_l[1] + hip_r[1]) / 2, 0] as Vec3);
  const spine = pts.spine ?? add(pelvis, mul(sub(neck, pelvis), 0.35));
  const head = pts.head ?? add(neck, [0, 0.22 * (neck[1] - pelvis[1]), 0]);
  const ground = (p: Vec3): Vec3 => [p[0], minY, p[2]];
  const segs: Segment[] = [];
  for (const [side, limb] of [['l', LIMB.legL], ['r', LIMB.legR]] as const) {
    const hip = pts[`hip_${side}`]!;
    const knee = pts[`knee_${side}`]!;
    const ankle = pts[`ankle_${side}`] ?? ground(knee);
    segs.push({ a: hip, b: knee, limb, part: 'thigh', P: hip, Q: knee });
    segs.push({ a: knee, b: ground(ankle), limb, part: 'shin', P: hip, Q: knee });
  }
  segs.push({ a: pelvis, b: neck, limb: rig.armed ? LIMB.upper : LIMB.upperFree, part: 'torso', P: spine, Q: neck });
  segs.push({ a: neck, b: head[1] > neck[1] ? add(head, mul(sub(head, neck), 0.6)) : add(neck, [0, 0.25, 0]), limb: rig.armed ? LIMB.upper : LIMB.upperFree, part: 'head', P: spine, Q: neck });
  // The arms, where the rig has them; a T or A pose lowered first.
  const lowered = !rig.armed && /^(t|a)-?pose$/i.test(rig.pose ?? '');
  const turns: { s: Vec3; k: Vec3; a: number; side: number }[] = [];
  for (const [side, limb, sgn] of [['l', LIMB.armL, -1], ['r', LIMB.armR, 1]] as const) {
    const sh = pts[`shoulder_${side}`];
    const el = pts[`elbow_${side}`];
    const wr = pts[`wrist_${side}`];
    if (!sh || !el || !wr) continue;
    const hand = add(wr, mul(sub(wr, el), 0.45));
    const lim = rig.armed ? LIMB.upper : limb;
    const P = rig.armed ? spine : sh;
    const Q = rig.armed ? neck : el;
    segs.push({ a: sh, b: el, limb: lim, part: 'upperarm', P, Q });
    segs.push({ a: el, b: hand, limb: lim, part: 'forearm', P, Q });
    if (lowered) {
      const u = sub(el, sh);
      const ul = len(u);
      const want = hangDir(sgn);
      if (ul > 1e-6) {
        const un = mul(u, 1 / ul);
        const ax: Vec3 = [un[1] * want[2] - un[2] * want[1], un[2] * want[0] - un[0] * want[2], un[0] * want[1] - un[1] * want[0]];
        const al = len(ax);
        const ang = Math.atan2(al, dot(un, want));
        if (al > 1e-6) turns.push({ s: sh, k: mul(ax, 1 / al), a: ang, side: sgn });
      }
    }
  }
  const p: Vec3 = [0, 0, 0];
  for (let v = 0; v < count; v++) {
    const o = v * MESH_STRIDE;
    p[0] = data[o];
    p[1] = data[o + 1];
    p[2] = data[o + 2];
    let best = -1;
    let bd = Infinity;
    let bt = 0;
    for (let i = 0; i < segs.length; i++) {
      const r = along(p, segs[i]);
      if (r.d < bd) {
        bd = r.d;
        best = i;
        bt = r.t;
      }
    }
    const s = segs[best];
    let wP = 1;
    let wQ = 0;
    switch (s.part) {
      case 'thigh':
        wP = smooth(-0.3, 0.12, bt);
        wQ = 0.5 * smooth(0.8, 1.2, bt);
        break;
      case 'shin':
        wQ = 0.5 + 0.5 * smooth(-0.2, 0.2, bt);
        break;
      case 'torso': {
        // From the waist up the upper body turns; below it the hips stay. Near the neck the head's turn begins.
        const ts = along(spine, s).t;
        wP = smooth(ts - 0.25, ts + 0.15, bt);
        wQ = 0.5 * smooth(0.9, 1.1, bt);
        break;
      }
      case 'head':
        wQ = 0.5 + 0.5 * smooth(-0.1, 0.15, bt);
        break;
      case 'upperarm':
        if (s.limb === LIMB.armL || s.limb === LIMB.armR) {
          wP = smooth(-0.35, 0.15, bt);
          wQ = 0.5 * smooth(0.8, 1.2, bt);
        }
        break;
      case 'forearm':
        if (s.limb === LIMB.armL || s.limb === LIMB.armR) wQ = 0.5 + 0.5 * smooth(-0.2, 0.2, bt);
        break;
    }
    let P = s.P;
    let Q = s.Q;
    // A T or A pose: the arm turned down about its shoulder (blended in where it meets the body).
    if (lowered && (s.part === 'upperarm' || s.part === 'forearm')) {
      const tr = turns.find((x) => x.side === (s.limb === LIMB.armL ? -1 : 1));
      if (tr) {
        const w = s.part === 'forearm' ? 1 : smooth(-0.35, 0.15, bt);
        const q = add(tr.s, rotate(sub(p, tr.s), tr.k, tr.a * w));
        data[o] = q[0];
        data[o + 1] = q[1];
        data[o + 2] = q[2];
        const n = rotate([data[o + 7], data[o + 8], data[o + 9]], tr.k, tr.a * w);
        data[o + 7] = n[0];
        data[o + 8] = n[1];
        data[o + 9] = n[2];
        Q = add(tr.s, rotate(sub(s.Q, tr.s), tr.k, tr.a));
        P = s.P;
      }
    }
    data[o + KIND_AT] = PERSON_KIND;
    data[o + 13] = P[0];
    data[o + 14] = P[1];
    data[o + 15] = P[2];
    data[o + 16] = Q[0];
    data[o + 17] = Q[1];
    data[o + 18] = Q[2];
    data[o + 19] = s.limb + 0.99 * Math.max(0, Math.min(1, wQ));
    data[o + 20] = Math.max(0, Math.min(1, wP));
    // The leg's length (whole mm) and the knee's height as a share of it: every vertex, for the hips' drop.
    data[o + 21] = -(Math.round(L * 1000) + Math.min(0.999, kr));
  }
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// The pose, in JavaScript (the shaders' reference)

const PI = Math.PI;
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

/** One leg's foot now: forward of the hip, lift, and how high the hip may be over it. */
function legAt(psi: number, beta: number, S: number, lift: number, R: number, L: number): [number, number, number] {
  if (psi < beta) {
    const xf = (beta * S) / 2 - S * psi;
    return [xf, 0, Math.sqrt(Math.max(R * R - xf * xf, 0))];
  }
  // Forward again in the air, leaving and meeting the ground at the speed it moved back on it (a cubic: no jolt
  // where the foot lifts or lands).
  const u = (psi - beta) / (1 - beta);
  const m = -S * (1 - beta);
  const u2 = u * u;
  const u3 = u2 * u;
  const xf = (2 * u3 - 3 * u2 + 1) * ((-beta * S) / 2) + (u3 - 2 * u2 + u) * m + (-2 * u3 + 3 * u2) * ((beta * S) / 2) + (u3 - u2) * m;
  const su = Math.sin(PI * u);
  return [xf, lift * su, Math.sqrt(Math.max(R * R - xf * xf, 0)) + 0.3 * L * su];
}

/** Rotates (x, y) about (cx, cy) by `a`, blended by `w`, into `o` (z untouched). */
function rotZ(o: number[], cx: number, cy: number, a: number, w: number, point: boolean): void {
  if (w <= 0 || a === 0) return;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const x = o[0] - (point ? cx : 0);
  const y = o[1] - (point ? cy : 0);
  const rx = x * c - y * s + (point ? cx : 0);
  const ry = x * s + y * c + (point ? cy : 0);
  o[0] += (rx - o[0]) * w;
  o[1] += (ry - o[1]) * w;
}

/** Rotates (y, z) about (cy, cz) by `a` (a lean: +a tips the top to the right), blended by `w`. */
function rotX(o: number[], cy: number, cz: number, a: number, w: number, point: boolean): void {
  if (w <= 0 || a === 0) return;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const y = o[1] - (point ? cy : 0);
  const z = o[2] - (point ? cz : 0);
  const ry = y * c - z * s + (point ? cy : 0);
  const rz = y * s + z * c + (point ? cz : 0);
  o[1] += (ry - o[1]) * w;
  o[2] += (rz - o[2]) * w;
}

/**
 * Where a person vertex (or, with `point` false, a normal) goes for a gait word `A` and a pose word `B` at `time`
 * seconds on the scene's clock - the shaders' arithmetic (`figureShaders.ts` `personPose`). `m` the mesh data, `p`
 * the vertex's offset; the result in `out`.
 */
export function personArticulate(m: Float32Array, p: number, x: number, y: number, z: number, A: number, B: number, point: boolean, time: number, out: number[]): void {
  // No words (a renderer pass that knows nothing of people): as built.
  if (A < GAIT_MARK - 0.5 && !(B >= POSE_MARK - 0.5)) {
    out[0] = x;
    out[1] = y;
    out[2] = z;
    return;
  }
  const P0 = m[p + 13], P1 = m[p + 14], P2 = m[p + 15];
  const Q0 = m[p + 16], Q1 = m[p + 17];
  const code = m[p + 19];
  const limb = Math.floor(code + 0.0005);
  const wQ = clamp((code - limb) / 0.99, 0, 1);
  const wP = m[p + 20];
  const lp = -m[p + 21];
  const Lmm = Math.floor(lp);
  const L = Math.max(Lmm / 1000, 0.05);
  const a0 = A >= GAIT_MARK - 0.5 ? A - GAIT_MARK : 0;
  const ai = Math.floor(a0);
  const phase = a0 - ai;
  const v = (ai % 256) / SPEED_STEPS;
  let crouch = Math.floor(ai / 256) / 7;
  const pose = poseParts(B);
  const act = pose.action;
  const pr = pose.progress;
  // The gait.
  const vn = v / L;
  const run = smoothstep(1.8, 3.6, vn);
  const S = gaitStride(v, L);
  const beta = 0.62 - 0.24 * run;
  const lift = L * (0.1 + 0.18 * run) * Math.min(1, vn / 0.5);
  const R = 0.995 * L;
  let fl = legAt(phase, beta, S, lift, R, L);
  let fr = legAt(phase + 0.5 - Math.floor(phase + 0.5), beta, S, lift, R, L);
  if (act === ACTION.use) crouch = Math.max(crouch, pr);
  if (act === ACTION.air) {
    const h = pr * 0.35 * L;
    fl = [0, h, L];
    fr = [0, h, L];
  }
  let hipY = Math.min(R, fl[2], fr[2]);
  hipY -= crouch * 0.38 * L;
  const drop = hipY - L;
  out[0] = x;
  out[1] = y;
  out[2] = z;
  const armed = limb === LIMB.upper;
  // The upper body: its pitch (aim, crouch, actions, a breath) and lean, about the waist.
  let tau = (armed ? clamp(0.5 * pose.aim, -0.6, 0.6) : 0) - crouch * 0.35 + 0.012 * Math.sin(1.9 * time + 6.283 * phase);
  let head = armed ? pose.aim - clamp(0.5 * pose.aim, -0.6, 0.6) : clamp(0.7 * pose.aim, -0.7, 0.7);
  let roll = pose.lean * PERSON_LEAN_MAX;
  if (act === ACTION.fire) tau += 0.07 * (1 - pr);
  if (act === ACTION.reload) {
    tau -= 0.3 * Math.sin(PI * pr);
    roll += 0.15 * Math.sin(PI * pr);
  }
  if (act === ACTION.use) {
    tau -= 0.45 * pr;
    head -= 0.3 * pr;
  }
  if (limb === LIMB.legL || limb === LIMB.legR) {
    const f = limb === LIMB.legL ? fl : fr;
    const tx = f[0];
    const ty = f[1] - hipY;
    const d = clamp(Math.hypot(tx, ty), 0.05 * L, R);
    // The thigh as built (hip to knee, fore and aft and up), the shin from the knee to the ground under it.
    const la = Math.max(0.02 * L, Math.hypot(Q0 - P0, P1 - Q1));
    const lb = Math.max(0.02 * L, L - (P1 - Q1));
    const th1 = Math.atan2(tx, -ty) + Math.acos(clamp((la * la + d * d - lb * lb) / (2 * la * d), -1, 1));
    const K = Math.acos(clamp((la * la + lb * lb - d * d) / (2 * la * lb), -1, 1));
    const th2 = th1 - (PI - K);
    const th1r = Math.atan2(Q0 - P0, P1 - Q1);
    rotZ(out, Q0, Q1, th2 - th1 + th1r, wQ, point);
    rotZ(out, P0, P1, th1 - th1r, wP, point);
  } else if (limb === LIMB.armL || limb === LIMB.armR) {
    const xo = limb === LIMB.armL ? fr[0] : fl[0];
    const swing = 0.9 * Math.atan2(xo, L) * (1 - 0.5 * crouch);
    rotZ(out, Q0, Q1, 0.12 + 0.9 * run, wQ, point);
    rotZ(out, P0, P1, swing, wP, point);
    rotZ(out, 0, 1.25 * L, tau, 1, point);
    rotX(out, 1.25 * L, 0, roll, 1, point);
  } else if (limb === LIMB.upper || limb === LIMB.upperFree) {
    rotZ(out, Q0, Q1, head, wQ, point);
    rotZ(out, P0, P1, tau, wP, point);
    rotX(out, P1, P2, roll, wP, point);
  }
  if (point) out[1] += drop;
  // Lying: fallen backwards when killed, on the belly, on the back.
  if (act === ACTION.dead || act === ACTION.prone || act === ACTION.supine) {
    const a = act === ACTION.dead ? 1.45 * pr : act === ACTION.prone ? -0.5 * PI * pr : 0.5 * PI * pr;
    rotZ(out, 0, 0, a, 1, point);
    if (point) out[1] += (act === ACTION.dead ? 0.12 : 0.16) * L * pr;
  }
}

function smoothstep(e0: number, e1: number, x: number): number {
  return smooth(e0, e1, x);
}

/** A person vertex's tint word (`tint.ts`) for the pose word's team colour strength. */
export function personTint(tw: number, B: number): number {
  if (!(B >= POSE_MARK - 0.5)) return tw;
  const team = Math.floor(B + 0.5) & 3;
  if (team === 3) return tw;
  const base = Math.floor(tw);
  // The team's own parts (a built person's uniform) keep it at every strength.
  if (base % 2 === 1) return tw;
  if (team === 0) return 0;
  return 2 + TEAM_WASH[team];
}

// ---------------------------------------------------------------------------------------------------------------
// The gait from the data

interface GaitState {
  x: number;
  y: number;
  z: number;
  t: number;
  phase: number;
  v: number;
  vy: number;
  word: number;
  air: number;
}

/**
 * Each person's stride phase and speed, from where they are drawn frame by frame: the phase advances by the distance
 * moved over the stride at the speed (`gaitStride`, with the speed as the gait word carries it, so the feet the
 * shader sweeps keep still on the ground), backwards when they back off; a seek, a pause or a jump of more than a
 * few metres moves nothing. The speed eases over a fifth of a second; rising or falling faster than a jump's
 * 1.6 m/s is in the air.
 */
export class GaitTracker {
  private readonly at = new Map<number, GaitState>();

  /**
   * The gait word and airborne amount for person `id` at `time`, drawn at (`x`, `y`, `z`) facing (`fx`, `fz`) at
   * `scale` world units a template metre, its legs `L` template metres long. Asked again at the same time, the same.
   */
  step(id: number, x: number, y: number, z: number, fx: number, fz: number, time: number, scale: number, L: number, crouch: number): { word: number; air: number; speed: number } {
    let s = this.at.get(id);
    if (!s) {
      s = { x, y, z, t: time, phase: (id * 0.618034) % 1, v: 0, vy: 0, word: 0, air: 0 };
      this.at.set(id, s);
    }
    const dt = time - s.t;
    const k = 1 / Math.max(1e-9, scale);
    if (dt > 0 && dt < 0.75) {
      const dx = (x - s.x) * k;
      const dz = (z - s.z) * k;
      const dy = (y - s.y) * k;
      const ds = Math.hypot(dx, dz);
      if (ds < 8) {
        const e = 1 - Math.exp(-dt / 0.2);
        s.v += (ds / dt - s.v) * e;
        s.vy += (dy / dt - s.vy) * e;
        const vq = speedQ(s.v) / SPEED_STEPS;
        const S = gaitStride(vq, legQ(L));
        const fwd = dx * fx + dz * fz;
        if (S > 0) s.phase += (fwd < -0.3 * ds ? -ds : ds) / S;
        s.phase -= Math.floor(s.phase);
      }
      s.air = Math.abs(s.vy) > 1.6 ? clamp((Math.abs(s.vy) - 1.6) / 2.4, 0.2, 1) : 0;
    } else if (dt !== 0) {
      s.v = 0;
      s.vy = 0;
      s.air = 0;
    }
    s.x = x;
    s.y = y;
    s.z = z;
    s.t = time;
    const moving = s.air > 0 ? 0 : speedQ(s.v);
    return { word: gaitWord(moving, crouch, s.phase), air: s.air, speed: s.v };
  }

  forget(): void {
    this.at.clear();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Which figures get a rig

/** Figures that do not stand on two legs as built: a stance's own build, a parachutist under its canopy. */
const NOT_STANDING = /-(crouch|prone|supine)(-|@|$)|parachut/i;

/** Model pack units' rigs by figure name (`<figure>@model:<game>:<unit>`), from the packs' index. */
const packRigs = new Map<string, PersonRig>();

/** The packs' rigs, replaced whole (`figurepack.ts` installs the index on the page and in the pack worker). */
export function setPackRigs(rigs: Map<string, PersonRig>): void {
  packRigs.clear();
  for (const [k, v] of rigs) packRigs.set(k, v);
}

/** A pack unit's rig by its figure name, if its pack wrote one. */
export function packRigOf(name: string): PersonRig | undefined {
  return packRigs.get(name);
}

/**
 * Gives a person figure its rig (`Template.rig`): its pack's, else one from its proportions; its coarse and finest
 * builds the same (they share its frame), never its far or tiny builds. Figures that do not stand get none.
 */
export function attachRig(name: string, t: Template | null): Template | null {
  if (!t || t.rig !== undefined || NOT_STANDING.test(name)) return t;
  const rig = packRigs.get(name) ?? syntheticRig(t);
  if (!rig) return t;
  t.rig = rig;
  const coarse = t.coarse;
  if (coarse)
    t.coarse = () => {
      const c = coarse();
      if (c && c !== t && c.rig === undefined) c.rig = rig;
      return c;
    };
  const fine = t.fine;
  if (fine)
    t.fine = () => {
      const f = fine();
      if (f && f.rig === undefined) f.rig = rig;
      return f;
    };
  return t;
}

/** A person figure's builder with its rig attached (`attachRig`). */
export function withPersonRig(name: string, build: () => Template): () => Template {
  const b = () => attachRig(name, build())!;
  return b;
}
