/**
 * Each gun of a unit with several (a ship's turrets), from the data's rows per gun: where each one points at any
 * time and when each one fired. World of Warships' converter (heat3d-wows 0.11) writes, on the ship's own rows:
 *
 *   `turret` rows   `weapon` (`main_gun`, `secondary_gun`), `gunId` (the game's gun index within that weapon,
 *                   0-based), `gun` (the model pack's turret number N; main guns gunId + 1), `turretYaw` (radians
 *                   from the turret's rest direction, right positive: an after turret's rest faces aft) and
 *                   `turretPitch` (radians, up positive); keyframes, linear between two of the same gun
 *   `gunfire` rows  `weapon`, `gunId`, `gun` of a gun that fired
 *
 * A figure's turrets (`Joint.mount`, from the pack's `turret.N` nodes and their extras `weapon` / `gunId`) are
 * matched to those guns by `mountKey`: the weapon and gun index where the pack names them, else (an older pack)
 * a main gun g is `turret.(g + 1)`. Each turret is then drawn with its own yaw and elevation (`replay.ts`,
 * `InstanceBatches.add` with a part of the mesh), and a gun that fired flashes at its muzzle (`render/weapons.ts`).
 */

import type { AttributeColumn, Dataset } from '../state/types';
import type { Frame3, Rgb } from '../race/geometry';
import type { Joint, Template } from './kit';
import { NO_PITCH, NO_PITCH_BELOW, type FigureMesh, type InstanceBatches } from './instances';
import type { SkinRef } from './skinLayout';
import { columnsPending, columnsRead } from '../data/columnWant';
import { matchIdsOf, matchOfRow } from '../data/matchRows';
import { markSlicePending, runSlice, sliceLeft, type SliceJob } from '../data/slices';
import { rowReader } from '../data/packed';

/** The columns the guns are read from (`columnWant.ts`: a load may leave them in the files until asked for). */
export const MOUNT_COLUMNS: readonly string[] = ['gunId', 'weapon', 'turretYaw', 'turretPitch', 'event'];

/** A gun's key: its weapon's base plus its gun index. */
export const MAIN_GUN = 0;
export const SECONDARY_GUN = 1000;
/** No gun: a turret the data says nothing of. */
export const NO_MOUNT = -1;

/** A weapon word as a key base; -1 for a weapon that is no gun. */
export function weaponBase(w: string | undefined | null): number {
  const s = (w ?? '').trim().toLowerCase();
  if (s === 'main_gun') return MAIN_GUN;
  if (s === 'secondary_gun') return SECONDARY_GUN;
  return -1;
}

/** A gun's key from its weapon and gun index; `NO_MOUNT` for none. */
export function gunKey(weapon: string | undefined | null, gunId: number): number {
  const b = weaponBase(weapon);
  return b >= 0 && Number.isInteger(gunId) && gunId >= 0 && gunId < 1000 ? b + gunId : NO_MOUNT;
}

/**
 * The turrets of a figure that turn on their own (a ship's): its yaw joints that stand on no other turret, in joint
 * order. A turret on a turret (a cupola) turns with the one under it. Part 0 of a mesh is everything else (the hull,
 * a gun on the hull, propellers): part k + 1 is `turretParts(t)[k]` with the guns on it (`meshOf` in instances.ts).
 */
export function turretParts(joints: readonly Joint[] | undefined): number[] {
  const out: number[] = [];
  if (!joints) return out;
  for (let j = 0; j < joints.length; j++) {
    const x = joints[j];
    if (x.kind === 'yaw' && !(x.parent >= 0 && joints[x.parent]?.kind === 'yaw')) out.push(j);
  }
  return out;
}

