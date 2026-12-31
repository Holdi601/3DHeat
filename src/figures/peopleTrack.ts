/**
 * What `peoplePose.ts` needs of a person over time, worked out once from their rows and looked up at the playhead: the
 * strides gone with the clips' own step lengths, the movement style and the way the weapon is held with the moment each
 * changed, going down, and the feet of one who turns on the spot. Nothing here depends on the frames drawn before.
 */

import type { AttributeColumn, Dataset } from '../state/types';
import { MOVE_STYLE_COLUMNS } from '../data/postureColumns';
import type { SliceJob } from '../data/slices';
import { styleSet, type Hold, type PeopleClips, type PersonState } from './peoplePose';
import { legSpeed, SPEED_HALF_S, type PathRows, type PersonTrack } from './personMotion';
import { EMPTY_HANDS, WEAPON } from './personRig';

/** Seconds a change of the movement style and of the weapon's hold takes. */
export const STYLE_S = 0.35;
export const HOLD_S = 0.25;
/** Seconds one who was down takes to stand. */
const RISE_S = 0.7;
/** One who stands turns the body this far over the feet before these step round, radians; seconds of the step. */
export const TWIST = (50 * Math.PI) / 180;
export const TURN_S = 0.55;
/** Seconds the feet take under one who walks off. */
const OFF_S = 0.25;
/** From this speed on the feet go with the way (m/s). */
const GOES = 0.35;

/** A word at a moment (`Changes.at`): it and the one before, the seconds since each came (Infinity: there from the start). */
export interface Change {
  now: number;
  before: number;
  mix: number;
  since: number;
  gone: number;
}
const change = (): Change => ({ now: 0, before: 0, mix: 1, since: Infinity, gone: Infinity });

/** Words over time, each change with room for its blend: one that comes sooner waits, one gone again before that is left out. */
export class Changes {
  readonly t: number[] = [];
  readonly v: number[] = [];
  constructor(private readonly room: number) {}

  add(t: number, v: number): void {
    const n = this.t.length;
    if (!n) {
      this.t.push(t);
      this.v.push(v);
      return;
    }
    if (this.v[n - 1] === v) return;
    if (t < this.t[n - 1]) {
      // Within the wait of the last change, which has not begun: it goes straight to this one.
      this.v[n - 1] = v;
      if (n > 1 && this.v[n - 2] === v) {
        this.t.pop();
        this.v.pop();
      }
      return;
    }
    this.t.push(n > 1 ? Math.max(t, this.t[n - 1] + this.room) : t);
    this.v.push(v);
  }

  /** What holds at `t`, what did before, and the share of the change done (1: over). */
  at(t: number, out: Change): void {
    const T = this.t;
    out.since = out.gone = Infinity;
    if (!T.length) {
      out.now = out.before = -1;
      out.mix = 1;
      return;
    }
    let lo = 0;
    let hi = T.length;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (T[m] <= t) lo = m;
      else hi = m;
    }
    out.now = this.v[lo];
    out.before = lo ? this.v[lo - 1] : this.v[lo];
    out.mix = lo ? Math.min(1, (t - T[lo]) / this.room) : 1;
    if (lo) out.since = t - T[lo];
    if (lo > 1) out.gone = t - T[lo - 1];
  }
}

const HOLDS: Record<number, Hold> = { [WEAPON.ready]: 'ready', [WEAPON.low]: 'low_ready', [WEAPON.high]: 'high_ready', [WEAPON.ads]: 'ads', [WEAPON.holstered]: 'none', [WEAPON.cower]: 'none' };
const HOLD_LIST: readonly Hold[] = ['ready', 'ads', 'low_ready', 'high_ready', 'point', 'none'];

/** The columns the clips are chosen by. */
export interface StyleColumns {
  /** Per row's category its set (index into `sets`), -1 where it says none; null: no such column. */
  style: { data: ArrayLike<number>; code: Int16Array } | null;
  sets: string[];
  /** `WEAPON` codes a row (`armCodes`, `heldItems`). */
  arms: ArrayLike<number> | null;
  downed: ArrayLike<number> | null;
  /** Rows of those bound and of those who gave up: that is how they move, whatever the style still says. */
  cuffed: ArrayLike<number> | null;
  surrender: ArrayLike<number> | null;
}

export function styleColumns(d: Dataset, arms: ArrayLike<number> | null, downed: ArrayLike<number> | null, cuffed: ArrayLike<number> | null = null, surrender: ArrayLike<number> | null = null): StyleColumns {
  const a = d.attrs.find((x: AttributeColumn) => x.kind === 'category' && x.categories && MOVE_STYLE_COLUMNS.includes(x.name.trim().toLowerCase()));
  const sets: string[] = ['swat', 'unarmed', 'cuffed', 'comply', 'cowering'];
  const code = a
    ? Int16Array.from(a.categories!, (w) => {
        const s = styleSet(String(w));
        if (!s) return -1;
        let i = sets.indexOf(s);
        if (i < 0) i = sets.push(s) - 1;
        return i;
      })
    : null;
  return { style: a && code ? { data: a.data as ArrayLike<number>, code } : null, sets, arms, downed, cuffed, surrender };
}

