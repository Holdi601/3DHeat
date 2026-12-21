import { describe, expect, it } from 'vitest';
import { gridPlaceIn, latLonIn, mgrsToLatLon } from './gridRefs';
import { threatIn } from './briefingContacts';
import type { MissionState } from './index';
import { DCS_PROJECTIONS, fromDcs } from '../../world/dcsProjection';
import { formatLatLon, toMgrs } from '../../world/mgrs';

const mission = (format: string, map: string, bull = { x: -280000, z: 650000 }) =>
  ({ format, map, places: [{ name: 'Bullseye (Blue)', kind: 'bullseye', at: { ...bull, y: 0 }, side: 'blue' }] }) as unknown as MissionState;

describe('map references in a briefing', () => {
  // A point of the Caucasus theatre (DCS x north, z east), and how a briefing would write it.
  const proj = DCS_PROJECTIONS.Caucasus;
  const at = { x: -281234, z: 647890 };
  const [lat, lon] = fromDcs(proj, at.x, at.z);

  it('reads MGRS, full and short, onto the DCS theatre', () => {
    const m = mission('dcs-miz', 'DCS: Caucasus');
    const full = toMgrs(lat, lon, 5);
    const p = gridPlaceIn(`SA-11 battery at ${full}.`, m, 'blue')!;
    expect(Math.hypot(p.at.x - at.x, p.at.z - at.z)).toBeLessThan(3);
    // The square and four digits a side: the middle of the 10 m square, zone and band from the map.
    const short = full.split(' ').slice(1).join(' ');
    const q = gridPlaceIn(`Expect AAA near MGRS ${short}`, m, 'blue')!;
    expect(Math.hypot(q.at.x - at.x, q.at.z - at.z)).toBeLessThan(10);
    const coarse = `${full.split(' ')[1]} ${full.split(' ')[2].slice(0, 2)} ${full.split(' ')[3].slice(0, 2)}`;
    const r = gridPlaceIn(`Armour in ${coarse}`, m, 'blue')!;
    expect(Math.hypot(r.at.x - at.x, r.at.z - at.z)).toBeLessThan(1500);
    // A flight level is no grid square.
    expect(gridPlaceIn('Bandits at FL 2500', m, 'blue')).toBeNull();
  });

  it('reads latitude and longitude in the usual ways', () => {
    const m = mission('dcs-miz', 'DCS: Caucasus');
    const p = gridPlaceIn(`SAM site at ${formatLatLon(lat, lon)}`, m, 'blue')!;
    expect(Math.hypot(p.at.x - at.x, p.at.z - at.z)).toBeLessThan(5);
    const dm = (v: number, h: string) => `${h}${Math.floor(v)} ${((v % 1) * 60).toFixed(3)}`;
    const q = gridPlaceIn(`Bandits near ${dm(lat, 'N')} ${dm(lon, 'E')}`, m, 'blue')!;
    expect(Math.hypot(q.at.x - at.x, q.at.z - at.z)).toBeLessThan(5);
    expect(latLonIn(`${lat.toFixed(4)}N ${lon.toFixed(4)}E`)).toMatchObject({ lat: expect.closeTo(lat, 3), lon: expect.closeTo(lon, 3) });
    // Far off the theatre: no place of this map.
    expect(gridPlaceIn('Enemy at N10 00.000 W080 00.000', m, 'blue')).toBeNull();
  });

  it('reads Arma grid references, Arma 3 with its north the board\'s -z, and so Reforger\'s', () => {
    expect(gridPlaceIn('Enemy armour at grid 045 123', mission('arma-sqm', 'Altis'), 'west')!.at).toEqual({ x: 4550, y: 0, z: -12350 });
    expect(gridPlaceIn('Enemy armour at grid 045123', mission('reforger-layer', 'Everon'), 'us')!.at).toEqual({ x: 4550, y: 0, z: -12350 });
    expect(gridPlaceIn('Infantry in GR 0412', mission('arma-sqm', 'Altis'), 'west')!.at).toEqual({ x: 4500, y: 0, z: -12500 });
    expect(gridPlaceIn('grid 04512', mission('arma-sqm', 'Altis'), 'west')).toBeNull();
    // Not read where the game's map squares are the map's own.
    expect(gridPlaceIn('Enemy at grid 045123', mission('il2-mission', 'stalingrad'), 'red')).toBeNull();
  });

  it('turns MGRS back into the place it names, anywhere on earth', () => {
    for (const [la, lo] of [[48.85, 2.35], [-33.9, 18.4], [64.1, -21.9], [35.7, 139.7]]) {
      const ref = toMgrs(la, lo, 5).split(' ');
      const back = mgrsToLatLon(Number(ref[0].slice(0, -1)), ref[0].slice(-1), ref[1], ref[2] + ref[3])!;
      expect(back[0]).toBeCloseTo(la, 3);
      expect(back[1]).toBeCloseTo(lo, 3);
    }
    expect(threatIn('SA-11 battery at 38T KM 123 456')?.word).toBe('SA-11');
  });
});
