import { describe, expect, it } from 'vitest';
import { autoMap } from './automap';
import { eventColumnOf, purposeEvents, purposeMapping, purposeOffers, type PurposeId } from './purpose';
import { allocColumns, keepVictims, type HitBlock } from '../vehicle/mass/types';

// A War Thunder-like table: positions, an event column, hit and pose columns, a few measures.
const COLUMNS = ['time', 'event', 'player', 'team', 'life', 'Vehicle', 'x', 'y', 'z', 'heading', 'speed', 'other', 'otherVehicle', 'weapon', 'hitLocalX', 'turretYaw', 'rpm', 'fuel', 'won'];
const NUMERIC = COLUMNS.map((c) => !['event', 'player', 'team', 'life', 'Vehicle', 'other', 'otherVehicle', 'weapon'].includes(c));
const ROWS = [
  ['0.1', 'position', 'a', '1', 'a#1', 't_72', '1', '2', '3', '90', '5', '', '', '', '', '0.1', '2000', '0.8', '1'],
  ['0.2', 'shot', 'a', '1', 'a#1', 't_72', '1', '2', '3', '90', '5', 'b', 'm1', 'gun', '0.4', '0.1', '2000', '0.8', '1'],
  ['0.3', 'kill', 'a', '1', 'a#1', 't_72', '1', '2', '3', '90', '5', 'b', 'm1', 'gun', '', '0.1', '2000', '0.8', '1'],
];
const base = () => {
  const m = autoMap({ columns: COLUMNS, rows: ROWS, numeric: NUMERIC, fileCount: 50 });
  // As the load plan leaves it: the ordinary measures wait in the files, the rest is kept.
  return { ...m, extra: [...new Set([...m.extra, 'event', 'other', 'otherVehicle', 'weapon', 'Vehicle', 'won'])], onDemand: ['rpm', 'fuel', 'turretYaw', 'hitLocalX', 'speed'] };
};
const kept = (m: { extra: string[] }) => new Set(m.extra);

