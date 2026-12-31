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
import { matchIdsOf, matchOfRow } from '../data/matchRows';
import { columnsPending, columnsRead } from '../data/columnWant';
import { markSlicePending, runSlice, sliceLeft, type SliceJob } from '../data/slices';
import { rowReader } from '../data/packed';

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
const TURN = 2 * Math.PI;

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

function maxAbs(v: RowValue, rows: number): number {
  let m = 0;
  for (let i = 0; i < rows; i++) {
    const a = Math.abs(v(i));
    if (a > m && Number.isFinite(a)) m = a;
  }
  return m;
}

/** The turret and gun of one figure now; NaN where the data has none. */
export interface AimNow {
  yaw: number;
  pitch: number;
}

/** One person's rows with an aim (in one match, of several loaded), in order, and the aim there; whether its turret is taken from the view. */
interface PersonAim {
  rows: Uint32Array;
  yaw: Float32Array | null;
  pitch: Float32Array | null;
  derived: boolean;
}

const NO_ROWS: PersonAim = { rows: new Uint32Array(0), yaw: null, pitch: null, derived: false };

/** A row's value (radians), NaN where it has none. */
type RowValue = (r: number) => number;

/** What a person's aim is read from, row by row (`aimSteps`). */
interface AimSource {
  yaw: RowValue | null;
  pitch: RowValue | null;
  /** Where the player looks, less the hull: the turret of a person without turret rows (null: none taken). */
  viewYaw: RowValue | null;
  viewPitch: RowValue | null;
  /** Whether the row's unit flies: it takes no turret from its view. */
  flies: ((r: number) => boolean) | null;
  /** Whether the row says its unit is dead (`alive` below 0.5), and whether it is a death event. */
  deadRow: ((r: number) => boolean) | null;
  death: ((r: number) => boolean) | null;
}

/**
 * Each person's rows with an aim, in order, and the aim there: 12 bytes such a row and nothing for the others. (Kept
 * per row of the dataset until 2026-12-21, with links to the last and next row, it was 16 bytes of every row, twice
 * with the view: 400 MB of a page's memory at 13.5 million rows.)
 *
 * A person's aim is worked out the first time it is asked for, from its own rows only (2026-12-22): worked out for
 * every row of the dataset at once, 43 battles' 18 million rows went through four passes and four copies of each
 * column on the page while the Match tab played, for the one match it showed.
 *
 * Matches loaded together run on one clock: a player of two of them has an aim in each (`whose`), or the turret swung
 * to and fro between the two, and stood still in the one from their death in the other.
 */
export class Aim {
  /** Where the player looks, the same way (relative to the hull); null where the data does not say. */
  view: Aim | null = null;
  /** The turret column was left out: it lies as far from the view as random angles (`turretOffView`). */
  turretDropped = false;
  /** By whose it is (`whose`). */
  private readonly persons = new Map<number, PersonAim>();
  /** How many persons there are. */
  private readonly count: number;
  private held = 0;
  /** Persons whose aim is being worked out a slice at a time (`soon`, `personsSteps`): their jobs. */
  private readonly pending = new Map<number, Generator<void, PersonAim, void>>();

  constructor(
    private readonly d: Dataset,
    /** Each person's rows in time order (`personRows`); null where the data has no persons. */
    private readonly idx: { start: Uint32Array; rows: Uint32Array } | null,
    private readonly src: AimSource,
    private readonly hasYaw: boolean,
    private readonly hasPitch: boolean,
  ) {
    this.count = idx ? idx.start.length - 1 : 0;
  }

  /** Whose aim a row's is, for `personsSteps`: its person's in its match; the person where the data is one match. */
  whose(row: number): number {
    return this.d.personId![row] + this.count * (matchOfRow(this.d, row) + 1);
  }

  /** The bytes it holds (the persons worked out so far), the view's with it. */
  get bytes(): number {
    return this.held + (this.view?.bytes ?? 0);
  }

  /** How many persons' aim is worked out. */
  get personsBuilt(): number {
    return this.persons.size;
  }

  /**
   * Per person: 1 where its turret is taken from the view (it has no turret rows); null for none so taken. Works out
   * every person's aim: for tests and tools; a drawing asks `derivedFor`.
   */
  get derived(): Uint8Array | null {
    const out = new Uint8Array(Math.max(this.d.personLabels.length, 1));
    let any = false;
    for (let p = 0; p < this.count; p++)
      if (this.person(p).derived) {
        out[p] = 1;
        any = true;
      }
    return any ? out : null;
  }

