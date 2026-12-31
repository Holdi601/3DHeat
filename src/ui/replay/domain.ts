/**
 * What a track is: something that flies, drives, sails or walks. By what the data says of it, else by its speed.
 * Apart from the fields that are shown by it (`kindFields.ts`), for the workers.
 */

import { personRows } from '../../data/flight';
import { ANY_MATCH, matchOfRow } from '../../data/matchRows';
import { rowReader } from '../../data/packed';
import { unitsPerMetreOf } from '../../data/worldUnits';
import { rtsDomain } from '../../figures/rtsKinds';
import { catalogItem } from '../../figures/unitcatalog';
import type { Dataset } from '../../state/types';

export type Domain = 'air' | 'ground' | 'sea' | 'person';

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

/** The text a row holds in the first of these columns the data has. */
export function category(d: Dataset, names: string[]): ((row: number) => string) | null {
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

/** Whether a track nothing is said of is told by its speed (`bySpeed`): not where only people on foot are. */
export const toldBySpeed = (d: Dataset): boolean => !d.entitySize && !d.attrs.some((a) => ON_FOOT.test(a.name.trim()));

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
      // A strategy game's figure says it outright, whatever its class is called ("Transport").
      rtsDomain(category(d, ['figure'])?.(row) ?? '') ??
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
  if (!out && !toldBySpeed(d)) return 'person';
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
  // Told from every row already, where these are a few of them.
  if (d.whole) return ([null, 'air', 'person', 'ground'] as const)[d.whole.pace?.[person] ?? 0];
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

/** A track's first row in `match`; -1 for none. */
export function firstRow(d: Dataset, person: number, match = ANY_MATCH): number {
  const idx = personRows(d);
  if (!idx || person < 0 || person + 1 >= idx.start.length) return -1;
  for (let k = idx.start[person]; k < idx.start[person + 1]; k++) if (match === ANY_MATCH || matchOfRow(d, idx.rows[k]) === match) return idx.rows[k];
  return -1;
}
