import { beforeAll, describe, expect, it } from 'vitest';
import { setLanguage } from '../i18n';
import { dataset, person, type Row } from '../damage/testRows';
import { damageLogOf } from '../damage/read';
import { killedBy } from '../damage/killedBy';
import { outagesFor } from '../damage/repairs';
import { eventRows } from '../ui/replay/replayData';
import type { Dataset } from '../state/types';
import { domainAt } from '../ui/replay/kindFields';
import { vehicleNow, type Unit } from '../ui/replay/units';
import { showTeamsOf } from './sessionTeams';
import { positionRows } from './positionRows';
import { parseOcap } from './ocap';
import { sliceFrame } from './slices';
import { aboardAt, looksOut, rideAt, ridersOf, ridersSoon, rideStretches, saysRiders, seatIn, seatOf, vehicleKey, type Ride, type Riders } from './riders';

beforeAll(() => setLanguage('en'));

// Made-up rows in the shape of each converter's table; no recording, no real player.
const made = (rows: Row[]) => Object.assign(dataset(rows), { timeSorted: true });
const names = (d: Dataset, l: Ride[]) => l.map((r) => `${d.personLabels[r.rider]}${r.seat ? ` ${r.seat}` : ''}`);

describe('who sits in what', () => {
  /** As `heat3d-reforger-demo` writes it: a row per person and vehicle per tick, the seat on the rider's own rows. */
  const reforger = () => {
    const rows: Row[] = [];
    const veh = { who: 'BTR70 3', type: 'Vehicle', vehicle: 'BTR70', entity: 3, vehicleId: 3 };
    const seated = (who: string, entity: number, seat: string, seatName: string) => ({ who, type: 'Soldier', event: 'seated', vehicle: 'BTR70', vehicleId: 3, entity, seat, seatName });
    for (let t = 0; t <= 10; t++) {
      rows.push({ time: t, event: 'vehicle', ...veh });
      rows.push(t < 2 ? { time: t, event: 'position', who: 'Ann', type: 'Soldier', entity: 0, vehicleId: -1 } : { time: t, ...seated('Ann', 0, 'PILOT', 'Driver') });
      rows.push({ time: t, ...seated('Gus 1', 1, 'TURRET', 'Gunner') });
      rows.push(t < 6 ? { time: t, ...seated('Pat 2', 2, 'CARGO', '') } : { time: t, event: 'position', who: 'Pat 2', type: 'Soldier', entity: 2, vehicleId: -1 });
    }
    rows.push(
      { time: 4, event: 'damaged', ...veh, type: 'Event', other: 'Enemy 4', weapon: 'RPG7', hitZone: 'Engine', damageKind: 'explosion', damage: 300 },
      { time: 4, event: 'module', ...veh, type: 'Event', partName: 'Engine', moduleState: 'out', partHealth: 0 },
      { time: 7, event: 'module', ...veh, type: 'Event', partName: 'Engine', moduleState: 'repaired', partHealth: 0.6 },
      { time: 9, event: 'damaged', ...veh, type: 'Event', other: 'Enemy 4', weapon: 'RPG7', hitZone: 'Hull', damageKind: 'explosion', damage: 900, victim: 3, killer: 4 },
      { time: 9, event: 'killed', ...veh, type: 'Event', other: 'Enemy 4', weapon: 'RPG7', victim: 3, killer: 4 },
    );
    return made(rows.sort((a, b) => (a.time as number) - (b.time as number)));
  };

  it('Arma Reforger: driver, gunner and passenger, from getting in to getting out', () => {
    const d = reforger();
    const r = ridersOf(d)!;
    expect(r.seats).toBe(true);
    const key = vehicleKey(r, person(d, 'BTR70 3'));
    expect(names(d, aboardAt(r, key, 4, d.personLabels))).toEqual(['Ann driver', 'Gus 1 gunner', 'Pat 2 passenger']);
    expect(names(d, aboardAt(r, key, 8, d.personLabels))).toEqual(['Ann driver', 'Gus 1 gunner']);
    expect(names(d, aboardAt(r, key, 1, d.personLabels))).toEqual(['Gus 1 gunner', 'Pat 2 passenger']);
    expect(rideAt(r, person(d, 'Ann'), 1)).toBeNull();
    expect(rideAt(r, person(d, 'Ann'), 5)).toMatchObject({ name: 'BTR70', vehicle: person(d, 'BTR70 3'), seat: 'driver', moves: true });
    // The vehicle itself rides in nothing.
    expect(rideAt(r, person(d, 'BTR70 3'), 5)).toBeNull();
  });

  it("Arma Reforger: a vehicle's and a rider's samples are places, not events in the list", () => {
    const d = reforger();
    const { own, ids } = positionRows(d);
    const at = (event: string) => d.attrs.find((a) => a.name === 'event')!.categories!.indexOf(event);
    expect([own![at('vehicle')], own![at('seated')], own![at('damaged')]]).toEqual([1, 1, 0]);
    expect(ids).not.toBeNull();
    expect([...new Set(eventRows(d)!.labels.all())].sort()).toEqual(['damaged', 'killed', 'module']);
  });

  it('Arma Reforger: who hit it, which part went out and came back, what killed it', () => {
    const d = reforger();
    const log = damageLogOf(d);
    const btr = person(d, 'BTR70 3');
    expect([...log.events].filter((e) => e.victimPerson === btr).map((e) => [e.attacker, e.part, e.kind, e.amount])).toEqual([
      ['Enemy 4', 'Engine', 'explosion', 300],
      ['Enemy 4', 'Hull', 'explosion', 900],
    ]);
    expect(outagesFor(log, btr)).toMatchObject([{ id: 'Engine', t0: 4, t1: 7, health: expect.closeTo(0.6) }]);
    expect(killedBy(log, d, btr, 9.5)).toMatchObject({ by: 'Enemy 4', ammo: 'RPG7' });
  });

  it("Squad: the one at the controls by the vehicle's samples, a passenger from the seat event until they walk again", () => {
    const d = made([
      { time: 0, who: 'Ann', event: 'spawn', type: 'Vehicle', vehicle: 'BP_BTR80', entity: 70 },
      { time: 1, who: 'Ann', event: 'position', type: 'Soldier', entity: 10 },
      { time: 1, who: 'Pat', event: 'position', type: 'Soldier', entity: 11 },
      { time: 2, who: 'Ann', event: 'seat', type: 'Vehicle', vehicle: 'BP_BTR80', entity: 70, seat: '' },
      { time: 2.1, who: 'Ann', event: 'vehicle', type: 'Vehicle', vehicle: 'BP_BTR80', entity: 70, seat: '' },
      { time: 3, who: 'Pat', event: 'seat', type: 'Vehicle', vehicle: 'BP_BTR80', entity: 70, seat: 'BP_BTR80_Turret' },
      { time: 6, who: 'Ann', event: 'spawn', type: 'Vehicle', vehicle: 'BP_Truck', entity: 71 },
      { time: 8, who: 'Ann', event: 'vehicle', type: 'Vehicle', vehicle: 'BP_BTR80', entity: 70, seat: '' },
      { time: 9, who: 'Pat', event: 'position', type: 'Soldier', entity: 11 },
      { time: 9, who: 'Ann', event: 'position', type: 'Soldier', entity: 10 },
    ]);
    const r = ridersOf(d)!;
    const ann = rideAt(r, person(d, 'Ann'), 5)!;
    // One stretch, though the seat event names no seat; the claimed vehicle's rows stand on her name: no track of its own.
    expect(r.byRider.get(person(d, 'Ann'))).toHaveLength(1);
    expect(ann).toMatchObject({ t0: 2, t1: 9, seat: 'driver', vehicle: -1, moves: true });
    const pat = rideAt(r, person(d, 'Pat'), 5)!;
    expect(pat).toMatchObject({ seat: 'gunner', moves: false, key: ann.key });
    // The gunner has no places of their own: they go where the driver's rows go.
    expect(seatIn(r, pat, 5)).toEqual({ carrier: person(d, 'Ann'), nth: 1 });
    expect(rideAt(r, person(d, 'Pat'), 9.5)).toBeNull();
  });

  it('Squad: who flies a helicopter has an aircraft card in the air, a tank card in the tank and their own on foot', () => {
    const drives = (time: number, type: string, vehicle: string, entity: number): Row => ({ time, who: 'Ann', event: 'vehicle', type, vehicle, entity, x: time * 5 });
    const d = made([
      { time: 0, who: 'Ann', event: 'position', type: 'Soldier', entity: 10 },
      { ...drives(1.9, 'Helicopter', 'BP_Loach', 70), event: 'seat' },
      ...[2, 3, 4].map((t) => drives(t, 'Helicopter', 'BP_Loach', 70)),
      { time: 5, who: 'Ann', event: 'position', type: 'Soldier', entity: 10 },
      ...[7, 8, 9].map((t) => drives(t, 'Tank', 'BP_M60T', 71)),
      { time: 9.5, who: 'Ann', event: 'position', type: 'Soldier', entity: 10 },
    ]);
    // The card asks per frame: worked out over the first few.
    for (let i = 0; i < 100 && !ridersSoon(d); i++) sliceFrame();
    const ann = person(d, 'Ann');
    expect([0, 3, 5.5, 8, 10].map((t) => domainAt(d, ann, t))).toEqual(['person', 'air', 'person', 'ground', 'person']);
  });

  it('what somebody rides is that of the match on show, of several on one clock', () => {
    const rows: Row[] = [];
    for (let t = 0; t <= 9; t++) {
      rows.push({ time: t, who: 'Ann', event: t ? 'vehicle' : 'seat', type: 'Helicopter', vehicle: 'BP_Loach', entity: 70, x: t });
      rows.push({ time: t, who: 'Ann', event: 'position', type: 'Soldier', vehicle: '', entity: 10, x: 0 });
    }
    const d = Object.assign(made(rows), { sessionId: Uint32Array.from(rows, (_, i) => i % 2), sessionLabels: ['one', 'two'], teamId: new Uint16Array(rows.length), teamLabels: ['red'], personTeam: new Uint16Array(1), personSlot: new Uint16Array(1), teamSizes: Uint32Array.of(1) });
    for (let i = 0; i < 100 && !ridersSoon(d); i++) sliceFrame();
    const u = { persons: [0], vehicles: [''], vehicle: 'BP_M60T', spans: [[0, 9]] } as unknown as Unit;
    const now = (session: number) => {
      showTeamsOf(d, session);
      return [domainAt(d, 0, 5), vehicleNow(d, u, 0, 5)];
    };
    expect(now(0)).toEqual(['air', 'Loach']);
    // On foot in the second: what they are is their track's, not the first one's helicopter.
    expect(now(1)[1]).toBe('BP_M60T');
  });

  it('a table that only says somebody is in a vehicle: which one and with whom stays unsaid', () => {
    const d = made([
      { time: 0, who: 'Ann', event: 'position', inVehicle: 0 },
      { time: 1, who: 'Ann', event: 'position', inVehicle: 1, vehicle: 'Buggy' },
      { time: 5, who: 'Ann', event: 'position', inVehicle: 1, vehicle: 'Buggy' },
    ]);
    const r = ridersOf(d)!;
    expect(rideAt(r, 0, 3)).toMatchObject({ key: '', name: 'Buggy', vehicle: -1 });
    expect(r.byKey.size).toBe(0);
  });

  it('a match without riders is not read for them', () => {
    expect(saysRiders(made([{ time: 0, who: 'A', event: 'position' }]))).toBe(false);
  });

  it('Arma 3: the track of the vehicle a rider is in, not only its name (two trucks of one name)', () => {
    const unit = (id: number, name: string) => ({ id, type: 'unit', name, side: 'WEST', group: 'G', role: 'Rifleman', isPlayer: 1, startFrameNum: 0, positions: [0, 1, 2].map((f) => [[100 + f, 200, 5], 0, 1, f ? 1 : 0, name, 1]) });
    const truck = (id: number, crew: number[]) => ({ id, type: 'vehicle', name: 'HEMTT', class: 'truck', startFrameNum: 0, positions: [0, 1, 2].map((f) => [[100 + f, 200, 5], 0, 1, f ? crew : []]) });
    const t = parseOcap(JSON.stringify({ missionName: 'Made up', worldName: 'Altis', captureDelay: 1, endFrame: 2, entities: [unit(0, 'Ann'), unit(1, 'Bo'), truck(2, [0]), truck(3, [1])], Markers: [], events: [], times: [] }), 'x.json');
    const col = (name: string) => t.data[t.columns.indexOf(name)] as string[];
    expect(new Set(col('RidingUnit').filter(Boolean))).toEqual(new Set(['HEMTT #2', 'HEMTT #3']));
  });

  it('seats by what the games call them', () => {
    expect(['PILOT', 'Driver', 'TURRET', 'CARGO', 'BP_M60T_CmdrSeat', 'Co-Pilot', 'x', ''].map(seatOf)).toEqual(['driver', 'driver', 'gunner', 'passenger', 'commander', 'passenger', '', '']);
  });
});

