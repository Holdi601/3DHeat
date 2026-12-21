/**
 * Where a vehicle's turret and gun point, from the data, at any time: the
 * turret's yaw from the hull's heading (radians, right positive) and the
 * gun's elevation (radians, up positive), between two samples on the short
 * way round. What turns a figure's turret and raises its gun (`instances.ts`).
 *
 * Columns, first found wins:
 *
 *   turret yaw   `turretYaw` / `turret_yaw` / `TurretYaw` - degrees (War
 *                Thunder's converter), radians where the data is World of
 *                Tanks' (it has `gunStep`)
 *   gun          `gunPitch` / `gun_pitch` / `gunElevation` - degrees;
 *                World of Tanks' `gunStep` (0-63 across the gun's limits, which
 *                the replay does not carry: taken as +20Â° to -8Â°, a typical gun's)
 *   view         `viewYaw` / `viewPitch`, else `aimHeading` / `aimPitch`:
 *                where the player looks (the camera, the sight) in the world,
 *                compass degrees and degrees up, less the hull's own heading
 *                and pitch (`Aim.view`)
 *
 * A vehicle whose rows have no turret column takes its turret from the view
 * (`Aim.derived`): War Thunder's server replays converted so far write the
 * view for every vehicle and the turret for a few. One that has turret rows
 * turns its turret by them only, never by the view, which runs ahead of a
 * turret that traverses at its own speed. An aircraft or helicopter (its
 * `kind`) takes no turret from where its player looks.
 *
 * Rows per gun (World of Warships' converter: `gunId`, `weapon` and `turretPitch` beside `turretYaw`, radians, each
 * turret from its own rest direction; `mounts.ts`) give each of a ship's turrets its own yaw where the figures are
 * placed on the CPU. The one aim per unit here (the GPU's tracks, the hit marks) is its first main gun's
 * (`main_gun`, gun 0: the forward turret, which rests facing ahead), not every gun's rows mixed into one.
 *
 * A turret column that has nothing to do with the view is not taken
 * (`Aim.turretDropped`): the turrets of War Thunder's server replays of game
 * version 101421 on, converted before heat3d-wt-replay 0.2.1, were read a bit
 * off - angles as unrelated to where the players aim as random ones (a
 * median of about 88 degrees apart, against about 1 for a turret read right),
 * which made every turret turn on and on. The turrets then come from the view.
 */

import type { AttributeColumn, Dataset } from '../state/types';
import { personRowsSteps } from '../data/flight';
import { columnsPending, columnsRead } from '../data/columnWant';
import { markSlicePending, runSlice, sliceLeft, type SliceJob } from '../data/slices';

const YAW_NAMES = ['turretYaw', 'turret_yaw', 'TurretYaw', 'turretHeading'];
const PITCH_NAMES = ['gunPitch', 'gun_pitch', 'GunPitch', 'gunElevation', 'gun_elevation'];
const STEP_NAMES = ['gunStep'];
/** Rows per gun (`mounts.ts`): the gun index, the weapon, and the gun's elevation in radians. */
const GUN_ID_NAMES = ['gunId'];
const GUN_PITCH_NAMES = ['turretPitch'];
const VIEW_YAW_NAMES = ['viewYaw', 'viewHeading', 'aimHeading'];
const VIEW_PITCH_NAMES = ['viewPitch', 'aimPitch'];
/** Every column the aim is read from: a load may leave them in the files until asked for (`columnWant.ts`). */
const AIM_COLUMNS: readonly string[] = [...YAW_NAMES, ...PITCH_NAMES, ...STEP_NAMES, ...VIEW_YAW_NAMES, ...VIEW_PITCH_NAMES, ...GUN_ID_NAMES, ...GUN_PITCH_NAMES, 'weapon', 'alive'];
/** A World of Tanks gun step's range: step 0 the most it raises, 63 the most it dips, degrees. */
const STEP_UP = 20;
const STEP_DOWN = -8;

