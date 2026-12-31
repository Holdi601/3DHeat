/**
 * A person moved by their game's own clips (`people.clips.glb`, one file for every person of a pack; each figure's
 * joints in its `<unit>.skin.glb`): the legs walk the way the person goes at the speed they go, the upper body holds
 * the weapon the way the row says, over them what is done - reloading, falling -, all blended joint by joint.
 *
 * `PersonPoser.pose` is a function of the state it is given and of nothing else (no last frame, no clock), so a moment
 * looks the same played to, sought or run backwards. Its result is one finished pose - a matrix a joint, half floats -
 * for the pose texture (`poseStore.ts` `LivePoses`), read by the shaders as any clip's pose is.
 *
 * A clip's name is `<set>/<move>[:<direction>]`. Cycles (`walk`, `run`, `sprint`, `crouchWalk`, `crouchRun`) are one
 * stride each, the left foot furthest ahead at their start and the right one at their half, so any of them mix at one
 * phase; `speed` is the speed they were made for, and speed times length the metres of a stride (`stride`).
 */

import { KEY_FLOATS, type Clip } from './clips';
import { halfway, planted } from './footPlant';
import { POSE_WORDS } from './clipFigure';
import { halfBits } from './modelSkin';

/** How much of a clip laid over shows `at` (0 to 1) into its `seconds`: in and out over a quarter second, a sixth of a
 * short clip. A long one (an arrest, 5 s) shows from its start, not only after a sixth of it. */
export const OVER_FADE_S = 0.25;
export function overWeight(at: number, seconds: number): number {
  const f = Math.max(1e-3, Math.min(OVER_FADE_S, seconds / 6));
  const t = at * seconds;
  return smooth(t / f) * smooth((seconds - t) / f);
}

/** The eight ways to go, an eighth turn apart, clockwise from ahead. */
export const WAYS = ['f', 'fr', 'r', 'br', 'b', 'bl', 'l', 'fl'] as const;
/** What the hands hold. */
export const ITEM_JOINT = 'weapon_right';

/** A figure's joints as its skin file has them, in the figure's frame (x forward, y up, z right; metres). */
export interface PersonSkeleton {
  names: string[];
  parent: number[];
  /** Per joint its place in the one above it (3). */
  rest: Float32Array;
  /** Per joint the 3x4 matrix from the model to the joint, by rows (12). */
  inverseBind: Float32Array;
}

/** What a movement style plays: whose clips, one after the other until one has it. */
const STAND_INS: Record<string, readonly string[]> = {
  scared: ['unarmed'],
  hesitation: ['unarmed'],
  injured: ['unarmed'],
  cowering: ['unarmed'],
  rifle_suspicious: ['rifle', 'swat'],
  rifle_injured: ['rifle', 'swat'],
  pistol_suspicious: ['pistol', 'swat'],
  rifle: ['swat'],
  pistol: ['rifle', 'swat'],
};
/** Sets whose people hold a weapon in their clips. */
const ARMED = /^(swat|rifle|pistol)/;
/** Sets that kneel by themselves: a crouch said beside them is that kneeling. */
const KNEELS = new Set(['cuffed', 'comply']);

/** The clip set a recorded movement style names (`male01_suspect_rifle_strafe`: `rifle`); '' for none. */
export function styleSet(word: string): string {
  const w = word.toLowerCase();
  if (!w) return '';
  if (w.includes('cuff')) return 'cuffed';
  if (w.includes('comply') || w.includes('surrender')) return 'comply';
  if (w.includes('cower')) return 'cowering';
  if (w.includes('scared')) return 'scared';
  if (w.includes('hesitat')) return 'hesitation';
  const how = w.includes('suspicious') ? '_suspicious' : w.includes('injured') || w.includes('limp') ? '_injured' : '';
  if (w.includes('swat')) return 'swat';
  if (w.includes('pistol')) return how === '_suspicious' ? 'pistol_suspicious' : 'pistol';
  if (w.includes('rifle')) return `rifle${how}`;
  if (how === '_injured') return 'injured';
  return w.includes('unarmed') ? 'unarmed' : '';
}

export type Hold = 'ready' | 'ads' | 'low_ready' | 'high_ready' | 'point' | 'none';

const HOLD_CLIP: Record<Hold, string> = { ready: 'hold:ready', ads: 'hold:ads', low_ready: 'hold:low_ready', high_ready: 'hold:high_ready', point: 'hold:point', none: 'hold:none' };
const CROUCH_CLIP: Record<Hold, string> = { ready: 'crouchHold:ready', ads: 'crouchHold:ads', low_ready: 'crouchHold:low_ready', high_ready: 'crouchHold:high_ready', point: 'crouchHold:point', none: 'crouchHold:none' };

