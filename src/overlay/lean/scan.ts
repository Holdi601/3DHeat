/**
 * The lean overlay's work on one piece of a file (a job: a run of rows, most
 * often one row group), in two passes over the same rows.
 *
 * Pass 1 reads where everything is and when, and counts: per unit (one
 * tracked thing of one match - a "track" value within a "match" value) its
 * samples, the box and time span they lie in, how many keys it would keep at
 * each tolerance of `KEY_LEVELS`, the rows it spans in the file, and what it
 * is (its first own row's name and type columns); per match its first time;
 * every death, as a marker; and every event worth a filter (`KEEP_EVENT`: a
 * launch, hit, kill, death, take-off...) as a row of the overlay's dataset,
 * so the event type filter and heat on events work as on a full load.
 *
 * Pass 2 reads the same rows again, with the attitude, and writes each unit's
 * kept samples straight as GPU keys (`gpuTracks/store.ts`): x, y, z and t in
 * 16 bits of the span of each `CHUNK_KEYS` keys of its run, and the attitude
 * as four signed bytes. Nothing in between is kept but the rows of the chunk
 * each unit is in: no dataset, no copy of a column.
 *
 * A sample that only holds a moving unit's last position (a late update) is
 * not its own position in either pass (`gpuTracks/store.ts`, `heldSamples`).
 *
 * Which samples are kept is decided while streaming, by the test
 * `gpuTracks/store.ts` uses: a sample is left out while the last kept key,
 * moved on at its velocity, comes within the tolerance of it (and is less
 * than `MAX_GAP` seconds back); the velocity at a kept key is the three-point
 * estimate from its raw neighbours; the last sample is always kept; a sample
 * within a millisecond of the last kept one is a double. Both passes run the
 * same code on the same values, so pass 2 keeps exactly what pass 1 counted -
 * which is what lets the keys be laid out before they are written.
 *
 * Pure functions over decoded columns: the workers decode, these count and
 * encode, the tests call them directly.
 */


import { ownPlace } from '../../data/actorCentre';
import { CHUNK_KEYS, CHUNK_SHIFT, CHUNK_U32, encodeChunk } from '../../render/gpuTracks/chunks';
import { DeathOnce } from '../../data/oneDeath';
import { ON_FOOT, RIDE_ROW, VEHICLE_ROW } from '../../data/rideRows';
import type { AttributeColumn, Dataset } from '../../state/types';
import { personNow, postureColumns, trackSteps } from '../../figures/personMotion';
import { LEAN_LEG, packPerson } from '../../render/gpuTracks/personWord';

/** Tolerances, metres: 0 keeps every sample (doubles aside); the rest thin the tracks when they would not fit. */
export const KEY_LEVELS = [0, 0.25, 0.5, 1, 2, 5, 10, 25] as const;
/** Most seconds between two keys when samples are left out. */
export const MAX_GAP = 4;
/** 16-bit steps a coordinate or the time spans within a track. */
export const STEPS = 65535;
/** Two samples closer than this in time are one. */
const DOUBLE = 1e-3;
/**
 * A coordinate past this is a recorder's garbage, not a place (a million
 * kilometres in metres; DCS writes the odd missile at 1e20 m): such a sample
 * is no position, so it neither stretches the bounds nor ruins its track's keys.
 */
const FAR = 1e9;

function placed(x: number, y: number, z: number): boolean {
  return Math.abs(x) < FAR && Math.abs(y) < FAR && Math.abs(z) < FAR;
}

/** Event labels whose rows are positions of the thing itself (as `figures/motion.ts`). */
const POSITION_EVENT = /^(position|pos|move|moved|sample|state|tick|update|spawn|spawned|alive|vehicle|seated)?$/i;
const POSITION_LIKE = /^(position|pos|move|sample|state|tick)$/i;
/** Event labels whose rows are somewhere else: what was fired, where it struck. */
const ELSEWHERE_EVENT = /^(shot|shots|tracer|impact|impacts|torpedo|explosion|flak|projectile|bullet|shell|weapon_fire|fire|fired)$/i;
/** Event labels of a thing's end: where it died is a marker. */
const DEATH_EVENT = /^(death|dead|died|killed|destroyed|crash|crashed)$/i;
const REVIVE = /^(spawn(ed)?|respawn(ed)?|revived?)$/i;
/**
 * Event labels kept as rows of their own (as `data/canonical.ts` names them):
 * not the positions, shots (millions), spawns (a track's first row) or removals
 * (its last). An event row is no sample of its unit's track, but a death.
 */
export const KEEP_EVENT = /^(launch|launched|release|torpedo|burst|hit|hit_critical|hit_severe|struck|impact|hasbeenhitby|miss|missed|hurt|damage|damaged|module_destroyed|kill|kills|death|dead|died|killed|destroyed|crash|crashed|eject|ejected|bailout|takenoff|takeoff|landed|landing|touchdown|touch_and_go|stop|parked|rearm|rearmed|refuel|refuelled|refueled|repair|repaired|captured|capture|neutralised|neutralized)$/i;

export interface LeanAxes {
  up: 'y' | 'z';
  flipX: boolean;
  flipY: boolean;
  flipZ: boolean;
  scale: number;
}

