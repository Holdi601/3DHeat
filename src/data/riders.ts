/**
 * Who sits in what: a person's stretches in a vehicle, with the seat where the file says it, and who is in a vehicle
 * at a moment. Only what the recording holds; three ways of saying it are read:
 *
 * - `RidingUnit`, the name of the vehicle's own track on the rider's rows (Arma 3 and Reforger recordings opened as
 *   they are: `ocap.ts`). No seat: these recordings list who is aboard, not where.
 * - `vehicleId` with `event` `seated`, and `seat`, `seatName` (the converted Arma Reforger tables).
 * - `event` `seat` (took a seat; `seat` the seat's own name) and `vehicle` (a sample at the vehicle's place of the one
 *   who controls it), `entity` the vehicle (Squad): from then until the person's next row on foot.
 *
 * Where a table says only that somebody is in some vehicle (`inVehicle`), the stretch is there without the vehicle's
 * track (`vehicle` -1, `key` ''): their speed is a vehicle's, who else is aboard is not known.
 */

import type { AttributeColumn, Dataset } from '../state/types';
import { rowsOf } from '../state/lineage';
import { personRowsSteps } from './flight';
import { rowReader } from './packed';
import { sliced, type SliceJob } from './slices';

/** A seat by what is done in it; '' where the file names none, or one that says nothing. */
export type Seat = 'driver' | 'gunner' | 'commander' | 'passenger' | '';

export interface Ride {
  rider: number;
  /** The vehicle's own track (a person of the dataset); -1 where it has none or the file does not say which. */
  vehicle: number;
  /** The same for everybody in the same vehicle of the same match; '' where the file does not say which one it is. */
  key: string;
  /** What the vehicle is, as the file names it. */
  name: string;
  /** Its type in the file's word (`Helicopter`), where the rider's own rows say it; ''. */
  type: string;
  seat: Seat;
  /** The rider's rows are at the vehicle's place, not at where they got in. */
  moves: boolean;
  t0: number;
  t1: number;
  session: number;
}

export interface Riders {
  /** By rider, in time order. */
  byRider: Map<number, Ride[]>;
  /** By vehicle (`key`), in time order. */
  byKey: Map<string, Ride[]>;
  /** The keys of a vehicle's own track: one a match. */
  keysOf: Map<number, string[]>;
  /** Whether the file names any seat. */
  seats: boolean;
}

const RIDE_ROW = /^(seated|vehicle)$/i;
const ON_FOOT = /^(position|pos|move|sample|spawn|spawned|respawn|death|died|dead|killed|wounded|revived?|seat_out)$/i;
/** Rows that say what a vehicle's own track is, where the table has an id a thing (`entity`). */
const VEHICLE_ROW = /^(vehicle|spawn|damaged|destroyed|removed)$/i;

/** The seat a file's word for it means. */
export function seatOf(word: string): Seat {
  const w = word.trim();
  if (!w) return '';
  if (/cmdr|commander/i.test(w)) return 'commander';
  if (/gunner|turret|weapon|mortar|_gun\b/i.test(w)) return 'gunner';
  if (/pilot|driver/i.test(w) && !/co-?pilot|co-?driver/i.test(w)) return 'driver';
  if (/cargo|passenger|co-?pilot|co-?driver/i.test(w)) return 'passenger';
  return '';
}

const jobs = new WeakMap<object, SliceJob<Riders | null>>();
const cache = new WeakMap<object, Riders | null>();

function column(d: Dataset, name: string, kind: 'category' | 'number'): AttributeColumn | undefined {
  return d.attrs.find((a) => a.kind === kind && a.name.toLowerCase() === name.toLowerCase());
}

/** Whether the dataset's columns can say who sits in what: asked before any row is read. */
export function saysRiders(d: Dataset): boolean {
  if (!d.time || !d.personId) return false;
  if (column(d, 'RidingUnit', 'category') || d.attrs.some((a) => /^in_?vehicle$/i.test(a.name))) return true;
  const ev = column(d, 'event', 'category');
  return !!ev?.categories?.some((c) => /^(seat|seated)$/i.test(c.trim())) && !!column(d, 'entity', 'number');
}

/** Rows a step goes through, about. */
const STEP_ROWS = 1 << 15;

/** The riders in steps, kept per dataset. */
export function* ridersSteps(d: Dataset): SliceJob<Riders | null> {
  const key = rowsOf(d);
  if (cache.has(key)) return cache.get(key)!;
  const out = yield* readRiders(d);
  cache.set(key, out);
  return out;
}