/** The part (0: the hull) each joint moves with: its turret's part + 1, or 0. Per joint index. */
export function partOfJoints(joints: readonly Joint[] | undefined): Int32Array {
  const n = joints?.length ?? 0;
  const out = new Int32Array(n);
  if (!joints) return out;
  const parts = turretParts(joints);
  const carrier = (j: number): number => {
    let c = j;
    for (let k = 0; k < n && joints[c].parent >= 0 && joints[joints[c].parent]?.kind === 'yaw'; k++) c = joints[c].parent;
    return c;
  };
  for (let j = 0; j < n; j++) {
    const x = joints[j];
    let c = -1;
    if (x.kind === 'yaw') c = carrier(j);
    else if (x.kind === 'pitch' && x.parent >= 0 && joints[x.parent]?.kind === 'yaw') c = carrier(x.parent);
    out[j] = c >= 0 ? parts.indexOf(c) + 1 : 0;
  }
  return out;
}

/**
 * What a mark on one of a figure's turrets needs to turn with it (`hitmarks.ts`), without its template (the mark
 * worker's answer): the part each joint moves with (`partOfJoints`), and per part its pivot's x and z, its rest yaw
 * and its gun key.
 */
export interface MarkTurrets {
  of: Int32Array;
  at: Float32Array;
  keys: Int32Array;
}

/** A figure's own turrets for its marks (`MarkTurrets`); null for one whose turrets do not turn on their own. */
export function markTurrets(t: Template): MarkTurrets | null {
  const parts = turretParts(t.joints);
  if (parts.length < 2) return null;
  const at = parts.flatMap((j) => [t.joints![j].pivot[0], t.joints![j].pivot[2], t.joints![j].rest]);
  return { of: partOfJoints(t.joints), at: Float32Array.from(at), keys: mountKeys(t) };
}

const keyCache = new WeakMap<Template, Int32Array>();

/**
 * Per turret part (`turretParts`) the gun key it is (`gunKey`), `NO_MOUNT` where none: by the weapon and gun index
 * the pack names, else - a pack without them - a main gun g is turret number g + 1.
 */
export function mountKeys(t: Template): Int32Array {
  const hit = keyCache.get(t);
  if (hit) return hit;
  const joints = t.joints ?? [];
  const parts = turretParts(joints);
  const named = parts.some((j) => joints[j].mount?.weapon !== undefined);
  const out = new Int32Array(parts.length).fill(NO_MOUNT);
  parts.forEach((j, k) => {
    const m = joints[j].mount;
    if (!m) return;
    if (m.weapon !== undefined) out[k] = m.gunId !== undefined ? gunKey(m.weapon, m.gunId) : NO_MOUNT;
    else if (!named && m.n >= 1) out[k] = MAIN_GUN + m.n - 1;
  });
  keyCache.set(t, out);
  return out;
}

/** A figure's guns without its template (the model worker's answer): per turret part its gun key, rest and muzzle (`muzzlesOf`). */
export interface GunTable {
  keys: Int32Array;
  rests: Float32Array;
  muzzles: Float32Array;
  /** The figure's longest side, which a flash's size goes by (template units). */
  size: number;
}

/** A figure's guns (`GunTable`); null for one whose turrets name none. */
export function gunTable(t: Template): GunTable | null {
  const keys = mountKeys(t);
  if (!keys.some((k) => k >= 0)) return null;
  const parts = turretParts(t.joints);
  return {
    keys,
    rests: Float32Array.from(parts, (j) => t.joints![j].rest),
    muzzles: muzzlesOf(t),
    size: Math.max(t.max[0] - t.min[0], t.max[2] - t.min[2]),
  };
}

/** One gun's keyframes: its rows in time order. */
interface GunTrack {
  rows: Int32Array;
}

/** Where a gun points now: yaw from its rest (radians, right positive) and elevation (radians; NaN: none). */
export interface GunNow {
  yaw: number;
  pitch: number;
}

export class Mounts {
  constructor(
    private readonly d: Dataset,
    /** Per person, its guns' keyframes by key. */
    private readonly turrets: (Map<number, GunTrack> | undefined)[],
    /** Per person, its guns' shots by key (`gunfire` rows, time order). */
    private readonly fired: (Map<number, Int32Array> | undefined)[],
    private readonly yaw: (row: number) => number,
    private readonly pitch: ((row: number) => number) | null,
    /** How many persons there are. */
    private readonly persons: number,
  ) {}

