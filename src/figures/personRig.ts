/**
 * People in motion: a person figure (a built one or a game's model) walks, runs, crouches, aims, fires, reloads,
 * kneels to plant or defuse, jumps and falls when killed, all from the data, drawn by the GPU without bones.
 *
 * The rig. A person's mesh is split once into segments by its joints (`PersonRig`: a game's skeleton as its
 * extractor wrote it in `model-pack.json`, else points found in the figure's own shape, `shapeRig`, `syntheticRig`): the
 * thighs and shins, the upper arms and forearms, the torso and the head. Each vertex gets its segment and how far it
 * follows the joint above it and the one below (a smooth blend at the hip, knee, shoulder, elbow, waist and neck),
 * written into the mesh's articulation floats as vertex kind `PERSON_KIND` (`rigMesh`). A game model in a T or A pose
 * (Counter-Strike's agents, Siege's operators) has its arms lowered there once.
 *
 * The pose. Three instance floats carry it (`instances.ts`): the turret yaw slot holds the gait word (`gaitWord`:
 * speed in 1/16 m/s and the stride phase as its fraction), the gun elevation slot the pose word (`poseWord`: team
 * colour strength, lean, aim pitch, an action and its progress), the up axis's x the stance word (`stanceWord`: how
 * far down to a crouch or to the ground, on the back, the way the legs go, in the air). The shaders
 * (`figureShaders.ts`) and `personArticulate` (the same arithmetic in JavaScript) turn them into the legs' angles by
 * two-bone IK on a foot path that stands still on the ground while it carries the body (the stride phase advances
 * with the distance the person moves, `personMotion.ts`, by the same `gaitStride` the shader sweeps the feet by), the
 * hips lowered so the standing leg reaches the ground, the legs turned to the way walked, the arms swung against the
 * legs where no weapon is held, a weapon and the hands on it kept on the aim whatever the body does, and the whole
 * body fallen, lying or crouched as the words say.
 *
 * Far off nothing of this is done: the far and tiny builds keep no rig.
 */

import type { Template } from './kit';
import { splitHeld } from './heldName';

type Vec3 = [number, number, number];

/** The vertex kind of a person's mesh (`instances.ts`: 0 fixed, 1-3 turret and guns, 4 spin, 5 gear). */
export const PERSON_KIND = 6;

/**
 * Limbs, the integer part of a person vertex's limb code; `base`: on the ground under them, never moved; `hold`: a weapon
 * and the arms on it; `item`: the item a model pack's person holds (`holdItem.ts`), moved as `hold` and put away (drawn
 * as nothing) while the row's hands hold none (`itemAway`).
 */
export const LIMB = { base: 0, upper: 1, legL: 2, legR: 3, armL: 4, armR: 5, upperFree: 6, hold: 7, item: 8 } as const;

/**
 * A mesh vertex of a held item before `rigMesh` (`instances.ts` marks the template's `held` vertices with it in the slot
 * that holds the leg once rigged, `GUN_AT`): rigged as `LIMB.item`, whatever it is nearest to.
 */
export const HELD_MARK = 0.5;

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
  /** Holds a weapon in both hands: the arms and it stay on the aim and do not swing. */
  armed: boolean;
  /** The pose the mesh is in: 'tpose' and 'apose' have their arms lowered by `rigMesh`. */
  pose?: string;
  /** The joints are found in the mesh (`shapeRig`), not the model's own: too rough to say how an elbow is bent. */
  found?: boolean;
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
  // Feet below the hips, the neck above them: anything else is no standing person (a rider, a serpent). A knee may
  // come up above the hips (a unit whose rest pose is a deep squat); without ankles the knees stand for the feet.
  const hipY = (points.hip_l![1] + points.hip_r![1]) / 2;
  const foot = (s: 'l' | 'r') => (points[`ankle_${s}`] ?? points[`knee_${s}`]!)[1] < hipY;
  if (!(foot('l') && foot('r') && points.neck![1] > hipY)) return null;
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
  const f = feetOf(surfacePoints(t, 2.5e-4 * H * H), y0, H);
  if (!f) return null;
  const fx = f[0];
  const fz = Math.min(0.12 * H, Math.max(0.04 * H, f[1]));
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

/**
 * Where a figure's feet are (how far before its middle, how far to each side), from points on its surface; null where it
 * stands on no two legs. What lies flat on the ground under it (the ring in its side's colour) is none of it, and what
 * stands on the ground round it (a tool box) may be a part; a horse's legs, a serpent's body are too much of it, and
 * under a robe there is no air between the legs.
 */
function feetOf(V: ArrayLike<number>, y0: number, H: number): [number, number] | null {
  let sx = 0, sz = 0, n = 0, round = 0, low = 0, between = 0;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < V.length; i += 3) {
    const y = (V[i + 1] - y0) / H;
    if (y < 0.03 || y > 0.28) continue;
    const out = Math.hypot(V[i], V[i + 2]) > 0.24 * H;
    if (y > 0.1 && !out) {
      low++;
      if (Math.abs(V[i + 2]) < 0.012 * H) between++;
    }
    if (y > 0.2) continue;
    if (out) {
      round++;
      continue;
    }
    n++;
    sx += V[i];
    sz += Math.abs(V[i + 2]);
    x0 = Math.min(x0, V[i]);
    x1 = Math.max(x1, V[i]);
    z0 = Math.min(z0, V[i + 2]);
    z1 = Math.max(z1, V[i + 2]);
  }
  if (!n || !low || round > 0.4 * (n + round) || between > 0.04 * low || x1 - x0 > 0.45 * H || z1 - z0 > 0.42 * H) return null;
  return [sx / n, sz / n];
}

/** The middle one of `a` (sorted here). */
function median(a: number[]): number {
  a.sort((x, y) => x - y);
  return a.length ? a[a.length >> 1] : NaN;
}

/** Points spread evenly over a figure's surface, one to each `cell` of it: a face counts by its size, not its triangles. */
function surfacePoints(t: Template, cell: number): number[] {
  const out: number[] = [];
  let owed = 0.5;
  let k = 0;
  for (const d of [t.team, t.fixed])
    for (let o = 0; o + 20 < d.length; o += 21) {
      const ux = d[o + 7] - d[o], uy = d[o + 8] - d[o + 1], uz = d[o + 9] - d[o + 2];
      const vx = d[o + 14] - d[o], vy = d[o + 15] - d[o + 1], vz = d[o + 16] - d[o + 2];
      owed += (0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)) / cell;
      if (!Number.isFinite(owed)) owed = 0;
      for (; owed >= 1 && out.length < 300000; owed--) {
        // A spread that never clumps (the plastic number's), folded into the triangle.
        k++;
        let a = (k * 0.7548776662) % 1;
        let b = (k * 0.569840291) % 1;
        if (a + b > 1) {
          a = 1 - a;
          b = 1 - b;
        }
        out.push(d[o] + a * ux + b * vx, d[o + 1] + a * uy + b * vy, d[o + 2] + a * uz + b * vz);
      }
    }
  return out;
}

/**
 * A rig from the shape of a person who stands with the arms held out (a game's model as its artists made it, in a T or
 * A pose, with no skeleton in its file: Counter-Strike's agents): the hands are the farthest points to the sides, the
 * shoulders where the arms leave the body, the legs' joints in the middle of each leg at the heights a person has them.
 * Null for any other shape.
 */