const DEG = Math.PI / 180;

function column(d: Dataset, names: string[]): AttributeColumn | null {
  for (const n of names) {
    const a = d.attrs.find((x) => x.kind === 'number' && x.name.trim().toLowerCase() === n.toLowerCase());
    if (a) return a;
  }
  return null;
}

/** A main gun's weapon word (`mounts.ts`): the gun whose rows the one aim per unit is taken from. */
const MAIN_WEAPON = /^main_gun$/i;

/**
 * Rows per gun: the gun index column, the weapon column (category; null: none) and per weapon category whether it
 * is the main gun. Null where the data has no turret rows per gun.
 */
function perGun(d: Dataset): { gun: AttributeColumn; weapon: AttributeColumn | null; main: number[] } | null {
  const gun = column(d, GUN_ID_NAMES);
  if (!gun || !column(d, YAW_NAMES)) return null;
  const weapon = d.attrs.find((a) => a.kind === 'category' && /^weapon$/i.test(a.name.trim())) ?? null;
  const main = weapon?.categories ? weapon.categories.map((c) => (MAIN_WEAPON.test((c ?? '').trim()) ? 1 : 0)) : [];
  return { gun, weapon: weapon?.categories ? weapon : null, main };
}

/** `v` with every row but the first main gun's (gun 0 of `main_gun`) left out (NaN), in steps. */
function* firstGunOnly(v: Float32Array, g: NonNullable<ReturnType<typeof perGun>>): Generator<void, Float32Array, void> {
  const out = new Float32Array(v.length).fill(NaN);
  const gid = g.gun.data as Float32Array;
  const w = g.weapon ? (g.weapon.data as Uint32Array) : null;
  for (let r = 0; r < v.length; r++) {
    if ((r & (STEP - 1)) === STEP - 1) yield;
    if (gid[r] === 0 && (!w || g.main[w[r]] === 1)) out[r] = v[r];
  }
  return out;
}

function maxAbs(v: Float32Array): number {
  let m = 0;
  for (let i = 0; i < v.length; i++) {
    const a = Math.abs(v[i]);
    if (a > m && Number.isFinite(a)) m = a;
  }
  return m;
}

/** The turret and gun of one figure now; NaN where the data has none. */
export interface AimNow {
  yaw: number;
  pitch: number;
}

/**
 * Each person's rows with an aim, in order, and the aim there: 12 bytes such a row and nothing for the others. (Kept
 * per row of the dataset until 2026-12-21, with links to the last and next row, it was 16 bytes of every row, twice
 * with the view: 400 MB of a page's memory at 13.5 million rows.)
 */
export class Aim {
  /** Where the player looks, the same way (relative to the hull); null where the data does not say. */
  view: Aim | null = null;
  /** Per person: 1 where its turret is taken from the view (it has no turret rows); null for none so taken. */
  derived: Uint8Array | null = null;
  /** The turret column was left out: it lies as far from the view as random angles (`turretOffView`). */
  turretDropped = false;

  private constructor(
    private readonly d: Dataset,
    /** Where each person's rows start in `rows`. */
    private readonly start: Uint32Array,
    private readonly rows: Uint32Array,
    private readonly yaw: Float32Array | null,
    private readonly pitch: Float32Array | null,
  ) {}

  /** The bytes it holds, the view's with it. */
  get bytes(): number {
    return this.start.byteLength + this.rows.byteLength + (this.yaw?.byteLength ?? 0) + (this.pitch?.byteLength ?? 0) + (this.view?.bytes ?? 0);
  }