/** Which columns play which part, and how to read them: the same for every job of a load. */
export interface LeanSpec {
  time: string;
  /** Seconds a unit of the time column is. */
  timeScale: number;
  x: string;
  y: string | null;
  z: string | null;
  axes: LeanAxes;
  /** What one tracked thing is (a life, a track id); rows with it empty are no unit's. */
  track: string;
  /** Which match a row is of; null: the file is one. */
  match: string | null;
  event: string | null;
  team: string | null;
  look: 'vector' | 'yawPitch' | 'none';
  dirX: string | null;
  dirY: string | null;
  dirZ: string | null;
  yaw: string | null;
  pitch: string | null;
  /** Radians a unit of the yaw and pitch columns is. */
  angleScale: number;
  /** Degrees, right wing down; null for none. */
  roll: string | null;
  /** Columns that say what a unit is and whose it is, read at its first own row. */
  meta: string[];
  /** Those of them that name what it is: a player is on foot, then the helicopter they fly (`Pass1Result.changes`). */
  kinds?: string[];
  /** The columns that say who sits in what (`RIDE_COLUMNS`), where the files have them. */
  rides?: RideColumn[];
  /** The alive column (1 alive, 0 a wreck), where the files have one. */
  alive?: string | null;
  /** The units are (or may be) people: their strides and stances are written with the keys (`Pass2Result.keysP`). */
  people?: boolean;
  /** The columns that say how a person holds themselves (`docs/stances.md`). */
  posture?: string[];
  /** The files give people by the middle of their body (`data/actorCentre.ts`): how far that is over their feet, in the files' unit, and the column of their kind. */
  lower?: { by: number; kind: string };
  /** Data units a metre. */
  units: number;
}

/** A column `data/riders.ts` reads by the name `as`, by its name in the file. */
export interface RideColumn {
  as: string;
  column: string;
}

/** What says who sits in what, by rows that name the vehicle's track, or by events with the ids of things. */
const BY_NAME = ['RidingUnit', 'Riding'];
const BY_EVENT = ['event', 'entity', 'vehicleId', 'type', 'vehicle', 'seat', 'seatName', 'states'];

/** The columns of a file that say who sits in what; null: none do. `event`: its event column. */
export function rideColumns(columns: string[], event: string | null): RideColumn[] | null {
  const of = (names: string[]) =>
    names.flatMap((as) => {
      const column = as === 'event' ? event : columns.find((c) => c.trim().toLowerCase() === as.toLowerCase());
      return column ? [{ as, column }] : [];
    });
  const name = of(BY_NAME);
  if (name.some((c) => c.as === 'RidingUnit')) return name;
  const said = of(BY_EVENT);
  const has = (as: string) => said.some((c) => c.as === as);
  return has('event') && has('entity') && (has('vehicleId') || has('seat')) ? said : null;
}

export type Columns = Record<string, ArrayLike<unknown> | undefined>;

/** The columns pass 1 or pass 2 reads. */
export function specColumns(s: LeanSpec, pass: 1 | 2): string[] {
  // The alive column in both passes: which death rows are deaths must come out the same.
  const c = [s.time, s.x, s.y, s.z, s.track, s.match, s.event, s.alive ?? null, s.lower?.kind ?? null];
  if (pass === 1) c.push(s.team, ...s.meta, ...(s.rides ?? []).map((x) => x.column));
  else if (s.look === 'vector') c.push(s.dirX, s.dirY, s.dirZ, s.roll);
  else if (s.look === 'yawPitch') c.push(s.yaw, s.pitch, s.roll);
  if (pass === 2 && s.people) c.push(...(s.posture ?? []));
  return [...new Set(c.filter((x): x is string => !!x))];
}

function toNum(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' && v !== '') return Number(v);
  return NaN;
}

function toText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

/** A numeric column as numbers, typed arrays as they are. */
function numbers(a: ArrayLike<unknown> | undefined, n: number): ArrayLike<number> | null {
  if (!a) return null;
  if (ArrayBuffer.isView(a) && !(a instanceof BigInt64Array) && !(a instanceof BigUint64Array)) return a as unknown as ArrayLike<number>;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = toNum(a[i]);
  return out;
}

/** The rows of a job in the form both passes work from: world positions, seconds, units and own rows. */
export interface Prepared {
  n: number;
  t: Float64Array;
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  /** Local unit of each row, -1 for none. */
  unit: Int32Array;
  /** Local match of each row, -1 when its time is unknown. */
  group: Int32Array;
  /** 1: the row is a position of its unit's own (finite, in time). */
  own: Uint8Array;
  /** 1: the row is a death. */
  death: Uint8Array;
  /** 1: the row is an event kept as a row of its own (`KEEP_EVENT`). */
  event: Uint8Array;
  units: number;
  track: string[];
  match: string[];
  groups: string[];
}

/**
 * Units, matches, positions and times of a job's rows. Units are numbered in
 * the order their first row comes, so both passes number them alike.
 */