const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
const smooth = (x: number) => {
  const c = Math.max(0, Math.min(1, x));
  return c * c * (3 - 2 * c);
};

/** The feet of one who stands and turns, at a moment (`feetAt`). */
export interface Feet {
  /** Where they still point from where the body faces, radians, right positive; how far into a step round (0: none). */
  feet: number;
  turning: number;
}

/** The feet of one who stands: from `t`, for `s` seconds, from heading `a` to `b` (NaN: to where the body looks). */
export interface Step {
  t: number;
  s: number;
  a: number;
  b: number;
}

/** The feet at `s` of a body that faces `yaw`, from its steps (`feetSteps`). */
export function feetAt(st: readonly Step[], s: number, yaw: number, out: Feet): void {
  out.feet = 0;
  out.turning = 0;
  if (!st.length || !(s >= st[0].t)) return;
  let lo = 0;
  let hi = st.length;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (st[m].t <= s) lo = m;
    else hi = m;
  }
  const e = st[lo];
  const f = e.s > 0 ? Math.min(1, (s - e.t) / e.s) : 1;
  if (Number.isNaN(e.b)) out.feet = wrap(e.a - yaw) * (1 - smooth(f));
  else {
    out.feet = wrap(e.a + wrap(e.b - e.a) * smooth(f) - yaw);
    out.turning = f < 1 && e.a !== e.b ? f : 0;
  }
  // Never further round than a body twists (a row's heading jumps, its step only begins).
  out.feet = Math.max(-1.6 * TWIST, Math.min(1.6 * TWIST, out.feet));
}

/** Where the feet of one who stands and looks round stay, and when they step after. */
export function* feetSteps(d: Dataset, path: PersonTrack, r: PathRows): SliceJob<Step[]> {
  const steps: Step[] = [];
  const { n, t } = path;
  const yaw = d.yaw;
  if (!yaw || !n) return steps;
  const row = (i: number) => r.rows[r.from + i];
  let going = false;
  let feet = yaw[row(0)];
  let busy = -Infinity;
  steps.push({ t: t[0], s: 0, a: feet, b: feet });
  for (let i = 0; i < n; i++) {
    if (i % WORK === WORK - 1) yield;
    const y = yaw[row(i)];
    if (!Number.isFinite(y)) continue;
    const fast = path.speedAt(t[i]) > GOES;
    if (fast) {
      if (!going) steps.push({ t: Math.max(t[i], busy), s: OFF_S, a: feet, b: NaN });
      going = true;
      feet = y;
      continue;
    }
    if (going) {
      going = false;
      feet = y;
      busy = Math.max(t[i], steps[steps.length - 1].t + OFF_S);
      steps.push({ t: busy, s: 0, a: feet, b: feet });
      continue;
    }
    if (!Number.isFinite(feet)) feet = y;
    if (t[i] < busy || Math.abs(wrap(y - feet)) < TWIST) continue;
    // To where they look at the end of the step.
    let e = i;
    while (e + 1 < n && t[e + 1] <= t[i] + TURN_S) e++;
    const b = Number.isFinite(yaw[row(e)]) ? yaw[row(e)] : y;
    steps.push({ t: t[i], s: TURN_S, a: feet, b });
    feet = b;
    busy = t[i] + TURN_S;
  }
  return steps;
}

export class PeopleTrack {
  /** Strides gone at each of the path's rows. */
  readonly strides: Float64Array;
  readonly style = new Changes(STYLE_S);
  readonly hold = new Changes(HOLD_S);
  /** Down from ... to ..., seconds. */
  readonly downs: [number, number][] = [];
  steps: Step[] = [];

  constructor(
    readonly path: PersonTrack,
    readonly sets: readonly string[],
  ) {
    this.strides = new Float64Array(path.n);
  }

