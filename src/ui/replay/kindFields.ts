/**
 * The unit card's fields for what drives and sails: a tank's turret and gun,
 * what it fired and reloaded, the hits it took and dealt, the armour the last
 * hit struck, and what the game's catalogue says the vehicle is. An aircraft's
 * card keeps the flight fields; these are a ground unit's and a ship's. Who
 * walks has neither an aircraft's nor a tank's.
 *
 * Which a unit is comes from the data's `kind` column at its track's first
 * row (War Thunder: tank, spaa, aircraft, helicopter, ship...), else from the
 * game's catalogue entry for its vehicle, else from the table being a
 * shooter's, else from how fast it goes.
 */

import type { Dataset } from '../../state/types';
import { t } from '../../i18n';
import { personRows } from '../../data/flight';
import { rideAt, ridersSoon } from '../../data/riders';
import { unitsPerMetreOf } from '../../data/worldUnits';
import { aimSoon, type AimNow } from '../../figures/aim';
import { catalogItem } from '../../figures/unitcatalog';
import { hitsHeld, hitsOf, penetrated, type HitSet, type VehicleHit } from '../../vehicle/hits';
import { figureOfVehicle } from '../../vehicle/scene';
import { namesOf, packUnitOf, platesOf, platesOfHits } from '../../vehicle/plates';
import { rowReader } from '../../data/packed';
import { damageLogReady, hitsUpTo } from '../../damage/read';

export type Domain = 'air' | 'ground' | 'sea' | 'person';

/** The fields of this module, in the order the lists show them. */
export const VEHICLE_FIELDS = ['vehicleInfo', 'turretHeading', 'gunElevation', 'ammo', 'shots', 'reloads', 'hitsTaken', 'hitsDealt', 'lastPlate'] as const;
const VEHICLE_SET = new Set<string>(VEHICLE_FIELDS);

/** Whether a field is one of this module's. */
export function isVehicleField(id: string): boolean {
  return VEHICLE_SET.has(id);
}

/** Flight fields a ground unit or a ship never shows. */
const FLIGHT_ONLY = new Set(['alt', 'agl', 'tas', 'ias', 'cas', 'mach', 'vs', 'pitch', 'roll', 'aoa', 'aos', 'g', 'gLong', 'gLat', 'energy', 'energyRate', 'afterburner', 'flaps', 'gear', 'airbrakes', 'tailhook', 'rotor', 'altDiff']);

/** A vehicle's fields a person on foot never shows. */
const VEHICLE_ONLY = new Set(['vehicleInfo', 'turretHeading', 'gunElevation', 'lastPlate', 'throttle', 'throttle2', 'rpm', 'rpm2', 'fuel', 'fuelVolume', 'fuelFlow', 'onGround', 'radarMode', 'radarRange', 'lockRange', 'qnh', 'turnRadius']);

/** Whether a field means nothing for a unit of `domain` (a tank's Mach number). */
export function wrongForDomain(id: string, domain: Domain): boolean {
  if (domain === 'air') return id === 'turretHeading' || id === 'gunElevation' || id === 'lastPlate';
  return FLIGHT_ONLY.has(id) || (domain === 'person' && VEHICLE_ONLY.has(id));
}

/** Not an assault gun (StuG) nor a tank destroyer: those are ground, as a War Thunder tank's card is. */
const AIR = /aircraft|airplane|plane|fighter|bomber|attacker|assault(?!.?gun)|interceptor|heli|drone|uav|jet|glider|^air$/i;
const SEA = /ship|boat|destroyer|cruiser|frigate|battleship|submarine|naval|aircraft.?carrier|^carrier$|corvette|barge|torpedo_?boat|^sea$/i;
const GROUND = /tank|spaa|apc|ifv|ground|vehicle|truck|car\b|artillery|atgm|howitzer|tank_?destroyer|spg|armou?r|static|^marker$|^mission$|^waypoint$/i;

const PERSON = /infantry|soldier|^(man|human|person|pedestrian|hero|champion|zombie)$|\+human\b/i;