export function prepare(cols: Columns, n: number, s: LeanSpec): Prepared {
  const tc = numbers(cols[s.time], n);
  const xc = numbers(cols[s.x], n);
  const yc = s.y ? numbers(cols[s.y], n) : null;
  const zc = s.z ? numbers(cols[s.z], n) : null;
  const tr = cols[s.track];
  const mc = s.match ? cols[s.match] : undefined;
  const ev = s.event ? cols[s.event] : undefined;
  const kind = s.lower ? cols[s.lower.kind] : undefined;
  const t = new Float64Array(n);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const z = new Float64Array(n);
  const unit = new Int32Array(n).fill(-1);
  const group = new Int32Array(n).fill(-1);
  const own = new Uint8Array(n);
  const death = new Uint8Array(n);
  const event = new Uint8Array(n);
  const sc = s.axes.scale || 1;
  const fx = (s.axes.flipX ? -1 : 1) * sc;
  const fy = (s.axes.flipY ? -1 : 1) * sc;
  const fz = (s.axes.flipZ ? -1 : 1) * sc;
  const zUp = s.axes.up === 'z';
  // Own rows by the event column: its position rows when it has them, else whatever was not fired.
  let ownOf: (label: string) => boolean = () => true;
  const deathOf = new Map<string, boolean>();
  const eventOf = new Map<string, boolean>();
  if (ev) {
    const labels = new Set<string>();
    for (let i = 0; i < n; i++) labels.add(toText(ev[i]).trim());
    const positions = [...labels].some((l) => POSITION_LIKE.test(l));
    const memo = new Map<string, boolean>();
    for (const l of labels) {
      const keep = KEEP_EVENT.test(l);
      const dies = DEATH_EVENT.test(l);
      memo.set(l, positions ? POSITION_EVENT.test(l) : !ELSEWHERE_EVENT.test(l) && (!keep || dies));
      deathOf.set(l, dies);
      eventOf.set(l, keep);
    }
    ownOf = (l) => memo.get(l) ?? false;
  }
  const al = s.alive && cols[s.alive] ? numbers(cols[s.alive], n) : null;
  const once = new DeathOnce(!!al);
  const groups: string[] = [];
  const groupIdx = new Map<string, number>();
  const track: string[] = [];
  const match: string[] = [];
  const perGroup: Map<string, number>[] = [];
  let lastM: unknown = undefined;
  let lastG = -1;
  for (let i = 0; i < n; i++) {
    const tv = tc ? tc[i] * s.timeScale : NaN;
    t[i] = tv;
    if (!Number.isFinite(tv)) continue;
    const mv = mc ? mc[i] : '';
    if (mv !== lastM || lastG < 0) {
      const m = toText(mv);
      let g = groupIdx.get(m);
      if (g === undefined) {
        g = groups.length;
        groups.push(m);
        groupIdx.set(m, g);
        perGroup.push(new Map());
      }
      lastM = mv;
      lastG = g;
    }
    group[i] = lastG;
    const rx = xc ? xc[i] : NaN;
    const ry = yc ? yc[i] : 0;
    const rz = zc ? zc[i] : 0;
    x[i] = rx * fx;
    if (zUp) {
      y[i] = rz * fz;
      z[i] = ry * fy;
    } else {
      y[i] = ry * fy;
      z[i] = rz * fz;
    }
    const e = ev ? toText(ev[i]).trim() : '';
    if (kind && ownPlace(toText(kind[i]), e)) y[i] -= s.lower!.by * (zUp ? fz : fy);
    if (ev && deathOf.get(e)) death[i] = 1;
    if (ev && eventOf.get(e) && placed(x[i], y[i], z[i])) event[i] = 1;
    const k = tr ? toText(tr[i]) : '';
    if (k === '') continue;
    const units = perGroup[lastG];
    let u = units.get(k);
    if (u === undefined) {
      u = track.length;
      track.push(k);
      match.push(groups[lastG]);
      units.set(k, u);
    }
    unit[i] = u;
    if (ownOf(e) && placed(x[i], y[i], z[i])) own[i] = 1;
    // One destruction is one death: a death row of a unit already dead (a burning or falling wreck's
    // further `dead` rows) is no further death and no further marker.
    if (death[i]) {
      if (!once.death(u, tv)) death[i] = 0;
    } else once.row(u, tv, REVIVE.test(e), own[i] === 1, al ? al[i] : NaN);
  }
  return { n, t, x, y, z, unit, group, own, death, event, units: track.length, track, match, groups };
}

/**
 * The streaming thinner: per unit and tolerance level, the last kept row, the
 * row before it (while its velocity waits for the row after), the velocity at
 * it, and the last row left out by the tolerance (kept if nothing follows).
 */
class Thinner {
  readonly kept: Int32Array;
  readonly before: Int32Array;
  readonly skipped: Int32Array;
  readonly v: Float64Array;
  readonly count: Uint32Array;
  readonly prev: Int32Array;
  private readonly tol: Float64Array;

  constructor(
    readonly units: number,
    readonly levels: number[],
    unitsPerMetre: number,
    private readonly p: Prepared,
  ) {
    const L = levels.length;
    this.kept = new Int32Array(units * L).fill(-1);
    this.before = new Int32Array(units * L).fill(-1);
    this.skipped = new Int32Array(units * L).fill(-1);
    this.v = new Float64Array(units * L * 3);
    this.count = new Uint32Array(units * L);
    this.prev = new Int32Array(units).fill(-1);
    this.tol = Float64Array.from(levels, (l) => KEY_LEVELS[l] * unitsPerMetre);
  }