  /**
   * Whether the turret of person `p` (or of whose `whose` says) is taken from the view. False until its aim is worked out where the frame's share of
   * time is spent (`soon`).
   */
  derivedFor(p: number): boolean {
    return p >= 0 && this.count > 0 && !!this.soon(p)?.derived;
  }

  /** Every person's aim worked out, in steps: for a caller about to ask for all of them (`aimKeys`). */
  *allSteps(): Generator<void, void, void> {
    let all: number[] | Set<number> = Array.from({ length: this.count }, (_, p) => p);
    if (matchIdsOf(this.d).count && this.d.personId) {
      all = new Set();
      for (let r = 0; r < this.d.count; r++) {
        if (r % STEP === STEP - 1) yield;
        all.add(this.whose(r));
      }
    }
    yield* this.personsSteps(all);
    if (this.view) yield* this.view.personsSteps(all);
  }

  /**
   * The aim of `persons` (by `whose`) worked out, in steps of about `PERSON_STEP` rows (one person's split too): for a caller
   * about to ask for many of them in one go (the hit marks). Not the view's (`view.personsSteps`): the marks do not
   * read it.
   */
  *personsSteps(persons: readonly number[] | ReadonlySet<number>): Generator<void, void, void> {
    if (!this.idx) return;
    let n = 0;
    for (const p of persons) {
      if (p < 0 || !this.count || this.persons.has(p)) continue;
      const g = this.steps(p);
      let r = g.next();
      while (!r.done) {
        yield;
        // Worked out meanwhile by a drawing that asked (`at`): its job is done.
        if (this.persons.has(p)) break;
        r = g.next();
      }
      if (r.done) this.done(p, r.value);
      const q = p % this.count;
      n += this.idx.start[q + 1] - this.idx.start[q];
      if (n >= PERSON_STEP) {
        n = 0;
        yield;
      }
    }
  }

  /** Person `p`'s aim, worked out whole now if it is not yet: for tests and tools, `derived`. */
  private person(p: number): PersonAim {
    const a = this.persons.get(p);
    if (a) return a;
    const g = this.steps(p);
    let r = g.next();
    while (!r.done) r = g.next();
    return this.done(p, r.value);
  }

  /**
   * Person `p`'s aim, or null while it is worked out in the frames' share of time (`data/slices.ts`): what a drawing
   * asks. Worked out whole in the frame that asked, a jump in time to where many vehicles had not been drawn yet built
   * them all in one frame (55 ms at 43 War Thunder battles).
   */
  private soon(p: number): PersonAim | null {
    const a = this.persons.get(p);
    if (a) return a;
    if (sliceLeft() <= 0) {
      markSlicePending();
      return null;
    }
    const r = runSlice(this.steps(p));
    if (!r) {
      markSlicePending();
      return null;
    }
    return this.done(p, r.value);
  }

  /** The job working out person `p`'s aim: the one begun, else a new one. */
  private steps(p: number): Generator<void, PersonAim, void> {
    let g = this.pending.get(p);
    if (!g) this.pending.set(p, (g = this.build(p)));
    return g;
  }

  private done(p: number, a: PersonAim): PersonAim {
    this.pending.delete(p);
    const had = this.persons.get(p);
    if (had) return had;
    this.persons.set(p, a);
    this.held += a.rows.byteLength + (a.yaw?.byteLength ?? 0) + (a.pitch?.byteLength ?? 0);
    return a;
  }

  /**
   * Person `p`'s aim: its turret, or where it has no turret rows (and does not fly) its view; a wreck's turret held
   * where it was when the unit died (War Thunder goes on sending a wreck's turret yaw, wandering round and round, and
   * a figure turned by it spun on after the tank died); the rows with an aim kept. Yields every `PERSON_STEP` rows.
   */
  private build(p: number): Generator<void, PersonAim, void> {
    let w = 0;
    return this.buildRows(p, () => {
      if (++w < PERSON_STEP) return false;
      w = 0;
      return true;
    });
  }

