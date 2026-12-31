/**
 * How a person moves, as a function of time alone: the stride, the way the legs go, the stance and the way between
 * two stances, the lean, being in the air. Everything a figure's pose needs (`personRig.ts`) is worked out per person
 * from the rows once and then looked up at the playhead, so the picture at a moment is the same whether it was played
 * to, scrubbed to, run backwards or slowed down, and nothing depends on the frames drawn before.
 *
 * - The stride phase counts strides along the path: each step of the path adds its length over the stride at the
 *   speed there (`gaitStride`), so a foot on the ground stays where it is. Between two rows it goes with the place the
 *   figure is drawn at, not with the clock.
 * - Moving sideways the legs turn towards the way (up to a quarter turn), moving back they step backwards.
 * - The stance is a level: 0 standing, 1 crouched, 2 lying, with the way between them eased at a person's pace. From a
 *   text column (`stance`) a step takes `STEP_S`; a share (`crouch`, `duck`, `prone`) is followed as it is.
 * - In the air: the data's own flag, else a rise or fall no staircase makes.
 *
 * The columns, the same for every game: `docs/stances.md`.
 */

import type { AttributeColumn, Dataset } from '../state/types';
import { unitsPerMetreOf } from '../data/worldUnits';
import { personRowsSteps } from '../data/flight';
import { rowsOf } from '../state/lineage';
import { markSlicePending, runSlice, sliceLeft, type SliceJob } from '../data/slices';
import { columnsPending } from '../data/columnWant';
import { leanFrom, stanceFrom } from './posture';
import { gaitStride, SPEED_STEPS, speedQ } from './personRig';
import { MotionModel, positionRows } from './motion';

import { AIR_COLUMNS, CROUCH_COLUMNS, DOWN_COLUMNS, GROUND_COLUMNS, POSTURE_COLUMNS, PRONE_COLUMNS } from '../data/postureColumns';
import { cell, keptReader, type RowRead } from '../data/packed';

export { POSTURE_COLUMNS };

const STANCE_COLUMN = /^(stance|posture|pose)$/i;
const LEAN_COLUMN = /^(lean|leaning|peek)$/i;

/** Seconds a step between two stances takes, said by a word; the least a share's whole step takes. */
export const STEP_S = 0.3;
const SHARE_S = 0.15;
/** Seconds between rows up to which a share is followed between them; further apart its change is a step's. */
const DENSE_S = 0.35;
/** Seconds a full lean, a turn of the legs by a radian, and leaving the ground take at least. */
const LEAN_S = 0.12;
const LEGS_S = 0.15;
const AIR_S = 0.1;
/** Seconds between two looks at the legs' way where the rows are further apart, and the most looks between two rows. */
const LEGS_STEP_S = 0.1;
const LEGS_PARTS = 40;
/** Half the time the speed at a moment is taken over. */
export const SPEED_HALF_S = 0.2;
/** Slower than this (m/s) a person stands: a recording's jitter is no walk; from `WALK_FROM` it is one, whole. */
export const STILL_BELOW = 0.1;
export const WALK_FROM = 0.3;
/** Metres a second no person moves at: a jump in the path (a new round, a lift) adds no strides. */
export const TOO_FAST = 14;
/** A person who was a while still and moves no further than this in a second is not on the move (`moving`). */
const MOVED_M = 0.35;

/** What a dataset says about how its people hold themselves. */
export interface PostureColumns {
  stance: AttributeColumn | null;
  /** The stance column's labels read once each. */
  codes: (number | null)[] | null;
  /** Read by row, as the numbers below: held as long as the data, whose whole columns would be held with them. */
  crouch: RowRead | null;
  prone: RowRead | null;
  downed: RowRead | null;
  lean: AttributeColumn | null;
  leans: number[] | null;
  air: RowRead | null;
  /** `air` says when it is on the ground. */
  ground: boolean;
}

const CODE = { stand: 0, crouch: 1, prone: 2, supine: 3 } as const;

function numericColumn(d: Dataset, names: readonly string[]): AttributeColumn | null {
  for (const n of names) {
    const a = d.attrs.find((x) => x.kind !== 'category' && x.name.trim().toLowerCase() === n);
    if (a) return a;
  }
  return null;
}

const numeric = (d: Dataset, names: readonly string[]): RowRead | null => {
  const a = numericColumn(d, names);
  return a && keptReader(a);
};