  /** Row `i` of unit `u` comes; `keep(u, l, i)` for each level that keeps it. */
  push(u: number, i: number, keep: (u: number, l: number, i: number) => void): void {
    const { t, x, y, z } = this.p;
    const L = this.levels.length;
    const prev = this.prev[u];
    for (let l = 0; l < L; l++) {
      const s = u * L + l;
      const k = this.kept[s];
      if (k >= 0) {
        // The kept row's velocity waited for this one: its three-point estimate.
        const b = this.before[s];
        if (b >= 0) {
          const h = t[i] - t[b];
          const o = s * 3;
          if (h > 1e-6) {
            this.v[o] = (x[i] - x[b]) / h;
            this.v[o + 1] = (y[i] - y[b]) / h;
            this.v[o + 2] = (z[i] - z[b]) / h;
          } else this.v[o] = this.v[o + 1] = this.v[o + 2] = 0;
          this.before[s] = -1;
        }
        const dt = t[i] - t[k];
        if (dt < DOUBLE) {
          this.skipped[s] = -1;
          continue;
        }
        const tol = this.tol[l];
        if (tol > 0 && dt < MAX_GAP) {
          const o = s * 3;
          const ex = x[i] - (x[k] + this.v[o] * dt);
          const ey = y[i] - (y[k] + this.v[o + 1] * dt);
          const ez = z[i] - (z[k] + this.v[o + 2] * dt);
          if (ex * ex + ey * ey + ez * ez <= tol * tol) {
            this.skipped[s] = i;
            continue;
          }
        }
      }
      this.kept[s] = i;
      this.before[s] = prev >= 0 ? prev : i;
      this.skipped[s] = -1;
      this.count[s]++;
      keep(u, l, i);
    }
    this.prev[u] = i;
  }

  /** The end of the job: a unit's last row, left out by the tolerance, is kept after all. */
  finish(keep: (u: number, l: number, i: number) => void): void {
    const L = this.levels.length;
    for (let u = 0; u < this.units; u++) {
      for (let l = 0; l < L; l++) {
        const s = u * L + l;
        const i = this.skipped[s];
        if (i < 0) continue;
        this.skipped[s] = -1;
        this.count[s]++;
        keep(u, l, i);
      }
    }
  }
}

/** A death: where and when, which match, whose team. */
export interface Markers {
  count: number;
  /** x, y, z a marker. */
  pos: Float32Array;
  /** Seconds, as in the file (times the time scale). */
  t: Float64Array;
  /** Local match. */
  group: Uint32Array;
  /** Team label of the one who died ('' unknown). */
  team: string[];
}

/** The events kept as rows (`KEEP_EVENT`): where and when, which match and unit, and the label. */
export interface LeanEvents {
  count: number;
  pos: Float32Array;
  /** Seconds, as in the file. */
  t: Float64Array;
  group: Uint32Array;
  /** Local unit, -1 for none. */
  unit: Int32Array;
  /** Index into `labels`. */
  label: Uint16Array;
  labels: string[];
}

/** Units becoming something else: the values of `LeanSpec.kinds` at every own row where one is another than at the unit's own row before. */
export interface LeanChanges {
  count: number;
  /** Local unit, a unit's in time order. */
  unit: Int32Array;
  /** Seconds, as in the file. */
  t: Float64Array;
  /** Per column of `LeanSpec.kinds`, a change's value. */
  values: string[][];
}

/** What the rows say of who sits in what (`LeanSpec.rides`): of a unit's rows that say the same one after another, the first and the job's last. */
export interface LeanSaid {
  count: number;
  unit: Int32Array;
  t: Float64Array;
  values: string[][];
}

export interface Pass1Result {
  rows: number;
  units: number;
  track: string[];
  match: string[];
  /** File rows a unit's rows span: first and last, from the job's first row `rowBase`. */
  firstRow: Float64Array;
  lastRow: Float64Array;
  /** Own samples. */
  samples: Uint32Array;
  /** Per unit: min x, y, z, max x, y, z, first and last time of its own samples. */
  box: Float64Array;
  /** Per unit: the time of its first death row, Infinity for none (a wreck from then on, `data/deaths.ts`). */
  death: Float64Array;
  /** Per unit and level of `levels`, keys kept. */
  keys: Uint32Array;
  levels: number[];
  /** Per meta column, per unit: its value at the unit's first own row. */
  meta: string[][];
  /** Team label per unit, at its first own row. */
  team: string[];
  groups: string[];
  /** Per match: the first time of any of its rows, and its rows. */
  groupStart: Float64Array;
  groupRows: Uint32Array;
  markers: Markers;
  events: LeanEvents;
  changes: LeanChanges;
  /** Null where the files have no such columns. */
  said: LeanSaid | null;
}

/** Most changes of one unit in a job: more are a column that flickers. */
const MOST_CHANGES = 1024;

/** The rows that say who sits in what, a unit's told apart by what they say. */
class SaidRows {
  private readonly rows: number[] = [];
  private readonly units: number[] = [];
  private readonly last: Int32Array;
  private readonly out: Int32Array;
  private readonly cols: { as: string; data: ArrayLike<unknown> }[];
  private readonly event: ArrayLike<unknown> | undefined;
  private readonly tells = new Map<unknown, boolean>();

  constructor(
    cols: Columns,
    private readonly names: RideColumn[],
    units: number,
  ) {
    this.last = new Int32Array(units).fill(-1);
    this.out = new Int32Array(units).fill(-1);
    this.cols = names.flatMap((c) => (cols[c.column] ? [{ as: c.as, data: cols[c.column]! }] : []));
    this.event = names.some((c) => c.as === 'RidingUnit') ? undefined : this.cols.find((c) => c.as === 'event')?.data;
  }

  /** Row `i` of unit `u`. */
  push(u: number, i: number): void {
    if (this.event) {
      const e = this.event[i];
      let ok = this.tells.get(e);
      if (ok === undefined) {
        const l = toText(e).trim();
        this.tells.set(e, (ok = /^seat$/i.test(l) || RIDE_ROW.test(l) || ON_FOOT.test(l) || VEHICLE_ROW.test(l)));
      }
      if (!ok) return;
    }
    const l = this.last[u];
    this.last[u] = i;
    if (l >= 0 && this.cols.every((c) => c.data[i] === c.data[l] || saidText(c.as, c.data[i]) === saidText(c.as, c.data[l]))) return;
    this.add(u, i);
  }

