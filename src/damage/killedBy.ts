/**
 * What killed a unit, from the recording's own rows: who, with what, on which part, from how far and how long after the
 * first hit. Facts only: a killer the file does not name is none, a hit that merely came shortly before is not the
 * killing one, a distance needs both units' own places at that moment. What is missing is left out of the sentence.
 */

import type { Dataset } from '../state/types';
import { personRows } from '../data/flight';
import { positionRows } from '../data/positionRows';
import { gameUnitsPerMetreOf } from '../data/worldUnits';
import { cell } from '../data/packed';
import { ANY_MATCH, matchIdsOf } from '../data/matchRows';
import { moduleGroup, type DamageEvent, type DamageKind, type DamageLog, type DamageNote } from './model';

export interface KilledBy {
  time: number;
  /** How: the killing hit's kind where the file says it, 'unknown' otherwise. */
  kind: DamageKind;
  /** The killer, '' where the file names none; `self` where it names the unit itself. */
  by: string;
  byPerson: number;
  byVehicle: string;
  self: boolean;
  ammo: string;
  /** The parts the killing hit broke, or the one it struck; what kills first (ammunition, crew). */
  parts: string[];
  /** Metres between the two at the hit, as the game counts them; null not known. */
  range: number | null;
  /** `range` is how far the weapon flew from its launch, not where the shooter was at the hit. */
  launched: boolean;
  /** Seconds since the first hit that hurt it in this life; null where that was the killing one. */
  after: number | null;
  /** The converter worked it out from the units' paths (Tacview recordings say of no weapon what it hit). */
  inferred: boolean;
}

/** A hit this close to the death is the one that killed, where the killer is the same. */
const SAME = 0.5;
const INSTANT = 0.02;
/** The nearest place of a unit may be this old for a distance. */
const PLACE_S = 3;
/** What is not fired straight at a target. */
const NOT_AIMED = /artiller|mortar|missile|bomb|torpedo|mine\b|grenade|molotov|incendiary grenade/i;
/** Longer ago, the first hit has nothing to do with the end. */
const FIGHT_S = 60;

const cache = new WeakMap<DamageLog, Map<number, (KilledBy | null)[]>>();

/** What the file says of the death at or right before `now` in the unit's life; null where it died of nothing said, or lives. */
export function killedBy(log: DamageLog, d: Dataset, person: number, now: number): KilledBy | null {
  const notes = (log.notesBy.get(person) ?? []).map((i) => log.notes[i]).filter((n) => n.what === 'death');
  let at = -1;
  notes.forEach((n, i) => {
    if (n.time <= now + 0.05) at = i;
  });
  if (at < 0) return null;
  let m = cache.get(log);
  if (!m) cache.set(log, (m = new Map()));
  let l = m.get(person);
  if (!l) m.set(person, (l = []));
  if (l[at] === undefined) l[at] = work(log, d, person, notes[at], notes[at - 1]?.time ?? -Infinity);
  return l[at];
}

function work(log: DamageLog, d: Dataset, person: number, death: DamageNote, before: number): KilledBy | null {
  const taken = log.events.of(log.byVictim.get(person)).filter((e) => (e.life && death.life ? e.life === death.life : e.time > before + SAME) && e.time <= death.time + 0.2);
  // The killing hit: the killer's at that moment; without a killer named, only the one that took the last hit points or
  // came in the very instant.
  let hit: DamageEvent | null = null;
  for (const e of taken) {
    if (e.end !== null || e.kind === 'crash' || e.time < death.time - SAME || e.result === 'none') continue;
    if (death.by ? e.result === 'kill' || e.attacker === death.by : e.healthAfter !== null ? e.healthAfter <= 0 : Math.abs(e.time - death.time) <= INSTANT) hit = e;
  }
  const burn = hit ? undefined : taken.find((e) => e.end !== null && e.result === 'kill' && (e.healthAfter === 0 || e.kind === death.kind));
  const crashed = !hit && taken.some((e) => e.kind === 'crash' && Math.abs(e.time - death.time) < 1);
  // The death's own kind first: a ship that burned out was not sunk by the shell of the second before.
  const kind: DamageKind = death.kind ?? burn?.kind ?? (hit && (hit.kindRecorded || hit.kind === 'torpedo') ? hit.kind : crashed ? 'crash' : 'unknown');
  const overTime = kind === 'fire' || kind === 'flooding';
  const said = hit ?? burn;
  const by = death.by || (said?.attackerRecorded ? said.attacker : '');
  const byPerson = said && said.attackerPerson >= 0 && (said.attackerRecorded || !!death.by) ? said.attackerPerson : by ? personNamed(log, person, by) : -1;
  const direct = hit && !overTime ? hit : null;
  // Arma's `Coyote L HMG []`: no magazine told.
  const ammo = (overTime || kind === 'ram' ? '' : direct?.ammo || death.weapon || direct?.weapon || '').replace(/\s*\[\s*\]\s*$/, '');
  const struck = direct ? partsOf(direct) : [];
  const parts = struck.length || !death.part || overTime ? struck : [death.part];
  if (!by && byPerson < 0 && kind === 'unknown' && !ammo && !parts.length) return null;
  const first = taken.find((e) => e.result !== 'none' && e.result !== 'unknown' && e.kind !== 'crash');
  const after = first && death.time - first.time >= 1 && death.time - first.time <= FIGHT_S ? death.time - first.time : null;
  const self = byPerson === person;
  // Where the shooter is as a missile or a torpedo hits says nothing of the shot: its launch, or no distance.
  const launch = said ? valueAt(d, 'launchDistance', said.row) : NaN;
  // Arma's recording says the distance itself.
  const told = valueAt(d, 'Distance', death.row);
  const far = Number.isFinite(launch) ? launch : self || overTime || kind === 'ram' ? null : told >= 0 && by ? told : byPerson < 0 || kind === 'torpedo' || NOT_AIMED.test(ammo) || log.game === 'tacview' ? null : distance(d, person, byPerson, direct?.time ?? death.time, matchIdsOf(d).at(death.row));
  return {
    time: death.time,
    kind,
    by,
    byPerson,
    byVehicle: said && said.attackerPerson === byPerson ? said.attackerVehicle : '',
    self,
    ammo,
    parts,
    range: far,
    launched: Number.isFinite(launch),
    after,
    inferred: inferredAt(d, death.row),
  };
}

