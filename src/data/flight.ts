/**
 * Flight data per track, as Tacview shows it: what the recording says
 * (IAS, TAS, Mach, AOA, AGL, Throttle, Fuel... - every ACMI 2.2 property
 * with a meaning), and what can be worked out from positions and attitude
 * where it does not say: ground speed, true airspeed, an IAS/CAS estimate
 * from the ISA atmosphere, Mach, vertical speed, course, turn rate and
 * radius, G-load, angle of attack and sideslip, specific energy.
 *
 * Derivatives come from least-squares slopes over a time window, never from
 * one frame to the next: a recording written four times a second differenced
 * sample to sample shows a level turn as a saw of G spikes. The window is a
 * few samples wide and at least half a second each side, cut where the
 * track has a gap, so a respawn is never differentiated.
 *
 * World frame: x east, y up, -z north (as every loader puts it). Positions are
 * divided by the data's units per metre.
 */

import { gameScaleOf, unitsPerMetreOf } from './worldUnits';
import { keptReader, type RowRead } from './packed';
import { sortByKeySteps } from './sortSteps';
import type { Dataset } from '../state/types';
import { markSlicePending, runSlice, shared, sliceLeft, type SliceJob } from './slices';
import { rowsOf } from '../state/lineage';
import { heldRows, positionRows } from './positionRows';

export const G0 = 9.80665;
const R_AIR = 287.053;
const GAMMA = 1.4;
const P0 = 101325;
const T0 = 288.15;
const A0 = Math.sqrt(GAMMA * R_AIR * T0);
const RAD = Math.PI / 180;

// ------------------------------------------------------------------ atmosphere

/** The ISA atmosphere at `h` metres: temperature (K), pressure (Pa), density (kg/m³), speed of sound (m/s). */
export function isa(h: number): { T: number; p: number; rho: number; a: number } {
  const hh = Math.max(-1000, Math.min(32000, h));
  let T: number;
  let p: number;
  if (hh <= 11000) {
    T = T0 - 0.0065 * hh;
    p = P0 * Math.pow(T / T0, 5.25588);
  } else if (hh <= 20000) {
    T = 216.65;
    p = 22632.06 * Math.exp((-(hh - 11000) * G0) / (R_AIR * T));
  } else {
    T = 216.65 + 0.001 * (hh - 20000);
    p = 5474.89 * Math.pow(T / 216.65, -34.1632);
  }
  return { T, p, rho: p / (R_AIR * T), a: Math.sqrt(GAMMA * R_AIR * T) };
}

/** Mach from true airspeed at a height, in the ISA atmosphere. */
export function machOf(tas: number, h: number): number {
  return tas / isa(h).a;
}

/**
 * Calibrated airspeed from true airspeed at a height (ISA, no wind, no
 * instrument error): the pitot's impact pressure, said again at sea level.
 * What an IAS gauge reads, give or take its position error.
 */
export function casOf(tas: number, h: number): number {
  if (!Number.isFinite(tas)) return NaN;
  const { p, a } = isa(h);
  const M = Math.abs(tas) / a;
  // Impact pressure: isentropic below Mach 1, Rayleigh's pitot formula above.
  const qc = M < 1 ? p * (Math.pow(1 + 0.2 * M * M, 3.5) - 1) : p * ((166.92158 * Math.pow(M, 7)) / Math.pow(7 * M * M - 1, 2.5) - 1);
  const r = qc / P0 + 1;
  let cas = A0 * Math.sqrt(5 * (Math.pow(r, 2 / 7) - 1));
  if (cas > A0) {
    // Supersonic at sea level: the Rayleigh form, solved by iteration.
    for (let i = 0; i < 20; i++) cas = A0 * 0.881285 * Math.sqrt(r * Math.pow(1 - 1 / (7 * (cas / A0) ** 2), 2.5));
  }
  return cas;
}

// ------------------------------------------------------------------ derivatives

/**
 * The least-squares slope of `v` over `t` at each sample, from the samples
 * within `half` seconds either side and within the sample's segment
 * (`seg[i]` the same). NaN values are skipped; fewer than two leave NaN.
 *
 * `span`: the shortest time the samples may cover. Two updates 0.03 s apart after a second without any say nothing of
 * the speed (a destroyer read 235 km/h): the nearest samples around are taken in until they cover it.
 *
 * Long runs without a value (a man dead for the rest of the round, whose rows hold no place of their own) are stepped
 * over, not walked: walked at every sample, following one such person stood the page still for twenty seconds.
 */
export function windowSlope(t: ArrayLike<number>, v: ArrayLike<number>, half: number, seg?: ArrayLike<number>, span = 0): Float64Array {
  const n = t.length;
  const out = new Float64Array(n).fill(NaN);
  // The nearest sample with a value at or before each (-1: none), and at or after it (n: none).
  const back = new Int32Array(n);
  const on = new Int32Array(n + 1).fill(n);
  for (let i = 0; i < n; i++) back[i] = Number.isFinite(v[i]) ? i : i ? back[i - 1] : -1;
  for (let i = n - 1; i >= 0; i--) on[i] = Number.isFinite(v[i]) ? i : on[i + 1];
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < n; i++) {
    while (lo < i && (t[i] - t[lo] > half || (seg && seg[lo] !== seg[i]))) lo++;
    if (hi < i) hi = i;
    while (hi + 1 < n && t[hi + 1] - t[i] <= half && (!seg || seg[hi + 1] === seg[i])) hi++;
    let a = lo;
    let b = hi;
    if (span) {
      // From the first to the last sample with a value.
      a = Math.min(b, on[a]);
      b = Math.max(a, back[b]);
      while (t[b] - t[a] < span) {
        const p = a > 0 ? back[a - 1] : -1;
        const q = on[b + 1];
        const before = p >= 0 && (!seg || seg[p] === seg[i]) ? t[i] - t[p] : Infinity;
        const after = q < n && (!seg || seg[q] === seg[i]) ? t[q] - t[i] : Infinity;
        if (before === Infinity && after === Infinity) break;
        if (before < after) a = p;
        else b = q;
      }
      // All there is of the segment, and still too short for a speed.
      if (t[b] - t[a] < span / 4) continue;
    }
    let sn = 0;
    let st = 0;
    let sv = 0;
    for (let j = on[a]; j <= b; j = on[j + 1]) {
      sn++;
      st += t[j];
      sv += v[j];
    }
    if (sn < 2) continue;
    const tm = st / sn;
    const vm = sv / sn;
    let num = 0;
    let den = 0;
    for (let j = on[a]; j <= b; j = on[j + 1]) {
      const dt = t[j] - tm;
      num += dt * (v[j] - vm);
      den += dt * dt;
    }
    if (den > 1e-12) out[i] = num / den;
  }
  return out;
}