describe('loading for a purpose', () => {
  it('kills and deaths: only those rows, who/with what/which side kept, the measures left in the files', () => {
    const m = purposeMapping('kills', base(), COLUMNS, ['position', 'shot', 'kill', 'death'], true)!;
    expect(m.rowFilter).toEqual([{ column: 'event', kind: 'set', values: expect.arrayContaining(['kill', 'death', 'dead']) }]);
    expect(m.rowFilter![0].kind === 'set' && m.rowFilter![0].values.every((v) => /kill|death|dead|died|destroy|frag/i.test(v))).toBe(true);
    for (const c of ['event', 'other', 'otherVehicle', 'weapon', 'Vehicle', 'won']) expect(kept(m).has(c)).toBe(true);
    for (const c of ['rpm', 'fuel', 'turretYaw', 'hitLocalX']) expect(kept(m).has(c)).toBe(false);
    // Nothing is lost for good: a view that wants a measure reads it later.
    expect(m.onDemand).toEqual(expect.arrayContaining(['rpm', 'fuel', 'turretYaw']));
    // The position, time and who are the base's.
    expect([m.x, m.y, m.z, m.time]).toEqual([base().x, base().y, base().z, base().time]);
  });

  it('kills from a sample without any: the usual names still kept, so later rows are not lost', () => {
    const values = purposeEvents('kills', ['position', 'shot']);
    expect(values).toEqual(expect.arrayContaining(['kill', 'death']));
    expect(values).not.toContain('position');
  });

  it('where everyone goes: only the position rows where the table marks them, no shots or hit columns', () => {
    const m = purposeMapping('moves', base(), COLUMNS, ['position', 'shot', 'kill'], true)!;
    expect(m.rowFilter).toEqual([{ column: 'event', kind: 'set', values: expect.arrayContaining(['position']) }]);
    expect(kept(m).has('other')).toBe(false);
    expect(kept(m).has('weapon')).toBe(false);
    expect(kept(m).has('Vehicle')).toBe(true);
  });

  it('where everyone goes in a table of samples only: every row kept', () => {
    const m = purposeMapping('moves', base(), COLUMNS, ['sampled_a', 'sampled_b'], true)!;
    expect(m.rowFilter).toEqual([]);
  });

  it('a text file: columns not kept are left out (a text file reads no column alone)', () => {
    const m = purposeMapping('kills', base(), COLUMNS, ['kill'], false)!;
    expect(m.onDemand).toEqual([]);
  });

  it('everything is the base mapping; a hit purpose is no row load; kills need an event column', () => {
    const b = base();
    expect(purposeMapping('everything', b, COLUMNS, [], true)).toBe(b);
    expect(purposeMapping('vehicleHits', b, COLUMNS, [], true)).toBeNull();
    const noEvent = COLUMNS.filter((c) => c !== 'event');
    expect(eventColumnOf(noEvent)).toBeNull();
    expect(purposeMapping('kills', b, noEvent, [], true)).toBeNull();
  });

  it('offers by game and columns: War Thunder vehicle hits, CS2 person hits, kills only with an event column', () => {
    const on = (o: ReturnType<typeof purposeOffers>, id: PurposeId) => o.find((x) => x.id === id)!.offered;
    const wt = purposeOffers({ gameId: 'warthunder', columns: COLUMNS, names: ['a.parquet'] });
    expect(on(wt, 'vehicleHits')).toBe(true);
    expect(on(wt, 'personHits')).toBe(false);
    expect(on(wt, 'kills')).toBe(true);
    const cs = purposeOffers({ gameId: 'cs2', columns: ['tick', 'event', 'x', 'y', 'z'], names: ['m.parquet'] });
    expect(on(cs, 'personHits')).toBe(true);
    expect(on(cs, 'vehicleHits')).toBe(false);
    const gps = purposeOffers({ gameId: null, columns: ['lat', 'lon', 'time'], names: ['ride.gpx'] });
    expect(on(gps, 'kills')).toBe(false);
    expect(on(gps, 'moves')).toBe(true);
    expect(on(gps, 'everything')).toBe(true);
    // Before the columns are read (a switch from a hit view): the row views stand.
    const early = purposeOffers({ gameId: null, columns: null, names: [] });
    expect(['kills', 'moves', 'everything'].every((id) => on(early, id as PurposeId))).toBe(true);
    // An IL-2 report or a Tacview recording by its name.
    expect(on(purposeOffers({ gameId: null, columns: null, names: ['missionReport(2026-01-01_10-00-00)[0].txt'] }), 'vehicleHits')).toBe(true);
  });
});

describe('a hit load that keeps some vehicles (memory full)', () => {
  it('keeps only the hits on the vehicles picked, every column cut the same way', () => {
    const cols = allocColumns(5);
    const victims = [0, 1, 0, 2, 1];
    victims.forEach((v, i) => {
      cols.victim[i] = v;
      cols.time[i] = i;
      cols.calibre[i] = 100 + i;
    });
    const b = { cols, vehicles: ['t_72', 'm1', 'leo'], players: [], teams: [], ammoTypes: [], ammoNames: [], match: {} as HitBlock['match'], rows: 9, kept: 5, ms: 0, native: false } as HitBlock;
    const k = keepVictims(b, new Set(['t_72', 'leo']));
    expect(k.cols.n).toBe(3);
    expect([...k.cols.time]).toEqual([0, 2, 3]);
    expect([...k.cols.calibre]).toEqual([100, 102, 103]);
    expect([...k.cols.victim].map((v) => k.vehicles[v])).toEqual(['t_72', 't_72', 'leo']);
    // Every hit on a kept vehicle: the same block, no copy.
    expect(keepVictims(b, new Set(['t_72', 'm1', 'leo']))).toBe(b);
  });
});