/** The posture columns by name and their words' values, as the native core reads them itself (`gpuTracks/coreKeys.ts`). */
export function postureRequest(d: Dataset): {
  stance: string | null;
  /** Per category of `stance` its code; null where it holds numbers. */
  stanceCodes: (number | null)[] | null;
  crouch: string | null;
  prone: string | null;
  downed: string | null;
  lean: string | null;
  leanValues: number[] | null;
  air: string | null;
  ground: boolean;
} {
  const c = postureColumns(d);
  const name = (names: readonly string[]) => numericColumn(d, names)?.name ?? null;
  const up = name(AIR_COLUMNS);
  return {
    stance: c?.stance?.name ?? null,
    stanceCodes: c?.codes ?? null,
    crouch: name(CROUCH_COLUMNS),
    prone: name(PRONE_COLUMNS),
    downed: name(DOWN_COLUMNS),
    lean: c?.lean?.name ?? null,
    leanValues: c?.leans ?? null,
    air: up ?? name(GROUND_COLUMNS),
    ground: !!c?.ground,
  };
}

/** The posture columns of a dataset; null where it has none of them. */
export function postureColumns(d: Dataset): PostureColumns | null {
  const stance = d.attrs.find((a) => STANCE_COLUMN.test(a.name.trim())) ?? null;
  const lean = d.attrs.find((a) => LEAN_COLUMN.test(a.name.trim())) ?? null;
  const crouch = numeric(d, CROUCH_COLUMNS);
  const prone = numeric(d, PRONE_COLUMNS);
  const downed = numeric(d, DOWN_COLUMNS);
  const up = numeric(d, AIR_COLUMNS);
  const down = up ? null : numeric(d, GROUND_COLUMNS);
  if (!stance && !lean && !crouch && !prone && !downed && !up && !down) return null;
  const codeOf = (c: string): number | null => {
    const s = stanceFrom(c);
    return s ? CODE[s] : null;
  };
  return {
    stance,
    codes: stance?.kind === 'category' ? (stance.categories ?? []).map(codeOf) : null,
    crouch,
    prone,
    downed,
    lean,
    leans: lean?.kind === 'category' ? (lean.categories ?? []).map((c) => leanFrom(c)) : null,
    air: up ?? down,
    ground: !!down,
  };
}

/** The stance a row says, as a code (0 stand, 1 crouch, 2 prone, 3 supine); null where it says none. */
export function stanceCode(c: PostureColumns | null, row: number): number | null {
  if (!c || row < 0) return null;
  const down = c.downed ? c.downed(row) : NaN;
  const said = wordCode(c, row);
  // Down lies face up, unless the word says face down (one cuffed where they fell: hands bound on the back).
  if (down > 0) return said === CODE.prone ? CODE.prone : CODE.supine;
  // Not down any more, and nothing else said: up.
  if (!c.stance) return down === 0 && !c.crouch && !c.prone ? CODE.stand : null;
  return said;
}

/** The stance word's code in a row; null where there is no word or it says none. */
function wordCode(c: PostureColumns, row: number): number | null {
  if (!c.stance) return null;
  if (c.codes) return c.codes[cell(c.stance, row)] ?? null;
  const s = stanceFrom(cell(c.stance, row));
  return s ? CODE[s] : null;
}

export type PostureSign = 'crouch' | 'prone' | 'air';

/** The ways of holding oneself a recording can say, in the order they are listed. */
export const POSTURE_WORDS = ['crouch', 'prone', 'air', 'lean', 'down'] as const;
export type PostureWord = (typeof POSTURE_WORDS)[number];

/** What a recording says of how its people hold themselves, and what it does not say. */
export function postureHeld(c: PostureColumns | null): { held: PostureWord[]; missing: PostureWord[] } {
  const codes = new Set(c?.codes ?? []);
  const numbers = !!c?.stance && !c.codes;
  const has: Record<PostureWord, boolean> = {
    crouch: !!c && (!!c.crouch || codes.has(CODE.crouch) || numbers),
    prone: !!c && (!!c.prone || codes.has(CODE.prone) || numbers),
    air: !!c?.air,
    lean: !!c?.lean,
    down: !!c && (!!c.downed || codes.has(CODE.supine)),
  };
  return { held: POSTURE_WORDS.filter((w) => has[w]), missing: POSTURE_WORDS.filter((w) => !has[w]) };
}

/**
 * The sign beside a person's name when they are not standing at a row: crouched, lying or in the air, by the same
 * columns the figures move by. Null for standing, for not known and for knocked out (on the back).
 */
export function postureSign(c: PostureColumns | null, row: number): PostureSign | null {
  if (!c || row < 0) return null;
  const a = c.air ? c.air(row) : NaN;
  if (Number.isFinite(a) && (c.ground ? a === 0 : a > 0)) return 'air';
  const code = stanceCode(c, row);
  if (code === CODE.supine) return null;
  const share = shareAt(c, row);
  if (code === CODE.prone || share > 1.5) return 'prone';
  if (code === CODE.crouch || share >= 0.5) return 'crouch';
  return null;
}

