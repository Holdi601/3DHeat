import { describe, expect, it } from 'vitest';
import { Domain } from '../figures/symbolClass';
import { MotionModel } from '../figures/motion';
import { datasetOf, type Row } from '../nearmiss/fixture';
import type { Dataset, GeoReference } from '../state/types';
import { geoFrame } from '../world/geoFrame';
import { cameraFrame } from './camera';
import { EarthUnits, type HeightAt } from './earthUnits';
import { WGS84 } from './geodesy';
import { GameGround, lowLift, REST_M } from './gameGround';
import { PIECE_BEGINS, TRAIL_STRIDE, Trails } from './trails';

const geo = { lat0: 47.5, lon0: 8.5, projection: 'tangent-plane', east: 'x', north: 'z', up: 'y' } as GeoReference;
/** The airfield as the game has it, and the real ground there: 12 m lower, as on real recordings. */
const FIELD = 525;
const EARTH = FIELD - 12;
/** That ground, and the sea further east. */
const ground: HeightAt = (_, lon) => (lon > 9 ? 0 : EARTH);

function placed(rows: Row[], agl?: (r: Row) => number): Dataset {
  const d = datasetOf(rows, {}) as Dataset;
  const lim = (a: Float32Array): [number, number] => [a.reduce((x, y) => Math.min(x, y), Infinity), a.reduce((x, y) => Math.max(x, y), -Infinity)];
  const [[minX, maxX], [minY, maxY], [minZ, maxZ]] = [lim(d.px), lim(d.py), lim(d.pz)];
  if (agl) d.attrs.push({ name: 'AGL', kind: 'number', data: Float32Array.from(rows, agl) } as unknown as Dataset['attrs'][number]);
  return Object.assign(d, { geo, teamId: null, teamLabels: [], timeRange: [0, 300], bounds: { minX, maxX, minY, maxY, minZ, maxZ } });
}

/** Stands for a minute, taxis, takes off and climbs away, another flies past low; a truck beside; one more on a carrier under way. */
const mission = (): Row[] => {
  const rows: Row[] = [];
  const put = (time: number, who: string, x: number, y: number, z: number, Type: string, Name: string) => rows.push({ time, who, x, y, z, Name, Type });
  let x = 0;
  let y = FIELD + REST_M;
  for (let i = 0; i <= 600; i++) {
    const t = i / 2;
    const v = t < 60 ? 0 : t < 90 ? 10 : t < 120 ? 10 + (t - 90) * 3 : 100;
    x += v / 2;
    if (t > 120) y += 4;
    put(t, 'Jet', x, y, 0, 'Air+FixedWing', 'F-16C');
    put(t, 'Truck', 100, FIELD, 150, 'Ground+Vehicle', 'Ural-375');
    put(t, 'Passer', t * 150 - 15_000, FIELD + 40, 400, 'Air+FixedWing', 'Su-25');
    put(t, 'Ship', 90_000 + t * 10, 0, 0, 'Sea+Watercraft+AircraftCarrier', 'CVN-72');
    put(t, 'On deck', 90_000, 20, 0, 'Air+FixedWing', 'FA-18C_hornet');
  }
  return rows;
};

const done = <T>(g: Generator<void, T, void>): T => {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
};
function look(d: Dataset): { u: EarthUnits; model: MotionModel; at: (who: string, t: number, ground?: HeightAt | null) => number } {
  const u = new EarthUnits(d, geoFrame(d)!);
  const model = MotionModel.of(d)!;
  u.game = done(GameGround.make(model, u.place, (p) => u.domain(model.knots[model.start[p]])));
  const camera = cameraFrame(WGS84, { lat: 47.5, lon: 8.5, height: FIELD, range: 5000, heading: 0, tilt: 0.8 }, 1600, 900);
  let now = 0;
  const at = (who: string, t: number, under: HeightAt | null = ground) => {
    u.build({ time: t, session: -1, camera, dpr: 1, heightAt: under, now: (now += 5000), minPixels: 0, stale: 10 });
    return u.heights[u.indexOf(d.personLabels.indexOf(who))];
  };
  return { u, model, at };
}