  /** The aim of `d` from its turret and gun per row (radians), in steps. */
  static *build(d: Dataset, yaw: Float32Array | null, pitch: Float32Array | null): Generator<void, Aim, void> {
    const idx = yield* personRowsSteps(d);
    const persons = idx ? idx.start.length - 1 : 0;
    const start = new Uint32Array(persons + 1);
    const has = (r: number) => (yaw !== null && Number.isFinite(yaw[r])) || (pitch !== null && Number.isFinite(pitch[r]));
    let n = 0;
    let total = 0;
    for (let p = 0; p < persons; p++) {
      for (let k = idx!.start[p]; k < idx!.start[p + 1]; k++) {
        if (++n === STEP) {
          n = 0;
          yield;
        }
        if (has(idx!.rows[k])) total++;
      }
      start[p + 1] = total;
    }
    const rows = new Uint32Array(total);
    const y = yaw ? new Float32Array(total) : null;
    const pt = pitch ? new Float32Array(total) : null;
    for (let p = 0, o = 0; p < persons; p++) {
      for (let k = idx!.start[p]; k < idx!.start[p + 1]; k++) {
        if (++n === STEP) {
          n = 0;
          yield;
        }
        const r = idx!.rows[k];
        if (!has(r)) continue;
        rows[o] = r;
        if (y) y[o] = yaw![r];
        if (pt) pt[o] = pitch![r];
        o++;
      }
    }
    return new Aim(d, start, rows, y, pt);
  }

  /** The aim of the thing whose row (at or before `t`) is `row`, at time `t`, into `out`. */
  at(row: number, t: number, out: AimNow): AimNow {
    out.yaw = NaN;
    out.pitch = NaN;
    const time = this.d.time;
    const pid = this.d.personId;
    if (row < 0 || row >= this.d.count || !time || !pid) return out;
    const p = pid[row];
    if (p + 1 >= this.start.length) return out;
    // The person's last row with an aim at or before `row`, rows being in time order.
    const sorted = this.d.timeSorted !== false;
    let lo = this.start[p] - 1;
    const end = this.start[p + 1];
    for (let hi = end; hi - lo > 1; ) {
      const mid = (lo + hi) >> 1;
      if (sorted ? this.rows[mid] <= row : time[this.rows[mid]] <= time[row]) lo = mid;
      else hi = mid;
    }
    if (lo < this.start[p]) return out;
    const a = this.rows[lo];
    const next = lo + 1 < end ? lo + 1 : lo;
    const ta = time[a];
    const tb = time[this.rows[next]];
    const f = tb > ta && t > ta ? Math.min(1, (t - ta) / (tb - ta)) : 0;
    if (this.yaw) out.yaw = f > 0 ? lerpAngle(this.yaw[lo], this.yaw[next], f) : this.yaw[lo];
    if (this.pitch) {
      const pa = this.pitch[lo];
      const pb = f > 0 ? this.pitch[next] : pa;
      out.pitch = Number.isFinite(pb) ? pa + (pb - pa) * f : pa;
    }
    return out;
  }
}

/** From `a` to `b` (radians) the short way round, `f` of the way; either missing: the other. */
export function lerpAngle(a: number, b: number, f: number): number {
  if (!Number.isFinite(a)) return b;
  if (!Number.isFinite(b)) return a;
  let d = (b - a) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return a + d * f;
}

/** A dataset's aim, and whether it was worked out with every column of `AIM_COLUMNS` the data has (none waiting in the files). */
const cache = new WeakMap<Dataset, { aim: Aim | null; full: boolean }>();
/** Rows a step of the working out goes through: well under a millisecond. */
const STEP = 1 << 15;

/** `out[r] = f(v[r])` for every row, in steps. */
function* mapSteps(v: Float32Array, f: (x: number) => number): Generator<void, Float32Array, void> {
  const out = new Float32Array(v.length);
  for (let r = 0; r < v.length; r++) {
    if ((r & (STEP - 1)) === STEP - 1) yield;
    out[r] = f(v[r]);
  }
  return out;
}

