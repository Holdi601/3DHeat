/**
 * Near misses (docs/near-misses.md): the shots that narrowly missed someone, as the converters write them - one
 * `nearmiss` row per shot and per person or vehicle it passed (its target and bystanders), on the victim's row:
 *
 *   x, y, z                 where the victim was at the closest approach (the impact, for `short`)
 *   other                   the shooter
 *   fromX, fromY, fromZ     where the shot came from
 *   impactX, impactY, impactZ  where it ended (ground, water, wall), where known
 *   closeX, closeY, closeZ  the point of the path closest to the victim, where the converter writes it
 *   missKind                beside, over, under, short (ground before the target), cover (the map stopped it)
 *   missRole                target or bystander
 *   missDistance            metres: the gap between the path and the body or hull (short: from its edge to the impact)
 *   missRight/Up/Fwd        metres from the target's centre, in its own frame (right of, above, ahead of)
 *   missPassUp              short: how far over (+) or under the centre the path would have passed
 *   missCalc                1 the converter's model of the path, 0 recorded by the game
 *   burst                   one shooter's shots at one victim close together: a situation
 *   missNear                the game's own "near" as a share of its threshold (0..1)
 *
 * Teammates' fire is never a near miss: the converters leave it out, and nothing here adds it back.
 */

import type { AttributeColumn, Dataset } from '../state/types';
import type { Vec3 } from '../race/geometry';
import { dataToWorld, worldToData } from '../render/pose';
import { gameUnitsPerMetreOf } from '../data/worldUnits';
import { columnsPending, columnsRead } from '../data/columnWant';
import { sliceBudget, sliced, WAIT, type SliceJob } from '../data/slices';
import { rowReader } from '../data/packed';

export type MissKind = 'beside' | 'over' | 'under' | 'short' | 'cover';
export const MISS_KINDS: readonly MissKind[] = ['beside', 'over', 'under', 'short', 'cover'];

/** Where a miss went, as said to the user: too high, too low, left, right, in front, behind, short, stopped by cover. */
export type MissDir = 'high' | 'low' | 'left' | 'right' | 'ahead' | 'behind' | 'short' | 'cover';
export const MISS_DIRS: readonly MissDir[] = ['high', 'low', 'left', 'right', 'ahead', 'behind', 'short', 'cover'];

export interface NearMiss {
  /** The dataset row. */
  row: number;
  session: number;
  /** Its match and its weapon as the hits say theirs (`vehicle/hits.ts`): what the unit's filters pick by. */
  match: string;
  weaponSaid: string;
  time: number;
  /** The one narrowly missed (the row's person), and their track. */
  victim: string;
  victimPerson: number;
  /** The victim's vehicle or unit as the data names it ('' when none). */
  vehicle: string;
  shooter: string;
  weapon: string;
  ammo: string;
  calibre: number | null;
  kind: MissKind;
  role: 'target' | 'bystander';
  /** Metres (see the module note). */
  distance: number;
  /**
   * Where the path came closest (short: the impact) from the target's centre, in the figure frame the unit heat map
   * draws hits in: x forward, y up, z right (m). Null when the converter wrote no offset.
   */
  local: Vec3 | null;
  passUp: number | null;
  /** The victim's place, the shooter's and the shot's end, in the world (the view's axes); null when not known. */
  at: Vec3;
  from: Vec3 | null;
  impact: Vec3 | null;
  /** The path's point closest to the victim (world), where written (`closeX..`); null otherwise. */
  close: Vec3 | null;
  /** Metres from the shooter to the victim, where the shooter's place is known. */
  range: number | null;
  calc: boolean;
  /** The path was not checked against the level's walls (`missLevel` 0: no level installed when converted). */
  wallsUnchecked: boolean;
  /** The game's own nearness, 0..1 of its threshold; null when not written. */
  near: number | null;
  /** The situation: one key per shooter, victim and burst (`situationsOf`). */
  situation: number;
}