  /**
   * Whose guns a row's are, for what asks by person: the person in the row's match, where several are loaded (they run
   * on one clock); the person alone asks for the rows of them all.
   */
  whose(row: number): number {
    return (this.d.personId ? this.d.personId[row] : 0) + this.persons * (matchOfRow(this.d, row) + 1);
  }

  /** The rows' times (`Dataset.time`). */
  get time(): Dataset['time'] {
    return this.d.time;
  }

  /** Whether a person has rows for any of its guns. */
  has(person: number): boolean {
    return !!this.turrets[person]?.size;
  }

  /** The guns of a person that have rows (keys). */
  keys(person: number): number[] {
    return [...(this.turrets[person]?.keys() ?? [])];
  }

  /**
   * Gun `key` of `person` at time `t` into `out`, linear between its two rows around `t` (before its first: the
   * first; after its last: the last). False (out untouched) where the gun has no row.
   */
  at(person: number, key: number, t: number, out: GunNow): boolean {
    const g = this.turrets[person]?.get(key);
    const time = this.d.time;
    if (!g || !time) return false;
    const r = g.rows;
    const i = lastAtOrBefore(r, time, t);
    if (i < 0) {
      out.yaw = this.yaw(r[0]);
      out.pitch = this.pitch ? this.pitch(r[0]) : NaN;
      return true;
    }
    const a = r[i];
    if (i + 1 >= r.length) {
      out.yaw = this.yaw(a);
      out.pitch = this.pitch ? this.pitch(a) : NaN;
      return true;
    }
    const b = r[i + 1];
    const ta = time[a], tb = time[b];
    const f = tb > ta ? Math.min(1, Math.max(0, (t - ta) / (tb - ta))) : 1;
    out.yaw = lerp(this.yaw(a), this.yaw(b), f);
    out.pitch = this.pitch ? lerp(this.pitch(a), this.pitch(b), f) : NaN;
    return true;
  }

  /** The rows of `person`'s gun `key` (time order), or null; `value` reads one. */
  rows(person: number, key: number): Int32Array | null {
    return this.turrets[person]?.get(key)?.rows ?? null;
  }

  /** Where a `turret` row says its gun points, as written: yaw from its rest, elevation (NaN: none). */
  value(row: number, out: GunNow): void {
    out.yaw = this.yaw(row);
    out.pitch = this.pitch ? this.pitch(row) : NaN;
  }

  /** The `gunfire` rows of `person`'s gun `key` (time order), or null. */
  shots(person: number, key: number): Int32Array | null {
    return this.fired[person]?.get(key) ?? null;
  }

  /** How long before `t` gun `key` of `person` last fired (seconds, 0 or more); Infinity: not yet. */
  sinceShot(person: number, key: number, t: number): number {
    const r = this.fired[person]?.get(key);
    const time = this.d.time;
    if (!r || !time) return Infinity;
    const i = lastAtOrBefore(r, time, t);
    return i < 0 ? Infinity : t - time[r[i]];
  }

  /** The guns of a person that fired at some time (keys). */
  firedKeys(person: number): number[] {
    return [...(this.fired[person]?.keys() ?? [])];
  }
}

function lerp(a: number, b: number, f: number): number {
  if (!Number.isFinite(a)) return b;
  if (!Number.isFinite(b)) return a;
  return a + (b - a) * f;
}