describe('what flies low goes by the ground', () => {
  const cases: Array<[string, Dataset]> = [
    ['found from what stands there', placed(mission())],
    ['said by the recording', placed(mission(), (r) => (r.who === 'Truck' ? 0 : (r.y as number) - (r.who === 'On deck' || r.who === 'Ship' ? 0 : FIELD)))],
  ];
  it.each(cases)('the game\'s ground %s', (_, d) => {
    const { at } = look(d);
    // Parked, taxiing and on its take-off run: on the ground, not 12 m over it.
    for (const t of [0, 30, 75, 100, 118]) expect(at('Jet', t)).toBeCloseTo(EARTH + REST_M, 0);
    // Far up: where it was.
    expect(at('Jet', 300)).toBeCloseTo(FIELD + REST_M + 1440, 0);
    // The one that passes low keeps most of its height over the ground.
    expect(at('Passer', 100)).toBeLessThan(FIELD + 33);
    expect(at('Truck', 50)).toBeCloseTo(EARTH, 1);
    // On a deck nothing is pulled to the sea or lifted off.
    expect(at('On deck', 50)).toBeCloseTo(20, 1);
  });

  it('climbs without a step from the runway to the sky', () => {
    const { at } = look(cases[0][1]);
    let last = at('Jet', 119);
    let up = 0;
    for (let t = 119.1; t < 200; t += 0.1) {
      const h = at('Jet', t);
      up = Math.max(up, h - last);
      expect(h).toBeGreaterThan(last - 0.02);
      last = h;
    }
    // It climbs 0.8 m in this time.
    expect(up).toBeLessThan(1.2);
  });

  it('stands on the flat map too', () => {
    const { at } = look(cases[0][1]);
    expect(at('Jet', 30, null)).toBeCloseTo(REST_M, 0);
    expect(at('Jet', 300, null)).toBeGreaterThan(800);
  });

  it('has its trail under it', () => {
    const d = cases[0][1];
    const { u, model, at } = look(d);
    const t = done(Trails.make(model, u.place, -1, (p) => u.trail(model, p), u.game));
    const runs = t.runs(0, 300);
    let tick = 0;
    for (let i = 0; i < 2000 && t.rounds < 2; i++) t.settle(runs, ground, 1, () => (tick += 0.4));
    const p = d.personLabels.indexOf('Jet');
    for (let i = t.starts[p]; i < t.starts[p + 1]; i++) {
      if (t.words[i * TRAIL_STRIDE + 8] & PIECE_BEGINS) continue;
      expect(t.heights[i] + t.data[i * TRAIL_STRIDE + 7]).toBeCloseTo(at('Jet', t.time(i)), 0);
    }
  });

  it('takes one that hangs in the sky for no landing', () => {
    const rows: Row[] = [];
    for (let i = 0; i <= 200; i++) rows.push({ time: i, who: 'Stuck', x: i < 50 ? i * 200 : i < 60 ? 10_000 : 10_000 + (i - 60) * 200, y: 2500, z: 0, Name: 'F-16C', Type: 'Air+FixedWing' });
    const { u } = look(placed(rows));
    expect(u.domain(0)).toBe(Domain.Air);
    expect(u.game!.under(0, 55, 10_000, 0, { height: 0, share: 0 })).toBe(false);
  });

  it('counts whole on the ground and not at all far above it, more slowly the more there is', () => {
    expect(lowLift(526, 525, 513)).toBe(-12);
    expect(lowLift(700, 525, 513)).toBeCloseTo(0);
    expect(lowLift(700, 525, 325)).toBeLessThan(-150);
    expect(lowLift(526, 525, 513, 0.5)).toBe(-6);
  });
});