/** One game's "near" (the default filter) and far limit (rows are written up to it), metres. */
export interface MissLimits {
  near: number;
  far: number;
  /** Seconds between two of one shooter's shots at one victim that still count as one situation, where no burst is written. */
  burstGap: number;
  /** Shooter-to-victim range bands, metres (upper ends): the distance bands the summaries group by. */
  bands: number[];
}

/** By game (the schema's table, E: near-miss-schema): CS2 by the body, War Thunder by the hull box, World of Warships by the hull. */
export const GAME_LIMITS: Record<string, MissLimits> = {
  cs2: { near: 0.5, far: 2, burstGap: 1, bands: [10, 25, 50] },
  warthunder: { near: 2, far: 10, burstGap: 4, bands: [200, 500, 800] },
  wows: { near: 30, far: 150, burstGap: 8, bands: [8000, 12000, 16000] },
  wot: { near: 2, far: 25, burstGap: 20, bands: [100, 250, 400] },
};
/** Range bands of games whose "near" comes from their rows (a DCS recording's differs by weapon, a Squad demo's by bullet or rocket). */
const GAME_BANDS: Record<string, number[]> = { dcs: [1000, 3000, 8000], arma: [100, 300, 600], squad: [50, 150, 300] };
const GENERIC: MissLimits = { near: 2, far: 10, burstGap: 2, bands: [100, 300, 800] };

/** The game key of a dataset as `GAME_LIMITS` knows it, or null. */
export function gameOf(d: Pick<Dataset, 'axes' | 'attrs'>): string | null {
  const g = (d.axes?.game ?? '').toLowerCase().replace(/[\s_-]/g, '');
  if (g === 'cs2' || g === 'counterstrike2' || g === 'csgo') return 'cs2';
  if (g === 'warthunder' || g === 'wt') return 'warthunder';
  if (g === 'wows' || g === 'worldofwarships') return 'wows';
  if (/^(dcs|dcsworld|tacview)$/.test(g) || isTacview(d)) return 'dcs';
  if (/^arma/.test(g) || d.attrs.some((a) => a.name === 'Riding')) return 'arma';
  if (g === 'wot' || g === 'worldoftanks') return 'wot';
  if (g === 'squad') return 'squad';
  if (d.attrs.some((a) => a.name === 'battleTime')) return 'wows';
  return null;
}

/** A converted Tacview recording: its units are named in `Name`, no `Vehicle` column. */
const isTacview = (d: Pick<Dataset, 'attrs'>): boolean => d.attrs.some((a) => a.name === 'WeaponType') && d.attrs.some((a) => a.name === 'Name');

/**
 * The limits for a set of misses: the game's, else worked out from the rows - "near" from `missNear` (a row's distance
 * over its share is the game's threshold), the far limit the farthest written.
 */