/** `world` (degrees) less `hull` (radians) per row, wrapped to a half turn either way; NaN where either is missing. */
function* fromWorld(world: Float32Array, hull: Float32Array): Generator<void, Float32Array, void> {
  const out = new Float32Array(world.length).fill(NaN);
  for (let r = 0; r < out.length; r++) {
    if ((r & (STEP - 1)) === STEP - 1) yield;
    if (!Number.isFinite(world[r]) || !Number.isFinite(hull[r])) continue;
    let a = (world[r] * DEG - hull[r]) % (2 * Math.PI);
    if (a > Math.PI) a -= 2 * Math.PI;
    if (a < -Math.PI) a += 2 * Math.PI;
    out[r] = a;
  }
  return out;
}

/**
 * The turret's yaw and pitch with the rows of every person that has no
 * turret row filled from the view: those persons marked in the answer's
 * `derived` (null where none is).
 */
function* fillFromView(
  d: Dataset,
  yaw: Float32Array | null,
  pitch: Float32Array | null,
  vy: Float32Array | null,
  vp: Float32Array | null,
): Generator<void, { yaw: Float32Array | null; pitch: Float32Array | null; derived: Uint8Array | null }, void> {
  if (!vy && !vp) return { yaw, pitch, derived: null };
  const n = Math.max(d.personLabels.length, 1);
  const own = new Uint8Array(n);
  const pid = d.personId;
  // Aircraft and helicopters look about; they have no turret to turn with it.
  const kind = d.attrs.find((a) => a.kind === 'category' && /^kind$/i.test(a.name.trim()));
  const flies = kind?.categories ? Uint8Array.from(kind.categories, (c) => (AIRBORNE.test((c ?? '').trim()) ? 1 : 0)) : null;
  const kinds = flies && flies.includes(1) ? (kind!.data as Uint32Array) : null;
  if (yaw || pitch) {
    for (let r = 0; r < d.count; r++) {
      if ((r & (STEP - 1)) === STEP - 1) yield;
      if ((yaw && Number.isFinite(yaw[r])) || (pitch && Number.isFinite(pitch[r]))) own[pid ? pid[r] : 0] = 1;
    }
  }
  const derived = new Uint8Array(n);
  let any = false;
  const y = yaw ? yaw.slice() : vy ? new Float32Array(d.count).fill(NaN) : null;
  const pt = pitch ? pitch.slice() : vp ? new Float32Array(d.count).fill(NaN) : null;
  for (let r = 0; r < d.count; r++) {
    if ((r & (STEP - 1)) === STEP - 1) yield;
    const p = pid ? pid[r] : 0;
    if (own[p] || (kinds && flies![kinds[r]])) continue;
    const a = vy ? vy[r] : NaN, b = vp ? vp[r] : NaN;
    if (!Number.isFinite(a) && !Number.isFinite(b)) continue;
    if (y) y[r] = a;
    if (pt) pt[r] = b;
    derived[p] = 1;
    any = true;
  }
  return { yaw: y, pitch: pt, derived: any ? derived : null };
}

/** Events that end a life. */
const DEATH = /^(death|dead|destroyed|killed|player_death)$/i;

/**
 * Per row, whether its unit is dead then: its `alive` column says 0, or the
 * row is at or after its track's first death event. Null when the data says
 * neither.
 */
export function* deadRows(d: Dataset): Generator<void, Uint8Array | null, void> {
  const alive = column(d, ['alive']);
  const ev = d.attrs.find((a) => a.kind === 'category' && /^(event|events)$/i.test(a.name.trim()));
  const deathWord = ev?.categories ? Uint8Array.from(ev.categories, (c) => (DEATH.test((c ?? '').trim()) ? 1 : 0)) : null;
  const deaths = deathWord && deathWord.includes(1) ? (ev!.data as Uint32Array) : null;
  if (!alive && !deaths) return null;
  const out = new Uint8Array(d.count);
  const a = alive ? (alive.data as Float32Array) : null;
  if (a) {
    for (let r = 0; r < d.count; r++) {
      if ((r & (STEP - 1)) === STEP - 1) yield;
      if (a[r] < 0.5) out[r] = 1;
    }
  }
  if (deaths && d.time && d.personId) {
    // Each track's first death, then every row of it from then on.
    const at = new Float64Array(d.personLabels.length).fill(Infinity);
    for (let r = 0; r < d.count; r++) {
      if ((r & (STEP - 1)) === STEP - 1) yield;
      if (deathWord![deaths[r]] && d.time[r] < at[d.personId[r]]) at[d.personId[r]] = d.time[r];
    }
    for (let r = 0; r < d.count; r++) {
      if ((r & (STEP - 1)) === STEP - 1) yield;
      if (d.time[r] >= at[d.personId[r]]) out[r] = 1;
    }
  }
  return out;
}