/** A kind or type word's domain, null when it says none. */
export function domainOfWord(word: string): Domain | null {
  const w = word.trim();
  if (!w) return null;
  // An aircraft carrier is a ship.
  if (/aircraft.?carrier/i.test(w)) return 'sea';
  // A tank destroyer is no destroyer at sea.
  if (/tank.?destroyer|assault.?gun/i.test(w)) return 'ground';
  if (AIR.test(w)) return 'air';
  if (SEA.test(w)) return 'sea';
  // An infantry fighting vehicle is no person; a soldier, Arma's "Man" and Tacview's "Human" are.
  if (/fighting.?vehicle/i.test(w)) return 'ground';
  if (PERSON.test(w)) return 'person';
  if (GROUND.test(w)) return 'ground';
  return null;
}

function category(d: Dataset, names: string[]): ((row: number) => string) | null {
  for (const n of names) {
    const a = d.attrs.find((x) => x.kind === 'category' && x.name.trim().toLowerCase() === n.toLowerCase());
    if (a?.categories) {
      const ids = rowReader(a);
      const cats = a.categories;
      return (r) => cats[ids(r)] ?? '';
    }
  }
  return null;
}

/** A World of Warships ship's index (PGSC107-Yorck, PJSB006-Fuso-1943): P, nation, S, class, number. */
const WOWS_SHIP = /^P[A-Z]S[ABCDSX]\d{3}/;

/**
 * Columns only games of people on foot have: R6's operator, Valorant's agent, a MOBA's hero, Squad's and R6's pawn,
 * CS2's money, equipment and purchases, Battlefield's recorded player.
 */
const ON_FOOT = /^(operator|agent|hero|champion|pawn|cashSpentTotal|money|equipment|buy|headshot|subject_side)$/i;

const domains = new WeakMap<Dataset, Map<number, Domain>>();

/** A track's domain: what the data says it is, else what its speed says; air where neither does. */
export function domainOf(d: Dataset, person: number): Domain {
  let m = domains.get(d);
  if (!m) domains.set(d, (m = new Map()));
  const had = m.get(person);
  if (had) return had;
  const row = firstRow(d, person);
  let out: Domain | null = null;
  if (row >= 0) {
    // A unit a person sent out (`data/unitTracks.ts`): its own kind, not its owner's (a carrier's planes fly).
    const unit = (category(d, ['unitKind'])?.(row) ?? '').trim().toLowerCase();
    out =
      (unit === 'aircraft' ? 'air' : unit === 'torpedo' ? 'sea' : null) ??
      domainOfWord(category(d, ['kind'])?.(row) ?? '') ??
      domainOfWord(category(d, ['type'])?.(row) ?? '') ??
      // The page's own class of the vehicle (`canonical.ts`), where it worked one out.
      domainOfWord(category(d, ['Vehicle class'])?.(row) ?? '');
    if (!out) {
      const id = category(d, ['Vehicle', 'vehicle'])?.(row) ?? '';
      const item = id ? catalogItem(id) : undefined;
      out = item ? domainOfWord(item.domain ?? '') : WOWS_SHIP.test(id) ? 'sea' : null;
    }
  }
  // A shooter's or a MOBA's table names no kind: its people walk (an operator's card showed Mach and G). The size of
  // one player in the data's units (`entitySize`) is a shooter's too, as the figures take it (`objectType.ts`).
  if (!out && (d.entitySize || d.attrs.some((a) => ON_FOOT.test(a.name.trim())))) return 'person';
  // Nothing says (yet: a column may still be loading): by its speed, not kept here, so a later answer counts.
  if (!out) return bySpeed(d, person) ?? 'air';
  m.set(person, out);
  return out;
}

const speeds = new WeakMap<Dataset, Map<number, Domain | null>>();
/** Steps of a track looked at for its speed, and the shortest one that tells it, in seconds. */
const SPEED_STEPS = 400;
const SPEED_SPAN = 0.5;

/**
 * What a track is by how fast it goes, null where that says nothing: who never goes faster than 12 m/s walks, what
 * stays under 40 m/s on hills drives. Nine in ten steps count: a respawn across the map is no flight.
 */