function leanAt(c: PostureColumns, row: number): number {
  if (!c.lean) return 0;
  return c.leans ? (c.leans[cell(c.lean, row)] ?? 0) : leanFrom(cell(c.lean, row));
}

/** The level a row says (0 standing, 1 crouched, 2 lying); NaN where it says none. */
function shareAt(c: PostureColumns, row: number): number {
  const k = c.crouch ? c.crouch(row) : NaN;
  const p = c.prone ? c.prone(row) : NaN;
  if (!Number.isFinite(k) && !Number.isFinite(p)) return NaN;
  const lie = Number.isFinite(p) ? Math.max(0, Math.min(1, p)) : 0;
  return lie > 0 ? 1 + lie : Math.max(0, Math.min(1, k || 0));
}

/** A value over time: straight between its keys, held outside them. */
export class Keyed {
  t: number[] = [];
  v: number[] = [];
  private near = 0;

  /** Adds a key; one that changes nothing on a level stretch moves the last along. */
  add(t: number, v: number): void {
    const n = this.t.length;
    if (n && t <= this.t[n - 1]) {
      this.v[n - 1] = v;
      return;
    }
    if (n >= 2 && this.v[n - 1] === v && this.v[n - 2] === v) {
      this.t[n - 1] = t;
      return;
    }
    this.t.push(t);
    this.v.push(v);
  }

  get last(): number {
    return this.v.length ? this.v[this.v.length - 1] : 0;
  }

  at(t: number): number {
    const T = this.t;
    const n = T.length;
    if (!n) return 0;
    if (t <= T[0]) return this.v[0];
    if (t >= T[n - 1]) return this.v[n - 1];
    const lo = (this.near = search(T, 0, n - 1, t, this.near));
    const s = (t - T[lo]) / (T[lo + 1] - T[lo]);
    return this.v[lo] + (this.v[lo + 1] - this.v[lo]) * s;
  }
}

/** The last of `T[a..b]` at or before `t` (`T[a] <= t`), trying `near` and the one after it first. */
function search(T: ArrayLike<number>, a: number, b: number, t: number, near: number): number {
  for (let k = near; k <= near + 1; k++) if (k >= a && k < b && T[k] <= t && t < T[k + 1]) return k;
  let lo = a;
  let hi = b + 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (T[m] <= t) lo = m;
    else hi = m;
  }
  return lo;
}

/** Follows a target that is known at rows: no faster than `least` seconds a unit, between rows up to `DENSE_S` apart straight. */
function follow(out: Keyed, t0: number, t1: number, v: number, least: number): void {
  const cur = out.last;
  const dt = t1 - t0;
  const gap = v - cur;
  const need = Math.abs(gap) * least;
  if (need < 1e-6) {
    out.add(t1, v);
    return;
  }
  if (need > dt) {
    out.add(t1, cur + gap * (dt / need));
    return;
  }
  const dur = Math.max(Math.min(dt, DENSE_S), need);
  if (dur < dt) out.add(t1 - dur, cur);
  out.add(t1, v);
}

/** The speed a person's legs go at: none for a recording's jitter. */
export function legSpeed(v: number): number {
  if (v <= STILL_BELOW) return 0;
  if (v >= WALK_FROM) return v;
  return (v * (v - STILL_BELOW)) / (WALK_FROM - STILL_BELOW);
}

/** A person's pose at a moment (`PersonTrack.at`). */
export interface PersonNow {
  /** The stride phase, strides (its fraction is where in the stride). */
  phase: number;
  /** Metres a second the legs go at. */
  speed: number;
  /** 0 standing, 1 crouched, 2 lying. */
  level: number;
  /** Lying on the back. */
  supine: boolean;
  /** -1 to the person's own left ... 1 right. */
  lean: number;
  /** 0 on the ground ... 1 in the air. */
  air: number;
  /** The way the legs go from where the body faces, radians, right positive, a quarter turn at most. */
  legs: number;
}

export function personNow(): PersonNow {
  return { phase: 0, speed: 0, level: 0, supine: false, lean: 0, air: 0, legs: 0 };
}

const FROM: [number, number] = [0, 0];
const TO: [number, number] = [0, 0];
const WIDE = Math.PI / 2;
/** A grown person's leg, metres. */
const USUAL_LEG = 0.9;