export function limitsOf(game: string | null, misses: readonly Pick<NearMiss, 'distance' | 'near'>[]): MissLimits {
  const known = game ? GAME_LIMITS[game] : undefined;
  if (known) return known;
  const ratios: number[] = [];
  let far = 0;
  for (const m of misses) {
    if (m.distance > far) far = m.distance;
    // A share of 1 is "at or past it": it says nothing of where the threshold lies.
    if (m.near !== null && m.near > 0.05 && m.near < 1) ratios.push(m.distance / m.near);
  }
  if (!misses.length) return GENERIC;
  const near = ratios.length ? median(ratios) : GENERIC.near;
  return { ...GENERIC, bands: (game && GAME_BANDS[game]) || GENERIC.bands, near: round2(near), far: Math.max(round2(far), round2(near)) };
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/** The middle of a list (copied, sorted); NaN for none. */
export function median(v: readonly number[]): number {
  return quantile(v, 0.5);
}

/** A list's quantile q (0..1), linear between neighbours; NaN for none. */
export function quantile(v: readonly number[], q: number): number {
  if (!v.length) return NaN;
  const s = Float64Array.from(v).sort();
  const at = (s.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.min(s.length - 1, lo + 1);
  return s[lo] + (s[hi] - s[lo]) * (at - lo);
}

/** Whether an event label is a near miss (`nearmiss`, `near_miss`, any case). */
export function isNearMissLabel(label: string): boolean {
  return /^near_?miss$/i.test(label.trim());
}

function find(d: Dataset, ...names: string[]): AttributeColumn | null {
  for (const n of names) {
    const lower = n.toLowerCase();
    const a = d.attrs.find((c) => c.name.toLowerCase() === lower);
    if (a) return a;
  }
  return null;
}

type Text = (r: number) => string;
type Num = (r: number) => number;

function text(d: Dataset, ...names: string[]): Text {
  const a = find(d, ...names);
  if (!a) return () => '';
  if (a.kind === 'category' && a.categories) {
    const at = rowReader(a);
    const cats = a.categories;
    return (r) => cats[at(r)] ?? '';
  }
  const at = rowReader(a);
  return (r) => (Number.isFinite(at(r)) ? String(at(r)) : '');
}

function num(d: Dataset, name: string): Num {
  const a = find(d, name);
  if (!a || a.kind === 'category') return () => NaN;
  return rowReader(a);
}

/** The columns a near miss is read from: a load may leave them in the files until asked for (`columnWant.ts`). */
export const NEARMISS_COLUMNS: readonly string[] = [
  'missKind', 'missRole', 'missDistance', 'missRight', 'missUp', 'missFwd', 'missPassUp', 'missCalc', 'missNear', 'burst', 'missLevel',
  'fromX', 'fromY', 'fromZ', 'impactX', 'impactY', 'impactZ', 'closeX', 'closeY', 'closeZ', 'other', 'weapon', 'ammoType', 'calibre',
];

/** Whether the dataset holds near misses, asked without reading them. */
export function hasNearMisses(d: Dataset | null): boolean {
  if (!d) return false;
  const ev = find(d, 'event');
  return !!ev?.categories?.some(isNearMissLabel);
}

/** The rows that are near misses (ascending), by the raw event column. */
export function nearMissRows(d: Dataset): Uint32Array {
  const ev = find(d, 'event');
  if (!ev?.categories) return new Uint32Array(0);
  const want = new Uint8Array(ev.categories.length);
  let any = false;
  ev.categories.forEach((c, i) => {
    if (isNearMissLabel(c)) want[i] = 1, (any = true);
  });
  if (!any) return new Uint32Array(0);
  const ids = rowReader(ev);
  let k = 0;
  for (let r = 0; r < d.count; r++) if (want[ids(r)]) k++;
  const out = new Uint32Array(k);
  k = 0;
  for (let r = 0; r < d.count; r++) if (want[ids(r)]) out[k++] = r;
  return out;
}

/** A kind word as written, to the schema's kinds; a passing miss when not known. */
export function kindOf(raw: string): MissKind {
  const k = raw.trim().toLowerCase();
  return (MISS_KINDS as readonly string[]).includes(k) ? (k as MissKind) : 'beside';
}

/**
 * Where a miss went, as said to the user: short and cover by their kind, over and under high and low (the converter
 * says whether the path passed above or below the body); one beside it by the larger of its level offsets, so a
 * shell 3 m ahead and 0.4 m to the right went "in front". The height is left out there: from the centre, a miss
 * beside a head is always "high".
 */
export function dirOf(m: Pick<NearMiss, 'kind' | 'local'>): MissDir {
  if (m.kind === 'short') return 'short';
  if (m.kind === 'cover') return 'cover';
  if (m.kind === 'over') return 'high';
  if (m.kind === 'under') return 'low';
  if (!m.local) return 'right';
  const [f, , r] = m.local;
  if (Math.abs(f) > Math.abs(r)) return f >= 0 ? 'ahead' : 'behind';
  return r >= 0 ? 'right' : 'left';
}

export interface NearMissSet {
  misses: NearMiss[];
  game: string | null;
  limits: MissLimits;
  /** Situations (`NearMiss.situation` runs 0..situations-1). */
  situations: number;
  /** Whether the shooter's place, the impact and the offsets were written at all. */
  hasFrom: boolean;
  hasImpact: boolean;
  hasLocal: boolean;
}

export const EMPTY_SET: NearMissSet = { misses: [], game: null, limits: GENERIC, situations: 0, hasFrom: false, hasImpact: false, hasLocal: false };

const fin = (v: number): number | null => (Number.isFinite(v) ? v : null);

/** Every near miss of a dataset, read at once (its columns in memory). */
export function readNearMisses(d: Dataset): NearMissSet {
  const rows = nearMissRows(d);
  if (!rows.length) return EMPTY_SET;
  const kind = text(d, 'missKind');
  const role = text(d, 'missRole');
  const shooter = text(d, 'other', 'attacker', 'shooter');
  const weapon = text(d, 'weapon');
  const weaponSaid = text(d, 'weaponName', 'weapon');
  const match = find(d, 'match') ? text(d, 'match') : (r: number) => (d.sessionId ? (d.sessionLabels[d.sessionId[r]] ?? '') : '');
  const ammo = text(d, 'ammoType', 'ammo');
  const vehicle = text(d, 'vehicle', 'unit', 'vehicleName', ...(isTacview(d) ? ['Name'] : []));
  const burst = text(d, 'burst');
  const c = Object.fromEntries(NEARMISS_COLUMNS.map((n) => [n, num(d, n)])) as Record<string, Num>;
  const hasBurst = !!find(d, 'burst');
  const axes = d.axes;
  const up = axes?.up ?? 'y';
  // An old recording has places without heights (Arma 3 up to 2025): level with the one missed then, as all of it is drawn.
  const world = (x: number, y: number, z: number, at: Vec3): Vec3 | null => {
    const p = { x, y, z };
    if (!Number.isFinite(p[up])) p[up] = worldToData({ x: at[0], y: at[1], z: at[2] }, axes)[up];
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) return null;
    const w = dataToWorld(p, axes);
    return [w.x, w.y, w.z];
  };
  // World units a metre: a data set says them at its load's scale already.
  const worldPerMetre = gameUnitsPerMetreOf(d);
  const misses: NearMiss[] = [];
  const bursts: string[] = [];
  let hasFrom = false, hasImpact = false, hasLocal = false;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const dist = c.missDistance(r);
    if (!Number.isFinite(dist)) continue;
    const at: Vec3 = [d.px[r], d.py[r], d.pz[r]];
    const from = world(c.fromX(r), c.fromY(r), c.fromZ(r), at);
    const impact = world(c.impactX(r), c.impactY(r), c.impactZ(r), at);
    const close = world(c.closeX(r), c.closeY(r), c.closeZ(r), at);
    const f = c.missFwd(r), u = c.missUp(r), rt = c.missRight(r);
    const local: Vec3 | null = Number.isFinite(f) && Number.isFinite(u) && Number.isFinite(rt) ? [f, u, rt] : null;
    if (from) hasFrom = true;
    if (impact) hasImpact = true;
    if (local) hasLocal = true;
    const p = d.personId ? d.personId[r] : -1;
    misses.push({
      row: r,
      session: d.sessionId ? d.sessionId[r] : 0,
      match: match(r),
      weaponSaid: weaponSaid(r),
      time: d.time ? d.time[r] : 0,
      victim: p >= 0 ? (d.personLabels[p] ?? '') : '',
      victimPerson: p,
      vehicle: vehicle(r),
      shooter: shooter(r),
      weapon: weapon(r),
      ammo: ammo(r),
      calibre: fin(c.calibre(r)),
      kind: kindOf(kind(r)),
      role: /^bystander$/i.test(role(r)) ? 'bystander' : 'target',
      distance: Math.max(0, dist),
      local,
      passUp: fin(c.missPassUp(r)),
      at,
      from,
      impact,
      close,
      range: from ? Math.hypot(from[0] - at[0], from[1] - at[1], from[2] - at[2]) / (worldPerMetre || 1) : null,
      calc: c.missCalc(r) === 1,
      wallsUnchecked: c.missLevel(r) === 0,
      near: fin(c.missNear(r)),
      situation: 0,
    });
    if (hasBurst) bursts.push(burst(r));
  }
  const game = gameOf(d);
  const limits = limitsOf(game, misses);
  const situations = situationsOf(misses, hasBurst ? bursts : null, limits.burstGap);
  return { misses, game, limits, situations, hasFrom, hasImpact, hasLocal };
}