/**
 * The turret and gun with every dead row given its track's last living
 * aim (NaN where it had none): War Thunder goes on sending a wreck's turret
 * yaw, wandering round and round, and a figure turned by it spun on after
 * the tank died. New arrays where a row changes; the given ones otherwise.
 */
export function* freezeDead(d: Dataset, yaw: Float32Array | null, pitch: Float32Array | null): Generator<void, { yaw: Float32Array | null; pitch: Float32Array | null }, void> {
  if (!yaw && !pitch) return { yaw, pitch };
  const dead = yield* deadRows(d);
  if (!dead || !dead.includes(1)) return { yaw, pitch };
  const idx = yield* personRowsSteps(d);
  if (!idx) return { yaw, pitch };
  const y = yaw ? yaw.slice() : null;
  const p = pitch ? pitch.slice() : null;
  let n = 0;
  for (let k = 0; k + 1 < idx.start.length; k++) {
    let ly = NaN, lp = NaN;
    for (let i = idx.start[k]; i < idx.start[k + 1]; i++) {
      if (++n === STEP) {
        n = 0;
        yield;
      }
      const r = idx.rows[i];
      if (!dead[r]) {
        if (y && Number.isFinite(y[r])) ly = y[r];
        if (p && Number.isFinite(p[r])) lp = p[r];
        continue;
      }
      if (y) y[r] = ly;
      if (p) p[r] = lp;
    }
  }
  return { yaw: y, pitch: p };
}

/**
 * What a core that holds every row needs to work out the same aim (`heat3d_core::tracks::AimInput`): the
 * columns' names, and what this page decided over its own rows - degrees or radians, a turret column left out.
 * Null where the data has no turret or gun (`aimOf` null).
 */
export function aimRequest(d: Dataset): {
  yaw: string | null;
  yawRadians: boolean;
  pitch: string | null;
  step: string | null;
  viewYaw: string | null;
  viewPitch: string | null;
  dropped: boolean;
  kind: string | null;
  airborne: number[];
  alive: string | null;
  events: string | null;
  death: number[];
  /** Rows per gun: the yaw and the pitch (radians) only from the rows whose `gunId` is 0 and whose `weapon` is flagged in `mainGun`. */
  gunId: string | null;
  weapon: string | null;
  mainGun: number[];
  pitchRadians: boolean;
} | null {
  const aim = aimOf(d);
  if (!aim) return null;
  const yc = column(d, YAW_NAMES);
  const g = perGun(d);
  const gp = g ? column(d, GUN_PITCH_NAMES) : null;
  const pc = gp ?? column(d, PITCH_NAMES);
  const sc = pc ? null : column(d, STEP_NAMES);
  const vh = column(d, VIEW_YAW_NAMES);
  const vp = column(d, VIEW_PITCH_NAMES);
  const kind = d.attrs.find((a) => a.kind === 'category' && /^kind$/i.test(a.name.trim()));
  const flies = kind?.categories ? kind.categories.map((c) => (AIRBORNE.test((c ?? '').trim()) ? 1 : 0)) : [];
  const alive = column(d, ['alive']);
  const ev = d.attrs.find((a) => a.kind === 'category' && /^(event|events)$/i.test(a.name.trim()));
  const death = ev?.categories ? ev.categories.map((c) => (DEATH.test((c ?? '').trim()) ? 1 : 0)) : [];
  return {
    yaw: yc ? yc.name : null,
    yawRadians: !!yc && (!!g || (!!column(d, STEP_NAMES) && maxAbs(yc.data as Float32Array) <= 2 * Math.PI + 0.01)),
    pitch: pc ? pc.name : null,
    step: sc ? sc.name : null,
    viewYaw: vh && d.yaw ? vh.name : null,
    viewPitch: vp && d.pitch ? vp.name : null,
    dropped: aim.turretDropped,
    kind: flies.includes(1) ? kind!.name : null,
    airborne: flies,
    alive: alive ? alive.name : null,
    events: death.includes(1) ? ev!.name : null,
    death,
    gunId: g ? g.gun.name : null,
    weapon: g && g.weapon ? g.weapon.name : null,
    mainGun: g ? g.main : [],
    pitchRadians: !!gp,
  };
}