function bySpeed(d: Dataset, person: number): Domain | null {
  let m = speeds.get(d);
  if (!m) speeds.set(d, (m = new Map()));
  const had = m.get(person);
  if (had !== undefined) return had;
  let out: Domain | null = null;
  const idx = personRows(d);
  if (idx && d.time && person >= 0 && person + 1 < idx.start.length) {
    const [from, to] = [idx.start[person], idx.start[person + 1]];
    const stride = Math.max(1, Math.floor((to - from) / SPEED_STEPS));
    const k = unitsPerMetreOf(d);
    const v: number[] = [];
    let [low, high] = [Infinity, -Infinity];
    let a = idx.rows[from];
    for (let i = from + stride; i < to; i += stride) {
      const b = idx.rows[i];
      const dt = d.time[b] - d.time[a];
      if (dt < SPEED_SPAN) continue;
      v.push(Math.hypot(d.px[b] - d.px[a], d.py[b] - d.py[a], d.pz[b] - d.pz[a]) / k / dt);
      low = Math.min(low, d.py[b] / k);
      high = Math.max(high, d.py[b] / k);
      a = b;
    }
    v.sort((p, q) => p - q);
    const fast = v[Math.floor(v.length * 0.9)];
    // What never moved is not known: an aircraft on its stand.
    if (v.length >= 8 && fast > 0.2) out = high - low > 400 || fast >= 40 ? 'air' : fast < 12 ? 'person' : 'ground';
  }
  m.set(person, out);
  return out;
}

/** A track's first row; -1 for none. */
function firstRow(d: Dataset, person: number): number {
  const idx = personRows(d);
  if (!idx || person < 0 || person + 1 >= idx.start.length || idx.start[person] >= idx.start[person + 1]) return -1;
  return idx.rows[idx.start[person]];
}

/** A track's last row at or before `time`; -1 for none. */
export function rowAtTime(d: Dataset, person: number, time: number): number {
  const idx = personRows(d);
  if (!idx || !d.time || person < 0 || person + 1 >= idx.start.length) return -1;
  let lo = idx.start[person];
  let hi = idx.start[person + 1];
  if (hi <= lo || d.time[idx.rows[lo]] > time) return -1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (d.time[idx.rows[mid]] <= time) lo = mid;
    else hi = mid;
  }
  return idx.rows[lo];
}

/** A track's events worth counting, by time: shots fired, reloads, the rounds named. */
interface Events {
  shots: number[];
  reloads: number[];
  /** The round of each shot or hit that names one, by time. */
  ammoTimes: number[];
  ammo: string[];
}

const FIRED = /^(gun_shot|fire|fired|shot_fired|weapon_fire|launch)$/i;
const RELOAD = /^reload$/i;
const eventCache = new WeakMap<Dataset, Map<number, Events>>();

function eventsOf(d: Dataset, person: number): Events {
  let m = eventCache.get(d);
  if (!m) eventCache.set(d, (m = new Map()));
  const had = m.get(person);
  if (had) return had;
  const out: Events = { shots: [], reloads: [], ammoTimes: [], ammo: [] };
  const idx = personRows(d);
  const event = category(d, ['event', 'events']);
  const ammo = category(d, ['ammoName', 'ammo']);
  if (idx && d.time && person >= 0 && person + 1 < idx.start.length) {
    for (let k = idx.start[person]; k < idx.start[person + 1]; k++) {
      const r = idx.rows[k];
      const ev = event ? event(r) : '';
      if (FIRED.test(ev)) out.shots.push(d.time[r]);
      else if (RELOAD.test(ev)) out.reloads.push(d.time[r]);
      const a = ammo ? ammo(r) : '';
      if (a) {
        out.ammoTimes.push(d.time[r]);
        out.ammo.push(a);
      }
    }
  }
  m.set(person, out);
  return out;
}

/** How many of sorted `times` are at or before `time`. */
function countTo(times: number[], time: number): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Per match and name, the hits a unit took and dealt, by time. */
interface HitIndex {
  taken: Map<string, VehicleHit[]>;
  dealt: Map<string, VehicleHit[]>;
}

const hitIndexes = new WeakMap<HitSet, HitIndex>();