/** Segment numbers: a new one wherever the gap to the previous sample exceeds `gap` seconds. */
export function segmentsOf(t: ArrayLike<number>, gap: number): Int32Array {
  const s = new Int32Array(t.length);
  for (let i = 1; i < t.length; i++) s[i] = s[i - 1] + (t[i] - t[i - 1] > gap ? 1 : 0);
  return s;
}

/** Longest gap between two of a track's own places, s, across which a row that is none is placed in between. */
const PLACE_GAP_S = 5;
/** Steps on either side a jump is told from (`splitAtJumps`). */
const JUMP_NEIGHBOURS = 5;
/** Nothing tracked is faster, m/s (a body flung off by a game's physics): such a speed is left out. */
const FASTEST = 3000;
/** Shortest jump, m. */
const JUMP_MIN_M = 5;
/** The same for a ship given in steps of the map's grid (`SHIP_WINDOW_S`): four of them. */
const GRID_JUMP_M = 150;

/**
 * Segments split where the thing was put somewhere else rather than going there (a respawn, a teleport, a late update
 * from out of sight): a step both over 30 m/s and five times faster than most steps before it and most after it. Taken
 * for a move, a respawn across the map read as a few samples at thousands of km/h.
 */
export function splitAtJumps(seg: Int32Array, t: ArrayLike<number>, x: ArrayLike<number>, y: ArrayLike<number>, z: ArrayLike<number>, least = JUMP_MIN_M): Int32Array {
  const n = t.length;
  // Speed of the step into each sample; NaN where there is none.
  const v = new Float64Array(n).fill(NaN);
  const jump: number[] = [];
  const step = new Float64Array(n);
  // From the last place to this one: a row without a place (`gatherTrackSteps`) is stepped over.
  for (let i = 0, p = -1; i < n; i++) {
    if (Number.isNaN(x[i])) continue;
    if (p >= 0 && seg[i] === seg[p] && t[i] > t[p]) {
      step[i] = Math.hypot(x[i] - x[p], y[i] - y[p], z[i] - z[p]);
      v[i] = step[i] / (t[i] - t[p]);
    }
    p = i;
  }
  /** Of the steps next to step `i` on one side: how many are far slower, how many there are. */
  const slower = (i: number, dir: 1 | -1, limit: number): number => {
    let all = 0;
    let slow = 0;
    for (let j = i + dir; all < JUMP_NEIGHBOURS && j > 0 && j < n && Math.abs(j - i) < 40; j += dir) {
      if (Number.isNaN(v[j])) continue;
      all++;
      if (v[j] < limit) slow++;
    }
    return all ? slow / all : -1;
  };
  for (let i = 1; i < n; i++) {
    if (!(v[i] > 30) || step[i] < least) continue;
    const limit = (v[i] - 30) / 5;
    const a = slower(i, -1, limit);
    const b = slower(i, 1, limit);
    if ((a > 0.5 && (b > 0.5 || b < 0)) || (a < 0 && b > 0.5)) jump.push(i);
  }
  if (!jump.length) return seg;
  const out = new Int32Array(n);
  for (let i = 0, j = 0; i < n; i++) {
    while (j < jump.length && jump[j] <= i) j++;
    out[i] = seg[i] + j;
  }
  return out;
}

/**
 * Rows without a place of their own (NaN: a hit taken, a shell's impact), put between the two places round them; at the
 * place before where the thing was put somewhere else after it, and left without one where neither is near in time.
 */
export function fillPlaces(seg: ArrayLike<number>, t: ArrayLike<number>, ...axes: Float64Array[]): void {
  const n = t.length;
  const x = axes[0];
  for (let i = 0; i < n; i++) {
    if (!Number.isNaN(x[i])) continue;
    const a = i - 1;
    let b = i;
    while (b < n && Number.isNaN(x[b])) b++;
    const near = a >= 0 && b < n && t[b] - t[a] <= PLACE_GAP_S;
    if (near)
      for (const v of axes)
        for (let j = i; j < b; j++) v[j] = seg[a] === seg[b] ? v[a] + (v[b] - v[a]) * ((t[j] - t[a]) / (t[b] - t[a])) : v[a];
    i = b;
  }
}

function median(values: number[]): number {
  if (!values.length) return NaN;
  const v = values.slice().sort((a, b) => a - b);
  return v[v.length >> 1];
}

// ------------------------------------------------------------------ attitude

/**
 * Body axes in east-north-up from heading, pitch and roll (radians; heading
 * clockwise from north, pitch nose up, roll right wing down).
 */