export interface PersonState {
  time: number;
  /** The clip set (`styleSet`), the one before it, and how much of the present one is there already. */
  set: string;
  before: string;
  mix: number;
  /** Seconds since the present set came, and since the one before it did; Infinity: there from the start. */
  since: number;
  gone: number;
  /** Metres a second, and the way they go from where the body faces, radians, right positive. */
  speed: number;
  way: number;
  /** Strides gone (`peopleTrack.ts`). */
  phase: number;
  /** 0 standing, 1 crouched. */
  level: number;
  /** How the hands hold the weapon, before, and how much of the present one. */
  hold: Hold;
  held: Hold;
  holdMix: number;
  /** Aim up, radians; the lean, -1 left to 1 right. */
  pitch: number;
  lean: number;
  /** Where the feet still point from where the body faces, radians, right positive; how far into a turning step (0: none). */
  feet: number;
  turning: number;
  /** A clip laid over: over the upper body, one of the whole body (no `layer`) over all of it while they stand; and how far into it 0 to 1. */
  over: string;
  overAt: number;
  /** A shot just fired: 1 at the shot, 0 when the recoil is over. */
  kick: number;
  /** Seconds since they went down; NaN: they stand. `up`: how far they are up again (0 lying). */
  down: number;
  up: number;
  person: number;
}

export function personState(): PersonState {
  return { time: 0, set: '', before: '', mix: 1, since: Infinity, gone: Infinity, speed: 0, way: 0, phase: 0, level: 0, hold: 'ready', held: 'ready', holdMix: 1, pitch: 0, lean: 0, feet: 0, turning: 0, over: '', overAt: 0, kick: 0, down: NaN, up: 0, person: 0 };
}

const smooth = (x: number) => {
  const c = Math.max(0, Math.min(1, x));
  return c * c * (3 - 2 * c);
};

/** Under this share of the slowest clip's speed the legs are mixed with standing. */
const SLOW = 0.5;
/** The share of the way (by the ratio) between two cycles' speeds over which one goes over into the other. */
const CHANGE = 0.14;
/** The least share of a stride a creeping person takes. */
const LEAST = 0.3;
/** From this speed on they take it, m/s. */
const CREEP = 0.15;

/** The cycles by speed; a slow walk's steps are shorter, not only fewer. */
const GOES = [['walk', 0.4], ['walk', 1], ['run', 1], ['sprint', 1]] as const;
const CREEPS = [['crouchWalk', 0.4], ['crouchWalk', 1], ['crouchRun', 1]] as const;
/** The shorter steps go no faster than this, m/s: a set that only runs has slow people too. */
const SHORT = 0.6;
/** A set whose own walk is this much slower than its stand-in's walks as that one does before it runs. */
const LIMPS = 1.6;

interface Part {
  clip: Clip;
  w: number;
}

/** A cycle and the way it goes, radians from ahead, right positive. */
interface Cycle {
  clip: Clip;
  way: number;
}

/** The way a clip's own name says it goes, radians. */
const wayOf = (c: Clip) => (Math.max(0, WAYS.indexOf(c.name.slice(c.name.lastIndexOf(':') + 1) as (typeof WAYS)[number])) * Math.PI) / 4;

/** A pack's clips, looked up by set, move and way. */
export class PeopleClips {
  private readonly by = new Map<string, Clip>();
  /** By set, by move: a clip a way (0: none asked, 1 to 8 the ways; nine more for shorter steps). */
  private readonly memo = new Map<string, Map<string, (Clip | null | undefined)[]>>();
  readonly joints: readonly string[];
  /** How high the clips' own figure has its hips, metres. */
  readonly hip: number;

  constructor(clips: readonly Clip[], rest: { joints: readonly string[]; hip: number }) {
    for (const c of clips) this.by.set(c.name, c);
    this.joints = rest.joints;
    this.hip = rest.hip;
  }

  get(name: string): Clip | null {
    return this.by.get(name) ?? null;
  }

  /** A cycle, its feet put on the ground (`footPlant.ts`) the first time it is asked for. */
  private cycle(name: string, way: number, step = 1): Clip | null {
    const key = step === 1 ? name : `${name}*${step}`;
    let c = this.feet.get(key);
    if (c === undefined) {
      const own = this.get(name);
      if (own && !this.make()) return null;
      if (step < 1 && own?.facts?.speed) step = Math.min(step, SHORT / own.facts.speed);
      this.feet.set(key, (c = own && planted(own, (way * Math.PI) / 4, step)));
    }
    return c;
  }
  private readonly feet = new Map<string, Clip | null>();

  /** How many cycles may still be made; a job in slices sets it before it asks, and asks again where it was `short`. */
  may = Infinity;
  short = false;
  private make(): boolean {
    if (this.may > 0) {
      this.may--;
      return true;
    }
    this.short = true;
    return false;
  }

  /** The clip of a set's move the way it goes: the set's own, a stand-in's, else the nearest way there is. */
  find(set: string, move: string, way = -1, step = 1): Clip | null {
    // Looked up for every person in every frame: no names put together.
    let of = this.memo.get(set);
    if (!of) this.memo.set(set, (of = new Map()));
    let l = of.get(move);
    if (!l) of.set(move, (l = []));
    const at = way + 1 + (step === 1 ? 0 : 9);
    let hit = l[at];
    if (hit !== undefined) return hit;
    hit = null;
    for (const s of [set, ...(STAND_INS[set] ?? [])]) {
      if (way < 0) hit = this.get(`${s}/${move}`);
      else for (const o of [0, 1, -1]) hit ??= this.cycle(`${s}/${move}:${WAYS[(way + o + 8) % 8]}`, (way + o + 8) % 8, step);
      if (hit || this.short) break;
    }
    if (this.short) return hit;
    l[at] = hit;
    return hit;
  }