function hitIndexOf(set: HitSet): HitIndex {
  const had = hitIndexes.get(set);
  if (had) return had;
  const out: HitIndex = { taken: new Map(), dealt: new Map() };
  const add = (m: Map<string, VehicleHit[]>, k: string, h: VehicleHit) => {
    let l = m.get(k);
    if (!l) m.set(k, (l = []));
    l.push(h);
  };
  for (const h of set.hits) {
    if (h.kind !== 'hit') continue;
    if (h.victim) add(out.taken, `${h.match}\u0000${h.victim}`, h);
    if (h.shooter) add(out.dealt, `${h.match}\u0000${h.shooter}`, h);
  }
  for (const m of [out.taken, out.dealt]) for (const l of m.values()) l.sort((a, b) => a.time - b.time);
  hitIndexes.set(set, out);
  return out;
}

/** The key the hits name a track's unit by: its match and its player's (or its own) name. */
function hitKeyOf(d: Dataset, person: number): string {
  const row = firstRow(d, person);
  if (row < 0) return '';
  const name = category(d, ['player', 'name'])?.(row) || d.personLabels[person] || '';
  const match = category(d, ['match'])?.(row) ?? (d.sessionId ? (d.sessionLabels[d.sessionId[row]] ?? '') : '');
  return `${match}\u0000${name}`;
}

/** Hits up to `time` from a sorted list. */
function upTo(list: VehicleHit[] | undefined, time: number): VehicleHit[] {
  if (!list) return [];
  let n = 0;
  while (n < list.length && list[n].time <= time) n++;
  return list.slice(0, n);
}

/** The words for a count of hits and how many of them went through: "12 · 4 through". */
function hitCount(hits: VehicleHit[], atLeast: number): string {
  if (!hits.length) return String(atLeast);
  let through = 0;
  let known = 0;
  for (const h of hits) {
    const p = penetrated(h.outcome);
    if (p === null) continue;
    known++;
    if (p) through++;
  }
  const n = Math.max(atLeast, hits.length);
  return known ? t('replay.vehicle.hits', { n, through }) : String(n);
}

/** A round's game name made readable: "125mm_3bm46" as "125mm 3bm46". */
function roundName(s: string): string {
  return s.replace(/_/g, ' ').trim();
}

const aimNow: AimNow = { yaw: NaN, pitch: NaN };

/** What the card needs to say a vehicle field: the track, the time, and how a heading and an angle are written. */
export interface VehicleFieldContext {
  d: Dataset;
  person: number;
  time: number;
  /** The hull's heading now (degrees), NaN when not known. */
  hull: () => number;
  heading: (deg: number) => string;
  angle: (deg: number) => string;
}