/** One person's rows worked out (`trackSteps`). */
export class PersonTrack {
  /** The path's rows: time, place (metres), metres gone, strides gone. */
  readonly t: Float64Array;
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly gone: Float64Array;
  readonly strides: Float64Array;
  readonly level = new Keyed();
  /** 1 from a key on while lying is on the back. */
  readonly back = new Keyed();
  readonly lean = new Keyed();
  readonly air = new Keyed();
  readonly legs = new Keyed();
  private near = 0;

  constructor(
    readonly n: number,
    /** The leg length the strides are counted for, metres. */
    readonly leg: number,
  ) {
    this.t = new Float64Array(n);
    this.x = new Float64Array(n);
    this.z = new Float64Array(n);
    this.gone = new Float64Array(n);
    this.strides = new Float64Array(n);
  }

  private seg(t: number): number {
    return (this.near = search(this.t, 0, this.n - 1, t, this.near));
  }

  /** Metres gone at `t`. */
  goneAt(t: number): number {
    const n = this.n;
    if (!n || t <= this.t[0]) return 0;
    if (t >= this.t[n - 1]) return this.gone[n - 1];
    const k = this.seg(t);
    return this.gone[k] + ((this.gone[k + 1] - this.gone[k]) * (t - this.t[k])) / (this.t[k + 1] - this.t[k]);
  }

  /** Metres a second at `t`, over `SPEED_HALF_S` either side (within the rows). */
  speedAt(t: number): number {
    const n = this.n;
    if (n < 2) return 0;
    const a = Math.max(this.t[0], t - SPEED_HALF_S);
    const b = Math.min(this.t[n - 1], t + SPEED_HALF_S);
    // Past the last row it stands there.
    if (b - a < 1e-3) return 0;
    return (this.goneAt(b) - this.goneAt(a)) / (2 * SPEED_HALF_S);
  }

  /** Whether the person is on the move: they went somewhere in the last second (`model-pack.json` `movingAs`). */
  moving(t: number): boolean {
    return this.goneAt(t + 0.15) - this.goneAt(t - 1) > MOVED_M;
  }

  /** The way they go at `t` as a heading (0 along -z, right positive), over the time the speed is taken; the last one where they stand. */
  headingAt(t: number): number {
    const n = this.n;
    if (n < 2) return 0;
    const T = this.t;
    const place = (s: number, out: [number, number]): void => {
      if (s <= T[0] || s >= T[n - 1]) {
        const k = s <= T[0] ? 0 : n - 1;
        out[0] = this.x[k];
        out[1] = this.z[k];
        return;
      }
      const k = this.seg(s);
      const f = (s - T[k]) / (T[k + 1] - T[k]);
      out[0] = this.x[k] + (this.x[k + 1] - this.x[k]) * f;
      out[1] = this.z[k] + (this.z[k + 1] - this.z[k]) * f;
    };
    place(t - SPEED_HALF_S, FROM);
    place(t + SPEED_HALF_S, TO);
    return Math.atan2(TO[0] - FROM[0], -(TO[1] - FROM[1]));
  }

  /** The strides gone at `t`, drawn at (`x`, `z`) metres (NaN: straight between the rows); `strides`: another count of the same rows. */
  phaseAt(t: number, x: number, z: number, strides: Float64Array = this.strides): number {
    const n = this.n;
    if (n < 2 || t <= this.t[0]) return strides[0] ?? 0;
    if (t >= this.t[n - 1]) return strides[n - 1];
    const k = this.seg(t);
    const d = strides[k + 1] - strides[k];
    if (d === 0) return strides[k];
    const cx = this.x[k + 1] - this.x[k];
    const cz = this.z[k + 1] - this.z[k];
    const l2 = cx * cx + cz * cz;
    const s = Number.isFinite(x) && l2 > 1e-8 ? ((x - this.x[k]) * cx + (z - this.z[k]) * cz) / l2 : (t - this.t[k]) / (this.t[k + 1] - this.t[k]);
    return strides[k] + d * Math.max(0, Math.min(1, s));
  }

  /** The person at `t`, drawn at (`x`, `z`) metres. */
  at(t: number, x: number, z: number, out: PersonNow): PersonNow {
    out.phase = this.phaseAt(t, x, z);
    out.speed = legSpeed(this.speedAt(t));
    out.level = this.level.at(t);
    out.supine = this.back.at(t) > 0.5;
    out.lean = this.lean.at(t);
    out.air = this.air.at(t);
    out.legs = this.legs.at(t);
    return out;
  }
}

/** What `trackSteps` reads: the rows of one person in time order, their times, and where the path breaks. */
export interface PathRows {
  rows: ArrayLike<number>;
  /** The rows' times (`motion.ts` evens some out); absent: the data's. */
  times?: ArrayLike<number>;
  /** 1 where the path does not go on to the next row. */
  broken?: ArrayLike<number>;
  from: number;
  to: number;
}