  /** A cycle by the sixteenths of a turn: a way of its own, or the cycle halfway between the two beside it. */
  private toward(set: string, move: string, half: number, step: number): Cycle | null {
    let of = this.halves.get(set);
    if (!of) this.halves.set(set, (of = new Map()));
    let l = of.get(move);
    if (!l) of.set(move, (l = []));
    const at = half + (step === 1 ? 0 : 16);
    let hit = l[at];
    if (hit !== undefined) return hit;
    const w = half >> 1;
    const a = this.find(set, move, w, step);
    const wayA = a ? wayOf(a) : 0;
    hit = a && { clip: a, way: wayA };
    if (half & 1) {
      const b = this.find(set, move, (w + 1) % 8, step);
      const wayB = b ? wayOf(b) : 0;
      hit = a && b && a !== b ? (this.between({ clip: a, way: wayA }, { clip: b, way: wayB }) ?? hit) : (hit ?? (b && { clip: b, way: wayB }));
    }
    if (this.short) return hit;
    l[at] = hit;
    return hit;
  }
  private readonly halves = new Map<string, Map<string, (Cycle | null | undefined)[]>>();

  /** The cycle halfway between two, its feet on the ground; null: they do not go together. */
  private between(a: Cycle, b: Cycle): Cycle | null {
    let of = this.mids.get(a.clip);
    if (!of) this.mids.set(a.clip, (of = new Map()));
    let hit = of.get(b.clip);
    if (hit !== undefined) return hit;
    if (!this.make()) return null;
    const [la, lb] = [a.clip.facts!.speed! * a.clip.seconds, b.clip.facts!.speed! * b.clip.seconds];
    const way = Math.atan2(la * Math.sin(a.way) + lb * Math.sin(b.way), la * Math.cos(a.way) + lb * Math.cos(b.way));
    const half = halfway(a.clip, b.clip, [a.way, b.way]);
    const clip = half && planted(half, way);
    of.set(b.clip, (hit = clip && { clip, way }));
    return hit;
  }
  private readonly mids = new Map<Clip, Map<Clip, Cycle | null>>();

  /** One of the four steps from a cycle (0) to another (4); the nearer of the two where they do not go together. */
  private rung(a: Cycle, b: Cycle, i: number): Cycle {
    if (i <= 0) return a;
    if (i >= 4) return b;
    const half = this.between(a, b);
    if (!half) return i < 2 ? a : b;
    return i === 2 ? half : i < 2 ? (this.between(a, half) ?? half) : (this.between(half, b) ?? half);
  }

  /**
   * The cycles a person's legs are mixed from, and the metres of a stride. `still`: the share of standing. The
   * sixteen ways mix only in the middle between two: a mixture's feet slide a little, one cycle's do not.
   * `off`: how far right of the way the clips go the person does, radians; the hips turn by it.
   */
  legs(set: string, crouched: boolean, speed: number, way: number, out: Part[]): { stride: number; still: number; off: number } {
    out.length = 0;
    const e = ((way / (Math.PI / 8)) % 16 + 16) % 16;
    const lo = Math.floor(e);
    const mid = smooth((e - lo - 0.44) / 0.12);
    // The step the mixture takes, along and across.
    let along = 0;
    let across = 0;
    let slow = 0;
    const moves = crouched ? CREEPS : GOES;
    const put = (c: Cycle, w: number) => {
      if (w <= 0) return;
      out.push({ clip: c.clip, w });
      const m = w * c.clip.facts!.speed! * c.clip.seconds;
      along += m * Math.cos(c.way);
      across += m * Math.sin(c.way);
    };
    for (let side = 0; side < 2; side++) {
      const share = side ? mid : 1 - mid;
      const w16 = (lo + side) % 16;
      if (share <= 0) continue;
      let under: Cycle | null = null;
      let over: Cycle | null = null;
      let own = 0;
      for (let i = 0; i < moves.length; i++) {
        const [m, step] = moves[i];
        // Nobody sprints sideways: past the run's speed the run goes faster.
        if (m === 'sprint' && w16 > 2 && w16 < 14) continue;
        const c = this.toward(set, m, w16, step);
        const v = c?.clip.facts?.speed;
        if (!c || !v) continue;
        if (m === 'walk' && step === 1) own = v;
        if (v <= speed || !under) {
          if (!under || v > under.clip.facts!.speed!) under = c;
        } else if (!over || v < over.clip.facts!.speed!) over = c;
      }
      const other = own ? STAND_INS[set]?.[0] : undefined;
      if (under && other) {
        const c = this.toward(other, 'walk', w16, 1);
        const v = c?.clip.facts?.speed ?? 0;
        if (c && v > LIMPS * own) {
          if (v > speed) over = over && over.clip.facts!.speed! < v ? over : c;
          else if (v > under.clip.facts!.speed!) under = c;
        }
      }
      if (!under) continue;
      const vu = under.clip.facts!.speed!;
      // One cycle, faster or slower, up to near the middle between two (by their ratio), then in four steps over to
      // the next: mixed, the feet of a walk and a run are down at different times and slide.
      const r = over && speed > vu ? Math.log(speed / vu) / Math.log(over.clip.facts!.speed! / vu) : 0;
      const x = 4 * Math.max(0, Math.min(1, (r - 0.5) / (2 * CHANGE) + 0.5));
      const at = Math.min(3, Math.floor(x));
      const f = smooth((x - at - 0.3) / 0.4);
      const a = over && at > 0 ? this.rung(under, over, at) : under;
      const b = over && f > 0 ? this.rung(under, over, at + 1) : null;
      put(a, share * (b ? 1 - f : 1));
      if (b) put(b, share * f);
      slow += share * vu;
    }
    if (!out.length) return { stride: 0, still: 1, off: 0 };
    // Creeping they still lift their feet, for small steps.
    const go = speed > 0 ? Math.max(smooth(speed / (SLOW * slow)), LEAST * smooth(speed / CREEP)) : 0;
    const off = way - Math.atan2(across, along);
    return { stride: Math.hypot(along, across) * Math.max(0.5 * LEAST, go), still: 1 - go, off: off - 2 * Math.PI * Math.round(off / (2 * Math.PI)) };
  }