  private *buildRows(whose: number, busy: () => boolean): Generator<void, PersonAim, void> {
    const idx = this.idx!;
    const p = whose % this.count;
    const match = Math.floor(whose / this.count) - 1;
    let order = idx.rows;
    let from = idx.start[p];
    let to = idx.start[p + 1];
    if (match >= 0) {
      const at = matchIdsOf(this.d).at;
      const own: number[] = [];
      for (let k = from; k < to; k++) {
        if (busy()) yield;
        if (at(order[k]) === match) own.push(order[k]);
      }
      [order, from, to] = [Uint32Array.from(own), 0, own.length];
    }
    if (to <= from) return NO_ROWS;
    const s = this.src;
    const n = to - from;
    const y = this.hasYaw ? new Float32Array(n) : null;
    const pt = this.hasPitch ? new Float32Array(n) : null;
    let own = false;
    if (s.yaw || s.pitch)
      for (let k = from; k < to && !own; k++) {
        if (busy()) yield;
        const r = order[k];
        own = (s.yaw !== null && Number.isFinite(s.yaw(r))) || (s.pitch !== null && Number.isFinite(s.pitch(r)));
      }
    const fill = !own && (s.viewYaw !== null || s.viewPitch !== null);
    let derived = false;
    for (let k = from, i = 0; k < to; k++, i++) {
      if (busy()) yield;
      const r = order[k];
      let a = s.yaw ? s.yaw(r) : NaN;
      let b = s.pitch ? s.pitch(r) : NaN;
      if (fill && !(s.flies && s.flies(r))) {
        const va = s.viewYaw ? s.viewYaw(r) : NaN;
        const vb = s.viewPitch ? s.viewPitch(r) : NaN;
        if (Number.isFinite(va) || Number.isFinite(vb)) {
          a = va;
          b = vb;
          derived = true;
        }
      }
      if (y) y[i] = a;
      if (pt) pt[i] = b;
    }
    const time = this.d.time;
    if (s.deadRow || (s.death && time)) {
      // Its first death, then every row from then on; each dead row given the last living aim (NaN where none).
      let at = Infinity;
      if (s.death && time)
        for (let k = from; k < to; k++) {
          if (busy()) yield;
          const r = order[k];
          if (s.death(r) && time[r] < at) at = time[r];
        }
      let ly = NaN;
      let lp = NaN;
      for (let k = from, i = 0; k < to; k++, i++) {
        if (busy()) yield;
        const r = order[k];
        if (!((s.deadRow && s.deadRow(r)) || (time !== null && time[r] >= at))) {
          if (y && Number.isFinite(y[i])) ly = y[i];
          if (pt && Number.isFinite(pt[i])) lp = pt[i];
          continue;
        }
        if (y) y[i] = ly;
        if (pt) pt[i] = lp;
      }
    }
    let total = 0;
    for (let i = 0; i < n; i++) if ((y && Number.isFinite(y[i])) || (pt && Number.isFinite(pt[i]))) total++;
    if (!total) return derived ? { ...NO_ROWS, derived } : NO_ROWS;
    const rows = new Uint32Array(total);
    const yo = y ? new Float32Array(total) : null;
    const po = pt ? new Float32Array(total) : null;
    for (let i = 0, o = 0; i < n; i++) {
      if (!((y && Number.isFinite(y[i])) || (pt && Number.isFinite(pt[i])))) continue;
      rows[o] = order[from + i];
      if (yo) yo[o] = y![i];
      if (po) po[o] = pt![i];
      o++;
    }
    return { rows, yaw: yo, pitch: po, derived };
  }