const WORK = 1 << 12;

/**
 * Works one person out, yielding every few thousand rows. `every`: all their rows in time order, for what the rows say
 * of the body: the path leaves out those that only repeat a place, and one who stands and gives up kneels on such a row.
 */
export function* trackSteps(d: Dataset, c: PostureColumns | null, r: PathRows, leg: number, seed = 0, every: PathRows = r): SliceJob<PersonTrack> {
  const n = r.to - r.from;
  const units = unitsPerMetreOf(d);
  const out = new PersonTrack(n, leg);
  const { t, x, z, gone, strides } = out;
  if (!n) return out;
  const row = (i: number) => r.rows[r.from + i];
  const broken = (i: number) => (r.broken ? r.broken[r.from + i] === 1 : false);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (i % WORK === WORK - 1) yield;
    const k = row(i);
    t[i] = r.times ? r.times[r.from + i] : d.time![k];
    x[i] = d.px[k] / units;
    y[i] = d.py[k] / units;
    z[i] = d.pz[k] / units;
  }
  for (let i = 1; i < n; i++) {
    const ds = Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]);
    const dt = t[i] - t[i - 1];
    gone[i] = gone[i - 1] + (broken(i - 1) || ds > 0.5 + TOO_FAST * dt ? 0 : ds);
  }
  yield;
  // The way the legs go, from the data's heading: back once past a hundred degrees, forward again under eighty.
  const yaw = d.yaw;
  let back = false;
  const reversed = new Uint8Array(n);
  if (yaw) {
    let a = 0;
    let b = 0;
    out.legs.add(t[0], 0);
    for (let i = 0; i < n; i++) {
      if (i % WORK === WORK - 1) yield;
      while (t[a] < t[i] - SPEED_HALF_S && a < i) a++;
      if (b < i) b = i;
      while (b + 1 < n && t[b + 1] <= t[i] + SPEED_HALF_S) b++;
      const p = a === b ? Math.max(0, i - 1) : a;
      const q = a === b ? Math.min(n - 1, i + 1) : b;
      const way = gone[q] - gone[p];
      let want = 0;
      if (way / Math.max(1e-3, t[q] - t[p]) > WALK_FROM) {
        const h = yaw[row(i)];
        // A heading of 0 looks along -z, turning right positive (`figures/kit.ts` poseFrame).
        const fx = Math.sin(h);
        const fz = -Math.cos(h);
        const mx = x[q] - x[p];
        const mz = z[q] - z[p];
        if (Math.hypot(mx, mz) > 0.3 * way) {
          const off = Math.atan2(-fz * mx + fx * mz, fx * mx + fz * mz);
          if (Math.abs(off) > (100 * Math.PI) / 180) back = true;
          else if (Math.abs(off) < (80 * Math.PI) / 180) back = false;
          want = back ? off - Math.sign(off) * Math.PI : off;
          want = Math.max(-WIDE, Math.min(WIDE, want));
        }
      }
      reversed[i] = back ? 1 : 0;
      // Rows far apart: the body turns and the way bends between them, and the legs with them.
      const parts = i && !broken(i - 1) ? Math.min(LEGS_PARTS, Math.ceil((t[i] - t[i - 1]) / LEGS_STEP_S)) : 1;
      if (parts > 1) {
        const h0 = yaw[row(i - 1)];
        const turn = yaw[row(i)] - h0;
        const round = turn - 2 * Math.PI * Math.round(turn / (2 * Math.PI));
        const h = (t[i] - t[i - 1]) / parts;
        for (let s = 1; s < parts; s++) {
          const at = t[i - 1] + s * h;
          if (!(out.speedAt(at) > WALK_FROM)) continue;
          let off = out.headingAt(at) - (h0 + (round * s) / parts);
          off -= 2 * Math.PI * Math.round(off / (2 * Math.PI));
          if (back) off -= Math.sign(off) * Math.PI;
          if (Number.isFinite(off)) follow(out.legs, at - h, at, Math.max(-WIDE, Math.min(WIDE, off)), LEGS_S);
        }
      }
      if (Number.isFinite(want)) {
        if (i) follow(out.legs, Math.max(t[i - 1], out.legs.t[out.legs.t.length - 1]), t[i], want, LEGS_S);
        else out.legs.v[0] = want;
      }
    }
  }
  yield;
  strides[0] = (seed * 0.618034) % 1;
  const L = leg;
  for (let i = 1; i < n; i++) {
    if (i % WORK === WORK - 1) yield;
    const ds = gone[i] - gone[i - 1];
    let add = 0;
    if (ds > 0) {
      const v = speedQ(legSpeed(out.speedAt((t[i] + t[i - 1]) / 2))) / SPEED_STEPS;
      const S = gaitStride(v, L);
      // Hardly moving the stride goes to nothing: no more steps than a slow walk's.
      if (S > 0) add = Math.min(ds / S, 0.6 * (t[i] - t[i - 1]) + ds / L);
    }
    strides[i] = strides[i - 1] + (reversed[i] ? -add : add);
  }
  yield;
  yield* posture(d, c, out, every, every === r, row, y);
  return out;
}