/** The index in `rows` (time order) of the last row at or before `t`; -1: none. */
export function lastAtOrBefore(rows: Int32Array, time: ArrayLike<number>, t: number): number {
  let lo = 0, hi = rows.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (time[rows[mid]] <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

function num(d: Dataset, name: string): AttributeColumn | null {
  const n = name.toLowerCase();
  return d.attrs.find((a) => a.kind === 'number' && a.name.trim().toLowerCase() === n) ?? null;
}

function cat(d: Dataset, re: RegExp): AttributeColumn | null {
  return d.attrs.find((a) => a.kind === 'category' && re.test(a.name.trim())) ?? null;
}

/** Whether a dataset has rows per gun (`gunId` with `turretYaw`): asked without the work. */
export function hasGunRows(d: Dataset): boolean {
  return !!num(d, 'gunId') && (!!num(d, 'turretYaw') || !!cat(d, /^(event|events)$/i)?.categories?.some((c) => /^gunfire$/i.test((c ?? '').trim())));
}

/** Rows a step of the working out goes through. */
const STEP = 1 << 15;

const cache = new WeakMap<Dataset, { m: Mounts | null; full: boolean }>();
const jobs = new WeakMap<Dataset, SliceJob<Mounts | null>>();

/** A dataset's guns (`Mounts`), or null where it has no rows per gun; worked out once, in steps. */
export function* mountsSteps(d: Dataset): Generator<void, Mounts | null, void> {
  const hit = cache.get(d);
  if (hit !== undefined && (hit.full || columnsPending(MOUNT_COLUMNS))) return hit.m;
  const full = !columnsPending(MOUNT_COLUMNS);
  const gid = num(d, 'gunId');
  const ev = cat(d, /^(event|events)$/i);
  const pid = d.personId;
  const time = d.time;
  if (!gid || !ev?.categories || !time) {
    cache.set(d, { m: null, full });
    if (full) columnsRead(MOUNT_COLUMNS);
    return null;
  }
  const yawCol = num(d, 'turretYaw');
  const pitchCol = num(d, 'turretPitch');
  const wcol = cat(d, /^weapon$/i);
  const turretWord = ev.categories.findIndex((c) => /^turret$/i.test((c ?? '').trim()));
  const fireWord = ev.categories.findIndex((c) => /^gunfire$/i.test((c ?? '').trim()));
  const bases = wcol?.categories ? Int32Array.from(wcol.categories, (c) => weaponBase(c)) : null;
  const wd = wcol ? rowReader(wcol) : null;
  const evd = rowReader(ev);
  const g = rowReader(gid);
  const yaw = yawCol ? rowReader(yawCol) : null;
  const persons = Math.max(1, d.personLabels.length);
  // Each person's, and where several matches are loaded each person's in each of them too (`Mounts.whose`).
  const matches = matchIdsOf(d);
  const whose = persons * (matches.count + 1);
  const lists: (Map<number, number[]> | undefined)[] = new Array(whose);
  const fires: (Map<number, number[]> | undefined)[] = new Array(whose);
  const put = (to: typeof lists, p: number, key: number, r: number) => {
    const m = (to[p] ??= new Map());
    const l = m.get(key);
    if (l) l.push(r);
    else m.set(key, [r]);
  };
  let any = false;
  for (let r = 0; r < d.count; r++) {
    if ((r & (STEP - 1)) === STEP - 1) yield;
    const e = evd(r);
    const isTurret = e === turretWord && turretWord >= 0;
    if (!isTurret && !(e === fireWord && fireWord >= 0)) continue;
    // No weapon column: every gun is a main gun.
    const base = bases && wd ? bases[wd(r)] : MAIN_GUN;
    const gi = g(r);
    if (base < 0 || !Number.isInteger(gi) || gi < 0 || gi >= 1000) continue;
    const key = base + gi;
    const p = pid ? pid[r] : 0;
    if (isTurret) {
      if (!yaw || !Number.isFinite(yaw(r))) continue;
    }
    put(isTurret ? lists : fires, p, key, r);
    if (matches.count) put(isTurret ? lists : fires, p + persons * (matches.at(r) + 1), key, r);
    any = true;
  }
  if (!any) {
    cache.set(d, { m: null, full });
    if (full) columnsRead(MOUNT_COLUMNS);
    return null;
  }
  const byTime = (l: number[]) => {
    const a = Int32Array.from(l);
    // Rows are mostly in time order already: sorted only where they are not.
    for (let i = 1; i < a.length; i++) {
      if (time[a[i]] < time[a[i - 1]]) {
        a.sort((x, y) => time[x] - time[y] || x - y);
        break;
      }
    }
    return a;
  };
  const turrets: (Map<number, GunTrack> | undefined)[] = new Array(whose);
  const fired: (Map<number, Int32Array> | undefined)[] = new Array(whose);
  for (let p = 0; p < whose; p++) {
    if (!lists[p] && !fires[p]) continue;
    const l = lists[p];
    if (l) turrets[p] = new Map([...l].map(([k, rows]) => [k, { rows: byTime(rows) }]));
    const f = fires[p];
    if (f) fired[p] = new Map([...f].map(([k, rows]) => [k, byTime(rows)]));
    yield;
  }
  const out = new Mounts(d, turrets, fired, yaw ?? (() => NaN), pitchCol ? rowReader(pitchCol) : null, persons);
  const again = cache.get(d);
  if (again !== undefined && (again.full || !full)) return again.m;
  cache.set(d, { m: out, full });
  if (full) columnsRead(MOUNT_COLUMNS);
  return out;
}

const gunNow: GunNow = { yaw: NaN, pitch: NaN };

/** How long a gun's muzzle flash shows, seconds. */
export const FLASH_SECONDS = 0.25;

/**
 * Per turret part of a figure (`turretParts`), where its gun's muzzle is: 8 numbers a part - the trunnion x, y, z,
 * the gun's length from it, the way it was built pointing (yaw, radians) and its built elevation, the turret's
 * pivot x and z - template frame. A turret with no gun of its own: its pivot, and the turret's reach along its rest.
 */
const muzzleCache = new WeakMap<Template, Float32Array>();

export function muzzlesOf(t: Template): Float32Array {
  if (t.muzzles) return t.muzzles;
  const hit = muzzleCache.get(t);
  if (hit) return hit;
  const joints = t.joints ?? [];
  const parts = turretParts(joints);
  const of = partOfJoints(joints);
  const out = new Float32Array(parts.length * 8);
  parts.forEach((tj, k) => {
    const turret = joints[tj];
    // Its first gun (a pitch joint on it), else the turret itself.
    let gj = -1;
    for (let j = 0; j < joints.length; j++) if (joints[j].kind === 'pitch' && of[j] === k + 1) {
      gj = j;
      break;
    }
    const g = gj >= 0 ? joints[gj] : turret;
    const yaw = gj >= 0 ? g.rest : turret.rest;
    const dx = Math.cos(yaw), dz = Math.sin(yaw);
    // The gun's length: its furthest vertex along the way it points (the turret's, where it has no gun).
    const want = (gj >= 0 ? gj : tj) + 1;
    let len = 0;
    for (const [v, js] of [
      [t.team, t.teamJ],
      [t.fixed, t.fixedJ],
    ] as const) {
      if (!js) continue;
      for (let i = 0; i < js.length; i++) {
        if (js[i] !== want) continue;
        const a = (v[i * 7] - g.pivot[0]) * dx + (v[i * 7 + 2] - g.pivot[2]) * dz;
        if (a > len) len = a;
      }
    }
    out.set([g.pivot[0], g.pivot[1], g.pivot[2], len, yaw, gj >= 0 ? (g.pitch ?? 0) : 0, turret.pivot[0], turret.pivot[2]], k * 8);
  });
  muzzleCache.set(t, out);
  return out;
}

/**
 * Where turret part `k`'s muzzle is (template frame) with the turret at `yaw` (from the hull's forward, right
 * positive) and its gun at `pitch` (`NO_PITCH` or NaN: as built), into `out` - as the shaders turn its vertices
 * (`articulate` in instances.ts): raised about the trunnion, then carried round about the turret's pivot.
 */
export function muzzleAt(t: Template, k: number, rest: number, yaw: number, pitch: number, out: number[]): number[] {
  return muzzleOf(muzzlesOf(t), k, rest, yaw, pitch, out);
}

/** `muzzleAt` from a figure's muzzles alone (`GunTable.muzzles`). */
export function muzzleOf(m: Float32Array, k: number, rest: number, yaw: number, pitch: number, out: number[]): number[] {
  const o = k * 8;
  const el = Number.isFinite(pitch) && pitch > NO_PITCH_BELOW ? pitch : m[o + 5];
  const dx = Math.cos(m[o + 4]), dz = Math.sin(m[o + 4]);
  const along = m[o + 3] * Math.cos(el);
  const x = m[o] + dx * along;
  const y = m[o + 1] + m[o + 3] * Math.sin(el);
  const z = m[o + 2] + dz * along;
  const a = yaw - rest;
  const c = Math.cos(a), s = Math.sin(a);
  const rx = x - m[o + 6], rz = z - m[o + 7];
  out[0] = m[o + 6] + rx * c - rz * s;
  out[1] = y;
  out[2] = m[o + 7] + rx * s + rz * c;
  return out;
}

/** A muzzle flash's radius for a figure `size` long (template units). */
export function flashRadius(size: number): number {
  return Math.max(1, 0.025 * size);
}

/** A gun's muzzle flash this frame: where (the figure's frame applied), how big and how bright. */
export type FlashSink = (x: number, y: number, z: number, r: number, alpha: number) => void;

const muzzle = [0, 0, 0];

/**
 * A figure whose turrets turn on their own (`mesh.parts`), added part by part: the hull (part 0) with `hullPitch`
 * (its gear, its propellers), each turret with its own yaw - its rest plus its turn from there - and its guns'
 * elevation from `person`'s rows of that gun at `t`; a turret the rows say nothing of as built.
 */
export function addTurretParts(
  batches: InstanceBatches,
  mesh: FigureMesh,
  t: Template,
  mounts: Mounts,
  person: number,
  time: number,
  fr: Frame3,
  scale: number,
  team: Rgb,
  alpha: number,
  hullPitch: number,
  look?: SkinRef,
  flash?: FlashSink | null,
): void {
  batches.add(mesh, fr, scale, team, alpha, 0, hullPitch, look, 0);
  const joints = t.joints ?? [];
  const parts = turretParts(joints);
  const keys = mountKeys(t);
  for (let k = 0; k < parts.length; k++) {
    const rest = joints[parts[k]].rest;
    const has = keys[k] >= 0 && mounts.at(person, keys[k], time, gunNow);
    const yaw = has && Number.isFinite(gunNow.yaw) ? rest + gunNow.yaw : rest;
    const pitch = has && Number.isFinite(gunNow.pitch) ? gunNow.pitch : NO_PITCH;
    batches.add(mesh, fr, scale, team, alpha, yaw, pitch, look, k + 1);
    // A gun that just fired (`gunfire` rows): a flash at its muzzle, where the turret points it now.
    const age = flash && keys[k] >= 0 ? mounts.sinceShot(person, keys[k], time) : Infinity;
    if (age < FLASH_SECONDS) {
      muzzleAt(t, k, rest, yaw, pitch, muzzle);
      const [x, y, z] = muzzle;
      const r = fr.r;
      const size = Math.max(t.max[0] - t.min[0], t.max[2] - t.min[2]);
      flash!(
        fr.o[0] + (fr.f[0] * x + fr.u[0] * y + r[0] * z) * scale,
        fr.o[1] + (fr.f[1] * x + fr.u[1] * y + r[1] * z) * scale,
        fr.o[2] + (fr.f[2] * x + fr.u[2] * y + r[2] * z) * scale,
        flashRadius(size) * scale,
        0.95 * (1 - age / FLASH_SECONDS),
      );
    }
  }
}

/** The guns of a dataset, worked out at once (tests, tools). */
export function mountsOf(d: Dataset): Mounts | null {
  const g = mountsSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** The guns for drawing this frame: at once when worked out, else within the frame's share of time and null meanwhile. */
export function mountsSoon(d: Dataset): Mounts | null {
  const hit = cache.get(d);
  if (hit !== undefined && (hit.full || columnsPending(MOUNT_COLUMNS))) return hit.m;
  if (sliceLeft() <= 0) {
    markSlicePending();
    return hit?.m ?? null;
  }
  let g = jobs.get(d);
  if (!g) jobs.set(d, (g = mountsSteps(d)));
  const r = runSlice(g);
  if (!r) {
    markSlicePending();
    return hit?.m ?? null;
  }
  jobs.delete(d);
  return r.value;
}