  private add(u: number, i: number): void {
    this.rows.push(i);
    this.units.push(u);
    this.out[u] = i;
  }

  done(t: Float64Array): LeanSaid {
    // Until when it said so: a ride goes to the last row of it.
    for (let u = 0; u < this.last.length; u++) if (this.last[u] >= 0 && this.last[u] !== this.out[u]) this.add(u, this.last[u]);
    return {
      count: this.rows.length,
      unit: Int32Array.from(this.units),
      t: Float64Array.from(this.rows, (i) => t[i]),
      values: this.names.map((n) => {
        const c = this.cols.find((x) => x.as === n.as);
        return this.rows.map((i) => (c ? saidText(c.as, c.data[i]) : ''));
      }),
    };
  }
}

/** A cell as the riders need it: of the many states of a person only the one they read (`looksOut`). */
function saidText(as: string, v: unknown): string {
  const s = toText(v).trim();
  return as === 'states' ? (/\bturned_?out\b/i.test(s) ? 'turnedOut' : '') : s;
}

export const BOX = 8;

/**
 * Own samples that only hold a moving unit's last position no longer own: a
 * run at one place under `MAX_GAP` seconds, the unit moving into it at a
 * metre a second or more and out of it at about that speed over the whole
 * run, its first sample kept. Both passes alike.
 */
function dropHeld(p: Prepared, unitsPerMetre: number): void {
  const { t, x, y, z, unit, own, n } = p;
  const U = p.units;
  const last = new Int32Array(U).fill(-1);
  const from = new Int32Array(U).fill(-1);
  const pre = new Int32Array(U).fill(-1);
  const next = new Int32Array(n).fill(-1);
  const dist = (a: number, b: number) => Math.hypot(x[b] - x[a], y[b] - y[a], z[b] - z[a]);
  for (let i = 0; i < n; i++) {
    const u = unit[i];
    if (u < 0 || !own[i]) continue;
    const l = last[u];
    if (l >= 0 && t[i] < t[l]) continue;
    if (l >= 0 && x[i] === x[l] && y[i] === y[l] && z[i] === z[l]) {
      next[l] = i;
      last[u] = i;
      continue;
    }
    const f = from[u];
    const b = pre[u];
    if (f >= 0 && l !== f && b >= 0 && t[i] - t[f] < MAX_GAP) {
      const vIn = dist(b, f) / Math.max(1e-3, t[f] - t[b]);
      const vOut = dist(l, i) / Math.max(1e-3, t[i] - t[f]);
      if (vIn > unitsPerMetre && Math.abs(vOut - vIn) < 0.3 * vIn) for (let j = next[f]; j >= 0; j = next[j]) own[j] = 0;
    }
    pre[u] = l;
    from[u] = i;
    last[u] = i;
  }
}