/** The stance, the lean and being in the air, over the person's rows. */
function* posture(d: Dataset, c: PostureColumns | null, out: PersonTrack, every: PathRows, same: boolean, pathRow: (i: number) => number, y: Float64Array): SliceJob<void> {
  // The rows that say things: the path's, or all of them but those of events told elsewhere.
  let t = out.t;
  let row = pathRow;
  if (!same && c) {
    const { own, ids } = positionRows(d);
    const rows: number[] = [];
    for (let i = every.from; i < every.to; i++) {
      if (i % WORK === WORK - 1) yield;
      const k = every.rows[i];
      if (!own || own[ids!(k)]) rows.push(k);
    }
    if (rows.length) {
      t = Float64Array.from(rows, (k) => d.time![k]);
      row = (i) => rows[i];
    }
  }
  const n = t.length;
  const shares = !!c && (!!c.crouch || !!c.prone);
  // The words: where the way goes to from the row that says it, and lying on the back.
  let goal = -1;
  let flip = false;
  const say = (i: number, code: number): void => {
    // From the belly onto the back and round: up to a crouch first, then down the other way.
    const lying = code >= 2 ? (code === 3 ? 1 : 0) : -1;
    flip = lying >= 0 && lying !== out.back.last && out.level.last > 1.02;
    if (lying >= 0 && !flip) out.back.add(t[i], lying);
    goal = code;
  };
  const step = (from: number, to: number): void => {
    // On from `from` to `to` (seconds) at a step a `STEP_S`.
    let at = from;
    if (flip) {
      const down = (out.level.last - 1) * STEP_S;
      if (at + down > to) {
        out.level.add(to, out.level.last - (to - at) / STEP_S);
        return;
      }
      at += down;
      out.level.add(at, 1);
      out.back.add(at - 1e-4, out.back.last);
      out.back.add(at, goal === 3 ? 1 : 0);
      flip = false;
    }
    const want = Math.min(2, goal);
    const cur = out.level.last;
    const need = Math.abs(want - cur) * STEP_S;
    if (need < 1e-6) out.level.add(to, want);
    else if (at + need <= to) {
      out.level.add(at, cur);
      out.level.add(at + need, want);
      out.level.add(to, want);
    } else {
      out.level.add(at, cur);
      out.level.add(to, cur + Math.sign(want - cur) * ((to - at) / STEP_S));
    }
  };
  out.back.add(t[0], 0);
  let started = false;
  let leanStarted = false;
  let airStarted = false;
  const air = (from: number, to: number, up: number): void => {
    if (!airStarted) out.air.add(to, up);
    else follow(out.air, from, to, up, AIR_S);
    airStarted = true;
  };
  for (let i = 0; i < n; i++) {
    if (i % WORK === WORK - 1) yield;
    const r = row(i);
    const before = i ? t[i - 1] : t[i];
    if (c) {
      const v = shares ? shareAt(c, r) : NaN;
      const code = stanceCode(c, r);
      if (shares) {
        // The word beside a share says which way up a lying person is, and all there is where the share is empty.
        if (code !== null && code >= 2) out.back.add(t[i], code === 3 ? 1 : 0);
        const w = c.downed && c.downed(r) > 0 ? 2 : Number.isFinite(v) ? v : code === null ? NaN : Math.min(2, code);
        if (Number.isFinite(w)) {
          if (!started) out.level.add(t[i], w);
          else follow(out.level, before, t[i], w, SHARE_S);
          started = true;
        } else if (started) out.level.add(t[i], out.level.last);
      } else if (c.stance || c.downed) {
        if (goal >= 0 && i) step(before, t[i]);
        if (code !== null && code !== goal) {
          if (goal < 0) {
            out.level.add(t[i], Math.min(2, code));
            out.back.add(t[i], code === 3 ? 1 : 0);
            goal = code;
          } else say(i, code);
        }
      }
      if (c.lean) {
        const l = leanAt(c, r);
        if (!leanStarted) out.lean.add(t[i], l);
        else follow(out.lean, before, t[i], l, LEAN_S);
        leanStarted = true;
      }
    }
    const said = c?.air ? c.air(r) : NaN;
    if (Number.isFinite(said)) air(before, t[i], (said > 0.5) !== c!.ground ? 1 : 0);
    else if (c?.air) air(before, t[i], 0);
  }
  // In the air where nothing says so: a rise or fall steeper than any stairs, or falling freely.
  const { t: at, gone } = out;
  for (let i = 0; i < out.n && !c?.air; i++) {
    if (i % WORK === WORK - 1) yield;
    let up = 0;
    if (i > 0 && i + 1 < out.n) {
      const h0 = at[i] - at[i - 1];
      const h1 = at[i + 1] - at[i];
      if (h0 < 0.3 && h1 < 0.3 && h0 > 1e-3 && h1 > 1e-3) {
        const v0 = (y[i] - y[i - 1]) / h0;
        const v1 = (y[i + 1] - y[i]) / h1;
        const along = (gone[i + 1] - gone[i - 1]) / (h0 + h1);
        const fall = (v1 - v0) / ((h0 + h1) / 2);
        const v = Math.abs(v0 + v1) / 2;
        // A teleport is no jump.
        if (v < 40 && ((v > 1.6 && v > 1.2 * along) || (v > 1 && fall < -7 && fall > -40))) up = 1;
      }
    }
    air(i ? at[i - 1] : at[i], at[i], up);
  }
  // What the last row says goes on past it.
  if ((c?.stance || c?.downed) && !shares && goal >= 0 && n) {
    step(t[n - 1], t[n - 1] + 2 * STEP_S);
    if (flip || out.level.last !== Math.min(2, goal)) step(out.level.t[out.level.t.length - 1], t[n - 1] + 6 * STEP_S);
  }
}