  /** The metres of a stride at a speed and a way, crouched `level`; 0: no clip walks. */
  stride(set: string, level: number, speed: number, way: number): number {
    const c = smooth(level);
    const a = c < 1 ? this.legs(set, false, speed, way, SCRATCH).stride : 0;
    const b = c > 0 ? this.legs(KNEELS.has(set) ? set : this.crouchSet(set), !KNEELS.has(set), speed, way, SCRATCH).stride : 0;
    return a && b ? a * (1 - c) + b * c : a || b;
  }

  crouchSet(set: string): string {
    return this.find(set, 'crouchWalk', 0) ? set : 'swat';
  }

  /** The clip people of this pack go down with: one of its few, by the person. */
  death(person: number): Clip | null {
    for (let k = 4; k > 0; k--) {
      const c = this.get(`all/death:${k}`);
      if (c) return this.get(`all/death:${1 + (person % k)}`) ?? c;
    }
    return null;
  }
}
const SCRATCH: Part[] = [];

/** Slower than this (m/s) a clip of the whole body laid over takes the legs, wholly when standing. */
const OVER_STILL = 0.6;
/** Seconds a fall comes in over. */
const FALL_IN_S = 0.15;
/** How far a body bends to aim up or down, radians; past it the view alone goes on. */
const BEND = (60 * Math.PI) / 180;
const LEAN = (22 * Math.PI) / 180;

const HALF = new Float64Array(9);

/** Poses one figure (its own bone lengths) with a pack's clips. */
export class PersonPoser {
  private readonly n: number;
  /** Per joint its number in the clips' files. */
  private readonly spine: number[];
  private readonly isSpine: Uint8Array;
  private readonly arm: Uint8Array;
  /** All but `arm`: the legs, the hips and the back. */
  private readonly body: Uint8Array;
  private readonly upper: Uint8Array;
  private readonly head: number;
  private readonly item: number;
  private readonly scale: number;
  private readonly rank = new Map<Clip, Int16Array>();
  // The local pose, the one mixed over it, and the joints' places.
  private readonly q: Float64Array;
  private readonly p: Float64Array;
  private readonly q2: Float64Array;
  private readonly p2: Float64Array;
  private readonly wq: Float64Array;
  private readonly wp: Float64Array;
  private readonly beforeQ: Float64Array;
  private readonly beforeP: Float64Array;
  private readonly parts: Part[] = [];
  private readonly order: number[];

  constructor(
    readonly skeleton: PersonSkeleton,
    readonly clips: PeopleClips,
  ) {
    const { names, parent, rest } = skeleton;
    this.n = names.length;
    const low = names.map((x) => x.toLowerCase());
    this.spine = low.flatMap((x, i) => (/^spine/.test(x) ? [i] : []));
    this.isSpine = Uint8Array.from(low, (x) => (/^spine/.test(x) ? 1 : 0));
    this.head = low.findIndex((x) => /^neck/.test(x));
    this.item = low.indexOf(ITEM_JOINT);
    const under = (i: number, rx: RegExp): boolean => rx.test(low[i]) || (parent[i] >= 0 && under(parent[i], rx));
    this.arm = Uint8Array.from(low, (_, i) => (under(i, /^clavicle|^(l|r|left|right)_?shoulder|^neck/) ? 1 : 0));
    this.body = this.arm.map((x) => 1 - x);
    this.upper = Uint8Array.from(low, (_, i) => (under(i, /^spine/) ? 1 : 0));
    this.scale = clips.hip > 0 ? rest[1] / clips.hip : 1;
    // Parents before what hangs on them.
    const depth = (i: number): number => (parent[i] < 0 ? 0 : 1 + depth(parent[i]));
    this.order = low.map((_, i) => i).sort((a, b) => depth(a) - depth(b));
    this.q = new Float64Array(this.n * 4);
    this.p = new Float64Array(this.n * 3);
    this.q2 = new Float64Array(this.n * 4);
    this.p2 = new Float64Array(this.n * 3);
    this.wq = new Float64Array(this.n * 4);
    this.wp = new Float64Array(this.n * 3);
    this.beforeQ = new Float64Array(this.n * 4);
    this.beforeP = new Float64Array(this.n * 3);
  }

