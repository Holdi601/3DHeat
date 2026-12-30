/**
 * The kills and deaths of the loaded data as one small table: who, for which
 * side, with what, where and how far into the match. The side-by-side
 * comparisons (`contrast.ts`) read it in the worker, so it holds typed arrays
 * and names only. One pass over the rows, in steps for the frames' slices.
 */

import { CANON } from '../data/canonical';
import type { AttributeColumn, Dataset } from '../state/types';
import { matchesSteps } from '../match/matches';
import { unitsSteps } from '../ui/replay/units';
import { ROUND_TIME } from './view';
import { cell, rowReader } from '../data/packed';

export const WEAPON_COLUMN = /^(weapon.?name|weapon|gun|ammo.?name|inflictor)$/i;
/** What a player fights as: a vehicle, or where the game has them a hero, an agent, an operator. */
export const VEHICLE_COLUMN = /^(vehicle.?short.?name|vehicle.?name|vehicle|unit.?type|aircraft|tank|ship|hero|champion|agent|operator)$/i;
/** Labels that name nothing. */
const NO_NAME = /^\s*(|unknown|none|null|nan|n\/a|other|-+|world|worldspawn)\s*$/i;

export const KILL = 1;
export const DEATH = 2;

export interface NamedColumn {
  column: string;
  labels: string[];
  /** Per event, the label's index; -1 where it names nothing. */
  id: Int32Array;
}

export interface FightTable {
  n: number;
  /** `KILL`: the person made it, from here. `DEATH`: the person died here. */
  kind: Uint8Array;
  /** The match, 0..matches-1. */
  match: Int32Array;
  matches: number;
  /** Seconds each match lasted. */
  length: Float32Array;
  /** Seconds into the match (or the round, where the data's sessions are rounds); NaN without time. */
  clock: Float32Array;
  x: Float32Array;
  z: Float32Array;
  /** The person, all of their lives as one; -1 none. */
  person: Int32Array;
  persons: number;
  /** The person as the data numbers them. */
  track: Int32Array;
  /** The clock is of the round, the matches count several. */
  rounds: boolean;
  /** Team index; -1 none. */
  team: Int32Array;
  teams: string[];
  weapon: NamedColumn | null;
  vehicle: NamedColumn | null;
}

const STEP = 1 << 15;

/** The first category column, in the pattern's order, that names something on the rows it is asked for. */
function columnFor(ds: Dataset, re: RegExp): AttributeColumn | null {
  const hits = ds.attrs.filter((a) => a.kind === 'category' && a.categories && re.test(a.name.trim()) && a.categories.filter((c) => !NO_NAME.test(c)).length >= 2);
  // A readable name before an id.
  return hits.find((a) => /name/i.test(a.name)) ?? hits[0] ?? null;
}

/** The fights among the rows shown (`shown` null for all), without the rows that say a death again (`ghost`). Null where there are none. */
export function* fightSteps(ds: Dataset, shown: Uint8Array | null, ghost: Uint8Array | null): Generator<void, FightTable | null, void> {
  const ev = ds.attrs.find((a) => a.name === CANON.event && a.categories);
  if (!ev || !ds.personId) return null;
  const kindOf = Uint8Array.from(ev.categories!, (c) => (c === 'kill' ? KILL : c === 'death' ? DEATH : 0));
  const data = rowReader(ev);
  const rows: number[] = [];
  for (let lo = 0; lo < ds.count; lo += STEP) {
    const hi = Math.min(ds.count, lo + STEP);
    for (let r = lo; r < hi; r++) if (kindOf[data(r)] && !(ghost && ghost[r]) && !(shown && !shown[r])) rows.push(r);
    yield;
  }
  if (!rows.length) return null;
  const units = yield* unitsSteps(ds);
  const set = yield* matchesSteps(ds);
  const at = new Map(set.entries.map((e, i) => [e.index, i]));
  const ids = set.via === 'column' ? (ds.attrs.find((a) => a.name === set.column)!.data as Uint32Array) : set.via === 'session' ? ds.sessionId : null;
  const n = rows.length;
  // Where the rows count the seconds of their round, that is the clock: minute 23 of a match is another round in each.
  const roundTime = ds.attrs.find((a) => !a.categories && ROUND_TIME.test(a.name.trim())) ?? null;
  const pick = (a: AttributeColumn | null): NamedColumn | null =>
    a ? { column: a.name, labels: a.categories!.slice(), id: new Int32Array(n) } : null;
  const wCol = columnFor(ds, WEAPON_COLUMN);
  const vCol = columnFor(ds, VEHICLE_COLUMN);
  const weapon = pick(wCol);
  const vehicle = pick(vCol);
  const no = (c: AttributeColumn | null) => (c ? Uint8Array.from(c.categories!, (l) => (NO_NAME.test(l) ? 1 : 0)) : null);
  const wNo = no(wCol);
  const vNo = no(vCol);
  const f: FightTable = {
    n,
    kind: new Uint8Array(n),
    match: new Int32Array(n),
    matches: set.entries.length,
    length: Float32Array.from(set.entries, (e) => Math.max(0, e.end - e.start)),
    clock: new Float32Array(n),
    x: new Float32Array(n),
    z: new Float32Array(n),
    person: new Int32Array(n),
    persons: units.units.length,
    track: new Int32Array(n),
    rounds: !!roundTime,
    team: new Int32Array(n),
    teams: ds.teamLabels.slice(),
    weapon,
    vehicle,
  };
  for (let i = 0; i < n; i++) {
    if (i && i % STEP === 0) yield;
    const r = rows[i];
    f.kind[i] = kindOf[data(r)];
    const m = ids ? (at.get(ids[r]) ?? -1) : 0;
    f.match[i] = m;
    f.clock[i] = roundTime ? cell(roundTime, r) : ds.time && m >= 0 ? ds.time[r] - set.entries[m].start : NaN;
    // The origin is a converter's mark for an event it could not place.
    const placed = !(ds.px[r] === 0 && ds.py[r] === 0 && ds.pz[r] === 0);
    f.x[i] = placed ? ds.px[r] : NaN;
    f.z[i] = placed ? ds.pz[r] : NaN;
    f.track[i] = ds.personId[r];
    f.person[i] = units.personUnit[ds.personId[r]] ?? -1;
    f.team[i] = ds.teamId ? ds.teamId[r] : -1;
    if (weapon) {
      const c = cell(wCol!, r);
      weapon.id[i] = wNo![c] ? -1 : c;
    }
    if (vehicle) {
      const c = cell(vCol!, r);
      vehicle.id[i] = vNo![c] ? -1 : c;
    }
  }
  if (roundTime) {
    // A round is as long as nine tenths of its kills say.
    const t = Array.from(f.clock).filter((v) => v >= 0).sort((a, b) => a - b);
    f.length.fill(t.length ? t[Math.floor((t.length - 1) * 0.9)] : 0);
  }
  return f;
}