/** From the last row on their feet to the first one up again, and the heading they had before. */
export interface Fall {
  from: number;
  to: number;
  yaw: number;
}

/** When a person is down with no heading told but 0 (`PersonMotions.fallHeading`). */
export function falls(d: Dataset, downed: RowRead, r: PathRows): Fall[] {
  const out: Fall[] = [];
  let up = NaN;
  let at = 0;
  let now: Fall | null = null;
  for (let i = r.from; i < r.to; i++) {
    const k = r.rows[i];
    const y = d.yaw![k];
    // Rows of events say neither.
    if (!Number.isFinite(y) || !(downed(k) >= 0)) continue;
    if (downed(k) > 0) {
      if (y !== 0) {
        // The recording tells it after all.
        if (now) now.to = d.time![k];
        now = null;
        up = y;
        at = d.time![k];
      } else if (!now && Number.isFinite(up) && up !== 0) out.push((now = { from: at, to: Infinity, yaw: up }));
      continue;
    }
    if (now) now.to = d.time![k];
    now = null;
    up = y;
    at = d.time![k];
  }
  return out;
}

/** The people of a dataset, each worked out when first drawn. */
export class PersonMotions {
  private readonly tracks = new Map<number, PersonTrack>();
  private readonly jobs = new Map<number, SliceJob<PersonTrack>>();
  private model: MotionModel | null = null;
  /** Rows by person, where there is no motion model to take the path from. */
  private index: SliceJob<{ start: Uint32Array; rows: Uint32Array } | null> | null = null;
  private byPerson: { start: Uint32Array; rows: Uint32Array } | null | undefined;
  readonly columns: PostureColumns | null;

  constructor(
    readonly d: Dataset,
    /** The match they are of; -1: all of the dataset. */
    readonly session: number,
    /** Whether the columns were all in memory: made again once they are. */
    public whole: boolean,
  ) {
    this.columns = postureColumns(d);
  }

  /** Whether `d` says the same of its people: the same places, headings and posture columns. */
  same(d: Dataset): boolean {
    const a = this.d;
    if (a.px !== d.px || a.pz !== d.pz || a.yaw !== d.yaw || a.time !== d.time || a.personId !== d.personId) return false;
    const x = this.columns;
    const y = postureColumns(d);
    if (!x || !y) return x === y;
    const one = (a: AttributeColumn | null, b: AttributeColumn | null) => (a && b ? keptReader(a) === keptReader(b) : a === b);
    return one(x.stance, y.stance) && x.crouch === y.crouch && x.prone === y.prone && one(x.lean, y.lean) && x.air === y.air;
  }