export function bodyAxes(heading: number, pitch: number, roll: number): { fwd: [number, number, number]; right: [number, number, number]; up: [number, number, number] } {
  const sh = Math.sin(heading);
  const ch = Math.cos(heading);
  const sp = Math.sin(pitch);
  const cp = Math.cos(pitch);
  const sr = Math.sin(roll);
  const cr = Math.cos(roll);
  const fwd: [number, number, number] = [sh * cp, ch * cp, sp];
  const r0: [number, number, number] = [ch, -sh, 0];
  const u0: [number, number, number] = [-sh * sp, -ch * sp, cp];
  return {
    fwd,
    right: [r0[0] * cr - u0[0] * sr, r0[1] * cr - u0[1] * sr, r0[2] * cr - u0[2] * sr],
    up: [u0[0] * cr + r0[0] * sr, u0[1] * cr + r0[1] * sr, u0[2] * cr + r0[2] * sr],
  };
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Angle of attack and sideslip (radians) of an ENU velocity against the body axes. */
export function aeroAngles(v: [number, number, number], axes: ReturnType<typeof bodyAxes>): { aoa: number; aos: number } {
  const u = dot(v, axes.fwd);
  const side = dot(v, axes.right);
  const w = -dot(v, axes.up);
  const speed = Math.hypot(v[0], v[1], v[2]);
  if (speed < 1e-3) return { aoa: NaN, aos: NaN };
  return { aoa: Math.atan2(w, u), aos: Math.asin(Math.max(-1, Math.min(1, side / speed))) };
}

/**
 * Load factor from an ENU acceleration: the specific force (acceleration
 * less gravity) along the body's up axis, in g; without attitude, the part
 * of it square to the velocity (a coordinated turn's load).
 */
export function loadFactor(a: [number, number, number], up: [number, number, number] | null, v: [number, number, number]): number {
  const f: [number, number, number] = [a[0], a[1], a[2] + G0];
  if (up) return dot(f, up) / G0;
  const s = Math.hypot(v[0], v[1], v[2]);
  if (s < 1) return Math.hypot(f[0], f[1], f[2]) / G0;
  const along = dot(f, v) / s;
  return Math.sqrt(Math.max(0, dot(f, f) - along * along)) / G0;
}

// ------------------------------------------------------------------ parameters

/** How a value is measured, which says how it is shown. */
export type ParamKind = 'altitude' | 'distance' | 'speed' | 'vspeed' | 'angle' | 'heading' | 'rate' | 'g' | 'mach' | 'ratio' | 'mass' | 'massFlow' | 'volume' | 'rpm' | 'number' | 'flag';

export interface ParamDef {
  id: string;
  kind: ParamKind;
  /** The Tacview/table columns that carry it, first match wins (case-insensitive, exact). */
  columns?: string[];
  /** Summed over every column whose name matches (fuel tanks). */
  sumColumns?: RegExp;
  /** Worked out when no column carries it. */
  derived?: boolean;
  /** Worked out by an estimate rather than measured (shown with a "~"). */
  estimate?: boolean;
}

/**
 * Every value a track can show, in the order a full readout lists them:
 * Tacview's telemetry window, its ACMI 2.2 properties with a flight meaning,
 * and what is derived when the recording does not say.
 */
export const PARAMS: ParamDef[] = [
  { id: 'alt', kind: 'altitude', derived: true },
  { id: 'agl', kind: 'altitude', columns: ['AGL'], derived: true },
  { id: 'tas', kind: 'speed', columns: ['TAS', 'speed'], derived: true },
  { id: 'ias', kind: 'speed', columns: ['IAS', 'CAS'], derived: true, estimate: true },
  { id: 'cas', kind: 'speed', columns: ['CAS', 'IAS'], derived: true, estimate: true },
  { id: 'gs', kind: 'speed', derived: true },
  { id: 'mach', kind: 'mach', columns: ['Mach'], derived: true },
  { id: 'vs', kind: 'vspeed', derived: true },
  { id: 'heading', kind: 'heading', columns: ['HDG', 'Heading'], derived: true },
  { id: 'hdm', kind: 'heading', columns: ['HDM'] },
  { id: 'course', kind: 'heading', derived: true },
  { id: 'pitch', kind: 'angle', columns: ['Pitch'], derived: true },
  { id: 'roll', kind: 'angle', columns: ['Roll'] },
  { id: 'aoa', kind: 'angle', columns: ['AOA'], derived: true },
  { id: 'aos', kind: 'angle', columns: ['AOS'], derived: true },
  { id: 'g', kind: 'g', columns: ['VerticalGForce'], derived: true },
  { id: 'gLong', kind: 'g', columns: ['LongitudinalGForce'], derived: true },
  { id: 'gLat', kind: 'g', columns: ['LateralGForce'] },
  { id: 'turnRate', kind: 'rate', derived: true },
  { id: 'turnRadius', kind: 'distance', derived: true },
  { id: 'energy', kind: 'altitude', derived: true },
  { id: 'energyRate', kind: 'vspeed', derived: true },
  { id: 'throttle', kind: 'ratio', columns: ['Throttle'] },
  { id: 'throttle2', kind: 'ratio', columns: ['Throttle2'] },
  { id: 'afterburner', kind: 'ratio', columns: ['Afterburner'] },
  { id: 'rpm', kind: 'rpm', columns: ['EngineRPM', 'rpm'] },
  { id: 'rpm2', kind: 'rpm', columns: ['EngineRPM2'] },
  { id: 'rotor', kind: 'ratio', columns: ['NR'] },
  { id: 'fuel', kind: 'mass', sumColumns: /^FuelWeight\d?$/i },
  { id: 'fuelVolume', kind: 'volume', sumColumns: /^FuelVolume\d?$/i },
  { id: 'fuelFlow', kind: 'massFlow', sumColumns: /^FuelFlowWeight\d?$/i },
  { id: 'airbrakes', kind: 'ratio', columns: ['AirBrakes'] },
  { id: 'flaps', kind: 'ratio', columns: ['Flaps'] },
  { id: 'gear', kind: 'ratio', columns: ['LandingGear'] },
  { id: 'tailhook', kind: 'ratio', columns: ['Tailhook'] },
  { id: 'onGround', kind: 'flag', columns: ['OnGround'] },
  { id: 'health', kind: 'ratio', columns: ['Health'] },
  { id: 'alive', kind: 'flag', columns: ['alive'] },
  { id: 'radarMode', kind: 'number', columns: ['RadarMode'] },
  { id: 'radarRange', kind: 'distance', columns: ['RadarRange'] },
  { id: 'lockRange', kind: 'distance', columns: ['LockedTargetRange'] },
  { id: 'qnh', kind: 'number', columns: ['QNH', 'AltimeterSetting'] },
  { id: 'windSpeed', kind: 'speed', columns: ['WindSpeed'] },
  { id: 'windDir', kind: 'heading', columns: ['WindDirection'] },
  { id: 'heartRate', kind: 'number', columns: ['HeartRate'] },
];

export const PARAM_BY_ID: Record<string, ParamDef> = Object.fromEntries(PARAMS.map((p) => [p.id, p]));

/** A parameter's kind in this data: health is a share (Tacview, 0..1) or points (Dota 912, a player's 100), by its column. */
export function paramKindIn(d: Pick<Dataset, 'attrs'> | null, id: string): ParamKind {
  const kind = PARAM_BY_ID[id].kind;
  if (id !== 'health' || !d) return kind;
  const col = d.attrs.find((a) => a.kind === 'number' && /^health$/i.test(a.name.trim()));
  return col && col.max > 1.5 ? 'number' : kind;
}

/** Columns a parameter reads, so the "other columns" list does not show them twice. */
export function paramColumnNames(): Set<string> {
  const s = new Set<string>();
  for (const p of PARAMS) for (const c of p.columns ?? []) s.add(c.toLowerCase());
  return s;
}

/** Where a series' value comes from: the recording, worked out exactly, or an estimate. */
export type Source = 'data' | 'derived' | 'estimate';

export interface FlightSeries {
  person: number;
  /** Dataset rows, in time order. */
  rows: Uint32Array;
  time: Float64Array;
  /** World position, metres. */
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  values: Record<string, Float64Array>;
  source: Record<string, Source>;
  /** -1 where the recording counts roll left-wing-down positive (found from its turns), else 1. */
  rollSign?: number;
}

// ------------------------------------------------------------------ per-person rows

const rowIndexCache = new WeakMap<Dataset, { start: Uint32Array; rows: Uint32Array }>();

/** Each person's rows, in time order (the dataset's own order), as one CSR index. */
export function personRows(d: Dataset): { start: Uint32Array; rows: Uint32Array } | null {
  const g = personRowsSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** Rows a step of `personRowsSteps` goes through: well under a millisecond. */
const ROWS_STEP = 1 << 17;

type PersonRows = { start: Uint32Array; rows: Uint32Array };
const rowIndexJobs = new WeakMap<Dataset, Generator<void, PersonRows, void>>();

/** `personRows` in steps of `ROWS_STEP` rows (and a person's sort each), for work spread over frames. */
export function* personRowsSteps(d: Dataset): Generator<void, PersonRows | null, void> {
  const pid = d.personId;
  return pid ? yield* shared(rowIndexCache, rowIndexJobs, rowsOf(d), () => makeRows(d, pid)) : null;
}

function* makeRows(d: Dataset, pid: NonNullable<Dataset['personId']>): Generator<void, PersonRows, void> {
  const persons = Math.max(d.personLabels.length, 1);
  const start = new Uint32Array(persons + 1);
  for (let i = 0; i < d.count; i++) {
    if ((i & (ROWS_STEP - 1)) === ROWS_STEP - 1) yield;
    start[pid[i] + 1]++;
  }
  for (let p = 0; p < persons; p++) start[p + 1] += start[p];
  const fill = start.slice(0, persons);
  const rows = new Uint32Array(d.count);
  // Rows are stored in time order; a dataset that is not (timeSorted false) gets each person's sorted below.
  for (let i = 0; i < d.count; i++) {
    if ((i & (ROWS_STEP - 1)) === ROWS_STEP - 1) yield;
    rows[fill[pid[i]]++] = i;
  }
  if (!d.timeSorted && d.time) {
    const time = d.time;
    for (let p = 0; p < persons; p++) {
      yield;
      // A slice at a time: one person can be millions of rows.
      yield* sortByKeySteps(rows.subarray(start[p], start[p + 1]), time);
    }
  }
  return { start, rows };
}

/** Units of the data in a metre (see replayData.unitsPerMetre; repeated so this module stands alone). */
function unitsPerMetre(d: Dataset): number {
  return unitsPerMetreOf(d);
}

/** Reads a numeric attribute by any of `names`, case-insensitive; held for the dataset's life, so by row. */
function numericAttr(d: Dataset, names: string[]): RowRead | null {
  for (const n of names) {
    const a = d.attrs.find((x) => x.kind === 'number' && x.name.trim().toLowerCase() === n.toLowerCase());
    if (a) return keptReader(a);
  }
  return null;
}

const seriesCache = new WeakMap<Dataset, Map<string, FlightSeries | null>>();

/**
 * One track's flight data over the session (`session` -1: all of it), worked
 * out once and kept with the dataset.
 */
export function flightSeries(d: Dataset, person: number, session = -1): FlightSeries | null {
  let cache = seriesCache.get(d);
  if (!cache) seriesCache.set(d, (cache = new Map()));
  const key = `${person}|${session}`;
  if (cache.has(key)) return cache.get(key)!;
  const s = computeSeries(d, person, session);
  cache.set(key, s);
  return s;
}

/** Whether a track's series is worked out already. */
export function flightSeriesReady(d: Dataset, person: number, session = -1): boolean {
  return !!seriesCache.get(d)?.has(`${person}|${session}`);
}

/**
 * What working out a track's series needs from the dataset, gathered on the
 * main thread (`gatherTrackSteps`, a slice at a time) so the work
 * itself (`deriveSeries`, tens of milliseconds for a long track) can go to a
 * worker.
 */
export interface TrackInput {
  person: number;
  rows: Uint32Array;
  time: Float64Array;
  /** World position, metres. */
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  /** The recording's own values by parameter (columns, summed columns), where it has any. */
  values: Record<string, Float64Array>;
  /** An Altitude column's values: the recording's own height above sea level. */
  altitude: Float64Array | null;
  /** The look yaw and pitch as stored (radians), where the data has them. */
  yaw: Float64Array | null;
  pitch: Float64Array | null;
  /** A game that shows other speeds and distances than its world's (`gameScaleOf`). */
  scale?: { speed: number; length: number } | null;
  /** Half the time its speeds are taken over, s, where the default is too short (`SHIP_WINDOW_S`). */
  window?: number;
}

/** A dataset's columns behind each parameter, found once (names compared case-insensitively). */
const paramColumns = new WeakMap<Dataset, { id: string; cols: RowRead[]; sum: boolean }[]>();

function columnsOf(d: Dataset): { id: string; cols: RowRead[]; sum: boolean }[] {
  let out = paramColumns.get(d);
  if (out) return out;
  out = [];
  for (const p of PARAMS) {
    if (p.columns) {
      const col = numericAttr(d, p.columns);
      if (col) out.push({ id: p.id, cols: [col], sum: false });
    } else if (p.sumColumns) {
      const cols = d.attrs.filter((a) => a.kind === 'number' && p.sumColumns!.test(a.name.trim())).map(keptReader);
      if (cols.length) out.push({ id: p.id, cols, sum: true });
    }
  }
  paramColumns.set(d, out);
  return out;
}

/**
 * Rows a gathering step goes through before it yields (`gatherTrackSteps`). A player's rows lie spread over a load's
 * columns: at 43 War Thunder battles (18M rows) a step of 16,384 of them took 13-14 ms in the frame after a jump in
 * time; a quarter of that is a few milliseconds.
 */
export const GATHER_STEP = 4096;

/**
 * World of Warships gives a ship out of sight in steps of its map's grid (2.4 units, 37 m of its hull), one or two a
 * second: over half a second a ship at 30 kt read 190. A ship changes speed over many seconds, so its speeds are taken
 * over this long to either side; its aircraft and torpedoes keep the short window.
 */
const SHIP_WINDOW_S = 2.5;

/** Whether a row is an aircraft's or a torpedo's that a ship sent out (`data/unitTracks.ts`). */
function ofUnit(d: Dataset, row: number): boolean {
  const a = d.attrs.find((x) => x.kind === 'category' && x.name === 'unitKind');
  return !!a?.categories && (a.categories[keptReader(a)(row)] ?? '').trim() !== '';
}

/** A track's samples and the recording's values at them (`TrackInput`); null without any. */
export function gatherTrack(d: Dataset, idx: { start: Uint32Array; rows: Uint32Array }, person: number, session: number): TrackInput | null {
  const g = gatherTrackSteps(d, idx, person, session);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/**
 * `gatherTrack` a step at a time: a long track (tens of thousands of samples, a dozen columns) gathered whole was
 * one step of 5-7 ms in the frame that first labelled it, the labels' lookups waiting on it.
 */
export function* gatherTrackSteps(
  d: Dataset,
  idx: { start: Uint32Array; rows: Uint32Array },
  person: number,
  session: number,
): Generator<void, TrackInput | null, void> {
  const time = d.time;
  if (!time || person < 0 || person + 1 >= idx.start.length) return null;
  const all = idx.rows.subarray(idx.start[person], idx.start[person + 1]);
  const sid = session >= 0 && d.sessionId ? d.sessionId : null;
  // One sample per instant: an event row at a sample's time repeats its position, or is somewhere else (a shell's
  // impact stands on its shooter's rows): the position row is the one kept.
  const { own, ids } = positionRows(d);
  const held = heldRows(d);
  const placed = (r: number) => (!own || !ids || own[ids(r)] === 1) && !held?.(r);
  const keep = new Uint32Array(all.length);
  let n = 0;
  for (let k = 0; k < all.length; k++) {
    // Counted over every row read, the rows skipped too: a person's rows of other matches skipped without a
    // step held the page 134 ms at 100 million rows (capacity benchmark 2026-12-13).
    if ((k & (GATHER_STEP - 1)) === GATHER_STEP - 1) yield;
    const r = all[k];
    if (sid && sid[r] !== session) continue;
    if (n && time[keep[n - 1]] === time[r]) {
      if (own && !placed(keep[n - 1]) && placed(r)) keep[n - 1] = r;
      continue;
    }
    keep[n++] = r;
  }
  if (n === 0) return null;
  // Its own buffer: handed to the worker.
  const rows = keep.slice(0, n);
  const k = unitsPerMetre(d);
  const times = new Float64Array(n);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const z = new Float64Array(n);
  const py = d.pyTrue ?? d.py;
  // Rows that are not places of its own.
  const gaps: number[] = [];
  for (let i = 0; i < n; i++) {
    const r = rows[i];
    times[i] = time[r];
    if ((own || held) && !placed(r)) gaps.push(i);
    x[i] = d.px[r] / k;
    // As recorded, not as drawn on the level's ground (`Dataset.pyTrue`).
    y[i] = py[r] / k;
    z[i] = d.pz[r] / k;
    if ((i & (GATHER_STEP - 1)) === GATHER_STEP - 1) yield;
  }
  // Between the two places round them (`fillPlaces`); a ship that was only ever heard firing has none. A table that
  // holds no places at all but where things were fired keeps those.
  if (gaps.length < n || own?.includes(1)) for (const i of gaps) x[i] = y[i] = z[i] = NaN;
  function* fromColumn(col: RowRead): Generator<void, Float64Array, void> {
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      out[i] = col(rows[i]);
      if ((i & (GATHER_STEP - 1)) === GATHER_STEP - 1) yield;
    }
    return out;
  }
  const hasValues = (a: Float64Array) => a.some((v) => Number.isFinite(v));
  const values: Record<string, Float64Array> = {};
  for (const { id, cols, sum } of columnsOf(d)) {
    let v: Float64Array;
    if (!sum) v = yield* fromColumn(cols[0]);
    else {
      v = new Float64Array(n).fill(NaN);
      for (const read of cols) {
        for (let i = 0; i < n; i++) {
          const x0 = read(rows[i]);
          if (Number.isFinite(x0)) v[i] = (Number.isFinite(v[i]) ? v[i] : 0) + x0;
          if ((i & (GATHER_STEP - 1)) === GATHER_STEP - 1) yield;
        }
      }
    }
    if (hasValues(v)) values[id] = v;
    yield;
  }
  const altCol = numericAttr(d, ['Altitude']);
  return {
    person,
    rows,
    time: times,
    x,
    y,
    z,
    values,
    altitude: altCol ? yield* fromColumn(altCol) : null,
    yaw: d.yaw ? yield* fromColumn((r) => d.yaw![r]) : null,
    pitch: d.pitch ? yield* fromColumn((r) => d.pitch![r]) : null,
    scale: gameScaleOf(d),
    window: gameScaleOf(d) && !ofUnit(d, rows[0]) ? SHIP_WINDOW_S : undefined,
  };
}

function computeSeries(d: Dataset, person: number, session: number): FlightSeries | null {
  const idx = personRows(d);
  const input = idx ? gatherTrack(d, idx, person, session) : null;
  return input ? deriveSeries(input) : null;
}

// ------------------------------------------------------------------ off the main thread

/**
 * Series for what is on screen come from a worker (`flightWorker.ts`): a jump
 * to a new moment brings dozens of tracks on screen at once, each up to tens
 * of milliseconds to work out, and worked out in the frame they held it for
 * a quarter of a second. The main thread only gathers each track's samples,
 * within the frame's share of time (`data/slices.ts`). Without workers
 * (tests, tools) they are worked out where asked.
 */
let worker: Worker | null | undefined;
const asked = new WeakMap<Dataset, Set<string>>();
const queue: { d: Dataset; person: number; session: number; key: string }[] = [];
const replies = new Map<number, { d: Dataset; key: string }>();
let nextAsk = 1;
let gatherJob: SliceJob<void> | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;

function seriesWorker(): Worker | null {
  if (worker === undefined) {
    try {
      worker = typeof Worker === 'undefined' ? null : new Worker(new URL('./flightWorker.ts', import.meta.url), { type: 'module' });
      worker?.addEventListener('message', (e: MessageEvent<{ id: number; series: FlightSeries | null }>) => {
        const job = replies.get(e.data.id);
        if (!job) return;
        replies.delete(e.data.id);
        settle(job.d, job.key, e.data.series);
        markSlicePending();
      });
      worker?.addEventListener('error', () => {
        // A worker that cannot start (a blocked module): what it was asked is worked out here.
        worker?.terminate();
        worker = null;
        for (const job of replies.values()) settle(job.d, job.key, computeSeries(job.d, ...parseKey(job.key)));
        replies.clear();
      });
    } catch {
      worker = null;
    }
  }
  return worker;
}

const parseKey = (key: string): [number, number] => {
  const [p, s] = key.split('|');
  return [Number(p), Number(s)];
};

function settle(d: Dataset, key: string, s: FlightSeries | null): void {
  asked.get(d)?.delete(key);
  let cache = seriesCache.get(d);
  if (!cache) seriesCache.set(d, (cache = new Map()));
  // Worked out here meanwhile (a panel asked for it at once): that one stays.
  if (!cache.has(key)) cache.set(key, s);
}

/** Gathers the queued tracks, a step each, and hands them to the worker. */
function* gatherSteps(): SliceJob<void> {
  for (;;) {
    const job = queue.shift();
    if (!job) return;
    const { d, person, session, key } = job;
    if (seriesCache.get(d)?.has(key)) continue;
    const idx = yield* personRowsSteps(d);
    yield;
    const input = idx ? yield* gatherTrackSteps(d, idx, person, session) : null;
    const w = input ? seriesWorker() : null;
    if (!input || !w) {
      settle(d, key, input ? deriveSeries(input) : null);
      yield;
      continue;
    }
    const id = nextAsk++;
    replies.set(id, { d, key });
    const buffers = new Set<ArrayBuffer>([input.rows.buffer, input.time.buffer, input.x.buffer, input.y.buffer, input.z.buffer] as ArrayBuffer[]);
    for (const v of [...Object.values(input.values), input.altitude, input.yaw, input.pitch]) if (v) buffers.add(v.buffer as ArrayBuffer);
    w.postMessage({ id, input }, [...buffers]);
    yield;
  }
}

function pump(): void {
  if (!queue.length && !gatherJob) return;
  if (sliceLeft() > 0) {
    gatherJob ??= gatherSteps();
    if (runSlice(gatherJob)) gatherJob = null;
  }
  if (queue.length || gatherJob) {
    markSlicePending();
    // Asked again by the next frame's labels; this keeps it going when nothing asks.
    retry ??= setTimeout(() => {
      retry = null;
      pump();
    }, 50);
  }
}

/**
 * Asks for a track's series without waiting for it: gathered within the
 * frame's share of time, worked out in the worker, kept with the dataset.
 */
export function requestFlightSeries(d: Dataset, person: number, session = -1): void {
  const key = `${person}|${session}`;
  if (seriesCache.get(d)?.has(key)) return;
  let mine = asked.get(d);
  if (!mine) asked.set(d, (mine = new Set()));
  if (!mine.has(key)) {
    mine.add(key);
    queue.push({ d, person, session, key });
  }
  pump();
}

/**
 * A track's series for drawing this frame: at once when it is worked out
 * already, else null now and asked for (`requestFlightSeries`), there a few
 * frames later.
 */
export function flightSeriesSoon(d: Dataset, person: number, session = -1): FlightSeries | null {
  const key = `${person}|${session}`;
  const hit = seriesCache.get(d)?.get(key);
  if (hit !== undefined) return hit;
  requestFlightSeries(d, person, session);
  return seriesCache.get(d)?.get(key) ?? null;
}

/** Works a track's series out from its gathered samples (`gatherTrack`): on the main thread or in the worker. */
export function deriveSeries(inp: TrackInput): FlightSeries {
  const { person, rows, time, x, y, z } = inp;
  const n = time.length;
  const values: Record<string, Float64Array> = { ...inp.values };
  const source: Record<string, Source> = {};
  for (const id of Object.keys(values)) source[id] = 'data';

  const gaps: number[] = [];
  for (let i = 1; i < n; i++) gaps.push(time[i] - time[i - 1]);
  const md = median(gaps.filter((g) => g > 0)) || 1;
  const seg = splitAtJumps(segmentsOf(time, Math.max(5, md * 8)), time, x, y, z, inp.window ? GRID_JUMP_M : undefined);
  fillPlaces(seg, time, x, y, z);

  // ---- kinematics, in east-north-up metres
  const E = x;
  const N = new Float64Array(n);
  for (let i = 0; i < n; i++) N[i] = -z[i];
  const U = y;
  const hv = Math.max(0.5, md * 2.01, inp.window ?? 0);
  const ha = Math.max(0.75, md * 3.01, inp.window ?? 0);
  const vE = windowSlope(time, E, hv, seg, hv / 2);
  const vN = windowSlope(time, N, hv, seg, hv / 2);
  const vU = windowSlope(time, U, hv, seg, hv / 2);
  const aE = windowSlope(time, vE, ha, seg, ha / 2);
  const aN = windowSlope(time, vN, ha, seg, ha / 2);
  const aU = windowSlope(time, vU, ha, seg, ha / 2);

  const put = (id: string, v: Float64Array, src: Source) => {
    if (values[id]) return;
    values[id] = v;
    source[id] = src;
  };
  const arr = () => new Float64Array(n).fill(NaN);

  const alt = new Float64Array(n);
  for (let i = 0; i < n; i++) alt[i] = U[i];
  // An Altitude column is the recording's own height above sea level.
  put('alt', inp.altitude ?? alt, inp.altitude ? 'data' : 'derived');

  const gs = arr();
  const speed3 = arr();
  const vs = arr();
  const course = arr();
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(vE[i]) || Math.hypot(vE[i], vN[i], vU[i]) > FASTEST) continue;
    gs[i] = Math.hypot(vE[i], vN[i]);
    speed3[i] = Math.hypot(vE[i], vN[i], vU[i]);
    vs[i] = vU[i];
    course[i] = gs[i] > 0.5 ? ((Math.atan2(vE[i], vN[i]) / RAD) + 360) % 360 : NaN;
  }
  put('gs', gs, 'derived');
  put('vs', vs, 'derived');
  put('course', course, 'derived');
  // Without wind, true airspeed is the speed over the ground in three dimensions;
  // where a recorded speed has gaps (a ship, a moment unrecorded), that fills them.
  put('tas', speed3, 'derived');
  if (values.tas !== speed3) for (let i = 0; i < n; i++) if (!Number.isFinite(values.tas[i])) values.tas[i] = speed3[i];
  const tas = values.tas;
  const altV = values.alt;

  const mach = arr();
  const cas = arr();
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(tas[i])) continue;
    mach[i] = machOf(tas[i], altV[i]);
    cas[i] = casOf(tas[i], altV[i]);
  }
  put('mach', mach, 'derived');
  put('ias', cas, 'estimate');
  put('cas', cas, 'estimate');

  // ---- attitude: heading from the column or the look yaw, pitch likewise, roll only from a column
  const yawRad = inp.yaw;
  const headingDeg = values.heading ?? (yawRad ? (() => {
    const h = new Float64Array(n);
    for (let i = 0; i < n; i++) h[i] = (((yawRad[i] / RAD) % 360) + 360) % 360;
    return h;
  })() : null);
  if (headingDeg) put('heading', headingDeg, 'data');
  else put('heading', course, 'derived');
  const pitchRad = inp.pitch;
  const pitchDeg = values.pitch ?? (pitchRad ? (() => {
    const p = new Float64Array(n);
    for (let i = 0; i < n; i++) p[i] = pitchRad[i] / RAD;
    return p;
  })() : null);
  if (pitchDeg) put('pitch', pitchDeg, 'data');
  else {
    const fp = arr();
    for (let i = 0; i < n; i++) if (gs[i] > 0.5) fp[i] = Math.atan2(vU[i], gs[i]) / RAD;
    put('pitch', fp, 'derived');
  }
  const rollDeg = values.roll ?? null;
  const attitude = !!headingDeg && !!pitchDeg && !!rollDeg;
  // Which way the recording counts roll. Sources disagree (one game's
  // right-wing-down is another's left), and a wrong sign turns a 4 g turn
  // into a negative-g one. In a turn the lift points into it, so the sign
  // whose up axis agrees with the load square to the velocity is the one.
  let rollSign = 1;
  if (attitude) {
    const miss = [0, 0];
    for (let i = 0; i < n; i++) {
      const r = rollDeg![i];
      if (!Number.isFinite(r) || Math.abs(r) < 15 || Math.abs(r) > 165 || !Number.isFinite(aE[i])) continue;
      const v: [number, number, number] = [vE[i], vN[i], vU[i]];
      if (Math.hypot(v[0], v[1], v[2]) < 30) continue;
      const a: [number, number, number] = [aE[i], aN[i], aU[i]];
      const perp = loadFactor(a, null, v);
      for (const k of [0, 1]) {
        const axes = bodyAxes(headingDeg![i] * RAD, pitchDeg![i] * RAD, (k ? -r : r) * RAD);
        miss[k] += Math.abs(loadFactor(a, axes.up, v) - perp);
      }
    }
    if (miss[1] < miss[0] * 0.8) rollSign = -1;
  }

  const turnRate = arr();
  const turnRadius = arr();
  const g = arr();
  const gLong = arr();
  const aoa = arr();
  const aos = arr();
  const energy = arr();
  // Faster than any aircraft turns: a jump in the recording (a correction, a respawn), not flight.
  const IMPLAUSIBLE = 25 * G0;
  for (let i = 0; i < n; i++) {
    const v: [number, number, number] = [vE[i], vN[i], vU[i]];
    const a: [number, number, number] = [aE[i], aN[i], aU[i]];
    if (Number.isFinite(tas[i]) && Number.isFinite(altV[i])) energy[i] = altV[i] + (tas[i] * tas[i]) / (2 * G0);
    if (!Number.isFinite(v[0]) || !Number.isFinite(a[0])) continue;
    if (Math.hypot(a[0], a[1], a[2]) > IMPLAUSIBLE) continue;
    const h2 = v[0] * v[0] + v[1] * v[1];
    if (h2 > 1) turnRate[i] = ((v[1] * a[0] - v[0] * a[1]) / h2) / RAD;
    const s = Math.hypot(v[0], v[1], v[2]);
    if (s > 1) {
      const along = dot(a, v) / s;
      gLong[i] = (along + (G0 * v[2]) / s) / G0;
      const perp = Math.sqrt(Math.max(0, dot(a, a) - along * along));
      if (perp > 0.05) turnRadius[i] = (s * s) / perp;
    }
    let up: [number, number, number] | null = null;
    if (attitude && Number.isFinite(rollDeg![i]) && Number.isFinite(headingDeg![i]) && Number.isFinite(pitchDeg![i])) {
      const axes = bodyAxes(headingDeg![i] * RAD, pitchDeg![i] * RAD, rollSign * rollDeg![i] * RAD);
      up = axes.up;
      if (s > 5) {
        const ang = aeroAngles(v, axes);
        aoa[i] = ang.aoa / RAD;
        aos[i] = ang.aos / RAD;
      }
    }
    g[i] = loadFactor(a, up, v);
  }
  put('turnRate', turnRate, 'derived');
  put('turnRadius', turnRadius, 'derived');
  put('g', g, attitude ? 'derived' : 'estimate');
  put('gLong', gLong, 'derived');
  if (attitude) {
    put('aoa', aoa, 'derived');
    put('aos', aos, 'derived');
  }
  put('energy', energy, 'derived');
  put('energyRate', windowSlope(time, energy, ha, seg), 'derived');
  if (inp.scale) {
    const by = (id: string, f: number) => {
      const v = values[id];
      if (v && source[id] === 'derived') for (let i = 0; i < n; i++) v[i] *= f;
    };
    for (const id of ['gs', 'tas', 'vs']) by(id, inp.scale.speed);
    by('turnRadius', inp.scale.length);
  }
  return { person, rows, time, x, y, z, values, source, rollSign };
}

