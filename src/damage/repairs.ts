/**
 * What was knocked out on a unit, for how long, and when it worked again: from the rows that say each part's state
 * (`module` rows: War Thunder with part health, World of Warships, the own tank in World of Tanks). A part is out from the row that says so until the
 * row that says it works again; the unit's death or the end of its rows ends it without a repair, and is said so.
 *
 * Nothing here is estimated: a file without those rows gives no outage at all (`DamageLog.followed` says which units
 * have them).
 */

import { isPlate, moduleGroup, type DamageEvent, type DamageKind, type DamageLog, type DamageNote, type ModuleGroup, type ModuleRow } from './model';

export interface Outage {
  person: number;
  life: string;
  match: string;
  /** The part's id. */
  id: string;
  group: ModuleGroup;
  /** Out from `t0`; working again at `t1`, null when it never did in the file. */
  t0: number;
  t1: number | null;
  /** How it ended: it worked again, the unit died first, or the file says no more of it. */
  ended: 'repaired' | 'death' | 'open';
  /** When it ended without a repair (the death, or the life's last row of any part); `t1` where it was repaired. */
  until: number;
  /** Its health when it worked again, 0..1, where the data says. */
  health: number | null;
  /** Who knocked it out, '' not known. */
  by: string;
}

/** What a unit can not do while a part is out. */
export type Ability = 'drive' | 'shoot';

/** A ship's hull has no working state: a section shot to pieces is not a part that is out; nor is a plate (`isPlate`). */
const NOT_A_PART = /^hull_section/;

/**
 * The parts a ground vehicle needs to drive and to shoot (War Thunder's names; an aircraft's are `engine1_dm`, so none
 * of them; World of Tanks': only the tracks are named). A turret drive, a loader or a second
 * gun make it slower, not unable: they are listed as parts, not as "could not".
 */
export function abilityOf(id: string): Ability | null {
  if (/^(track_[lr](\w*_dm)?|engine(_0?1)?_dm|transmission_dm|driver(_0?1)?_dm)$/.test(id)) return 'drive';
  if (/^(cannon_breech|gun_barrel|gunner)(_0?1)?_dm$/.test(id)) return 'shoot';
  return null;
}

/** The outages among one unit's module rows in one match (time order), the lives apart; `deaths` the unit's deaths in it. */
export function outagesOf(rows: readonly ModuleRow[], deaths: readonly { time: number; life: string }[]): Outage[] {
  const out: Outage[] = [];
  const open = new Map<string, Outage>();
  const last = new Map<string, number>();
  const died = new Map<string, number>();
  for (const d of deaths) if (d.life) died.set(d.life, Math.min(died.get(d.life) ?? Infinity, d.time));
  for (const r of rows) {
    // What burns out of the wreck kept nobody from anything. Rows without a life: only right after a death, as the
    // unit may be back.
    if (r.life ? r.time > (died.get(r.life) ?? Infinity) + 0.5 : deaths.some((d) => !d.life && r.time > d.time + 0.5 && r.time < d.time + 5)) continue;
    last.set(r.life, Math.max(last.get(r.life) ?? r.time, r.time));
    if (NOT_A_PART.test(r.id) || isPlate(r.id)) continue;
    const k = `${r.life}\u0000${r.id}`;
    const had = open.get(k);
    if ((r.state === 'out' || r.state === 'destroyed') && !had) {
      const o: Outage = { person: r.person, life: r.life, match: r.match, id: r.id, group: moduleGroup(r.id), t0: r.time, t1: null, ended: 'open', until: r.time, health: null, by: r.by };
      open.set(k, o);
      out.push(o);
    } else if (r.state === 'repaired' && had && r.health !== 0) {
      had.t1 = had.until = r.time;
      had.health = r.health;
      had.ended = 'repaired';
      open.delete(k);
    }
  }
  for (const o of open.values()) {
    const death = deaths.find((d) => d.time >= o.t0 - 0.5 && (d.life === o.life || !d.life || !o.life));
    if (death) {
      o.ended = 'death';
      o.until = Math.max(o.t0, death.time);
    } else o.until = Math.max(o.t0, last.get(o.life) ?? o.t0);
  }
  return out;
}

const cache = new WeakMap<DamageLog, Map<number, Outage[]>>();

/** A track's outages, each match for itself, worked out once per log. */
export function outagesFor(log: DamageLog, person: number): Outage[] {
  let m = cache.get(log);
  if (!m) cache.set(log, (m = new Map()));
  let l = m.get(person);
  if (!l) {
    const rows = (log.moduleRowsBy.get(person) ?? []).map((i) => log.moduleRows[i]);
    const deaths = (log.notesBy.get(person) ?? []).map((i) => log.notes[i]).filter((n) => n.what === 'death');
    const matches = [...new Set(rows.map((r) => r.match))];
    m.set(person, (l = matches.flatMap((x) => outagesOf(rows.filter((r) => r.match === x), deaths.filter((n) => n.match === x)))));
  }
  return l;
}