  /** Person `p` for legs `leg` metres long; null while they are worked out, a slice a frame. */
  track(p: number, leg: number): PersonTrack | null {
    const hit = this.tracks.get(p);
    // The same figure's builds differ by millimetres; another figure's strides are counted anew.
    if (hit && Math.abs(hit.leg - leg) <= 0.04 * leg) return hit;
    let g = this.jobs.get(p);
    if (!g) {
      const rows = this.rowsOf(p);
      const every = rows && this.columns ? this.everyRowOf(p) : rows;
      if (!rows || !every) return hit ?? null;
      this.jobs.set(p, (g = trackSteps(this.d, this.columns, rows, leg, p, every)));
    }
    if (sliceLeft() <= 0) {
      markSlicePending();
      return hit ?? null;
    }
    const r = runSlice(g);
    if (!r) {
      markSlicePending();
      return hit ?? null;
    }
    this.jobs.delete(p);
    this.tracks.set(p, r.value);
    return r.value;
  }

  /** Whether person `p` is on the move at `t` (`PersonTrack.moving`); no while they are worked out. */
  moving(p: number, t: number): boolean {
    return (this.tracks.get(p) ?? this.track(p, USUAL_LEG))?.moving(t) ?? false;
  }

  /** Every row of person `p`, also those its path leaves out: what their columns say. Null while the index is worked out. */
  everyRowOf(p: number): PathRows | null {
    const by = this.indexed();
    if (!by) return null;
    let from = by.start[p];
    let to = by.start[p + 1];
    const sid = this.session >= 0 ? this.d.sessionId : null;
    if (sid) {
      while (from < to && sid[by.rows[from]] !== this.session) from++;
      while (from < to && sid[by.rows[to - 1]] !== this.session) to--;
      // Another match's rows among them (two that ran at once under one name).
      if (by.rows.subarray(from, to).some((r) => sid[r] !== this.session)) {
        const own = by.rows.subarray(from, to).filter((r) => sid[r] === this.session);
        return { rows: own, from: 0, to: own.length };
      }
    }
    return { rows: by.rows, from, to };
  }

  private readonly fallen = new Map<number, Fall[]>();
  /**
   * The heading person `p` went down with, radians, while they are down and their rows only say 0 (a game stops telling
   * the heading of a limp body: Ready or Not); NaN elsewhere: the rows' own holds.
   */
  fallHeading(p: number, t: number): number {
    if (!this.columns?.downed || !this.d.yaw) return NaN;
    let l = this.fallen.get(p);
    if (!l) {
      const every = this.everyRowOf(p);
      if (!every) return NaN;
      this.fallen.set(p, (l = falls(this.d, this.columns.downed, every)));
    }
    for (const f of l) if (t > f.from && t < f.to) return f.yaw;
    return NaN;
  }

  private indexed(): { start: Uint32Array; rows: Uint32Array } | null {
    if (this.byPerson === undefined) {
      const g = (this.index ??= personRowsSteps(this.d));
      if (sliceLeft() <= 0) {
        markSlicePending();
        return null;
      }
      const r = runSlice(g);
      if (!r) {
        markSlicePending();
        return null;
      }
      this.byPerson = r.value;
    }
    return this.byPerson;
  }

  /** The rows person `p`'s path goes by; null while they are worked out. */
  rowsOf(p: number): PathRows | null {
    const m = (this.model ??= MotionModel.of(this.d, this.session));
    if (m) return { rows: m.knots, times: m.times, broken: m.end, from: m.start[p], to: m.start[p + 1] };
    if (!MotionModel.ready(this.d, this.session)) return null;
    const by = this.everyRowOf(p);
    if (!by) return null;
    const { own, ids } = positionRows(this.d);
    const rows: number[] = [];
    for (let k = by.from; k < by.to; k++) {
      const r = by.rows[k];
      if ((!own || own[ids!(r)]) && Number.isFinite(this.d.px[r]) && (!rows.length || this.d.time![r] - this.d.time![rows[rows.length - 1]] > 1e-3)) rows.push(r);
    }
    return { rows, from: 0, to: rows.length };
  }
}

const motions = new WeakMap<object, PersonMotions>();

/** The people of `d` (`PersonMotions`), its posture columns asked for where they wait in the files. */
export function personMotions(d: Dataset, session = -1): PersonMotions | null {
  if (!d.time || !d.personId) return null;
  const here = !columnsPending(POSTURE_COLUMNS);
  const key = rowsOf(d);
  let m = motions.get(key);
  // Another table of the same rows (a column came) is another only where one of what this reads is.
  if (m && d.sessionId && m.session !== session) m = undefined;
  if (m && (m.d !== d || (here && !m.whole)) && !m.same(d)) m = undefined;
  if (!m) motions.set(key, (m = new PersonMotions(d, d.sessionId ? session : -1, here)));
  else m.whole ||= here;
  return m;
}