/** A unit kind that flies (`kind` column): no turret from its view. */
const AIRBORNE = /^(aircraft|air|plane|airplane|jet|fighter|bomber|helicopter|heli|drone|uav)$/i;
/** Rows the turret is compared with the view on, at most. */
const CHECK_ROWS = 20000;
/** A turret further from the view than this (median, radians) is not a turret: random angles lie 90 degrees apart. */
const OFF_VIEW = (45 * Math.PI) / 180;

/**
 * Whether a turret column lies as far from the view as random angles do: the median of how far apart they are
 * (both relative to the hull, radians) over up to `CHECK_ROWS` rows with both, above `OFF_VIEW`. A turret read
 * right follows its player's aim within a degree or two (median): it turns slower, not elsewhere.
 */
export function* turretOffView(yaw: Float32Array, view: Float32Array): Generator<void, boolean, void> {
  let both = 0;
  for (let r = 0; r < yaw.length; r++) {
    if ((r & (STEP - 1)) === STEP - 1) yield;
    if (Number.isFinite(yaw[r]) && Number.isFinite(view[r])) both++;
  }
  if (both < 200) return false;
  const every = Math.max(1, Math.floor(both / CHECK_ROWS));
  const apart: number[] = [];
  for (let r = 0, k = 0; r < yaw.length; r++) {
    if ((r & (STEP - 1)) === STEP - 1) yield;
    if (!Number.isFinite(yaw[r]) || !Number.isFinite(view[r]) || k++ % every) continue;
    let a = Math.abs(yaw[r] - view[r]) % (2 * Math.PI);
    if (a > Math.PI) a = 2 * Math.PI - a;
    apart.push(a);
  }
  apart.sort((a, b) => a - b);
  return apart[apart.length >> 1] > OFF_VIEW;
}