/** Pass 1 of a job: counts, spans, keys at each level, what each unit is, deaths. */
export function scanPass1(cols: Columns, n: number, s: LeanSpec, rowBase: number, levels: number[]): Pass1Result {
  const p = prepare(cols, n, s);
  dropHeld(p, s.units);
  const U = p.units;
  const box = new Float64Array(U * BOX);
  for (let u = 0; u < U; u++) {
    box.fill(Infinity, u * BOX, u * BOX + 3);
    box.fill(-Infinity, u * BOX + 3, u * BOX + 6);
    box[u * BOX + 6] = Infinity;
    box[u * BOX + 7] = -Infinity;
  }
  const firstRow = new Float64Array(U).fill(-1);
  const lastRow = new Float64Array(U).fill(-1);
  const death = new Float64Array(U).fill(Infinity);
  const firstOwn = new Int32Array(U).fill(-1);
  const samples = new Uint32Array(U);
  const G = p.groups.length;
  const groupStart = new Float64Array(G).fill(Infinity);
  const groupRows = new Uint32Array(G);
  const th = new Thinner(U, levels, s.units, p);
  const none = () => {};
  const mPos: number[] = [];
  const mT: number[] = [];
  const mG: number[] = [];
  const mRow: number[] = [];
  const ePos: number[] = [];
  const eT: number[] = [];
  const eG: number[] = [];
  const eU: number[] = [];
  const eL: number[] = [];
  const eLabels: string[] = [];
  const eLabelIdx = new Map<string, number>();
  const evc = s.event ? cols[s.event] : undefined;
  const kc = (s.kinds ?? []).map((c) => cols[c]).filter((c) => c !== undefined);
  const cRow: number[] = [];
  const cUnit: number[] = [];
  const changed = new Uint16Array(kc.length ? U : 0);
  const said = s.rides ? new SaidRows(cols, s.rides, U) : null;
  const { t, x, y, z } = p;
  for (let i = 0; i < n; i++) {
    const g = p.group[i];
    if (g < 0) continue;
    groupRows[g]++;
    if (t[i] < groupStart[g]) groupStart[g] = t[i];
    if (p.death[i] && placed(x[i], y[i], z[i])) {
      mPos.push(x[i], y[i], z[i]);
      mT.push(t[i]);
      mG.push(g);
      mRow.push(i);
    }
    const u = p.unit[i];
    if (p.event[i]) {
      const l = toText(evc![i]).trim();
      let k = eLabelIdx.get(l);
      if (k === undefined) {
        k = eLabels.length;
        eLabels.push(l);
        eLabelIdx.set(l, k);
      }
      ePos.push(x[i], y[i], z[i]);
      eT.push(t[i]);
      eG.push(g);
      eU.push(u);
      eL.push(k);
    }
    if (u < 0) continue;
    if (firstRow[u] < 0) firstRow[u] = rowBase + i;
    lastRow[u] = rowBase + i;
    if (p.death[i] && t[i] < death[u]) death[u] = t[i];
    said?.push(u, i);
    if (!p.own[i]) continue;
    // Out of time order within the job: left out, so a track's keys only go forwards.
    const pr = th.prev[u];
    if (pr >= 0 && t[i] < t[pr]) continue;
    if (firstOwn[u] < 0) firstOwn[u] = i;
    else if (changed.length && changed[u] < MOST_CHANGES && kc.some((c) => c[i] !== c[pr] && toText(c[i]) !== toText(c[pr]))) {
      changed[u]++;
      cRow.push(i);
      cUnit.push(u);
    }
    samples[u]++;
    const o = u * BOX;
    if (x[i] < box[o]) box[o] = x[i];
    if (y[i] < box[o + 1]) box[o + 1] = y[i];
    if (z[i] < box[o + 2]) box[o + 2] = z[i];
    if (x[i] > box[o + 3]) box[o + 3] = x[i];
    if (y[i] > box[o + 4]) box[o + 4] = y[i];
    if (z[i] > box[o + 5]) box[o + 5] = z[i];
    if (t[i] < box[o + 6]) box[o + 6] = t[i];
    if (t[i] > box[o + 7]) box[o + 7] = t[i];
    th.push(u, i, none);
  }
  th.finish(none);
  const text = (name: string | null, row: number) => {
    const c = name ? cols[name] : undefined;
    return c && row >= 0 ? toText(c[row]) : '';
  };
  const meta = s.meta.map((m) => Array.from(firstOwn, (r) => text(m, r)));
  const team = Array.from(firstOwn, (r) => text(s.team, r));
  // A death's team: the row's own team column.
  const markerTeam = mRow.map((r) => text(s.team, r));
  return {
    rows: n,
    units: U,
    track: p.track,
    match: p.match,
    firstRow,
    lastRow,
    samples,
    box,
    death,
    keys: th.count,
    levels: [...levels],
    meta,
    team,
    groups: p.groups,
    groupStart,
    groupRows,
    markers: { count: mT.length, pos: Float32Array.from(mPos), t: Float64Array.from(mT), group: Uint32Array.from(mG), team: markerTeam },
    events: { count: eT.length, pos: Float32Array.from(ePos), t: Float64Array.from(eT), group: Uint32Array.from(eG), unit: Int32Array.from(eU), label: Uint16Array.from(eL), labels: eLabels },
    changes: { count: cRow.length, unit: Int32Array.from(cUnit), t: Float64Array.from(cRow, (r) => t[r]), values: (s.kinds ?? []).map((c) => cRow.map((r) => text(c, r))) },
    said: said?.done(t) ?? null,
  };
}

/** Per local unit of a job: its span (x0, y0, z0, position step, first time in file seconds, time step). */
export const SPAN = 6;

export interface Pass2Result {
  /** Per local unit, where its run starts in `keysA`/`keysB` (keys), and how many it wrote. */
  offset: Uint32Array;
  used: Uint32Array;
  /** Two a key: x | y << 16, z | t << 16, in 16 bits of the span of its chunk of the run. */
  keysA: Uint32Array;
  /** The chunk spans, `CHUNK_U32` each (`gpuTracks/chunks.ts`), times from the unit's base; per unit, its first. */
  spans: Float32Array;
  chunkOff: Uint32Array;
  /** One a key: the attitude, snorm8 x4; empty without one. */
  keysB: Uint32Array;
  /** One a key: how the person holds themselves (`gpuTracks/personWord.ts`); empty where the units are no people. */
  keysP: Uint32Array;
}

/** A posture column as the generic loader makes it: numbers, or labels. */
function attribute(name: string, a: ArrayLike<unknown>, n: number): AttributeColumn {
  let text = false;
  for (let i = 0; i < n && !text; i++) text = typeof a[i] === 'string' && a[i] !== '' && !Number.isFinite(Number(a[i]));
  if (!text) return { name, kind: 'number', data: Float32Array.from(numbers(a, n)!) } as unknown as AttributeColumn;
  const categories: string[] = [];
  const at = new Map<string, number>();
  const data = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const v = toText(a[i]);
    let k = at.get(v);
    if (k === undefined) {
      at.set(v, (k = categories.length));
      categories.push(v);
    }
    data[i] = k;
  }
  return { name, kind: 'category', categories, data } as unknown as AttributeColumn;
}

/**
 * The people's words at the kept keys (`rowOf`), from all their own rows as `gpuTracks/store.ts` works them out: the
 * same motion (`trackSteps`), a job's rows at a time.
 */