/**
 * Gives each miss its situation (in place); how many there are: by the converter's `burst` where written
 * (`burst`, parallel to `misses`: one shooter, one victim, one burst, one match), else one shooter's misses on one victim no further apart than
 * `gap` seconds.
 */
export function situationsOf(misses: NearMiss[], burst: readonly string[] | null, gap: number): number {
  const ids = new Map<string, number>();
  let count = 0;
  if (burst) {
    for (let i = 0; i < misses.length; i++) {
      const m = misses[i];
      const b = burst[i] ?? '';
      // An empty burst is a situation of its own.
      const key = b ? `${m.session}\u0000${m.shooter}\u0000${m.victim}\u0000${b}` : `\u0001${m.row}`;
      let id = ids.get(key);
      if (id === undefined) ids.set(key, (id = count++));
      m.situation = id;
    }
  } else {
    const order = misses.map((_, i) => i).sort((a, b) => misses[a].time - misses[b].time);
    const last = new Map<string, { id: number; t: number }>();
    for (const i of order) {
      const m = misses[i];
      const key = `${m.session}\u0000${m.shooter}\u0000${m.victim}`;
      const was = last.get(key);
      let id: number;
      if (was && m.time - was.t <= gap) id = was.id;
      else id = count++;
      last.set(key, { id, t: m.time });
      m.situation = id;
    }
  }
  return count;
}