/** Who a name is: the attacker of another of the unit's events under that name. */
function personNamed(log: DamageLog, person: number, name: string): number {
  for (const i of log.byVictim.get(person) ?? []) {
    if (log.events.textAt('attacker', i) !== name) continue;
    const by = log.events.personAt('attackerPerson', i);
    if (by >= 0) return by;
  }
  return -1;
}

/** A shooter's words for a hit on no part it knows. */
const NO_PART = /^(generic|unknown|none|gear)$/i;
const FIRST = ['ammo', 'crew', 'engine', 'fuel'];

/** What a hit broke: the parts out of order, else those hurt, else the one struck; what a vehicle dies of first. */
function partsOf(e: DamageEvent): string[] {
  const broken = [...e.knockedOut, ...e.destroyed];
  const l = broken.length ? broken : e.damaged.length ? [...e.damaged] : e.part && !NO_PART.test(e.part) ? [e.part] : [];
  const rank = (id: string) => ((i) => (i < 0 ? FIRST.length : i))(FIRST.indexOf(moduleGroup(id)));
  return l.sort((a, b) => rank(a) - rank(b));
}

/** Metres between two units of a match at `time`, by their own rows; null where one's place at that moment is not in the file. */
function distance(d: Dataset, a: number, b: number, time: number, match: number): number | null {
  const p = placeAt(d, a, time, match);
  const q = placeAt(d, b, time, match);
  return p && q ? Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) / gameUnitsPerMetreOf(d) : null;
}

function placeAt(d: Dataset, person: number, time: number, match: number): [number, number, number] | null {
  const idx = personRows(d);
  if (!idx || !d.time) return null;
  const { own, ids } = positionRows(d);
  const matchAt = matchIdsOf(d).at;
  let lo = idx.start[person];
  const from = lo;
  const end = idx.start[person + 1];
  let hi = end;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (d.time[idx.rows[mid]] <= time) lo = mid + 1;
    else hi = mid;
  }
  let best = -1;
  let gap = PLACE_S;
  const near = (k: number, step: number) => {
    for (; k >= from && k < end; k += step) {
      const r = idx.rows[k];
      const g = Math.abs(d.time![r] - time);
      if (g > gap) return;
      if ((match !== ANY_MATCH && matchAt(r) !== match) || (own && ids && !own[ids(r)]) || !Number.isFinite(d.px[r] + d.py[r] + d.pz[r])) continue;
      best = r;
      gap = g;
      return;
    }
  };
  near(lo - 1, -1);
  near(lo, 1);
  return best < 0 ? null : [d.px[best], d.py[best], d.pz[best]];
}

/** A number the hit's own row has. */
function valueAt(d: Dataset, name: string, row: number): number {
  const a = d.attrs.find((x) => x.name === name && x.kind === 'number');
  return a ? cell(a, row) : NaN;
}

function inferredAt(d: Dataset, row: number): boolean {
  const a = d.attrs.find((x) => x.name === 'Inferred' && x.kind === 'category');
  return !!a && /^inferred$/i.test(a.categories?.[cell(a, row)] ?? '');
}