export function shapeRig(t: Template): PersonRig | null {
  const y0 = t.min[1];
  const H = t.max[1] - y0;
  if (!(H > 0.3) || t.anchor !== 'ground') return null;
  const V = surfacePoints(t, 2.5e-4 * H * H);
  for (let i = 1; i < V.length; i += 3) V[i] -= y0;
  const n = V.length / 3;
  let zl = 0, zr = 0;
  for (let i = 0; i < n; i++) {
    const y = V[i * 3 + 1] / H;
    if (y < 0.35 || y > 0.95) continue;
    zl = Math.min(zl, V[i * 3 + 2]);
    zr = Math.max(zr, V[i * 3 + 2]);
  }
  // Both arms out, about as far.
  if (-zl < 0.24 * H || zr < 0.24 * H || Math.abs(zr + zl) > 0.12 * H) return null;
  /** The middle (x, y, |z|) of the points of one side that `take` wants; null for fewer than three. */
  const mid = (side: number, take: (x: number, y: number, z: number) => boolean): Vec3 | null => {
    const X: number[] = [], Y: number[] = [], Z: number[] = [];
    for (let i = 0; i < n; i++) {
      const z = V[i * 3 + 2] * side;
      if (z < 0 || !take(V[i * 3], V[i * 3 + 1], z)) continue;
      X.push(V[i * 3]);
      Y.push(V[i * 3 + 1]);
      Z.push(z);
    }
    return X.length < 3 ? null : [median(X), median(Y), median(Z)];
  };
  // Two legs with air between them, not a skirt, a robe or a mount.
  if (!feetOf(V, 0, H)) return null;
  const points: PersonRig['points'] = {};
  const put = (name: RigPointName, side: number, p: Vec3) => void (points[name] = [p[0], p[1] + y0, p[2] * side]);
  // The top of the shoulder, just outside the neck and the head: a little under it is the joint.
  let top = 0;
  for (const side of [-1, 1]) {
    let m = 0;
    for (let i = 0; i < n; i++) {
      const z = V[i * 3 + 2] * side;
      if (z > 0.095 * H && z < 0.12 * H) m = Math.max(m, V[i * 3 + 1]);
    }
    top += m / 2;
  }
  const sy = top - 0.035 * H;
  if (sy < 0.66 * H || sy > 0.88 * H) return null;
  // The person under the helmet: shoulders are at 0.815 of a person's height.
  const P = Math.max(0.82 * H, Math.min(H, sy / 0.815));
  for (const [side, k] of [[-1, 'l'], [1, 'r']] as const) {
    const reach = side < 0 ? -zl : zr;
    const tip = mid(side, (_x, y, z) => z > reach - 0.02 * H && y > 0.3 * H);
    const chest = mid(side, (_x, y, z) => Math.abs(y - sy) < 0.03 * H && z > 0.08 * H && z < 0.13 * H);
    if (!tip || !chest) return null;
    const sh: Vec3 = [chest[0], sy, 0.108 * P];
    const arm = sub(tip, sh);
    const al = len(arm);
    if (al < 0.25 * P || al > 0.6 * P) return null;
    // The elbow in the middle of the arm there, a little bent as it is.
    const want = add(sh, mul(arm, 0.42));
    const at = mid(side, (_x, y, z) => Math.abs(z - want[2]) < 0.015 * H && Math.abs(y - want[1]) < 0.09 * H);
    const el: Vec3 = at && Math.hypot(at[0] - want[0], at[1] - want[1]) < 0.06 * H ? [at[0], at[1], want[2]] : want;
    // The palm in the middle of the hand, as far from the tip as one is; the wrist that has it there (`PALM`).
    // The hand's end is the farthest from the shoulder: fingers hang under the farthest point to the side.
    const from = (x: number, y: number, z: number) => (z > 0.6 * reach ? len(sub([x, y, z], sh)) : 0);
    let far = 0;
    for (let i = 0; i < n; i++) far = Math.max(far, from(V[i * 3], V[i * 3 + 1], V[i * 3 + 2] * side));
    const palm = mid(side, (x, y, z) => Math.abs(from(x, y, z) - far + 0.047 * P) < 0.015 * P) ?? add(sh, mul(arm, 0.87));
    const wr = add(el, mul(sub(palm, el), 1 / PALM));
    put(`shoulder_${k}`, side, sh);
    put(`elbow_${k}`, side, el);
    put(`wrist_${k}`, side, wr);
    const leg = (h: number, w: number) => mid(side, (_x, y, z) => Math.abs(y - h * P) < w * P && z < 0.2 * H);
    const ankle = leg(0.05, 0.02);
    const knee = leg(0.285, 0.02);
    const hip = leg(0.52, 0.02);
    if (!ankle || !knee || !hip) return null;
    if (knee[2] < 0.025 * H || knee[2] > 0.16 * H) return null;
    put(`ankle_${k}`, side, [ankle[0], 0.05 * P, ankle[2]]);
    put(`knee_${k}`, side, [knee[0], 0.285 * P, knee[2]]);
    // Pouches and holsters hang at the hips: the joint stays over the knee.
    put(`hip_${k}`, side, [Math.max(knee[0] - 0.02 * P, Math.min(knee[0] + 0.04 * P, hip[0])), 0.525 * P, Math.max(0.045 * P, Math.min(0.065 * P, knee[2]))]);
  }
  // Both arms alike: a pad or a pouch on one side moves what is measured there.
  for (const k of ['shoulder', 'elbow', 'wrist'] as const) {
    const l = points[`${k}_l`]!, r = points[`${k}_r`]!;
    const x = (l[0] + r[0]) / 2, y = (l[1] + r[1]) / 2, z = (r[2] - l[2]) / 2;
    points[`${k}_l`] = [x, y, -z];
    points[`${k}_r`] = [x, y, z];
  }
  const body = (h: number): Vec3 => {
    const a = mid(1, (_x, y, z) => Math.abs(y - h * P) < 0.02 * P && z < 0.1 * H) ?? [0, 0, 0];
    return [a[0], y0 + h * P, 0];
  };
  points.pelvis = body(0.53);
  points.spine = body(0.62);
  points.neck = body(0.855);
  points.head = [points.neck[0], y0 + 0.93 * P, 0];
  return { armed: false, pose: 'apose', found: true, points };
}

// ---------------------------------------------------------------------------------------------------------------
// Instance words

const PI = Math.PI;

/** Speed steps a metre a second in the gait word. */
export const SPEED_STEPS = 16;
const SPEED_MAX = 255;
/** Aim pitch steps in the pose word, radians (a 126th of a half turn). */
export const AIM_STEP = Math.PI / 126;
/** The upper body's lean at a full lean, radians (as `posture.ts` `LEAN_MAX`). */
export const PERSON_LEAN_MAX = (25 * Math.PI) / 180;

/**
 * What a person does, in the pose word: `surrender` the hands up, `cuffed` the hands bound behind the back, `weapon`
 * how the hands hold the weapon (its progress is the `WEAPON` state, not a share of time).
 */
export const ACTION = { none: 0, fire: 1, reload: 2, use: 3, surrender: 4, dead: 5, cuffed: 6, weapon: 7 } as const;
export type ActionCode = (typeof ACTION)[keyof typeof ACTION];

/** Team colour on a person: 0 off (its own colours), 1 subtle, 2 strong, 3 as the mesh has it. */
export type TeamTint = 0 | 1 | 2 | 3;
/** How much of a person's own colours is the team's at each strength (`TINT_WASH` amounts, `tint.ts`). */
export const TEAM_WASH = [0, 0.3, 0.55] as const;

/**
 * Marks on the words: a slot below them is no word (a pass that knows nothing of people: `NO_PITCH`, an up axis) and
 * draws the person standing still in the mesh's own colours. The two upper ones leave 23 bits a float32 holds exactly.
 */
export const GAIT_MARK = 4096;
export const POSE_MARK = 8388608;
export const STANCE_MARK = 8388608;

/** A speed (template metres a second) as the gait word has it. */
export function speedQ(v: number): number {
  return Math.max(0, Math.min(SPEED_MAX, Math.round(v * SPEED_STEPS)));
}

/** The gait word (instance turret-yaw slot): speed steps, stride phase 0..1. */
export function gaitWord(speedSteps: number, phase: number): number {
  const f = phase - Math.floor(phase);
  // Kept below the next integer: a phase of 0.99999 must not carry into the speed.
  return GAIT_MARK + Math.max(0, Math.min(SPEED_MAX, speedSteps | 0)) + Math.min(f, 0.9995);
}

/** The pose word (instance gun-elevation slot): team colour strength, lean -1..1, aim pitch (radians), action, progress 0..1. */
export function poseWord(team: TeamTint, lean: number, aim: number, action: number, progress: number): number {
  const l = Math.max(0, Math.min(30, Math.round((Math.max(-1, Math.min(1, lean)) + 1) * 15)));
  const a = Math.max(0, Math.min(126, Math.round(aim / AIM_STEP) + 63));
  const p = Math.max(0, Math.min(63, Math.round(progress * 63)));
  return POSE_MARK + (team & 3) + 4 * l + 128 * a + 16384 * (action & 7) + 131072 * p;
}

/** Steps of the stance's level in the stance word, a level. */
export const LEVEL_STEPS = 127;
/** The bits of the left hand's reach (0..15, `REACH_STEP`) in the stance word: two over the level's eight, two at the top. */
export function reachBits(reach: number): number {
  const r = Math.max(0, Math.min(15, reach | 0));
  return 256 * (r >> 2) + 2097152 * (r & 3);
}
/** The turn of the legs in the stance word: steps a quarter turn. */
const LEG_STEPS = 63;

/** Which seat somebody sits in (`sitWord`): `any` where the recording says only that they are in the vehicle. */
export const SEAT = { any: 0, passenger: 1, driver: 2, gunner: 3, commander: 4 } as const;
export type SeatCode = (typeof SEAT)[keyof typeof SEAT];
/** The level of the stance word (`LEVEL_STEPS` steps; lying is 254) that says they sit, the seat in the air's bits. */
export const SITS = 255;
/**
 * Sitting, by seat (`SEAT`): how far before the hips the feet are and how high the hips over them (leg lengths), the
 * back's turn (backwards positive), the elbow's and the shoulder's turn and the hands' turn inwards, radians. Hands on
 * the thighs; a driver's on the wheel before them, the legs stretched to the pedals; a gunner's up on the grips.
 */
export const SIT: readonly (readonly [number, number, number, number, number, number])[] = [
  [0.5, 0.52, 0.04, 0.95, 0.3, 0.12],
  [0.5, 0.52, 0.04, 0.95, 0.3, 0.12],
  [0.7, 0.44, 0.14, 0.7, 0.85, 0.15],
  [0.5, 0.52, 0, 1, 0.75, 0.25],
  [0.5, 0.52, 0.04, 0.95, 0.3, 0.12],
];
/** A grown person's leg, metres. */
export const USUAL_LEG_M = 0.9;
/** How high the hips are over the feet in a seat, metres of a person `L` long in the leg. */
export const sitHeight = (seat: SeatCode, L: number): number => SIT[seat][1] * L;

/** The stance word of one who sits. */
export function sitWord(seat: SeatCode): number {
  return STANCE_MARK + SITS + 2048 * LEG_STEPS + 262144 * seat;
}

/**
 * The stance word (the up axis's x; a person's up is up): the level (0 standing, 1 crouched, 2 lying, between them on
 * the way), lying on the back, the legs' way from the body's (radians, right positive, a quarter turn at most), in the
 * air 0..1, and how far before the grip the left hand takes the item (`REACH_STEP`, 0: with the right one).
 */
export function stanceWord(level: number, supine: boolean, legs: number, air: number, reach = 0): number {
  const q = Math.max(0, Math.min(2 * LEVEL_STEPS, Math.round(level * LEVEL_STEPS)));
  const g = Math.max(0, Math.min(2 * LEG_STEPS, Math.round((legs / (PI / 2)) * LEG_STEPS) + LEG_STEPS));
  const a = Math.max(0, Math.min(7, Math.round(air * 7)));
  return STANCE_MARK + q + (supine ? 1024 : 0) + 2048 * g + 262144 * a + reachBits(reach);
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
    aim: (((b >> 7) & 127) - 63) * AIM_STEP,
    action: (b >> 14) & 7,
    progress: ((b >> 17) & 63) / 63,
  };
}

export interface StanceParts {
  level: number;
  supine: boolean;
  legs: number;
  air: number;
  reach: number;
  /** The seat they sit in (`SEAT`), -1: they do not. */
  sit: number;
}