/**
 * Each situation's closest miss: the row that stands for it when situations are counted. Whatever distance is asked
 * for, a burst counts once as soon as one of its shots passed that close, where that shot passed.
 */
export function closestMisses(misses: readonly NearMiss[]): Set<NearMiss> {
  const best = new Map<number, NearMiss>();
  for (const m of misses) {
    const b = best.get(m.situation);
    if (!b || m.distance < b.distance) best.set(m.situation, m);
  }
  return new Set(best.values());
}

const cache = new WeakMap<Dataset, NearMissSet>();
const jobs = new WeakMap<Dataset, SliceJob<NearMissSet>>();

function* readSteps(d: Dataset): SliceJob<NearMissSet> {
  // Its columns may wait in the files (`columnWant.ts`): asked for, then read once they are here.
  if (sliceBudget.ms !== Infinity) while (columnsPending(NEARMISS_COLUMNS)) yield WAIT;
  yield;
  const set = readNearMisses(d);
  columnsRead(NEARMISS_COLUMNS);
  return set;
}

/** The dataset's near misses for this frame: read once, between frames; null while their columns are on the way. */
export function nearMissesSoon(d: Dataset | null): NearMissSet | null {
  if (!d || !hasNearMisses(d)) return null;
  return sliced(cache, jobs, d, () => readSteps(d)) ?? null;
}

/** Read at once (tests, tools, panels that need it now). */
export function nearMissesOf(d: Dataset): NearMissSet {
  const had = cache.get(d);
  if (had) return had;
  // Its columns still on their way from the files: nothing yet, and nothing kept (asked again once they are here).
  if (columnsPending(NEARMISS_COLUMNS)) return EMPTY_SET;
  const set = readNearMisses(d);
  cache.set(d, set);
  return set;
}