/** A vehicle field's text for a track now; '' when the data has nothing to say. */
export function vehicleFieldText(c: VehicleFieldContext, id: string): string {
  const { d, person, time } = c;
  switch (id) {
    case 'vehicleInfo': {
      const row = firstRow(d, person);
      const vid = row >= 0 ? (category(d, ['Vehicle', 'vehicle'])?.(row) ?? '') : '';
      const item = vid ? catalogItem(vid) : undefined;
      if (!item) return '';
      const parts: string[] = [];
      const cls = item.class ?? item.type ?? '';
      if (cls) parts.push(cls.replace(/_/g, ' '));
      if (typeof item.rank === 'number') parts.push(t('replay.vehicle.rank', { n: item.rank }));
      const diff = (row >= 0 ? (category(d, ['difficulty'])?.(row) ?? '') : '').toLowerCase();
      const br = item.br ? (item.br[diff] ?? item.br.rb ?? item.br.ab) : undefined;
      if (typeof br === 'number') parts.push(t('replay.vehicle.br', { v: br.toFixed(1) }));
      if (item.nation) parts.push(item.nation);
      return parts.join(' · ');
    }
    case 'turretHeading':
    case 'gunElevation': {
      const aim = aimSoon(d);
      const row = rowAtTime(d, person, time);
      if (!aim || row < 0) return '';
      aim.at(row, time, aimNow);
      if (id === 'gunElevation') return Number.isFinite(aimNow.pitch) ? c.angle((aimNow.pitch * 180) / Math.PI) : '';
      if (!Number.isFinite(aimNow.yaw)) return '';
      const rel = (aimNow.yaw * 180) / Math.PI;
      const side = Math.abs(rel) < 0.5 ? t('replay.vehicle.ahead') : t(rel > 0 ? 'replay.unit.degRight' : 'replay.unit.degLeft', { v: Math.round(Math.abs(rel)) });
      const hull = c.hull();
      return Number.isFinite(hull) ? `${c.heading((((hull + rel) % 360) + 360) % 360)} · ${side}` : side;
    }
    case 'ammo': {
      const e = eventsOf(d, person);
      const n = countTo(e.ammoTimes, time);
      return n ? roundName(e.ammo[n - 1]) : '';
    }
    case 'shots': {
      const e = eventsOf(d, person);
      return e.shots.length ? String(countTo(e.shots, time)) : '';
    }
    case 'reloads': {
      const e = eventsOf(d, person);
      if (!e.reloads.length) return '';
      const n = countTo(e.reloads, time);
      return n ? t('replay.vehicle.reloads', { n, s: Math.max(0, Math.round(time - e.reloads[n - 1])) }) : '0';
    }
    case 'hitsTaken':
    case 'hitsDealt':
    case 'lastPlate': {
      // The damage window's count, where it knows more than the marks: a file without the place of each hit has none of
      // those, and the card said 0 beside a window full of hits.
      const log = damageLogReady(d);
      const known = log && id !== 'lastPlate' ? hitsUpTo(log, person, time, id === 'hitsTaken' ? 'taken' : 'dealt') : 0;
      // The hits as worked out for the replay's marks: never worked out here, in a frame.
      if (hitsHeld(d) < 0) return known ? String(known) : '';
      const set = hitsOf(d);
      const ix = hitIndexOf(set);
      const key = hitKeyOf(d, person);
      // Still being read (a long match): no count yet is not "0".
      if (!log && id !== 'lastPlate' && !(id === 'hitsTaken' ? ix.taken : ix.dealt).get(key)) return '';
      if (id === 'hitsDealt') return hitCount(upTo(ix.dealt.get(key), time), known);
      const taken = upTo(ix.taken.get(key), time);
      if (id === 'hitsTaken') return hitCount(taken, known);
      const last = taken[taken.length - 1];
      return last ? plateText(set, last) : '';
    }
  }
  return '';
}

/** The armour a hit struck: the plate's name and thickness where the model pack has the unit's plates, else the part it names. */
function plateText(set: HitSet, h: VehicleHit): string {
  const info = set.vehicles.get(h.vehicle);
  const figure = info ? figureOfVehicle(info) : null;
  const unit = packUnitOf(figure);
  const names = unit ? namesOf(unit.game) : null;
  // Asked for once: the next frames find them here.
  const list = platesOf(figure);
  const what = t(`vehicle.outcome.${h.outcome}`);
  if (list?.length) {
    const at = platesOfHits([h], list, names).get(h.id) ?? -1;
    const p = at >= 0 ? list[at] : null;
    if (p) {
      const name = p.name.replace(/_dm$/, '').replace(/_/g, ' ');
      return p.mm !== null ? t('replay.vehicle.plate', { name, mm: Math.round(p.mm), what }) : `${name} · ${what}`;
    }
  }
  // Without the plate there is no armour to name: "Armour struck last: Killing shot" said nothing.
  return '';
}

/**
 * What a person is at `t` for their card: where the file has no track for the vehicle itself (Squad), who drives it is
 * the vehicle meanwhile - a helicopter's values in the helicopter - and somebody on foot before and after.
 */
export function domainAt(d: Dataset, person: number, t: number): Domain {
  const riders = ridersSoon(d);
  if (!riders?.byRider.get(person)?.some((r) => r.vehicle < 0 && r.key)) return domainOf(d, person);
  const ride = rideAt(riders, person, t);
  if (!ride?.moves) return 'person';
  return domainOfWord(ride.type) ?? domainOfWord(catalogItem(ride.name)?.domain ?? '') ?? 'ground';
}