describe('for the figures', () => {
  /** Whether a vehicle with places of its own has them at `t` (of the match `session`). */
  const ridesNow = (r: Riders, p: number, t: number, session = 0) => (r.byRider.get(p) ?? []).some((x) => x.session === session && rideStretches(r, x).some((y) => y.t0 <= t && t <= y.t1));
  const truck = (rows: Row[]) => made([...rows, ...[0, 1, 2, 3, 4, 5, 6].map((time) => ({ time, who: 'Truck #1', RidingUnit: '', Riding: '' }))].sort((a, b) => a.time - b.time));
  const rides = (who: string, from: number, to: number): Row[] => [0, 1, 2, 3, 4, 5, 6].map((time) => ({ time, who, RidingUnit: time >= from && time <= to ? 'Truck #1' : '', Riding: time >= from && time <= to ? 'Truck' : '' }));

  it('everybody keeps their place when somebody gets out; who gets in takes the free one', () => {
    const d = truck([...rides('Ann', 0, 2), ...rides('Bo', 0, 6), ...rides('Cy', 4, 6)]);
    const r = ridersOf(d)!;
    const place = (who: string, t: number) => seatIn(r, rideAt(r, person(d, who), t)!, t).nth;
    expect([place('Ann', 1), place('Bo', 1), place('Bo', 5), place('Cy', 5)]).toEqual([0, 1, 1, 0]);
  });

  it('only who is in a vehicle with places of its own is in one that can be drawn', () => {
    const d = truck([...rides('Ann', 2, 4), ...rides('Bo', 9, 9)]);
    const r = ridersOf(d)!;
    expect([0, 3, 6].map((t) => ridesNow(r, person(d, 'Ann'), t))).toEqual([false, true, false]);
    expect(ridesNow(r, person(d, 'Bo'), 3)).toBe(false);
    expect(ridesNow(r, person(d, 'Truck #1'), 3)).toBe(false);
  });

  it('who rides in one match is on foot in the other one loaded, at the same moment', () => {
    const both = [0, 1, 2, 3, 4, 5, 6].flatMap((time) => [
      { time, who: 'Truck #1', RidingUnit: '', Riding: '' },
      { time, who: 'Ann', RidingUnit: time >= 2 && time <= 4 ? 'Truck #1' : '', Riding: time >= 2 && time <= 4 ? 'Truck' : '' },
      { time, who: 'Ann', RidingUnit: '', Riding: '' },
    ]);
    const d = Object.assign(made(both), { sessionId: Uint32Array.from(both, (_, i) => (i % 3 === 2 ? 1 : 0)), sessionLabels: ['one', 'two'] });
    const r = ridersOf(d)!;
    expect([ridesNow(r, person(d, 'Ann'), 3, 0), ridesNow(r, person(d, 'Ann'), 3, 1)]).toEqual([true, false]);
  });

  it('goes by who drives, one after the other, and by nobody between them', () => {
    const at = (time: number, who: string, event: string, entity: number): Row => ({ time, who, event, type: event === 'position' ? 'Soldier' : 'Vehicle', vehicle: event === 'position' ? '' : 'BP_Truck', entity, seat: '' });
    const r = ridersOf(made([at(0, 'Pat', 'seat', 70), at(1, 'Ann', 'vehicle', 70), at(4, 'Ann', 'position', 10), at(6, 'Bo', 'vehicle', 70), at(9, 'Bo', 'position', 11), at(10, 'Pat', 'position', 12)]))!;
    const pat = r.byRider.get(0)![0];
    expect(rideStretches(r, pat)).toEqual([{ t0: 1, t1: 4, carrier: 1, nth: 0 }, { t0: 6, t1: 9, carrier: 2, nth: 0 }]);
    // Who drives is carried by nobody.
    expect(rideStretches(r, r.byRider.get(1)![0])).toEqual([]);
  });

  it('looks out of the hatch only where the row says so', () => {
    const d = made([{ time: 0, who: 'Ann', states: '' }, { time: 1, who: 'Ann', states: 'inVehicle+turnedOut' }, { time: 2, who: 'Ann', states: 'inVehicle' }]);
    expect([0, 1, 2].map((r) => looksOut(d)!(r))).toEqual([false, true, false]);
    expect(looksOut(made([{ time: 0, who: 'Ann', states: 'inVehicle' }]))).toBeNull();
    expect(looksOut(made([{ time: 0, who: 'Ann' }]))).toBeNull();
  });
});