/** A stance word's parts; none (an up axis): standing. */
export function stanceParts(C: number): StanceParts {
  if (!(C >= STANCE_MARK - 0.5)) return { level: 0, supine: false, legs: 0, air: 0, reach: 0, sit: -1 };
  const c = Math.floor(C + 0.5) - STANCE_MARK;
  if ((c & 255) === SITS) return { level: 0, supine: false, legs: 0, air: 0, reach: 4 * ((c >> 8) & 3) + ((c >> 21) & 3), sit: Math.min((c >> 18) & 7, SIT.length - 1) };
  return { level: (c & 255) / LEVEL_STEPS, supine: ((c >> 10) & 1) === 1, legs: ((((c >> 11) & 127) - LEG_STEPS) / LEG_STEPS) * (PI / 2), air: ((c >> 18) & 7) / 7, reach: 4 * ((c >> 8) & 3) + ((c >> 21) & 3), sit: -1 };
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
export const KIND_AT = 12;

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

/** The forearms' under them: a little further forward. */
function foreDir(side: number): Vec3 {
  const d: Vec3 = [0.25, -1, 0.04 * side];
  return mul(d, 1 / len(d));
}

/** The turns that lower a T or A pose's arm: about the shoulder, then its forearm about the elbow into line (an arm may stand bent). */
interface Lowered {
  s: Vec3;
  k: Vec3;
  a: number;
  side: number;
  e: Vec3;
  ek: Vec3;
  ea: number;
}

/** From one direction to another: the axis and the angle; null where they are one. */
function turnTo(f: Vec3, to: Vec3): [Vec3, number] | null {
  const l = len(f);
  if (l < 1e-6) return null;
  const u = mul(f, 1 / l);
  const x: Vec3 = [u[1] * to[2] - u[2] * to[1], u[2] * to[0] - u[0] * to[2], u[0] * to[1] - u[1] * to[0]];
  const xl = len(x);
  return xl > 1e-6 ? [mul(x, 1 / xl), Math.atan2(xl, dot(u, to))] : null;
}

function lowerArm(sh: Vec3, el: Vec3, wr: Vec3, side: number): Lowered {
  const [k, a] = turnTo(sub(el, sh), hangDir(side)) ?? [[1, 0, 0] as Vec3, 0];
  const [ek, ea] = turnTo(rotate(sub(wr, el), k, a), foreDir(side)) ?? [[1, 0, 0] as Vec3, 0];
  return { s: sh, k, a, side, e: add(sh, rotate(sub(el, sh), k, a)), ek, ea };
}

/** A point of an arm lowered: `w` of the shoulder's turn, `bend` of the elbow's. */
function lowerPoint(tr: Lowered, p: Vec3, w: number, bend: number): Vec3 {
  return add(tr.e, rotate(sub(add(tr.s, rotate(sub(p, tr.s), tr.k, tr.a * w)), tr.e), tr.ek, tr.ea * bend));
}

/** Where the body's middle is at a height, fore and aft. */
function bodyAt(y: number, pelvis: Vec3, neck: Vec3): number {
  return pelvis[0] + (neck[0] - pelvis[0]) * Math.max(0, Math.min(1, (y - pelvis[1]) / Math.max(1e-6, neck[1] - pelvis[1])));
}

/** The mesh's pieces, triangles that share corners: per vertex the number of its piece, and how many numbers there are. */
function piecesOf(data: Float32Array, count: number, tall: number): { of: Int32Array; n: number } {
  // Corners at one place are one: a tenth of a millimetre's grid for a person, by the figure's size.
  const q = 20000 / tall;
  const at = new Map<number, number>();
  const up: number[] = [];
  const find = (a: number): number => {
    while (up[a] !== a) a = up[a] = up[up[a]];
    return a;
  };
  const id = new Int32Array(count);
  for (let v = 0; v < count; v++) {
    const o = v * MESH_STRIDE;
    const key = (Math.round(data[o] * q) + 65536) * 17179869184 + (Math.round(data[o + 1] * q) + 65536) * 131072 + Math.round(data[o + 2] * q) + 65536;
    let k = at.get(key);
    if (k === undefined) {
      at.set(key, (k = up.length));
      up.push(k);
    }
    id[v] = k;
  }
  for (let v = 0; v + 2 < count; v += 3) {
    const a = find(id[v]);
    const b = find(id[v + 1]);
    if (a !== b) up[b] = a;
    const c = find(id[v + 2]);
    if (c !== find(a)) up[c] = find(a);
  }
  for (let v = 0; v < count; v++) id[v] = find(id[v]);
  return { of: id, n: up.length };
}

/** The vertices (1 each) of what lies or stands on the ground round a person and stays there: a ring, a tool box. */
function groundPieces(data: Float32Array, count: number, pieces: { of: Int32Array; n: number }, minY: number, tall: number): Uint8Array {
  const body = new Uint8Array(pieces.n);
  for (let v = 0; v < count; v++) {
    const o = v * MESH_STRIDE;
    if (data[o + 1] - minY > 0.25 * tall || Math.hypot(data[o], data[o + 2]) < 0.2 * tall) body[pieces.of[v]] = 1;
  }
  return Uint8Array.from({ length: count }, (_, v) => 1 - body[pieces.of[v]]);
}

/**
 * The vertices of what a person holds (1 each), where it is made of pieces of its own: pieces of the mesh (triangles
 * that share corners) that touch a hand and are no part of the body - they reach down to no shin and have no back. Null
 * where the arms are not known or no piece is one.
 */
function heldPieces(data: Float32Array, count: number, { of, n }: { of: Int32Array; n: number }, segs: Segment[], pts: PersonRig['points'], tall: number, pelvis: Vec3, neck: Vec3, mids: Vec3): Uint8Array | null {
  const hands = segs.filter((s) => s.part === 'forearm').map((s) => s.b);
  if (!hands.length || !pts.knee_l) return null;
  const near = new Uint8Array(n);
  const body = new Uint8Array(n);
  const knee = pts.knee_l[1];
  for (let v = 0; v < count; v++) {
    const o = v * MESH_STRIDE;
    const x = data[o], y = data[o + 1], z = data[o + 2];
    const k = of[v];
    if (!near[k]) for (const h of hands) if (Math.hypot(x - h[0], y - h[1], z - h[2]) < 0.075 * tall) near[k] = 1;
    // A shin, a back below the shoulders, a shoulder's outside.
    if (y < 0.8 * knee || (y > pelvis[1] && y < mids[1] && x < bodyAt(y, pelvis, neck) - 0.06 * tall)) body[k] = 1;
  }
  const out = new Uint8Array(count);
  let any = 0;
  for (let v = 0; v < count; v++) {
    const k = of[v];
    if (near[k] && !body[k]) any += out[v] = 1;
  }
  // A glove or a watch alone is no weapon.
  return any >= 24 ? out : null;
}

/**
 * Cuts a mesh's triangles where a person bends (`ys`: heights), so a leg made of two long faces has a knee. `count`
 * vertices of `data` in; the new data out (the same where nothing is cut).
 */
export function cutAcross(data: Float32Array, count: number, ys: readonly number[]): Float32Array {
  let now: number[][] = [];
  for (let v = 0; v < count; v++) now.push([...data.subarray(v * MESH_STRIDE, (v + 1) * MESH_STRIDE)]);
  const between = (a: number[], b: number[], y: number): number[] => {
    const s = (y - a[1]) / (b[1] - a[1]);
    const o = a.map((x, i) => (i < 11 ? x + (b[i] - x) * s : x));
    o[1] = y;
    return o;
  };
  for (const y of ys) {
    const next: number[][] = [];
    for (let t = 0; t + 2 < now.length; t += 3) {
      const T = [now[t], now[t + 1], now[t + 2]];
      const side = T.map((p) => (p[1] > y + 1e-4 ? 1 : p[1] < y - 1e-4 ? -1 : 0));
      if (!side.includes(1) || !side.includes(-1)) {
        next.push(...T);
        continue;
      }
      // The corner alone on its side first, or the one on the line.
      let k = side.findIndex((s, i) => s !== 0 && s !== side[(i + 1) % 3] && s !== side[(i + 2) % 3]);
      if (side.includes(0)) k = side.indexOf(0);
      const [a, b, c] = [T[k], T[(k + 1) % 3], T[(k + 2) % 3]];
      if (side[k] === 0) {
        const m = between(b, c, y);
        next.push(a, b, m, a, m, c);
      } else {
        const m = between(a, b, y);
        const n = between(a, c, y);
        next.push(a, m, n, m, b, c, m, c, n);
      }
    }
    now = next;
  }
  if (now.length === count) return data;
  const out = new Float32Array(now.length * MESH_STRIDE);
  now.forEach((p, i) => out.set(p, i * MESH_STRIDE));
  return out;
}

/** From this lean of a thigh or shin on a model stands with bent legs (radians); beyond the second it kneels or sits. */
const BENT = (15 * Math.PI) / 180;
const KNEELS = (75 * Math.PI) / 180;

/**
 * Stands a model up that was made in a crouch or a firing stance (Arma's, Reforger's and Battlefield's soldiers): the
 * walk (`legAt`) turns legs that hang straight down from the hips. Each leg is laid straight under its hip, the feet
 * kept flat, and the whole figure raised by what the legs got longer. `data` is changed in place; returns the rig of
 * the model as it stands then (`rig` itself, and `data` untouched, where the legs are straight, not known or far too
 * bent).
 */
export function standUp(data: Float32Array, count: number, rig: PersonRig): PersonRig {
  const p = rig.points;
  if (rig.found || !p.ankle_l || !p.ankle_r || !p.hip_l || !p.hip_r || !p.knee_l || !p.knee_r || !p.neck) return rig;
  const lean = (a: Vec3, b: Vec3) => Math.atan2(Math.abs(b[0] - a[0]), a[1] - b[1]);
  const most = Math.max(lean(p.hip_l, p.knee_l), lean(p.hip_r, p.knee_r), lean(p.knee_l, p.ankle_l), lean(p.knee_r, p.ankle_r));
  if (!(most > BENT) || most > KNEELS) return rig;
  let minY = Infinity;
  for (let v = 0; v < count; v++) minY = Math.min(minY, data[v * MESH_STRIDE + 1]);
  const tall = Math.max(0.3, (p.neck[1] - minY) / 0.85);
  const pelvis = p.pelvis ?? mul(add(p.hip_l, p.hip_r), 0.5);
  const legs = ([['l', p.hip_l, p.knee_l, p.ankle_l], ['r', p.hip_r, p.knee_r, p.ankle_r]] as const).map(([side, hip, knee, ankle]) => ({ side, hip, knee, ankle, long: len(sub(knee, hip)) + len(sub(ankle, knee)) }));
  const low = Math.min(p.ankle_l[1], p.ankle_r[1]);
  // Both feet flat on one ground, as far under the hips as the legs reach.
  const base = (p.hip_l[1] + p.hip_r[1] - legs[0].long - legs[1].long) / 2;
  const rise = low - base;
  if (!(rise > 0) || rise > 0.4 * (low - minY + legs[0].long)) return rig;
  const made = legs.map((g) => {
    const y = base + (g.ankle[1] - low);
    const k = len(sub(g.knee, g.hip)) / g.long;
    const ankle: Vec3 = [g.hip[0], y, g.hip[2]];
    const knee: Vec3 = [g.hip[0], g.hip[1] + (y - g.hip[1]) * k, g.hip[2]];
    return { ...g, newKnee: knee, newAnkle: ankle, thigh: toDown(sub(g.knee, g.hip)), shin: toDown(sub(g.ankle, g.knee)) };
  });
  // Nearest to what: a leg's two bones, the body or an arm.
  const rest: Segment[] = [{ a: pelvis, b: p.neck, limb: 0, part: 'torso', P: pelvis, Q: p.neck }];
  const arms: Segment[] = [];
  for (const s of ['l', 'r'] as const) {
    const [sh, el, wr] = [p[`shoulder_${s}`], p[`elbow_${s}`], p[`wrist_${s}`]];
    if (sh && el && wr) arms.push({ a: sh, b: el, limb: 0, part: 'upperarm', P: sh, Q: el }, { a: el, b: add(wr, mul(sub(wr, el), 0.45)), limb: 0, part: 'forearm', P: sh, Q: el });
  }
  const mids = p.shoulder_l && p.shoulder_r ? mul(add(p.shoulder_l, p.shoulder_r), 0.5) : p.neck;
  const pieces = piecesOf(data, count, tall);
  const still = groundPieces(data, count, pieces, minY, tall);
  const held = rig.armed ? heldPieces(data, count, pieces, [...rest, ...arms], p, tall, pelvis, p.neck, mids) : null;
  const q: Vec3 = [0, 0, 0];
  for (let v = 0; v < count; v++) {
    const o = v * MESH_STRIDE;
    for (let i = 0; i < 3; i++) q[i] = data[o + i];
    // A stand under the feet stays; a buckle or lace of a leg set far out goes with it.
    if (still[v] && !made.some((g) => Math.min(along(q, { a: g.hip, b: g.knee } as Segment).d, along(q, { a: g.knee, b: g.ankle } as Segment).d) < 0.08 * tall)) continue;
    let y = q[1];
    if (data[o + 21] !== HELD_MARK && !held?.[v]) {
      let best: (typeof made)[number] | null = null;
      let near = Math.min(...rest.map((s) => along(q, s).d));
      for (const s of arms) {
        const d = along(q, s).d;
        if (d < 0.045 * tall) near = Math.min(near, d);
      }
      let hipW = 1;
      let kneeW = 0;
      for (const g of made) {
        const t = along(q, { a: g.hip, b: g.knee } as Segment);
        const s = along(q, { a: g.knee, b: g.ankle } as Segment);
        const down = q[1] < g.ankle[1] ? Math.min(s.d, Math.hypot(q[0] - g.ankle[0], q[2] - g.ankle[2])) : s.d;
        if (Math.min(t.d, down) >= near) continue;
        near = Math.min(t.d, down);
        best = g;
        const thigh = t.d <= down;
        hipW = thigh ? smooth(-0.3, 0.12, t.t) : 1;
        kneeW = thigh ? 0.5 * smooth(0.8, 1.2, t.t) : 0.5 + 0.5 * smooth(-0.2, 0.2, s.t);
      }
      if (best) {
        const g = best;
        const footW = smooth(0.8, 1.05, along(q, { a: g.knee, b: g.ankle } as Segment).t);
        const a = add(g.hip, turnBy(g.thigh, sub(q, g.hip)));
        const b = add(g.newKnee, turnBy(g.shin, sub(q, g.knee)));
        const c = add(g.newAnkle, sub(q, g.ankle));
        const n: Vec3 = [data[o + 7], data[o + 8], data[o + 9]];
        const na = turnBy(g.thigh, n);
        const nb = turnBy(g.shin, n);
        const [wa, wb, wc] = [hipW * (1 - kneeW), hipW * kneeW * (1 - footW), hipW * kneeW * footW];
        const r = [0, 1, 2].map((i) => n[i] * (1 - hipW + wc) + na[i] * wa + nb[i] * wb);
        const l = Math.hypot(r[0], r[1], r[2]) || 1;
        for (let i = 0; i < 3; i++) {
          data[o + i] = q[i] * (1 - hipW) + a[i] * wa + b[i] * wb + c[i] * wc;
          data[o + 7 + i] = r[i] / l;
        }
        y = data[o + 1];
      }
    }
    data[o + 1] = y + rise;
  }
  const points: PersonRig['points'] = {};
  for (const n of NAMES) if (p[n]) points[n] = [p[n]![0], p[n]![1] + rise, p[n]![2]];
  for (const g of made) {
    points[`knee_${g.side}`] = [g.newKnee[0], g.newKnee[1] + rise, g.newKnee[2]];
    points[`ankle_${g.side}`] = [g.newAnkle[0], g.newAnkle[1] + rise, g.newAnkle[2]];
  }
  return { ...rig, points };
}

/** The shortest turn that takes the direction `d` straight down: its axis and angle (`turnBy`). */
function toDown(d: Vec3): { k: Vec3; a: number } {
  const l = len(d) || 1;
  // d x (0, -1, 0).
  const k: Vec3 = [d[2], 0, -d[0]];
  const s = Math.hypot(k[0], k[2]);
  return s < 1e-6 * l ? { k: [1, 0, 0], a: 0 } : { k: [k[0] / s, 0, k[2] / s], a: Math.atan2(s, -d[1]) };
}
const turnBy = (r: { k: Vec3; a: number }, v: Vec3): Vec3 => (r.a ? rotate(v, r.k, r.a) : v);

/** The heights a rig's legs and waist bend at, for `cutAcross`. */
export function bends(rig: PersonRig, minY: number): number[] {
  const p = rig.points;
  const knee = (p.knee_l![1] + p.knee_r![1]) / 2;
  const hip = (p.hip_l![1] + p.hip_r![1]) / 2;
  const L = hip - minY;
  return [minY + 0.1 * L, knee - 0.12 * L, knee - 0.04 * L, knee + 0.04 * L, knee + 0.12 * L, hip - 0.15 * L, hip - 0.05 * L];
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
  // What a weapon and the arms on it turn about: between the shoulders.
  const tall = Math.max(0.3, (neck[1] - minY) / 0.85);
  const mids = pts.shoulder_l && pts.shoulder_r ? mul(add(pts.shoulder_l, pts.shoulder_r), 0.5) : add(neck, [0, -0.04 * tall, 0]);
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
  const turns: Lowered[] = [];
  // An arm's vertices say how long it is below the elbow (`holdArm`), half leg lengths.
  const below = new Map(armsOf(rig).map((x) => [x.side < 0 ? LIMB.armL : LIMB.armR, Math.min(0.999, x.f / (2 * L))] as [number, number]));
  for (const [side, limb, sgn] of [['l', LIMB.armL, -1], ['r', LIMB.armR, 1]] as const) {
    const sh = pts[`shoulder_${side}`];
    const el = pts[`elbow_${side}`];
    const wr = pts[`wrist_${side}`];
    if (!sh || !el || !wr) continue;
    const hand = add(wr, mul(sub(wr, el), 0.45));
    const lim = rig.armed ? LIMB.hold : limb;
    const P = rig.armed ? spine : sh;
    const Q = rig.armed ? mids : el;
    segs.push({ a: sh, b: el, limb: lim, part: 'upperarm', P, Q });
    segs.push({ a: el, b: hand, limb: lim, part: 'forearm', P, Q });
    if (lowered) turns.push(lowerArm(sh, el, wr, sgn));
  }
  // The weapon: its own piece of the mesh in the hands. Where none is, what is far before the body.
  const pieces = piecesOf(data, count, tall);
  const still = groundPieces(data, count, pieces, minY, tall);
  const held = rig.armed ? heldPieces(data, count, pieces, segs, pts, tall, pelvis, neck, mids) : null;
  const inner = pts.shoulder_l && pts.shoulder_r ? 0.45 * (Math.abs(pts.shoulder_l[2]) + Math.abs(pts.shoulder_r[2])) : 0;
  const p: Vec3 = [0, 0, 0];
  for (let v = 0; v < count; v++) {
    const o = v * MESH_STRIDE;
    p[0] = data[o];
    p[1] = data[o + 1];
    p[2] = data[o + 2];
    let best = -1;
    let bd = Infinity;
    let bt = 0;
    // Arms held out leave the body at the shoulders: what lies further in is the body, a vest or a pack on it.
    const body = lowered && Math.abs(p[2]) < inner;
    for (let i = 0; i < segs.length; i++) {
      if (body && (segs[i].part === 'upperarm' || segs[i].part === 'forearm')) continue;
      const r = along(p, segs[i]);
      // Hands on a weapon before the belly: an arm is only as thick as an arm.
      if (rig.armed && r.d > 0.045 * tall && (segs[i].part === 'upperarm' || segs[i].part === 'forearm')) continue;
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
        if (s.limb === LIMB.hold) wQ = smooth(-0.1, 0.6, bt);
        else {
          wP = lowered ? smooth(1, 1.35, Math.abs(p[2]) / Math.max(1e-6, inner)) : smooth(-0.35, 0.15, bt);
          wQ = 0.5 * smooth(0.8, 1.2, bt);
        }
        break;
      case 'forearm':
        wQ = s.limb === LIMB.hold ? 1 : 0.5 + 0.5 * smooth(-0.2, 0.2, bt);
        break;
    }
    let P = s.P;
    let Q = s.Q;
    let limb = s.limb;
    if (data[o + 21] === HELD_MARK) {
      // A held item (`holdItem.ts`): in the hands, turned with the aim about between the shoulders.
      limb = LIMB.item;
      P = spine;
      Q = mids;
      wP = wQ = 1;
    } else if (still[v]) {
      limb = LIMB.base;
      wP = wQ = 0;
    } else if (held) {
      if (held[v]) {
        limb = LIMB.hold;
        P = spine;
        Q = mids;
        wP = wQ = 1;
      }
    } else if (rig.armed && s.part !== 'shin' && s.part !== 'upperarm' && s.part !== 'forearm' && p[1] > pelvis[1] - 0.06 * tall) {
      // A weapon before the body or the hands on it, whatever they are nearest to, and a tube over the shoulder.
      const off = p[0] - bodyAt(p[1], pelvis, neck);
      const w = s.part === 'head' ? smooth(0.11 * tall, 0.15 * tall, off) : Math.max(smooth(0.075 * tall, 0.12 * tall, off), p[1] > mids[1] + 0.02 * tall ? smooth(0.11 * tall, 0.15 * tall, -off) : 0);
      if (w > 0) {
        limb = LIMB.hold;
        wP = s.part === 'torso' ? wP : 1;
        wQ = w;
        P = spine;
        Q = mids;
      }
    }
    // A T or A pose: the arm turned down about its shoulder (blended in where it meets the body).
    if (lowered && limb !== LIMB.item && (s.part === 'upperarm' || s.part === 'forearm')) {
      const tr = turns.find((x) => x.side === (s.limb === LIMB.armL ? -1 : 1));
      if (tr) {
        const w = s.part === 'forearm' ? 1 : wP;
        const q = lowerPoint(tr, p, w, wQ);
        data[o] = q[0];
        data[o + 1] = q[1];
        data[o + 2] = q[2];
        const n = rotate(rotate([data[o + 7], data[o + 8], data[o + 9]], tr.k, tr.a * w), tr.ek, tr.ea * wQ);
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
    data[o + 19] = limb + 0.99 * Math.max(0, Math.min(1, wQ));
    data[o + 20] = Math.max(0, Math.min(1, wP));
    // The leg's length (whole mm) and the knee's height as a share of it: every vertex, for the hips' drop.
    data[o + 21] = -(Math.round(L * 1000) + (below.get(limb) ?? Math.min(0.999, kr)));
  }
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// The pose, in JavaScript (the shaders' reference)

const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

/** The ankle's height, leg lengths: the foot below it stays flat while the leg over it turns. */
export const ANKLE = 0.08;
/** How far a foot turns against its shin to stay flat, radians: toes up, heel up. */
export const FOOT_UP = 0.35;
export const FOOT_DOWN = 0.75;

/** The ground a foot covers under the body in one step at most, leg lengths: a runner is in the air between two steps. */
export const SWEEP = 1;
/** How much farther a foot goes behind the hip than before it, and how high the ankle is over a heel that lands, leg lengths. */
export const BEHIND = 0.08;
export const HEEL = 0.03;

/** What both legs share at a pace (`legAt`): the foot's way on the ground, the hip's height over the ankle, the ankle's height at the step's two ends. */
interface Pace {
  S: number;
  beta: number;
  lift: number;
  R: number;
  L: number;
  /** How far before the hip a foot lands, and behind it leaves. */
  fore: number;
  aft: number;
  low: number;
  heel: number;
  toe: number;
  /** How much of the leg's own height over a standing foot the hip follows: a little up walking, down running. */
  bob: number;
}

function paceOf(S: number, run: number, lift: number, L: number): Pace {
  const beta = Math.min(0.62 - 0.24 * run, (SWEEP * L) / Math.max(S, 1e-4));
  const R = (0.995 - ANKLE) * L;
  const half = (beta * S) / 2;
  const back = Math.min(BEHIND * L, 0.3 * half);
  const fore = half - back;
  const aft = half + back;
  const over = Math.sqrt(Math.max(R * R - fore * fore, 0));
  const heel = Math.min(HEEL * L, R - over);
  const low = over + heel;
  return { S, beta, lift, R, L, fore, aft, low, heel, toe: low - Math.sqrt(Math.max(R * R - aft * aft, 0)), bob: 0.4 - 0.7 * run };
}

/** One leg's foot now: forward of the hip, the ankle's height over a flat foot's, how high the hip is over it, the foot's own turn (toes up). */
function legAt(psi: number, g: Pace): [number, number, number, number] {
  const { S, beta, R, L, fore, aft, low } = g;
  const foot = ANKLE * L;
  const up = g.heel / (0.1 * L);
  const down = -g.toe / (0.16 * L);
  if (psi < beta) {
    const xf = fore - S * psi;
    const z = Math.sqrt(Math.max(R * R - xf * xf, 0));
    const hip = Math.min(low + g.bob * Math.max(0, z - low), R);
    // Farther than the leg reaches the heel is off the ground, landing the toes are.
    const e = Math.max(0, hip - z);
    return [xf, e, hip + foot, xf > 0 ? e / (0.1 * L) : -e / (0.16 * L)];
  }
  // Forward again in the air, leaving and meeting the ground at the speed it moved back on it (a cubic: no jolt
  // where the foot lifts or lands).
  const u = (psi - beta) / (1 - beta);
  const m = -S * (1 - beta);
  const u2 = u * u;
  const u3 = u2 * u;
  const way = 3 * u2 - 2 * u3;
  const xf = (1 - way) * -aft + (u3 - 2 * u2 + u) * m + way * fore + (u3 - u2) * m;
  const su = Math.sin(PI * u);
  return [xf, mix(g.toe, g.heel, way) + g.lift * su, Math.min(low + 0.12 * L * su, R) + foot, mix(down, up, way)];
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

/** Rotates (x, z) about (cx, cz) by `a` (+a turns forward to the right), blended by `w`. */
function rotY(o: number[], cx: number, cz: number, a: number, w: number, point: boolean): void {
  if (w <= 0 || a === 0) return;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const x = o[0] - (point ? cx : 0);
  const z = o[2] - (point ? cz : 0);
  const rx = x * c - z * s + (point ? cx : 0);
  const rz = x * s + z * c + (point ? cz : 0);
  o[0] += (rx - o[0]) * w;
  o[2] += (rz - o[2]) * w;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * The arms for `ACTION.surrender` and `ACTION.cuffed`: the elbow's and the shoulder's turn (radians, forward and up
 * positive) and the turn about the forward axis at the shoulder that takes a raised hand out to its side, and a hanging
 * one in towards the other.
 */
export const ARMS_UP = [0.75, 2.5, 0.35] as const;
export const ARMS_BOUND = [0.15, -0.45, 0.22] as const;

/**
 * How the hands hold the weapon (`ACTION.weapon`; the pose word's progress times 63 is the state): carried at the
 * hip, pointed down (low ready), pointed up (high ready), at the eye (aiming down the sights), put away (holstered),
 * cowering (crouched, the hands over the head: the game's own word for a person's state, not one guessed here), at the
 * ready in one hand (a knife, a grenade: `heldItems.ts` `oneHanded`), the left arm free.
 */
export const WEAPON = { ready: 1, low: 2, high: 3, ads: 4, holstered: 5, cower: 6, single: 7 } as const;
/**
 * The arms of a figure with free arms for each `WEAPON` state (index), as if holding a long gun before the chest: the
 * elbow's and the shoulder's turn (radians, forward and up positive) and the turn about the up axis at the shoulder
 * that brings the hands in together. Holstered (and none): the arms swing as they walk.
 */
export const WEAPON_ARMS: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [1.9, 0.2, 0.55],
  [1.9, 0.2, 0.55],
  [1.9, 0.2, 0.55],
  [1.9, 0.2, 0.55],
  [0, 0, 0],
  [1.55, 1.68, 1],
  [1.9, 0.2, 0.55],
];
/** One step of the stance word's `reach`: how far before the grip the left hand takes a long gun, metres. */
export const REACH_STEP = 0.026;

/** The reach for an item whose support is `ahead` metres before its grip. */
export function reachOf(ahead: number): number {
  return Math.max(0, Math.min(15, Math.round(ahead / REACH_STEP)));
}

/** The share of its length the left arm goes along a long gun: the elbow stays bent, the hand nearer the grip than the gun would have it. */
export const REACH_SHARE = 0.9;

/** From the elbow to the palm, forearms (elbow to wrist). */
const PALM = 1.3;
/** Where the elbows go with the hands on a weapon: down, a little back and out (`side` -1 left). */
export const ELBOW_WAY = [-0.25, -1, 0.35] as const;

/** The palm at the ready, from the shoulder (`WEAPON_ARMS`), of an arm that hangs from `s` over `e` with the palm `f` below the elbow. */
function readyPalm(s: ArrayLike<number>, e: ArrayLike<number>, f: number, side: number): Vec3 {
  const d = foreDir(side);
  const o = [e[0] + f * d[0], e[1] + f * d[1], e[2] + f * d[2]];
  const [bend, up, inward] = WEAPON_ARMS[WEAPON.ready];
  rotZ(o, e[0], e[1], bend, 1, true);
  rotZ(o, s[0], s[1], up, 1, true);
  rotY(o, s[0], s[2], -side * inward, 1, true);
  return [o[0] - s[0], o[1] - s[1], o[2] - s[2]];
}

/** Turns `o` (about `c` where it is a point) as the unit direction `a` goes to `b` the short way, by the share `w`. */
function turnArc(o: number[], c: readonly number[], a: readonly number[], b: readonly number[], w: number): void {
  const v = [o[0] - c[0], o[1] - c[1], o[2] - c[2]];
  const k = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const cs = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const q = (k[0] * v[0] + k[1] * v[1] + k[2] * v[2]) / Math.max(1e-3, 1 + cs);
  const r = [v[0] * cs + k[1] * v[2] - k[2] * v[1] + k[0] * q, v[1] * cs + k[2] * v[0] - k[0] * v[2] + k[1] * q, v[2] * cs + k[0] * v[1] - k[1] * v[0] + k[2] * q];
  for (let i = 0; i < 3; i++) o[i] = c[i] + v[i] + (r[i] - v[i]) * w;
}

/** A rig's free arms as the pose holds them: shoulder, elbow (hanging, a T or A pose lowered), elbow to palm. */
function armsOf(rig: PersonRig): { side: number; s: Vec3; e: Vec3; f: number }[] {
  const lowered = !rig.armed && /^(t|a)-?pose$/i.test(rig.pose ?? '');
  const out: { side: number; s: Vec3; e: Vec3; f: number }[] = [];
  for (const [side, k] of [[-1, 'l'], [1, 'r']] as const) {
    const s = rig.points[`shoulder_${k}`], el = rig.points[`elbow_${k}`], wr = rig.points[`wrist_${k}`];
    if (s && el && wr) out.push({ side, s, e: lowered ? lowerArm(s, el, wr, side).e : el, f: PALM * len(sub(wr, el)) });
  }
  return out;
}

/**
 * An arm on a weapon that is held level at the ready: the right palm at the grip (`readyPalm`), the left one `ahead` of
 * it along the barrel, as far as the arm goes with its elbow bent (`REACH_SHARE`), both `lift` higher. Two bones solved to the hand, so it is there whatever
 * the arm's size; the aim and the hold then turn arms and weapon as one.
 */
function holdArm(o: number[], s: Vec3, e: Vec3, f: number, side: number, ahead: number, lift: number, wP: number, wQ: number, point: boolean): void {
  const g = readyPalm(s, e, f, side);
  const a = Math.max(1e-3, Math.hypot(e[0] - s[0], e[1] - s[1], e[2] - s[2]));
  const most = a + f - 0.004;
  const t = side < 0 ? [g[0], g[1] + lift, -2 * s[2] - g[2]] : [g[0], g[1] + lift, g[2]];
  const easy = REACH_SHARE * (a + f);
  if (side < 0) t[0] = Math.max(Math.min(t[0] + ahead, Math.sqrt(Math.max(0, easy * easy - t[1] * t[1] - t[2] * t[2]))), Math.min(t[0], 0));
  const d = clamp(Math.hypot(t[0], t[1], t[2]), Math.abs(a - f) + 0.004, most);
  const l = Math.max(1e-3, Math.hypot(t[0], t[1], t[2]));
  const u = [t[0] / l, t[1] / l, t[2] / l];
  const way = [ELBOW_WAY[0], ELBOW_WAY[1], ELBOW_WAY[2] * side];
  const along = way[0] * u[0] + way[1] * u[1] + way[2] * u[2];
  const n = [way[0] - u[0] * along, way[1] - u[1] * along, way[2] - u[2] * along];
  const nl = Math.max(1e-3, Math.hypot(n[0], n[1], n[2]));
  const c = clamp((a * a + d * d - f * f) / (2 * a * d), -1, 1);
  const h = Math.sqrt(1 - c * c) / nl;
  const eb = [u[0] * c + n[0] * h, u[1] * c + n[1] * h, u[2] * c + n[2] * h];
  const was = [(e[0] - s[0]) / a, (e[1] - s[1]) / a, (e[2] - s[2]) / a];
  const fore = foreDir(side) as number[];
  turnArc(fore, [0, 0, 0], was, eb, 1);
  const to = [(u[0] * d - eb[0] * a) / f, (u[1] * d - eb[1] * a) / f, (u[2] * d - eb[2] * a) / f];
  turnArc(o, point ? s : [0, 0, 0], was, eb, wP);
  turnArc(o, point ? [s[0] + eb[0] * a, s[1] + eb[1] * a, s[2] + eb[2] * a] : [0, 0, 0], fore, to, wQ);
}

/** The turn of a figure's own weapon (and the arms holding it) from its aim for each `WEAPON` state, radians. */
export const WEAPON_HOLD = [0, 0, -0.6, 0.8, 0, -1.3, -1.3, 0] as const;
/**
 * On the way between two states: codes from `WEAPON_WAY` on, sixteen steps from the ready to each of `WEAPON_WAYS`
 * (every other way goes by the ready). Below them, with `EMPTY_HANDS` over it, a state alone. A shot carries the state
 * it is fired from: three bits of it over three of the shot's time (`firePart`).
 */
export const WEAPON_WAY = 16;
export const WEAPON_WAYS = [WEAPON.ads, WEAPON.low, WEAPON.high] as const;

/** The pose word's six bits for `share` of the way from the ready to `to`. */
export function weaponWay(to: number, share: number): number {
  const k = WEAPON_WAYS.indexOf(to as (typeof WEAPON_WAYS)[number]);
  if (k < 0 || share >= 1) return to;
  return share <= 0 ? WEAPON.ready : WEAPON_WAY + 16 * k + Math.min(15, Math.floor(share * 16));
}

/** A code's state, the one it is on its way to and the share of it. */
export function weaponParts(raw: number): [number, number, number] {
  if (raw < WEAPON_WAY) return [Math.min(raw & 7, WEAPON_ARMS.length - 1), 0, 0];
  const k = raw - WEAPON_WAY;
  return [WEAPON.ready, WEAPON_WAYS[k >> 4], ((k & 15) + 0.5) / 16];
}

/** A shot's six bits: how the weapon is held (a `WEAPON` state, 0 not known) and how far into the shot. */
export function firePart(state: number, progress: number): number {
  // Nobody fires what is put away: from `SWING` on the bits are an arm's swing.
  const st = (state & 7) * 8 >= SWING ? WEAPON.ready : state & 7;
  return (st << 3) | Math.max(0, Math.min(7, Math.floor(progress * 8)));
}

/**
 * On a ladder: the bound hands' action at any progress but whole, which is the share of the way onto it; the climb's own
 * turn is the gait word's phase (`climbPhase`), a hand and the other foot up in turn.
 */
export function climbArms(share: number): [number, number] {
  return share > 0 ? [ACTION.cuffed, Math.max(1, Math.min(CLIMB_STEPS, Math.round(share * CLIMB_STEPS))) / 63] : [0, 0];
}
const CLIMB_STEPS = 62;
/** Metres a person climbs in one turn of both hands. */
export const CLIMB_TURN = 1.1;
/** The climb's turn at a height (metres): of the height alone, so it stands still where they do and goes back going down. */
export function climbPhase(y: number): number {
  const t = y / CLIMB_TURN;
  return t - Math.floor(t);
}

/** A shot's six bits from here on: a throw or a slash with what one hand holds (`WEAPON.single`), its steps the way through. */
export const SWING = 40;
const SWING_STEPS = 64 - SWING;
/** The share of a swing at which a thrown item leaves the hand. */
export const SWING_LETS_GO = 0.5;

/** The pose word's six bits for `share` of a swing. */
export function swingPart(share: number): number {
  return SWING + Math.max(0, Math.min(SWING_STEPS - 1, Math.floor(share * SWING_STEPS)));
}

/** How far the arm is up at `share` of a swing, radians: back over the shoulder, over and down before the body, and to the ready. */
export function swingTurn(share: number): number {
  return 1.3 * smoothstep(0, 0.4, share) - 1.9 * smoothstep(0.4, 0.58, share) + 0.6 * smoothstep(0.62, 1, share);
}

/** How far a held item (`LIMB.item`) comes up at the eye, metres; the arms for it are those of the ready with the hands as much higher. */
export const WEAPON_ADS_LIFT = 0.12;

/** How far a crouch lowers the hips, leg lengths; a tenth less on the move, so no knee goes through the ground. */
export const CROUCH_DROP = 0.4;

/** Added to a `WEAPON` state (the pose word's progress in 63rds) where the row's hands hold no item (`heldItems.ts`). */
export const EMPTY_HANDS = 8;

/**
 * Whether a person's held item (`LIMB.item`) is put away for a pose word's action and the progress in whole 63rds: hands
 * up or bound, holstered, cowering, or hands that hold no item (`EMPTY_HANDS`). Firing, reloading, falling: in the hands.
 */
export function itemAway(act: number, wraw: number): boolean {
  if (act === ACTION.surrender || act === ACTION.cuffed) return true;
  if (act !== ACTION.weapon) return false;
  if (wraw >= WEAPON_WAY) return false;
  const st = Math.min(wraw & 7, WEAPON_ARMS.length - 1);
  return wraw >= EMPTY_HANDS || st === WEAPON.holstered || st === WEAPON.cower;
}

/**
 * Where a person with free arms (a model pack's) has the right hand's grip when standing still holding a weapon at the
 * ready (`WEAPON.ready`, aim level), in the mesh's frame before the pose: the place a held item's grip goes
 * (`holdItem.ts`), so that posed at the ready the hand is on it. `minY` the mesh's lowest point. Null where the rig has
 * no right arm.
 */
export function readyGrip(rig: PersonRig, _minY = 0): Vec3 | null {
  const arm = armsOf(rig).find((a) => a.side > 0);
  if (!arm) return null;
  const g = readyPalm(arm.s, arm.e, arm.f, 1);
  return [arm.s[0] + g[0], arm.s[1] + g[1], arm.s[2] + g[2]];
}

/**
 * Where a person vertex (or, with `point` false, a normal) goes for a gait word `A`, a pose word `B` and a stance word
 * `C` at `time` seconds on the scene's clock - the shaders' arithmetic (`figureShaders.ts` `personPose`). `m` the mesh
 * data, `p` the vertex's offset; the result in `out`.
 */
export function personArticulate(m: Float32Array, p: number, x: number, y: number, z: number, A: number, B: number, C: number, point: boolean, time: number, out: number[]): void {
  out[0] = x;
  out[1] = y;
  out[2] = z;
  // No words (a renderer pass that knows nothing of people): as built.
  if (A < GAIT_MARK - 0.5 && !(B >= POSE_MARK - 0.5)) return;
  const P0 = m[p + 13], P1 = m[p + 14], P2 = m[p + 15];
  const Q0 = m[p + 16], Q1 = m[p + 17], Q2 = m[p + 18];
  const code = m[p + 19];
  const limb = Math.floor(code + 0.0005);
  if (limb < 1) return;
  const wQ = clamp((code - limb) / 0.99, 0, 1);
  const wP = m[p + 20];
  const L = Math.max(Math.floor(-m[p + 21]) / 1000, 0.05);
  const a0 = A >= GAIT_MARK - 0.5 ? A - GAIT_MARK : 0;
  const ai = Math.floor(a0);
  const phase = a0 - ai;
  const v = (ai % 256) / SPEED_STEPS;
  const pose = poseParts(B);
  const st = stanceParts(C);
  const act = pose.action;
  const raw = Math.round(pose.progress * 63);
  // A throw or a slash (`SWING`): no recoil, the arm's own turn.
  const swings = pose.action === ACTION.fire && raw >= SWING;
  const pr = swings ? 1 : pose.action === ACTION.fire ? (raw & 7) / 7 : pose.progress;
  // On a ladder (`climbArms`), by how much.
  const climb = act === ACTION.cuffed && raw < 63 ? Math.min(1, raw / CLIMB_STEPS) * (1 - clamp(st.level - 1, 0, 1)) : 0;
  const turn = Math.sin(2 * PI * phase);
  const lie = clamp(st.level - 1, 0, 1);
  const up = 1 - lie;
  const side = st.supine ? -1 : 1;
  let crouch = st.level <= 1 ? st.level : up;
  if (act === ACTION.use) crouch = Math.max(crouch, pr * up);
  // How the hands hold the weapon: the state in whole 63rds of the progress, 8 more where they hold no item (`itemAway`).
  // A shot from the state it carries; a reload with the weapon before the chest.
  const wraw = act === ACTION.weapon ? raw : swings ? WEAPON.single : act === ACTION.fire ? raw >> 3 : act === ACTION.reload ? WEAPON.ready : 0;
  // Cowering: down in a crouch whatever the stance says (`WEAPON.cower`).
  if (act === ACTION.weapon && wraw < WEAPON_WAY && (wraw & 7) === WEAPON.cower) crouch = Math.max(crouch, up);
  // Killed: over backwards from standing or kneeling; who lies stays lying.
  const fall = act === ACTION.dead ? pr * up : 0;
  const alive = act === ACTION.dead ? 1 - pr : 1;
  // The gait.
  const vn = v / L;
  const run = smoothstep(1.8, 3.6, vn);
  const S = gaitStride(v, L) * up;
  const pace = paceOf(S, run, L * (0.1 + 0.18 * run) * Math.min(1, vn / 0.5) * up, L);
  const R = pace.R;
  const fl = legAt(phase, pace);
  const fr = legAt(phase + 0.5 - Math.floor(phase + 0.5), pace);
  // In the air one knee up, the other leg behind; still, and more so crouched, one foot before the other.
  const air = st.air * up * alive;
  const set = 0.2 * L * Math.max(crouch, 0.35 * up) * (1 - Math.min(1, vn / 0.5)) * (1 - air);
  fl[0] = mix(fl[0], 0.12 * L, air) + set;
  fl[1] = mix(fl[1], 0.3 * L, air);
  fl[2] = mix(fl[2], L, air);
  fr[0] = mix(fr[0], -0.18 * L, air) - set;
  fr[1] = mix(fr[1], 0.16 * L, air);
  fr[2] = mix(fr[2], L, air);
  // In the air and on a ladder the feet hang level; crouched the shin leans so far that they tip by themselves.
  const tip = (1 - air) * (1 - climb) * (1 - crouch);
  fl[3] *= tip;
  fr[3] *= tip;
  if (climb > 0) {
    [0.24 * L, (0.2 + 0.2 * turn) * L, L].forEach((q, i) => (fl[i] = mix(fl[i], q, climb)));
    [0.24 * L, (0.2 - 0.2 * turn) * L, L].forEach((q, i) => (fr[i] = mix(fr[i], q, climb)));
  }
  // In a seat: both feet before them on its floor (`SIT`).
  const seat = st.sit >= 0 && alive === 1 ? SIT[st.sit] : null;
  if (seat) {
    fl[0] = fr[0] = seat[0] * L;
    fl[1] = fr[1] = fl[3] = fr[3] = 0;
  }
  const hipY = seat ? seat[1] * L : Math.min(R + ANKLE * L, fl[2], fr[2]) - crouch * (CROUCH_DROP - 0.1 * Math.min(1, vn / 0.5)) * L;
  // The upper body: its pitch (aim, crouch, actions, a breath) and lean, about the waist.
  const aim = pose.aim * alive;
  const holds = limb === LIMB.upper || limb === LIMB.hold;
  let tau = (holds ? clamp(0.5 * aim, -0.6, 0.6) * up : 0) - crouch * 0.35 * alive + 0.012 * Math.sin(1.9 * time + 6.283 * phase) * alive + 0.3 * lie * (st.supine ? 0 : 1) - 0.12 * run * up * alive;
  if (seat) tau += seat[2];
  let roll = pose.lean * PERSON_LEAN_MAX * alive;
  let hold = 0;
  let nod = 0;
  if (act === ACTION.fire) {
    tau += 0.03 * (1 - pr);
    hold = 0.06 * (1 - pr);
  }
  if (act === ACTION.reload) {
    hold = -0.45 * Math.sin(PI * pr);
    roll += 0.12 * Math.sin(PI * pr);
  }
  if (act === ACTION.use) {
    tau -= 0.45 * pr;
    hold = -0.5 * pr;
    nod = -0.4 * pr;
  }
  // How the hands hold the weapon: its state is the progress (whole steps of a 63rd).
  const [wcode, wto, wm] = weaponParts(wraw);
  if (act === ACTION.weapon || act === ACTION.fire) hold += mix(WEAPON_HOLD[wcode], WEAPON_HOLD[wto], wm) * up;
  const swing = swings ? swingTurn((raw - SWING + 0.5) / SWING_STEPS) * up : 0;
  hold += swing;
  // What the eyes and the weapon turn by to stay on the aim, whatever the body under them does.
  const level = (aim - tau) * alive + side * lie * 0.5 * PI;
  if (limb === LIMB.legL || limb === LIMB.legR) {
    const left = limb === LIMB.legL;
    const f = left ? fl : fr;
    // Lying: the legs a little apart, drawn up in turn while crawling.
    const s = left ? -1 : 1;
    const crawl = lie * (0.1 + Math.min(1, vn / 0.3) * (0.25 + 0.25 * Math.sin(2 * PI * phase + (left ? 0 : PI))));
    rotX(out, Q1, Q2, s * 1.4 * (crawl - 0.1 * lie), wQ, point);
    rotX(out, P1, P2, -s * crawl, wP, point);
    const tx = f[0];
    const ty = f[1] + ANKLE * L - hipY;
    const d = clamp(Math.hypot(tx, ty), 0.05 * L, R);
    // The thigh as built (hip to knee, fore and aft and up), the shin from the knee to the ankle under it.
    const la = Math.max(0.02 * L, Math.hypot(Q0 - P0, P1 - Q1));
    const lb = Math.max(0.02 * L, (1 - ANKLE) * L - (P1 - Q1));
    const th1 = Math.atan2(tx, -ty) + Math.acos(clamp((la * la + d * d - lb * lb) / (2 * la * d), -1, 1));
    const K = Math.acos(clamp((la * la + lb * lb - d * d) / (2 * la * lb), -1, 1));
    const th2 = th1 - (PI - K);
    const th1r = Math.atan2(Q0 - P0, P1 - Q1);
    // The foot flat on the ground as far as an ankle goes.
    if (point) rotZ(out, Q0, ANKLE * L, (f[3] - clamp(th2, -FOOT_DOWN, FOOT_UP)) * up, 1 - smoothstep(0.07 * L, 0.11 * L, y), point);
    rotZ(out, Q0, Q1, th2 - th1 + th1r, wQ, point);
    rotZ(out, P0, P1, th1 - th1r, wP, point);
    // The legs the way they walk.
    rotY(out, P0, P2, st.legs * up * alive, wP, point);
  } else if (limb === LIMB.armL || limb === LIMB.armR) {
    // With the other side's leg, not with feet that only stand apart.
    const xo = limb === LIMB.armL ? fr[0] + set : fl[0] - set;
    let elbow = 0.12 + 0.9 * run * up + 0.5 * lie;
    let shoulder = 0.9 * Math.atan2(xo, L) * (1 - 0.5 * crouch) + 0.6 * air + (st.supine ? 0.3 : 2.4) * lie;
    // Hands up (standing or kneeling; lying they are out before the head already), or bound behind the back.
    const [k, aE, aS, spread] = act === ACTION.surrender ? [pr * up * alive, ARMS_UP[0], ARMS_UP[1], ARMS_UP[2]] : act === ACTION.cuffed && raw > CLIMB_STEPS ? [pr * alive, ARMS_BOUND[0], ARMS_BOUND[1], ARMS_BOUND[2]] : [0, 0, 0, 0];
    elbow = mix(elbow, aE, k);
    shoulder = mix(shoulder, aS, k);
    if (climb > 0) {
      // The hand opposite the foot that is up.
      const high = 0.5 + (limb === LIMB.armL ? -0.5 : 0.5) * turn;
      elbow = mix(elbow, 1.2 - 0.8 * high, climb);
      shoulder = mix(shoulder, 0.9 + 1.6 * high, climb);
    }
    // Holding the weapon (standing or kneeling): the hands on it, arms and weapon turned as one (`holdArm`).
    if (seat) [elbow, shoulder] = [seat[3], seat[4]];
    const wa = [0, 1, 2].map((i) => mix(WEAPON_ARMS[wcode][i], WEAPON_ARMS[wto][i], wm));
    // An item in one hand: the left arm hangs and swings.
    if (limb === LIMB.armL && wcode === WEAPON.single) wa.fill(0);
    const kw = wa[0] !== 0 ? up * alive : 0;
    const cower = wcode === WEAPON.cower ? kw : 0;
    const held = [out[0], out[1], out[2]];
    elbow = mix(elbow, wa[0], cower);
    shoulder = mix(shoulder, wa[1], cower);
    rotZ(out, Q0, Q1, elbow, wQ, point);
    rotZ(out, P0, P1, shoulder, wP, point);
    if (k > 0) rotX(out, P1, P2, (limb === LIMB.armL ? -1 : 1) * spread * k, wP, point);
    if (seat && !(kw > 0)) rotY(out, P0, P2, (limb === LIMB.armL ? 1 : -1) * seat[5], wP, point);
    else if (cower > 0) rotY(out, P0, P2, (limb === LIMB.armL ? 1 : -1) * wa[2] * cower, wP, point);
    else if (kw > 0) {
      const left = limb === LIMB.armL;
      // Reloading the left hand goes down for the magazine and back.
      const lift = WEAPON_ADS_LIFT * (wcode === WEAPON.ads ? 1 : wto === WEAPON.ads ? wm : 0) - (left && act === ACTION.reload ? 0.2 * Math.sin(PI * pr) : 0);
      holdArm(held, [P0, P1, P2], [Q0, Q1, Q2], 2 * L * (-m[p + 21] - Math.floor(-m[p + 21])), left ? -1 : 1, left ? st.reach * REACH_STEP : 0, lift, wP, wQ, point);
      rotZ(held, P0, P1, level + hold, wP, point);
      for (let i = 0; i < 3; i++) out[i] = mix(out[i], held[i], kw);
    }
    rotZ(out, 0, 1.25 * L, tau, 1, point);
    rotX(out, 1.25 * L, 0, roll, 1, point);
  } else if (limb === LIMB.hold || limb === LIMB.item) {
    // An item the hands do not hold now: all of it at one point, drawn as nothing.
    if (limb === LIMB.item && point && itemAway(act, wraw)) {
      out[0] = Q0;
      out[1] = Q1;
      out[2] = Q2;
    }
    if (limb === LIMB.item && point) out[1] += WEAPON_ADS_LIFT * (wcode === WEAPON.ads ? 1 : wto === WEAPON.ads ? wm : 0);
    rotZ(out, Q0, Q1, level + hold, wQ, point);
    // An item leans with the arms on it.
    const item = limb === LIMB.item;
    rotZ(out, item ? 0 : P0, item ? 1.25 * L : P1, tau, wP, point);
    rotX(out, item ? 1.25 * L : P1, item ? 0 : P2, roll, wP, point);
  } else if (limb === LIMB.upper || limb === LIMB.upperFree) {
    rotZ(out, Q0, Q1, clamp(level, -0.8, 1.1) + nod, wQ, point);
    rotZ(out, P0, P1, tau, wP, point);
    rotX(out, P1, P2, roll, wP, point);
  }
  if (point) out[1] += hipY - L;
  // Lying down: over the feet onto the belly or the back, the hips staying where the person is; killed: over backwards.
  const a = -side * 0.5 * PI * lie + 1.45 * fall;
  if (a !== 0) {
    rotZ(out, 0, 0, a, 1, point);
    if (point) {
      out[0] -= side * Math.sin(0.5 * PI * lie) * hipY;
      out[1] += (0.15 * lie + 0.12 * fall) * L;
    }
  }
}

function smoothstep(e0: number, e1: number, x: number): number {
  return smooth(e0, e1, x);
}

/** A person vertex's tint word (`tint.ts`) for the pose word's team colour strength. */
export function personTint(tw: number, B: number, own = false): number {
  if (!(B >= POSE_MARK - 0.5)) return tw;
  const team = Math.floor(B + 0.5) & 3;
  if (team === 3) return tw;
  const base = Math.floor(tw);
  // The team's own parts (a built person's uniform) keep it at every strength.
  if (base % 2 === 1) return tw;
  if (team === 0) return 0;
  // A textured model's corner (`own`, in the atlas): only its paint (TINT_WASH) takes the team's colour; face, skin and
  // hair keep their own.
  if (own && Math.floor(base / 2) % 2 === 0) return tw;
  return 2 + TEAM_WASH[team];
}

// ---------------------------------------------------------------------------------------------------------------
// Which figures get a rig

/** Figures that do not stand on two legs as built: a stance's own build, a parachutist under its canopy. */
const NOT_STANDING = /-(crouch|prone|supine)(-|@|$)|parachut/i;

/** Model pack units' rigs by figure name (`<figure>@model:<game>:<unit>`), from the packs' index. */
const lentRigs = new Map<string, PersonRig>();
const packRigs = new Map<string, PersonRig>();

/** Figures of people posed with no joints -> the figure of the same pack drawn in their place while they walk. */
const packMoving = new Map<string, string>();

/** The packs' rigs and `movingAs`, replaced whole (`figurepack.ts` installs the index on the page and in the pack worker). */
export function setPackRigs(rigs: Map<string, PersonRig>, moving?: Map<string, string>, lent?: Map<string, PersonRig>): void {
  lentRigs.clear();
  for (const [n, r] of lent ?? []) lentRigs.set(n, r);
  packRigs.clear();
  for (const [k, v] of rigs) packRigs.set(k, v);
  packMoving.clear();
  if (moving) for (const [k, v] of moving) packMoving.set(k, v);
}

/** The figure a person's figure is drawn as while on the move (`model-pack.json` `movingAs`), if another. */
export function movingFigure(name: string): string | undefined {
  return packMoving.get(name);
}

/**
 * The joints a pack's people share, for those of it that came without (an Arma 3 pack where some soldiers were made by
 * an older reader): all are made in one pose, so the middle one of their rigs. Null where the pack's people are few or
 * stand differently.
 */
export function commonRig(rigs: readonly PersonRig[]): PersonRig | null {
  if (rigs.length < 8) return null;
  const by = new Map<string, PersonRig[]>();
  for (const r of rigs) if (r.pose && r.points.ankle_l && r.points.ankle_r) by.set(r.pose, [...(by.get(r.pose) ?? []), r]);
  const most = [...by.values()].sort((a, b) => b.length - a.length)[0];
  if (!most || most.length < 0.9 * rigs.length) return null;
  const hip = (r: PersonRig) => r.points.hip_l![1] + r.points.hip_r![1];
  return most.sort((a, b) => hip(a) - hip(b))[most.length >> 1];
}

/** Whether a figure's feet are where a rig lent to it has them. */
function standsOn(t: Template, rig: PersonRig): boolean {
  const feet = [rig.points.ankle_l!, rig.points.ankle_r!];
  let low = Infinity;
  for (const d of [t.fixed, t.team]) for (let i = 1; i < d.length; i += 7) low = Math.min(low, d[i]);
  let n = 0;
  const on = [0, 0];
  for (const d of [t.fixed, t.team])
    for (let i = 0; i < d.length; i += 7) {
      if (d[i + 1] > low + 0.06) continue;
      n++;
      feet.forEach((f, k) => {
        if (Math.hypot(d[i] - f[0], d[i + 2] - f[2]) < 0.24) on[k]++;
      });
    }
  // Both feet, and next to nothing beside them.
  return n > 0 && on[0] + on[1] > 0.9 * n && Math.min(on[0], on[1]) > 0.2 * n;
}

/** A pack unit's rig by its figure name, if its pack wrote one. */
export function packRigOf(name: string): PersonRig | undefined {
  return packRigs.get(name);
}

/**
 * The rig a figure's builds were made by: a pack unit's own, or for a person holding an item (`heldName.ts`) the
 * person's, as `holdItem` placed the item's grip by it. The clip builds bind the item to the hand's joint by it.
 */
export function heldRigOf(name: string): PersonRig | undefined {
  return packRigs.get(name) ?? packRigs.get(splitHeld(name)?.person ?? '');
}

/**
 * Gives a person figure its rig (`Template.rig`): its pack's, else one from its shape; its coarse and finest
 * builds the same (they share its frame), and its far one: a game model's is drawn up to 100 px long and more
 * (`Template.farFromPx`), where somebody standing through the seat of a truck is plain to see. Its tiny build none.
 * Figures that do not stand get none.
 */
export function attachRig(name: string, t: Template | null): Template | null {
  if (!t || t.rig !== undefined || NOT_STANDING.test(name)) return t;
  const lent = lentRigs.get(name) ?? lentRigs.get(splitHeld(name)?.person ?? '');
  const rig = packRigs.get(name) ?? packRigs.get(splitHeld(name)?.person ?? '') ?? (lent && standsOn(t, lent) ? lent : null) ?? shapeRig(t) ?? syntheticRig(t);
  if (!rig) return t;
  t.rig = rig;
  const coarse = t.coarse;
  if (coarse)
    t.coarse = () => {
      const c = coarse();
      if (c && c !== t && c.rig === undefined) c.rig = rig;
      return c;
    };
  const far = t.far;
  if (far)
    t.far = () => {
      const f = far();
      if (f && f !== t && f.rig === undefined) f.rig = rig;
      return f;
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