function personWords(cols: Columns, s: LeanSpec, p: Prepared, yawAt: ((i: number) => number) | null, offset: Uint32Array, used: Uint32Array, rowOf: Int32Array, out: Uint32Array): void {
  const { n, t, unit, own } = p;
  const U = p.units;
  const start = new Uint32Array(U + 1);
  const last = new Float64Array(U).fill(-Infinity);
  const rows = new Int32Array(n);
  const mine = (i: number) => {
    const u = unit[i];
    if (u < 0 || !own[i] || t[i] < last[u] || t[i] - last[u] < DOUBLE) return -1;
    last[u] = t[i];
    return u;
  };
  for (let i = 0; i < n; i++) {
    const u = mine(i);
    if (u >= 0) start[u + 1]++;
  }
  for (let u = 0; u < U; u++) start[u + 1] += start[u];
  const fill = start.slice(0, U);
  last.fill(-Infinity);
  for (let i = 0; i < n; i++) {
    const u = mine(i);
    if (u >= 0) rows[fill[u]++] = i;
  }
  let yaw: Float32Array | undefined;
  if (yawAt) {
    yaw = new Float32Array(n);
    for (let i = 0; i < n; i++) if (unit[i] >= 0 && own[i]) yaw[i] = yawAt(i);
  }
  const d = {
    count: n,
    time: t,
    px: p.x,
    py: p.y,
    pz: p.z,
    yaw,
    metresPerUnit: 1 / s.units,
    attrs: (s.posture ?? []).filter((c) => cols[c]).map((c) => attribute(c, cols[c]!, n)),
  } as unknown as Dataset;
  const columns = postureColumns(d);
  const now = personNow();
  for (let u = 0; u < U; u++) {
    if (!used[u]) continue;
    const g = trackSteps(d, columns, { rows, from: start[u], to: start[u + 1] }, LEAN_LEG, u);
    let r = g.next();
    while (!r.done) r = g.next();
    const tr = r.value;
    let before = -Infinity;
    for (let k = offset[u]; k < offset[u] + used[u]; k++) {
      tr.at(t[rowOf[k]], NaN, NaN, now);
      out[k] = packPerson(now, now.phase < before, NaN);
      before = now.phase;
    }
  }
}

/**
 * The attitude of a heading, pitch and roll as x y z w: `figures/kit`'s
 * `poseFrame` then `figures/motion`'s `quatOfFrame`, worked through without
 * the arrays (pass 2 does it for every key).
 */
export function quatOfAttitude(yaw: number, pitch: number, roll: number, out: number[]): void {
  const s = Math.sin(yaw), c = Math.cos(yaw);
  // Heading: forward, right, up.
  let fx = s, fy = 0, fz = c;
  const rx0 = -c, ry0 = 0, rz0 = s;
  let ux = 0, uy = 1, uz = 0;
  if (pitch) {
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const f2x = fx * cp + ux * sp, f2y = fy * cp + uy * sp, f2z = fz * cp + uz * sp;
    ux = ux * cp - fx * sp;
    uy = uy * cp - fy * sp;
    uz = uz * cp - fz * sp;
    fx = f2x;
    fy = f2y;
    fz = f2z;
  }
  let rx = rx0, ry = ry0, rz = rz0;
  if (roll) {
    const cr = Math.cos(roll), sr = Math.sin(roll);
    rx = rx0 * cr - ux * sr;
    ry = ry0 * cr - uy * sr;
    rz = rz0 * cr - uz * sr;
    const u2x = ux * cr + rx0 * sr, u2y = uy * cr + ry0 * sr, u2z = uz * cr + rz0 * sr;
    ux = u2x;
    uy = u2y;
    uz = u2z;
  }
  // Columns: local x -> f, local y -> u, local z -> r.
  const m00 = fx, m01 = ux, m02 = rx;
  const m10 = fy, m11 = uy, m12 = ry;
  const m20 = fz, m21 = uz, m22 = rz;
  const tr = m00 + m11 + m22;
  if (tr > 0) {
    const k = Math.sqrt(tr + 1) * 2;
    out[3] = 0.25 * k;
    out[0] = (m21 - m12) / k;
    out[1] = (m02 - m20) / k;
    out[2] = (m10 - m01) / k;
  } else if (m00 > m11 && m00 > m22) {
    const k = Math.sqrt(1 + m00 - m11 - m22) * 2;
    out[3] = (m21 - m12) / k;
    out[0] = 0.25 * k;
    out[1] = (m01 + m10) / k;
    out[2] = (m02 + m20) / k;
  } else if (m11 > m22) {
    const k = Math.sqrt(1 + m11 - m00 - m22) * 2;
    out[3] = (m02 - m20) / k;
    out[0] = (m01 + m10) / k;
    out[1] = 0.25 * k;
    out[2] = (m12 + m21) / k;
  } else {
    const k = Math.sqrt(1 + m22 - m00 - m11) * 2;
    out[3] = (m10 - m01) / k;
    out[0] = (m02 + m20) / k;
    out[1] = (m12 + m21) / k;
    out[2] = 0.25 * k;
  }
}

function packQuat(q: ArrayLike<number>): number {
  const b = (v: number) => (Math.round(Math.max(-1, Math.min(1, v)) * 127) & 0xff) >>> 0;
  return (b(q[0]) | (b(q[1]) << 8) | (b(q[2]) << 16) | (b(q[3]) << 24)) >>> 0;
}

/**
 * Pass 2 of a job: each unit's kept rows as keys, a span each `CHUNK_KEYS`
 * of its run, at tolerance level `level` (an index into `KEY_LEVELS`), times
 * from each unit's `base` (seconds of the file). `alloc` is what pass 1
 * counted at that level for each unit: the room its run is given.
 */