  get joints(): number {
    return this.n;
  }

  private ranks(c: Clip): Int16Array {
    let r = this.rank.get(c);
    if (!r) this.rank.set(c, (r = Int16Array.from(this.skeleton.names, (x) => c.joints.indexOf(x))));
    return r;
  }

  /** Adds a clip at key `k` (with a fraction) to `q`, `p`, its share `w`; joints it leaves alone keep what they have. */
  private add(c: Clip, k: number, w: number, q: Float64Array, p: Float64Array): void {
    const rank = this.ranks(c);
    const row = c.joints.length * KEY_FLOATS;
    const i = Math.max(0, Math.min(c.keys - 1, Math.floor(k)));
    const f = Math.min(1, Math.max(0, k - i));
    const a = i * row;
    const b = Math.min(c.keys - 1, i + 1) * row;
    const D = c.data;
    const { n, item } = this;
    const g = 1 - f;
    for (let j = 0; j < n; j++) {
      const at = rank[j];
      if (at < 0) continue;
      const A = a + at * KEY_FLOATS;
      const B = b + at * KEY_FLOATS;
      const o = j * 4;
      const ax = D[A], ay = D[A + 1], az = D[A + 2], aw = D[A + 3];
      const bx = D[B], by = D[B + 1], bz = D[B + 2], bw = D[B + 3];
      const near = ax * bx + ay * by + az * bz + aw * bw < 0 ? -f : f;
      const x = ax * g + bx * near;
      const y = ay * g + by * near;
      const z = az * g + bz * near;
      const s = aw * g + bw * near;
      const qx = q[o], qy = q[o + 1], qz = q[o + 2], qw = q[o + 3];
      const v = qx * x + qy * y + qz * z + qw * s < 0 ? -w : w;
      q[o] = qx + x * v;
      q[o + 1] = qy + y * v;
      q[o + 2] = qz + z * v;
      q[o + 3] = qw + s * v;
      if (j === 0 || j === item) {
        const t = j * 3;
        p[t] += (D[A + 4] * g + D[B + 4] * f) * w;
        p[t + 1] += (D[A + 5] * g + D[B + 5] * f) * w;
        p[t + 2] += (D[A + 6] * g + D[B + 6] * f) * w;
      }
    }
  }

  private static unit(q: Float64Array): void {
    for (let o = 0; o < q.length; o += 4) {
      const x = q[o], y = q[o + 1], z = q[o + 2], w = q[o + 3];
      const l = Math.sqrt(x * x + y * y + z * z + w * w);
      if (l > 1e-9) {
        q[o] = x / l;
        q[o + 1] = y / l;
        q[o + 2] = z / l;
        q[o + 3] = w / l;
      } else {
        q[o] = q[o + 1] = q[o + 2] = 0;
        q[o + 3] = 1;
      }
    }
  }

  /** The joints of `mask` (all without) of `q2`, `p2` mixed into `q`, `p` by `w`. */
  private over(w: number, mask: Uint8Array | null): void {
    if (w <= 0) return;
    const { q, p, q2, p2 } = this;
    for (let j = 0; j < this.n; j++) {
      if (mask && !mask[j]) continue;
      const o = j * 4;
      const s = q[o] * q2[o] + q[o + 1] * q2[o + 1] + q[o + 2] * q2[o + 2] + q[o + 3] * q2[o + 3] < 0 ? -w : w;
      const g = 1 - w;
      const x = q[o] * g + q2[o] * s;
      const y = q[o + 1] * g + q2[o + 1] * s;
      const z = q[o + 2] * g + q2[o + 2] * s;
      const r = q[o + 3] * g + q2[o + 3] * s;
      const l = Math.sqrt(x * x + y * y + z * z + r * r) || 1;
      q[o] = x / l;
      q[o + 1] = y / l;
      q[o + 2] = z / l;
      q[o + 3] = r / l;
      if (j === 0 || j === this.item) for (let m = 0; m < 3; m++) p[j * 3 + m] = p[j * 3 + m] * (1 - w) + p2[j * 3 + m] * w;
    }
  }