  /**
   * The person at `t`, drawn at (`x`, `z`) metres looking along `yaw`, into `out`; `dead`: when they were killed, NaN:
   * they were not. `big`: how much larger than life they are drawn.
   */
  at(t: number, x: number, z: number, yaw: number, dead: number, big: number, out: PersonState): void {
    const s = Number.isFinite(dead) ? Math.min(t, dead) : t;
    const p = this.path;
    out.time = t;
    out.phase = p.phaseAt(s, x, z, this.strides);
    out.speed = legSpeed(p.speedAt(s)) / big;
    out.way = out.speed > 0 ? wrap(p.headingAt(s) - yaw) : 0;
    out.level = Math.min(1, p.level.at(s));
    out.lean = p.lean.at(s);
    this.style.at(s, NOW);
    out.set = this.sets[NOW.now] ?? 'swat';
    out.before = this.sets[NOW.before] ?? out.set;
    out.mix = NOW.mix;
    out.since = NOW.since;
    out.gone = NOW.gone;
    this.hold.at(s, NOW);
    out.hold = HOLD_LIST[NOW.now] ?? 'ready';
    out.held = HOLD_LIST[NOW.before] ?? out.hold;
    out.holdMix = NOW.mix;
    // Down: killed, or knocked out until up again.
    out.down = NaN;
    out.up = 0;
    let from = dead;
    let to = Infinity;
    for (const [a, b] of this.downs) {
      if (a > t || a > (Number.isFinite(dead) ? dead : Infinity) + 0.5) break;
      if (Number.isFinite(dead) && b < dead - 0.05) continue;
      from = Number.isFinite(from) ? Math.min(from, a) : a;
      to = Number.isFinite(dead) ? Infinity : b;
      if (!Number.isFinite(dead)) from = a;
    }
    if (Number.isFinite(from) && t >= from && t < to + RISE_S) {
      out.down = Math.min(t, to) - from;
      out.up = t > to ? (t - to) / RISE_S : 0;
    }
    feetAt(this.steps, s, yaw, out);
  }
}
const NOW = change();

const WORK = 1 << 11;
/** Cycles made in one go, half a millisecond each. */
const CYCLES = 4;

/** Works one person out (`every`: all their rows, also those their path leaves out), a few thousand rows at a time. */
export function* peopleTrackSteps(d: Dataset, path: PersonTrack, r: PathRows, c: StyleColumns, clips: PeopleClips, every: PathRows = r, speaks: ArrayLike<number> | null = null): SliceJob<PeopleTrack> {
  const out = new PeopleTrack(path, c.sets);
  const n = path.n;
  const { t, gone } = path;
  const yaw = d.yaw;
  const row = (i: number) => r.rows[r.from + i];
  const setAt = change();
  const [CUFFED, COMPLY, COWERING] = ['cuffed', 'comply', 'cowering'].map((s) => c.sets.indexOf(s));
  let down = -1;
  for (let i = every.from; i < every.to; i++) {
    if (i % WORK === WORK - 1) yield;
    const k = every.rows[i];
    // A row that names nothing says nothing of how they are either (`data/saidRows.ts`).
    if (speaks && speaks[k] !== k) continue;
    const at = every === r ? t[i - every.from] : d.time![k];
    const arm = c.arms ? c.arms[k] : 0;
    const told = c.cuffed && c.cuffed[k] > 0 ? CUFFED : c.surrender && c.surrender[k] > 0 ? COMPLY : arm < EMPTY_HANDS && (arm & 7) === WEAPON.cower ? COWERING : -1;
    const said = told >= 0 ? told : c.style ? c.style.code[c.style.data[k]] : -1;
    // No style said: one with a weapon in hand moves as the armed do.
    if (said >= 0) out.style.add(at, said);
    else if (!out.style.t.length || !c.style) out.style.add(at, arm & 7 && (arm & 7) !== WEAPON.holstered && arm < EMPTY_HANDS ? 0 : 1);
    const h = arm >= EMPTY_HANDS ? 'none' : HOLDS[arm & 7];
    if (h) out.hold.add(at, HOLD_LIST.indexOf(h));
    if (c.downed) {
      const v = c.downed[k];
      if (v > 0 && down < 0) down = at;
      else if (v === 0 && down >= 0) {
        out.downs.push([down, at]);
        down = -1;
      }
    }
  }
  if (down >= 0) out.downs.push([down, Infinity]);
  yield;
  // The strides: each piece of the path over the metres of a stride of what is played there.
  for (let i = 1; i < n; i++) {
    if (i % WORK === WORK - 1) yield;
    const ds = gone[i] - gone[i - 1];
    let add = 0;
    if (ds > 0) {
      const m = (t[i] + t[i - 1]) / 2;
      const v = legSpeed(path.speedAt(m));
      out.style.at(m, setAt);
      const way = yaw ? wrap(path.headingAt(m) - yaw[row(i)]) : 0;
      let S = 0;
      if (v > 0) {
        // The cycles played here are made now, a few at a time, so none has to be in a frame.
        for (;;) {
          clips.may = CYCLES;
          clips.short = false;
          S = clips.stride(c.sets[setAt.now] ?? 'swat', Math.min(1, path.level.at(m)), v, way);
          clips.may = Infinity;
          if (!clips.short) break;
          clips.short = false;
          yield;
        }
      }
      if (S > 0) add = Math.min(ds / S, 4 * (t[i] - t[i - 1]) + 0.02);
    }
    out.strides[i] = out.strides[i - 1] + add;
  }
  yield;
  out.steps = yield* feetSteps(d, path, r);
  return out;
}

/** Half the seconds the way they go is taken over, as the speed is. */
export const WAY_HALF_S = SPEED_HALF_S;