export function scanPass2(cols: Columns, n: number, s: LeanSpec, base: Float64Array, alloc: Uint32Array, level: number): Pass2Result {
  const p = prepare(cols, n, s);
  dropHeld(p, s.units);
  const U = p.units;
  if (alloc.length !== U) throw new Error(`lean overlay: pass 2 saw ${U} units where pass 1 saw ${alloc.length}`);
  const offset = new Uint32Array(U + 1);
  const chunkOff = new Uint32Array(U + 1);
  for (let u = 0; u < U; u++) {
    offset[u + 1] = offset[u] + alloc[u];
    chunkOff[u + 1] = chunkOff[u] + Math.ceil(alloc[u] / CHUNK_KEYS);
  }
  const total = offset[U];
  const keysA = new Uint32Array(total * 2);
  const spans = new Float32Array(chunkOff[U] * CHUNK_U32);
  const attitude = s.look !== 'none';
  const keysB = new Uint32Array(attitude ? total : 0);
  const used = new Uint32Array(U);
  const keysP = new Uint32Array(s.people ? total : 0);
  const rowOf = new Int32Array(keysP.length);
  // The rows of the chunk each unit is filling, and a chunk's keys as numbers.
  const pend = new Int32Array(U * CHUNK_KEYS);
  const buf = new Float64Array(CHUNK_KEYS * 4);
  // The attitude: yaw and pitch (radians, as the generic loader reads them) and roll (degrees).
  let yawAt: ((i: number) => number) | null = null;
  let pitchAt: (i: number) => number = () => 0;
  if (s.look === 'vector') {
    const dx = numbers(cols[s.dirX!], n);
    const dy = numbers(cols[s.dirY!], n);
    const dz = numbers(cols[s.dirZ!], n);
    if (dx && dy && dz) {
      const fx = s.axes.flipX ? -1 : 1;
      const fy = s.axes.flipY ? -1 : 1;
      const fz = s.axes.flipZ ? -1 : 1;
      const zUp = s.axes.up === 'z';
      const w = (i: number): [number, number, number] => [
        (dx[i] || 0) * fx,
        zUp ? (dz[i] || 0) * fz : (dy[i] || 0) * fy,
        zUp ? (dy[i] || 0) * fy : (dz[i] || 0) * fz,
      ];
      yawAt = (i) => {
        const [wx, , wz] = w(i);
        return Math.fround(Math.atan2(wx, -wz));
      };
      pitchAt = (i) => {
        const [wx, wy, wz] = w(i);
        return Math.fround(Math.atan2(wy, Math.hypot(wx, wz)));
      };
    }
  } else if (s.look === 'yawPitch') {
    const yc = numbers(cols[s.yaw!], n);
    const pc = s.pitch ? numbers(cols[s.pitch], n) : null;
    if (yc) {
      yawAt = (i) => Math.fround((yc[i] || 0) * s.angleScale);
      if (pc) pitchAt = (i) => Math.fround((pc[i] || 0) * s.angleScale);
    }
  }
  const roll = s.roll ? numbers(cols[s.roll], n) : null;
  const q = [0, 0, 0, 1];
  const { t, x, y, z } = p;
  /** Unit `u`'s chunk that ends before its key `end` (from its run's start): written. */
  const flush = (u: number, end: number) => {
    const c0 = ((end - 1) >> CHUNK_SHIFT) << CHUNK_SHIFT;
    const m = end - c0;
    for (let k = 0; k < m; k++) {
      const i = pend[u * CHUNK_KEYS + k];
      buf[k * 4] = x[i];
      buf[k * 4 + 1] = y[i];
      buf[k * 4 + 2] = z[i];
      buf[k * 4 + 3] = t[i] - base[u];
    }
    encodeChunk(buf, m, keysA, offset[u] + c0, spans, (chunkOff[u] + (c0 >> CHUNK_SHIFT)) * CHUNK_U32);
  };
  const emit = (u: number, _l: number, i: number) => {
    if (used[u] >= alloc[u]) return;
    const k = used[u]++;
    const key = offset[u] + k;
    pend[u * CHUNK_KEYS + (k & (CHUNK_KEYS - 1))] = i;
    if (rowOf.length) rowOf[key] = i;
    if (((k + 1) & (CHUNK_KEYS - 1)) === 0) flush(u, k + 1);
    if (!attitude) return;
    if (yawAt) {
      const rv = roll ? Math.fround(roll[i]) : NaN;
      const rl = (rv * Math.PI) / 180;
      quatOfAttitude(Math.PI - yawAt(i), pitchAt(i) || 0, Number.isFinite(rl) ? rl : 0, q);
    } else {
      q[0] = q[1] = q[2] = 0;
      q[3] = 1;
    }
    // w kept 0 or more: its byte's top bit is the GPU tracks' gap bit (`gpuTracks/store.ts` GAP_BIT); the slerps take the short arc either way.
    if (q[3] < 0) for (let c = 0; c < 4; c++) q[c] = -q[c];
    keysB[key] = packQuat(q);
  };
  const th = new Thinner(U, [level], s.units, p);
  for (let i = 0; i < n; i++) {
    const u = p.unit[i];
    if (u < 0 || !p.own[i]) continue;
    const pr = th.prev[u];
    if (pr >= 0 && t[i] < t[pr]) continue;
    th.push(u, i, emit);
  }
  th.finish(emit);
  for (let u = 0; u < U; u++) if (used[u] & (CHUNK_KEYS - 1)) flush(u, used[u]);
  if (keysP.length) personWords(cols, s, p, yawAt, offset, used, rowOf, keysP);
  return { offset, used, keysA, keysB, keysP, spans, chunkOff };
}