  /** The aim of the thing whose row (at or before `t`) is `row`, at time `t`, into `out`. */
  at(row: number, t: number, out: AimNow): AimNow {
    out.yaw = NaN;
    out.pitch = NaN;
    const time = this.d.time;
    const pid = this.d.personId;
    if (row < 0 || row >= this.d.count || !time || !pid) return out;
    if (pid[row] >= this.count) return out;
    const a = this.soon(this.whose(row));
    if (!a) return out;
    const rows = a.rows;
    // The person's last row with an aim at or before `row`, rows being in time order.
    const sorted = this.d.timeSorted !== false;
    let lo = -1;
    const end = rows.length;
    for (let hi = end; hi - lo > 1; ) {
      const mid = (lo + hi) >> 1;
      if (sorted ? rows[mid] <= row : time[rows[mid]] <= time[row]) lo = mid;
      else hi = mid;
    }
    if (lo < 0) return out;
    const next = lo + 1 < end ? lo + 1 : lo;
    const ta = time[rows[lo]];
    const tb = time[rows[next]];
    const f = tb > ta && t > ta ? Math.min(1, (t - ta) / (tb - ta)) : 0;
    if (a.yaw) out.yaw = f > 0 ? lerpAngle(a.yaw[lo], a.yaw[next], f) : a.yaw[lo];
    if (a.pitch) {
      const pa = a.pitch[lo];
      const pb = f > 0 ? a.pitch[next] : pa;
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
/**
 * Rows of a person's aim a step goes through (`personsSteps`): a few milliseconds. Each row reads several columns
 * through closures; 32k of them in one step held the frames after a jump in time 9-10 ms.
 */
export const PERSON_STEP = 1 << 13;

/** `world` (degrees) less `hull` (radians) at row `r`, wrapped to a half turn either way; NaN where either is missing. */
function fromWorld(world: RowValue, hull: Float32Array): RowValue {
  return (r) => {
    const w = world(r);
    if (!Number.isFinite(w) || !Number.isFinite(hull[r])) return NaN;
    const a = w * DEG - hull[r];
    // Wrapped by a multiple of a turn, not `%`: a float remainder made this a quarter of the Match tab's work.
    return a > Math.PI || a < -Math.PI ? a - TURN * Math.round(a / TURN) : a;
  };
}

/** Events that end a life. */
const DEATH = /^(death|dead|destroyed|killed|player_death)$/i;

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
    yawRadians: !!yc && (!!g || (!!column(d, STEP_NAMES) && maxAbs(rowReader(yc), d.count) <= 2 * Math.PI + 0.01)),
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
/** Rows looked at for that, at most: every so many of a large dataset's (a battle's millions are not all walked). */
const SAMPLE_ROWS = 1 << 18;
/** A turret further from the view than this (median, radians) is not a turret: random angles lie 90 degrees apart. */
const OFF_VIEW = (45 * Math.PI) / 180;

/**
 * Whether a turret column lies as far from the view as random angles do: the median of how far apart they are
 * (both relative to the hull, radians) over up to `CHECK_ROWS` rows with both, above `OFF_VIEW`. A turret read
 * right follows its player's aim within a degree or two (median): it turns slower, not elsewhere. Of more than
 * `SAMPLE_ROWS` rows every so many are looked at; all of them where too few of those have both.
 */
export function* turretOffView(yaw: RowValue, view: RowValue, count: number): Generator<void, boolean, void> {
  const every = Math.max(1, Math.floor(count / SAMPLE_ROWS));
  for (let by = every; ; by = 1) {
    let both = 0;
    for (let r = 0, n = 0; r < count; r += by) {
      if (++n === STEP) {
        n = 0;
        yield;
      }
      if (Number.isFinite(yaw(r)) && Number.isFinite(view(r))) both++;
    }
    if (both < 200) {
      if (by > 1) continue;
      return false;
    }
    const take = Math.max(1, Math.floor(both / CHECK_ROWS));
    const apart: number[] = [];
    for (let r = 0, k = 0, n = 0; r < count; r += by) {
      if (++n === STEP) {
        n = 0;
        yield;
      }
      const a0 = yaw(r);
      const b0 = view(r);
      if (!Number.isFinite(a0) || !Number.isFinite(b0) || k++ % take) continue;
      let a = Math.abs(a0 - b0) % (2 * Math.PI);
      if (a > Math.PI) a = 2 * Math.PI - a;
      apart.push(a);
    }
    apart.sort((a, b) => a - b);
    return apart[apart.length >> 1] > OFF_VIEW;
  }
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
 * `aimOf` in steps of a fraction of a millisecond, for work spread over frames (`figures/hitmarks.ts`). What it
 * works out is how each row's aim is read; each person's aim is worked out when first asked for (`Aim`).
 */
export function* aimSteps(d: Dataset): Generator<void, Aim | null, void> {
  const hit = cache.get(d);
  // Worked out again once every column asked for has come from the files (not once per column as they arrive).
  if (hit !== undefined && (hit.full || columnsPending(AIM_COLUMNS))) return hit.aim;
  const full = !columnsPending(AIM_COLUMNS);
  const yc = column(d, YAW_NAMES);
  // Rows per gun (World of Warships): radians, the first main gun's rows only (see the top).
  const g = perGun(d);
  const gid = g ? rowReader(g.gun) : null;
  const gw = g?.weapon ? rowReader(g.weapon) : null;
  const firstGun = (r: number) => gid!(r) === 0 && (!gw || g!.main[gw(r)] === 1);
  const gp = g ? column(d, GUN_PITCH_NAMES) : null;
  const pc = gp ?? column(d, PITCH_NAMES);
  const sc = pc ? null : column(d, STEP_NAMES);
  let yaw: RowValue | null = null;
  let pitch: RowValue | null = null;
  if (yc) {
    // World of Tanks writes radians (and has its gun steps); War Thunder degrees. A column past a turn of radians is degrees whatever.
    const v = rowReader(yc);
    const radians = !!g || (!!column(d, STEP_NAMES) && maxAbs(v, d.count) <= 2 * Math.PI + 0.01);
    const k = radians ? 1 : DEG;
    yaw = g ? (r) => (firstGun(r) ? v(r) : NaN) : (r) => v(r) * k;
  }
  if (pc && gp && g) {
    const v = rowReader(pc);
    pitch = (r) => (firstGun(r) ? v(r) : NaN);
  } else if (pc) {
    const v = rowReader(pc);
    pitch = (r) => v(r) * DEG;
  } else if (sc) {
    const v = rowReader(sc);
    pitch = (r) => (Number.isFinite(v(r)) ? (STEP_UP + ((STEP_DOWN - STEP_UP) * v(r)) / 63) * DEG : NaN);
  }
  // Where the player looks, less the hull; the turret of a vehicle without turret rows taken from it.
  const vh = column(d, VIEW_YAW_NAMES);
  const vy = vh && d.yaw ? fromWorld(rowReader(vh), d.yaw) : null;
  const vpc = column(d, VIEW_PITCH_NAMES);
  const vp = vpc && d.pitch ? fromWorld(rowReader(vpc), d.pitch) : null;
  // A turret that goes its own way, unrelated to the view, is not one (see the top): taken from the view instead.
  const dropped = !!(yaw && vy && (yield* turretOffView(yaw, vy, d.count)));
  if (dropped) {
    yaw = null;
    pitch = null;
  }
  // Aircraft and helicopters look about; they have no turret to turn with it.
  const kind = d.attrs.find((a) => a.kind === 'category' && /^kind$/i.test(a.name.trim()));
  const fliesWord = kind?.categories ? Uint8Array.from(kind.categories, (c) => (AIRBORNE.test((c ?? '').trim()) ? 1 : 0)) : null;
  const kinds = fliesWord && fliesWord.includes(1) ? rowReader(kind!) : null;
  // A wreck's turret stays where it was when the unit died, whatever the rows after say.
  const alive = column(d, ['alive']);
  const a = alive ? rowReader(alive) : null;
  const ev = d.attrs.find((x) => x.kind === 'category' && /^(event|events)$/i.test(x.name.trim()));
  const deathWord = ev?.categories ? Uint8Array.from(ev.categories, (c) => (DEATH.test((c ?? '').trim()) ? 1 : 0)) : null;
  const deaths = deathWord && deathWord.includes(1) ? rowReader(ev!) : null;
  const idx = yield* personRowsSteps(d);
  const hasYaw = !!(yaw || vy);
  const hasPitch = !!(pitch || vp);
  const out = hasYaw || hasPitch
    ? new Aim(
        d,
        idx,
        {
          yaw,
          pitch,
          viewYaw: vy,
          viewPitch: vp,
          flies: kinds ? (r) => fliesWord![kinds(r)] === 1 : null,
          deadRow: a ? (r) => a(r) < 0.5 && a(r) >= 0 : null,
          death: deaths ? (r) => deathWord![deaths(r)] === 1 : null,
        },
        hasYaw,
        hasPitch,
      )
    : null;
  if (out) {
    out.turretDropped = dropped;
    if (vy || vp) out.view = new Aim(d, idx, { yaw: vy, pitch: vp, viewYaw: null, viewPitch: null, flies: null, deadRow: null, death: null }, !!vy, !!vp);
  }
  // Another caller may have worked it out meanwhile: one aim per dataset.
  const again = cache.get(d);
  if (again !== undefined && (again.full || !full)) return again.aim;
  cache.set(d, { aim: out, full });
  if (full) columnsRead(AIM_COLUMNS);
  return out;
}