/** The aim of a dataset's vehicles, or null where it has no turret or gun column. Worked out once. */
export function aimOf(d: Dataset): Aim | null {
  const g = aimSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

const jobs = new WeakMap<Dataset, SliceJob<Aim | null>>();

/**
 * The aim for drawing this frame: at once when worked out, else worked out
 * within the frame's share of time (`data/slices.ts`) and null meanwhile.
 * Worked out whole in the first frame that drew the figures, a battle's aim
 * held it for most of a second.
 */
export function aimSoon(d: Dataset): Aim | null {
  const hit = cache.get(d);
  if (hit !== undefined && (hit.full || columnsPending(AIM_COLUMNS))) return hit.aim;
  if (sliceLeft() <= 0) {
    markSlicePending();
    return hit?.aim ?? null;
  }
  let g = jobs.get(d);
  if (!g) jobs.set(d, (g = aimSteps(d)));
  const r = runSlice(g);
  if (!r) {
    markSlicePending();
    return hit?.aim ?? null;
  }
  jobs.delete(d);
  return r.value;
}

/** Whether a dataset has columns an aim comes from (`aimOf` may still find none usable): asked without the work. */
export function hasAimColumns(d: Dataset): boolean {
  return !!(column(d, YAW_NAMES) || column(d, PITCH_NAMES) || column(d, STEP_NAMES) || (d.yaw && column(d, VIEW_YAW_NAMES)) || (d.pitch && column(d, VIEW_PITCH_NAMES)));
}

/**
 * `aimOf` in steps of a fraction of a millisecond, for work spread over
 * frames (`figures/hitmarks.ts`): a large battle's aim takes tens of them.
 */
export function* aimSteps(d: Dataset): Generator<void, Aim | null, void> {
  const hit = cache.get(d);
  // Worked out again once every column asked for has come from the files (not once per column as they arrive).
  if (hit !== undefined && (hit.full || columnsPending(AIM_COLUMNS))) return hit.aim;
  const full = !columnsPending(AIM_COLUMNS);
  const yc = column(d, YAW_NAMES);
  // Rows per gun (World of Warships): radians, the first main gun's rows only (see the top).
  const g = perGun(d);
  const gp = g ? column(d, GUN_PITCH_NAMES) : null;
  const pc = gp ?? column(d, PITCH_NAMES);
  const sc = pc ? null : column(d, STEP_NAMES);
  let yaw: Float32Array | null = null;
  let pitch: Float32Array | null = null;
  if (yc) {
    // World of Tanks writes radians (and has its gun steps); War Thunder degrees. A column past a turn of radians is degrees whatever.
    const v = yc.data as Float32Array;
    const radians = !!g || (!!column(d, STEP_NAMES) && maxAbs(v) <= 2 * Math.PI + 0.01);
    yaw = radians ? v : yield* mapSteps(v, (x) => x * DEG);
    if (g) yaw = yield* firstGunOnly(yaw, g);
  }
  if (pc && gp && g) {
    pitch = yield* firstGunOnly(pc.data as Float32Array, g);
  } else if (pc) {
    const v = pc.data as Float32Array;
    pitch = yield* mapSteps(v, (x) => x * DEG);
  } else if (sc) {
    const v = sc.data as Float32Array;
    pitch = yield* mapSteps(v, (s) => (Number.isFinite(s) ? (STEP_UP + ((STEP_DOWN - STEP_UP) * s) / 63) * DEG : NaN));
  }
  // Where the player looks, less the hull; the turret of a vehicle without turret rows taken from it.
  const vh = column(d, VIEW_YAW_NAMES);
  const vy = vh && d.yaw ? yield* fromWorld(vh.data as Float32Array, d.yaw) : null;
  const vpc = column(d, VIEW_PITCH_NAMES);
  const vp = vpc && d.pitch ? yield* fromWorld(vpc.data as Float32Array, d.pitch) : null;
  // A turret that goes its own way, unrelated to the view, is not one (see the top): taken from the view instead.
  const dropped = !!(yaw && vy && (yield* turretOffView(yaw, vy)));
  if (dropped) {
    yaw = null;
    pitch = null;
  }
  const filled = yield* fillFromView(d, yaw, pitch, vy, vp);
  // A wreck's turret stays where it was when the unit died, whatever the rows after say.
  const frozen = yield* freezeDead(d, filled.yaw, filled.pitch);
  const out = frozen.yaw || frozen.pitch ? yield* Aim.build(d, frozen.yaw, frozen.pitch) : null;
  if (out) {
    out.turretDropped = dropped;
    out.derived = filled.derived;
    if (vy || vp) out.view = yield* Aim.build(d, vy, vp);
  }
  // Another caller may have worked it out meanwhile: one aim per dataset.
  const again = cache.get(d);
  if (again !== undefined && (again.full || !full)) return again.aim;
  cache.set(d, { aim: out, full });
  if (full) columnsRead(AIM_COLUMNS);
  return out;
}