  /** Standing or going the way they go, in one set, into `q`, `p`. */
  private go(set: string, s: PersonState, crouched: boolean, q: Float64Array, p: Float64Array): boolean {
    q.fill(0);
    p.fill(0);
    const kneels = KNEELS.has(set);
    const from = crouched && !kneels ? this.clips.crouchSet(set) : set;
    const { still, off } = this.clips.legs(from, crouched && !kneels, s.speed, s.way, this.parts);
    // One who gives up goes down on the knees first, then stays there.
    const since = set === s.set ? s.since : s.gone;
    const kneel = kneels ? this.clips.find(set, 'kneel') : null;
    const goes = !!kneel && since < kneel.seconds;
    const idle = goes ? kneel : kneels ? this.clips.find(set, 'down') : crouched ? this.clips.find(from, 'crouch') : this.clips.find(set, 'idle');
    let any = false;
    const share = idle || !this.parts.length ? still : 0;
    this.off = off * (1 - share);
    // Standing they step round to where they look.
    const step = s.turning > 0 ? this.clips.find('swat', s.feet < 0 ? 'turn:r' : 'turn:l') : null;
    const turn = step && !crouched && !kneels ? smooth(4 * s.turning) * smooth(4 * (1 - s.turning)) : 0;
    if (idle && share > 0) {
      const t = s.time + 3.7 * s.person;
      const c = goes ? Math.max(0, since) / idle.seconds : idle.seconds > 0 ? (((t % idle.seconds) + idle.seconds) % idle.seconds) / idle.seconds : 0;
      this.add(idle, c * (idle.keys - 1), share, q, p);
      any = true;
    }
    const at = s.phase - Math.floor(s.phase);
    for (const x of this.parts) {
      const w = x.w * (1 - share);
      if (w > 0) this.add(x.clip, at * (x.clip.keys - 1), w, q, p);
      any = true;
    }
    if (!any) return false;
    PersonPoser.unit(q);
    if (turn > 0 && step && share > 0) {
      // The legs of the game's own turn over those that stand.
      const [a, b] = [this.legQ, this.legP];
      a.fill(0);
      b.fill(0);
      this.add(step, s.turning * (step.keys - 1), 1, a, b);
      PersonPoser.unit(a);
      const w = turn * share;
      for (let j = 1; j < this.n; j++) {
        if (this.upper[j]) continue;
        const o = j * 4;
        const k = q[o] * a[o] + q[o + 1] * a[o + 1] + q[o + 2] * a[o + 2] + q[o + 3] * a[o + 3] < 0 ? -w : w;
        for (let m = 0; m < 4; m++) q[o + m] = q[o + m] * (1 - w) + a[o + m] * k;
      }
      PersonPoser.unit(q);
    }
    return true;
  }
  private get legQ(): Float64Array {
    return (this.legs4 ??= new Float64Array(this.n * 4));
  }
  private get legP(): Float64Array {
    return (this.legs3 ??= new Float64Array(this.n * 3));
  }
  private legs4: Float64Array | null = null;
  private legs3: Float64Array | null = null;
  /** How far the hips turn for a way the clips do not go, radians, right positive. */
  private off = 0;

  /** One set with its crouch, its hands as they hold the weapon, into `q2`, `p2`. */
  private whole(set: string, s: PersonState, keep: { q: Float64Array; p: Float64Array }): boolean {
    const c = KNEELS.has(set) || set === 'cowering' ? 0 : smooth(s.level);
    const { q, p, q2, p2 } = this;
    if (c >= 1 || c <= 0) {
      if (!this.go(set, s, c >= 1, q, p) && !(c >= 1 && this.go(set, s, false, q, p))) return false;
    } else {
      if (!this.go(set, s, false, q, p)) return false;
      const stood = this.off;
      if (this.go(set, s, true, q2, p2)) {
        this.over(c, null);
        this.off = stood * (1 - c) + this.off * c;
      } else this.off = stood;
    }
    const armed = ARMED.test(set);
    if (armed) {
      // The hold before on its way out, the one now on its way in; both over the clips' own, the ready.
      const now = s.hold === s.held ? 1 : smooth(s.holdMix);
      if (now < 1) this.hands(set, s, s.held, c, 1 - now);
      if (now > 0) this.hands(set, s, s.hold, c, now);
    } else if (c > 0) this.hands(set, s, 'none', c, c);
    keep.q.set(q);
    keep.p.set(p);
    return true;
  }

  /** The arms as they hold the weapon: laid over what the legs' clip does with them. */
  private hands(set: string, s: PersonState, h: Hold, crouch: number, w: number): void {
    const { q2, p2 } = this;
    q2.fill(0);
    p2.fill(0);
    if (h === 'none') {
      const idle = this.clips.find(ARMED.test(set) ? 'unarmed' : set, 'idle');
      const { still } = this.clips.legs('unarmed', false, s.speed, s.way, this.parts);
      if (!idle) return;
      const t = s.time + 3.7 * s.person;
      this.add(idle, ((((t % idle.seconds) + idle.seconds) % idle.seconds) / idle.seconds) * (idle.keys - 1), this.parts.length ? still : 1, q2, p2);
      for (const x of this.parts) if (still < 1) this.add(x.clip, (s.phase - Math.floor(s.phase)) * (x.clip.keys - 1), x.w * (1 - still), q2, p2);
      PersonPoser.unit(q2);
      this.over(w, this.arm);
      return;
    }
    // The legs' clips hold it at the ready themselves.
    if (h === 'ready') return;
    const a = this.clips.find('swat', HOLD_CLIP[h]);
    const b = crouch > 0 ? this.clips.find('swat', CROUCH_CLIP[h]) : null;
    if (!a) return;
    this.add(a, 0, b ? 1 - crouch : 1, q2, p2);
    if (b) this.add(b, 0, crouch, q2, p2);
    PersonPoser.unit(q2);
    this.over(w, this.arm);
  }