/** A stretch in which the unit could not do something, and the parts that kept it from it. */
export interface Disabled {
  what: Ability;
  t0: number;
  t1: number;
  ended: Outage['ended'];
  parts: string[];
}

/**
 * When the unit could not drive and could not shoot: the outages of the parts it needs, those that overlap joined.
 * An outage the death ended at the moment it began (the killing hit) is no such stretch.
 */
export function disabledOf(outages: readonly Outage[]): Disabled[] {
  const out: Disabled[] = [];
  for (const what of ['drive', 'shoot'] as const) {
    const own = outages.filter((o) => abilityOf(o.id) === what && !(o.ended === 'death' && o.until - o.t0 < 1)).sort((a, b) => a.t0 - b.t0);
    let cur: Disabled | null = null;
    for (const o of own) {
      if (cur && o.t0 <= cur.t1) {
        if (!cur.parts.includes(o.id)) cur.parts.push(o.id);
        if (o.until > cur.t1) {
          cur.t1 = o.until;
          cur.ended = o.ended;
        }
      } else out.push((cur = { what, t0: o.t0, t1: o.until, ended: o.ended, parts: [o.id] }));
    }
  }
  return out.sort((a, b) => a.t0 - b.t0);
}

/** Seconds for which a part that works again is still said on the unit's card. */
export const BACK_FOR = 6;

/** What is out on the unit at `now`, and what has just come back. */
export function partsNow(outages: readonly Outage[], now: number): { out: Outage[]; back: Outage[] } {
  const out: Outage[] = [];
  const back: Outage[] = [];
  for (const o of outages) {
    if (o.t0 > now) continue;
    if (o.t1 === null ? now <= o.until || o.ended === 'open' : now < o.t1) out.push(o);
    else if (o.t1 !== null && now < o.t1 + BACK_FOR) back.push(o);
  }
  return { out, back };
}

/** A fire or a flood on the unit, from its start to its end. */
export interface Burn {
  kind: DamageKind;
  t0: number;
  t1: number;
  /** It ended with the unit. */
  died: boolean;
  part: string;
  /** What burned, where the unit was in several (Squad: the helicopter left burning is not the tank they drive now). */
  vehicle: string;
  /** Its track, for the vehicle's name as the card says it; -1 where that rode several. */
  person: number;
  amount: number | null;
  /** Who caused it: only where the file names them, never the hit that came before. */
  by: string;
  byPerson: number;
  byVehicle: string;
}

/** The fires and floods among a unit's damage, in time order. */
export function burnsOf(events: readonly DamageEvent[], notes: readonly DamageNote[]): Burn[] {
  const several = new Set(events.map((e) => e.victimVehicle).filter(Boolean)).size > 1;
  // A track of one vehicle is called as its card says; one that rode several (Squad) has only the file's name of each.
  const one = (p: number) => new Set(events.filter((e) => e.victimPerson === p && e.victimVehicle).map((e) => e.victimVehicle)).size < 2;
  return events
    .filter((e) => (e.kind === 'fire' || e.kind === 'flooding') && e.end !== null && e.end > e.time)
    .map((e) => {
      const said = e.attackerRecorded;
      const died = notes.some((n) => n.what === 'death' && n.person === e.victimPerson && (!n.life || !e.life || n.life === e.life) && n.time >= e.time - 0.5 && n.time <= e.end! + 0.5);
      return { kind: e.kind, t0: e.time, t1: e.end!, died, part: e.part, vehicle: several ? e.victimVehicle : '', person: one(e.victimPerson) ? e.victimPerson : -1, amount: e.amount, by: said ? e.attacker : '', byPerson: said ? e.attackerPerson : -1, byVehicle: said ? e.attackerVehicle : '' };
    })
    .sort((a, b) => a.t0 - b.t0);
}

/** Moments at which parts worked again, those within `gap` s as one (a crew's, an aircraft made whole on its airfield). */
export function backTogether(rows: readonly ModuleRow[], gap = 0.25): { time: number; life: string; parts: { id: string; health: number | null }[] }[] {
  const out: { time: number; life: string; parts: { id: string; health: number | null }[] }[] = [];
  for (const r of rows) {
    if (r.state !== 'repaired' || r.health === 0 || NOT_A_PART.test(r.id)) continue;
    const last = out[out.length - 1];
    if (last && last.life === r.life && r.time - last.time <= gap) {
      if (!last.parts.some((p) => p.id === r.id)) last.parts.push({ id: r.id, health: r.health });
    } else out.push({ time: r.time, life: r.life, parts: [{ id: r.id, health: r.health }] });
  }
  return out;
}