function* readRiders(d: Dataset): SliceJob<Riders | null> {
  if (!saysRiders(d)) return null;
  const idx = yield* personRowsSteps(d);
  if (!idx || !d.time) return null;
  const time = d.time;
  const session = d.sessionId;
  const out: Riders = { byRider: new Map(), byKey: new Map(), keysOf: new Map(), seats: false };
  const text = (name: string): ((r: number) => string) => {
    const a = column(d, name, 'category');
    if (!a) return () => '';
    const ids = rowReader(a);
    return (r) => a.categories?.[ids(r)] ?? '';
  };
  const riding = column(d, 'RidingUnit', 'category');
  const ev = column(d, 'event', 'category');
  const entity = column(d, 'entity', 'number');
  const events = !riding && ev && entity && ev.categories!.some((c) => /^(seat|seated)$/i.test(c.trim()));
  const flag = !riding && !events ? d.attrs.find((a) => /^in_?vehicle$/i.test(a.name)) : undefined;

  /** What a row says: the vehicle's key, name and track, the seat; null for on foot, undefined for nothing about it. */
  type Said = { key: string; name: string; type: string; vehicle: number; seat: Seat; moves: boolean } | null | undefined;
  let at: (r: number, now: Said) => Said;
  const keyed = (r: number, id: string | number) => `${session ? session[r] : 0}\u0001${id}`;

  if (riding) {
    const ids = rowReader(riding);
    const name = text('Riding');
    const person = new Map<string, number>();
    d.personLabels.forEach((l, p) => person.set(l, p));
    const of = riding.categories!.map((c) => (c ? (person.get(c) ?? -1) : -2));
    at = (r) => {
      const v = of[ids(r)] ?? -2;
      return v === -2 ? null : { key: keyed(r, riding.categories![ids(r)]), name: name(r), type: '', vehicle: v, seat: '', moves: true };
    };
  } else if (events) {
    const ids = rowReader(ev);
    const what = ev.categories!.map((c) => {
      const w = c.trim();
      return /^seat$/i.test(w) ? 1 : RIDE_ROW.test(w) ? 2 : ON_FOOT.test(w) ? 3 : 0;
    });
    const isVehicleRow = ev.categories!.map((c) => VEHICLE_ROW.test(c.trim()));
    const isPlace = ev.categories!.map((c) => /^(position|seated)$/i.test(c.trim()));
    const ent = rowReader(entity);
    const vid = column(d, 'vehicleId', 'number');
    const vehicleId = vid ? rowReader(vid) : null;
    const type = text('type');
    const vehicleName = text('vehicle');
    const seat = text('seat');
    const seatName = text('seatName');
    // The tracks that are vehicles, by their ids: a rider's own row names the vehicle it is in, not itself.
    const tracks = new Map<string, number>();
    // Squad logs a vehicle somebody claimed under that player's name: no track of its own.
    const people = new Set<number>();
    for (let r = 0; r < d.count; r++) {
      if ((r & (STEP_ROWS - 1)) === STEP_ROWS - 1) yield;
      const e = ids(r);
      if (isPlace[e]) people.add(d.personId![r]);
      if (!isVehicleRow[e] || /^soldier$/i.test(type(r))) continue;
      const id = ent(r);
      if (!(id >= 0) || (vehicleId ? vehicleId(r) !== id : what[e] === 2)) continue;
      const k = keyed(r, id);
      if (!tracks.has(k)) tracks.set(k, d.personId![r]);
    }
    for (const [k, p] of tracks) if (people.has(p)) tracks.delete(k);
    const ride = (r: number, id: number, s: Seat, moves: boolean): Said => {
      const key = keyed(r, id);
      return { key, name: vehicleName(r), type: /^soldier$/i.test(type(r)) ? '' : type(r), vehicle: tracks.get(key) ?? -1, seat: s, moves };
    };
    at = (r, now) => {
      const w = what[ids(r)] ?? 0;
      if (!w) return undefined;
      // Not a claimed vehicle's `spawn` under its player's name.
      if (w === 3) return /^(soldier)?$/i.test(type(r)) ? null : undefined;
      if (vehicleId) {
        const v = vehicleId(r);
        // A vehicle's own row names itself.
        if (!(v >= 0) || v === ent(r)) return undefined;
        return ride(r, v, seatOf(seatName(r)) || seatOf(seat(r)), true);
      }
      const e = ent(r);
      if (!(e >= 0)) return undefined;
      if (w === 1) return now && now.key === keyed(r, e) && !seat(r) ? now : ride(r, e, seatOf(seat(r)), false);
      // The one whose own samples are the vehicle's controls it: its driver, or the gunner of the seat it names.
      const s = seatOf(seat(r)) || (seat(r) ? '' : 'driver');
      return now && now.key === keyed(r, e) && now.seat && !s ? { ...now, moves: true } : ride(r, e, s, true);
    };
  } else if (flag) {
    const value = rowReader(flag);
    const yes = flag.kind === 'category' ? (flag.categories ?? []).map((c) => /^(1|true|yes)$/i.test(c.trim())) : null;
    const name = text('vehicle');
    at = (r) => {
      const v = value(r);
      if (yes ? !yes[v] : !(v > 0)) return yes || Number.isFinite(v) ? null : undefined;
      return { key: '', name: name(r), type: '', vehicle: -1, seat: '', moves: true };
    };
  } else return null;

  const persons = idx.start.length - 1;
  let work = 0;
  for (let p = 0; p < persons; p++) {
    // A person of several matches: each match's rows for themselves, they may lie at the same times.
    const open = new Map<number, { said: Exclude<Said, null | undefined>; ride: Ride }>();
    for (let i = idx.start[p]; i < idx.start[p + 1]; i++) {
      if ((++work & (STEP_ROWS - 1)) === 0) yield;
      const r = idx.rows[i];
      const s = session ? session[r] : 0;
      const had = open.get(s);
      const said = at(r, had?.said);
      if (said === undefined) {
        // An event of a rider, told at another place: still aboard.
        continue;
      }
      const t = time[r];
      if (had) had.ride.t1 = t;
      if (!said) {
        if (had) open.delete(s);
        continue;
      }
      if (had && had.said.key === said.key && had.said.seat === said.seat && had.said.name === said.name) {
        if (said.moves) had.ride.moves = true;
        continue;
      }
      // Took the seat at one moment and named it at the next: one stretch.
      if (had && had.said.key === said.key && !had.said.seat) {
        had.ride.seat = said.seat;
        had.ride.name = had.ride.name || said.name;
        had.ride.moves ||= said.moves;
        had.said = said;
        if (said.seat) out.seats = true;
        continue;
      }
      const ride: Ride = { rider: p, vehicle: said.vehicle, key: said.key, name: said.name, type: said.type, seat: said.seat, moves: said.moves, t0: t, t1: t, session: s };
      if (said.seat) out.seats = true;
      open.set(s, { said, ride });
      add(out.byRider, p, ride);
      if (said.key) {
        add(out.byKey, said.key, ride);
        if (said.vehicle >= 0) {
          const keys = out.keysOf.get(said.vehicle) ?? [];
          if (!keys.includes(said.key)) out.keysOf.set(said.vehicle, [...keys, said.key]);
        }
      }
    }
  }
  for (const l of out.byKey.values()) l.sort((a, b) => a.t0 - b.t0);
  return out;
}