  private readonly keepA = { q: new Float64Array(0), p: new Float64Array(0) };

  /**
   * The finished pose into `out` from `at` on (`joints` x `POSE_WORDS` half floats), `away`: the item is put away.
   * False: this pack has no clip for it, the built movement is drawn.
   */
  pose(s: PersonState, away: boolean, out: Uint16Array, at: number): boolean {
    const { n, q, p, q2, p2, wq, wp } = this;
    const m = smooth(s.mix);
    if (this.keepA.q.length !== n * 4) {
      this.keepA.q = new Float64Array(n * 4);
      this.keepA.p = new Float64Array(n * 3);
    }
    let turned = 0;
    const lies = Number.isFinite(s.down) && s.up <= 0 && s.down >= FALL_IN_S;
    if (!lies) {
      const old = m < 1 && s.before && s.before !== s.set && this.whole(s.before, s, this.keepA);
      if (old) {
        const [oq, op] = [this.beforeQ, this.beforeP];
        oq.set(this.keepA.q);
        op.set(this.keepA.p);
        turned = this.off;
        if (!this.whole(s.set, s, this.keepA)) return false;
        q2.set(oq);
        p2.set(op);
        this.over(1 - m, null);
        turned = turned * (1 - m) + this.off * m;
      } else if (!this.whole(s.set, s, this.keepA)) return false;
      else turned = this.off;
      if (s.over) {
        const c = this.clips.get(s.over);
        const w = c ? overWeight(s.overAt, c.seconds) : 0;
        if (c && w > 0) {
          q2.fill(0);
          p2.fill(0);
          this.add(c, s.overAt * (c.keys - 1), 1, q2, p2);
          PersonPoser.unit(q2);
          this.over(w, this.arm);
          // One of the whole body (giving up, a hit that makes them stagger, someone lifted up) moves the rest too while
          // they stand: walking, the feet stay the walk's, or they would slide.
          if (!c.facts?.layer) this.over(w * (1 - smooth(s.speed / OVER_STILL)), this.body);
        }
      }
    }
    let alive = 1;
    if (Number.isFinite(s.down)) {
      const c = this.clips.death(s.person);
      if (!c) return false;
      alive = lies ? 0 : Math.max(1 - smooth(s.down / FALL_IN_S), smooth(s.up));
      const [tq, tp] = lies ? [q, p] : [q2, p2];
      tq.fill(0);
      tp.fill(0);
      this.add(c, Math.min(1, s.down / c.seconds) * (c.keys - 1), 1, tq, tp);
      PersonPoser.unit(tq);
      if (!lies) this.over(1 - alive, null);
    }
    // From the joints' turns to their places, the figure's own bones; the aim, the lean and the feet laid over.
    const { parent, rest, inverseBind } = this.skeleton;
    const bend = Math.max(-BEND, Math.min(BEND, s.pitch + 0.05 * s.kick)) * alive;
    // A weapon held low or high points where the hands say: the body bends less, the head looks the rest.
    const arms = s.hold === 'low_ready' || s.hold === 'high_ready' || s.hold === 'none' || !ARMED.test(s.set) ? 0.3 : 1;
    const lean = s.lean * LEAN * alive;
    const feet = (s.feet + turned) * alive;
    // Written out in plain numbers, no arrays: this runs for every person in every frame.
    const { isSpine, order, item, head } = this;
    const each = this.spine.length || 1;
    const turnS = arms * (1 / each) * bend / 2;
    const [spS, spC] = [Math.sin(turnS), Math.cos(turnS)];
    const turnH = ((1 - arms) * 0.7 * bend) / 2;
    const [hdS, hdC] = [Math.sin(turnH), Math.cos(turnH)];
    const l2 = (lean * (1 / each)) / 2;
    const [lnS, lnC] = [Math.sin(l2), Math.cos(l2)];
    const f2 = (feet * (1 / each)) / 2;
    const [ftS, ftC] = [Math.sin(f2), Math.cos(f2)];
    for (let i = 0; i < n; i++) {
      const j = order[i];
      const up = parent[j];
      const o = j * 4;
      const b3 = j * 3;
      let x = q[o], y = q[o + 1], z = q[o + 2], w = q[o + 3];
      let X: number, Y: number, Z: number;
      if (up < 0) {
        X = p[0] * this.scale;
        Y = p[1] * this.scale;
        Z = p[2] * this.scale;
        if (feet) {
          // About the up axis, right positive.
          const sa = Math.sin(-feet / 2), ca = Math.cos(-feet / 2);
          const x0 = x, y0 = y, z0 = z, w0 = w;
          x = ca * x0 + sa * z0;
          y = ca * y0 + sa * w0;
          z = ca * z0 - sa * x0;
          w = ca * w0 - sa * y0;
          const c = Math.cos(feet), k = Math.sin(feet);
          const X0 = X;
          X = X0 * c - Z * k;
          Z = X0 * k + Z * c;
        }
      } else {
        const u = up * 4;
        const px = wq[u], py = wq[u + 1], pz = wq[u + 2], pw = wq[u + 3];
        const x0 = x, y0 = y, z0 = z, w0 = w;
        x = pw * x0 + px * w0 + py * z0 - pz * y0;
        y = pw * y0 - px * z0 + py * w0 + pz * x0;
        z = pw * z0 + px * y0 - py * x0 + pz * w0;
        w = pw * w0 - px * x0 - py * y0 - pz * z0;
        const from = j === item ? p : rest;
        const tx = from[b3], ty = from[b3 + 1], tz = from[b3 + 2];
        const cx = 2 * (py * tz - pz * ty), cy = 2 * (pz * tx - px * tz), cz = 2 * (px * ty - py * tx);
        X = wp[up * 3] + tx + pw * cx + (py * cz - pz * cy);
        Y = wp[up * 3 + 1] + ty + pw * cy + (pz * cx - px * cz);
        Z = wp[up * 3 + 2] + tz + pw * cz + (px * cy - py * cx);
        const spine = isSpine[j] === 1;
        if (spine || j === head) {
          // In the figure's frame: up about the right axis, right about the forward one, back round from the feet.
          const aS = spine ? spS : hdS, aC = spine ? spC : hdC;
          if (aS !== 0) {
            const x1 = x, y1 = y, z1 = z, w1 = w;
            x = x1 * aC - y1 * aS;
            y = y1 * aC + x1 * aS;
            z = z1 * aC + w1 * aS;
            w = w1 * aC - z1 * aS;
          }
          if (spine && lnS !== 0) {
            const x1 = x, y1 = y, z1 = z, w1 = w;
            x = x1 * lnC + w1 * lnS;
            y = y1 * lnC - z1 * lnS;
            z = z1 * lnC + y1 * lnS;
            w = w1 * lnC - x1 * lnS;
          }
          if (spine && ftS !== 0) {
            const x1 = x, y1 = y, z1 = z, w1 = w;
            x = x1 * ftC + z1 * ftS;
            y = y1 * ftC + w1 * ftS;
            z = z1 * ftC - x1 * ftS;
            w = w1 * ftC - y1 * ftS;
          }
        }
      }
      wq[o] = x;
      wq[o + 1] = y;
      wq[o + 2] = z;
      wq[o + 3] = w;
      wp[b3] = X;
      wp[b3 + 1] = Y;
      wp[b3 + 2] = Z;
    }
    const F = HALF;
    for (let j = 0; j < n; j++) {
      const to = at + j * POSE_WORDS;
      if (j === item && away) {
        // Drawn as nothing.
        out.fill(0, to, to + POSE_WORDS);
        continue;
      }
      const o = j * 4;
      const x = wq[o], y = wq[o + 1], z = wq[o + 2], w = wq[o + 3];
      F[0] = 1 - 2 * (y * y + z * z);
      F[1] = 2 * (x * y - z * w);
      F[2] = 2 * (x * z + y * w);
      F[3] = 2 * (x * y + z * w);
      F[4] = 1 - 2 * (x * x + z * z);
      F[5] = 2 * (y * z - x * w);
      F[6] = 2 * (x * z - y * w);
      F[7] = 2 * (y * z + x * w);
      F[8] = 1 - 2 * (x * x + y * y);
      const b = j * 12;
      for (let k = 0; k < 3; k++) {
        const a0 = F[k * 3], a1 = F[k * 3 + 1], a2 = F[k * 3 + 2];
        const t = to + k * 4;
        out[t] = halfBits(a0 * inverseBind[b] + a1 * inverseBind[b + 4] + a2 * inverseBind[b + 8]);
        out[t + 1] = halfBits(a0 * inverseBind[b + 1] + a1 * inverseBind[b + 5] + a2 * inverseBind[b + 9]);
        out[t + 2] = halfBits(a0 * inverseBind[b + 2] + a1 * inverseBind[b + 6] + a2 * inverseBind[b + 10]);
        out[t + 3] = halfBits(a0 * inverseBind[b + 3] + a1 * inverseBind[b + 7] + a2 * inverseBind[b + 11] + wp[j * 3 + k]);
      }
    }
    return true;
  }

  /** Where a joint was at the last `pose`, metres in the figure's frame (tests). */
  place(name: string): [number, number, number] {
    const j = this.skeleton.names.indexOf(name);
    return [this.wp[j * 3], this.wp[j * 3 + 1], this.wp[j * 3 + 2]];
  }
}