/** The last sample at or before `time`; -1 before the first. */
export function sampleIndex(s: FlightSeries, time: number): number {
  const t = s.time;
  if (!t.length || time < t[0]) return -1;
  let lo = 0;
  let hi = t.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (t[mid] <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * A value at `time`, linearly between the samples either side (a heading
 * the short way round); the last sample's value past the end, within `hold`
 * seconds. NaN where the series has none.
 */
export function valueAt(s: FlightSeries, id: string, time: number, hold = 2): number {
  const v = s.values[id];
  if (!v) return NaN;
  const i = sampleIndex(s, time);
  if (i < 0) return NaN;
  if (i + 1 >= s.time.length) return time - s.time[i] <= hold ? v[i] : NaN;
  const t0 = s.time[i];
  const t1 = s.time[i + 1];
  const a = v[i];
  const b = v[i + 1];
  if (!Number.isFinite(b) || t1 - t0 > 10) return time - t0 <= hold ? a : NaN;
  if (!Number.isFinite(a)) return b;
  const f = t1 > t0 ? (time - t0) / (t1 - t0) : 0;
  if (PARAM_BY_ID[id]?.kind === 'heading') {
    let dd = b - a;
    if (dd > 180) dd -= 360;
    if (dd < -180) dd += 360;
    return (((a + dd * f) % 360) + 360) % 360;
  }
  return a + (b - a) * f;
}

/** The parameters a series has values for, in PARAMS order. */
export function available(s: FlightSeries): string[] {
  return PARAMS.filter((p) => s.values[p.id] && s.values[p.id].some((v) => Number.isFinite(v))).map((p) => p.id);
}