function add<K>(m: Map<K, Ride[]>, k: K, r: Ride): void {
  const l = m.get(k);
  if (l) l.push(r);
  else m.set(k, [r]);
}

/** The riders, whole; for tests and tools. */
export function ridersOf(d: Dataset): Riders | null {
  const g = ridersSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** The riders for the frame: null while they are worked out a slice a frame, and where the file says nothing of them. */
export function ridersSoon(d: Dataset): Riders | null {
  return sliced(cache, jobs, rowsOf(d), () => ridersSteps(d)) ?? null;
}

const outs = new WeakMap<object, ((r: number) => boolean) | null>();

/** Whether a row says its person looks out of the vehicle's hatch (Arma Reforger's `states`: `turnedOut`); null: no row ever does. */
export function looksOut(d: Dataset): ((r: number) => boolean) | null {
  const key = rowsOf(d);
  let f = outs.get(key);
  if (f === undefined) {
    const a = column(d, 'states', 'category');
    const yes = a?.categories?.map((c) => /\bturned_?out\b/i.test(c));
    const ids = yes?.includes(true) ? rowReader(a!) : null;
    outs.set(key, (f = ids ? (r) => yes![ids(r)] ?? false : null));
  }
  return f;
}

/** The ride a person is on at `t`: of the match `session` where given (-1: any). */
export function rideAt(r: Riders | null, person: number, t: number, session = -1): Ride | null {
  const l = r?.byRider.get(person);
  if (!l) return null;
  let hit: Ride | null = null;
  for (const x of l) {
    if (x.t0 > t && l.length > 1 && session < 0) break;
    if (x.t0 <= t && t <= x.t1 && (session < 0 || x.session === session)) hit = x;
  }
  return hit;
}

const ORDER: Record<Seat, number> = { driver: 0, commander: 1, gunner: 2, '': 3, passenger: 4 };

/** Everybody in the vehicle `key` at `t`: the driver first, then commander, gunners, passengers, each by name. */
export function aboardAt(r: Riders, key: string, t: number, labels: readonly string[]): Ride[] {
  const by = new Map<number, Ride>();
  for (const x of r.byKey.get(key) ?? []) {
    if (x.t0 > t) break;
    if (t <= x.t1) by.set(x.rider, x);
  }
  return [...by.values()].sort((a, b) => ORDER[a.seat] - ORDER[b.seat] || (labels[a.rider] ?? '').localeCompare(labels[b.rider] ?? ''));
}

const places = new WeakMap<Ride[], Map<Ride, number>>();

/** The place somebody took when they got in: the first nobody had then, the driver before the others. They keep it when others get out. */
function placeNo(r: Riders, ride: Ride): number {
  const l = r.byKey.get(ride.key);
  if (!l) return 0;
  let m = places.get(l);
  if (!m) {
    places.set(l, (m = new Map()));
    const taken: { t1: number; n: number }[] = [];
    for (const x of [...l].sort((a, b) => a.t0 - b.t0 || ORDER[a.seat] - ORDER[b.seat] || a.rider - b.rider)) {
      for (let i = taken.length - 1; i >= 0; i--) if (taken[i].t1 <= x.t0) taken.splice(i, 1);
      let n = 0;
      while (taken.some((y) => y.n === n)) n++;
      taken.push({ t1: x.t1, n });
      m.set(x, n);
    }
  }
  return m.get(ride) ?? 0;
}

/** For the figures, every frame: the one whose rows the vehicle goes by (its own track, else who drives it; -1 none), and which of the vehicle's places, counted from 0, they have (`placeNo`). */
export function seatIn(r: Riders, ride: Ride, t: number): { carrier: number; nth: number } {
  let carrier = ride.vehicle;
  for (const x of r.byKey.get(ride.key) ?? []) {
    if (x.t0 > t) break;
    if (t > x.t1 || x.rider === ride.rider) continue;
    if (carrier < 0 && x.moves) carrier = x.rider;
  }
  return { carrier, nth: placeNo(r, ride) };
}

/** A ride in stretches by whose rows the vehicle goes (`seatIn`'s carrier: another takes the wheel), in time order; those nobody's rows say the vehicle's places of are left out. */
export function rideStretches(r: Riders, ride: Ride): { t0: number; t1: number; carrier: number; nth: number }[] {
  const out: { t0: number; t1: number; carrier: number; nth: number }[] = [];
  if (!ride.key) return out;
  const cuts = [ride.t0, ride.t1];
  if (ride.vehicle < 0)
    for (const x of r.byKey.get(ride.key) ?? []) {
      if (x.t0 > ride.t1) break;
      if (x.moves && x.rider !== ride.rider) for (const t of [x.t0, x.t1]) if (t > ride.t0 && t < ride.t1) cuts.push(t);
    }
  cuts.sort((a, b) => a - b);
  for (let i = 1; i < cuts.length; i++) {
    if (cuts[i] === cuts[i - 1] && cuts.length > 2) continue;
    const { carrier, nth } = seatIn(r, ride, (cuts[i - 1] + cuts[i]) / 2);
    const last = out[out.length - 1];
    if (carrier < 0 || carrier === ride.rider) continue;
    if (last && last.carrier === carrier && last.t1 === cuts[i - 1]) last.t1 = cuts[i];
    else out.push({ t0: cuts[i - 1], t1: cuts[i], carrier, nth });
  }
  return out;
}

/** The key of a vehicle's own track (one a match); '' for one nobody ever rode in, and where a name stands for several vehicles. */
export function vehicleKey(r: Riders, person: number, session = -1): string {
  const keys = r.keysOf.get(person);
  if (!keys) return '';
  const here = session < 0 ? keys : keys.filter((k) => k.startsWith(`${session}\u0001`));
  return here.length === 1 ? here[0] : '';
}
