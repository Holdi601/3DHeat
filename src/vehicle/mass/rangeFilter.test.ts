/** The number filters between two ends (the panel's sliders): the ends, hits without the number, the counts, the histogram. */
import { describe, expect, it } from 'vitest';
import { compileFilter, RANGE_FIELDS, spansOf, type HitFilter } from './analyze';
import type { ViewRequest } from './hitWorker';
import { syntheticBlocks } from './hitsFixture';
import { rowsOf, view } from './queries';
import { firedFrom } from './scan';
import { cleanFilter } from './sessionHits';
import { HitStore } from './store';
import { codeDist, distOf, FLAG_DIST } from './types';

const store = (() => {
  const s = new HitStore();
  for (const b of syntheticBlocks(5, 6, 200)) s.add(b);
  s.deriveFlights();
  return s;
})();
const rows = rowsOf(store, 'tank_a', 'model');
const kept = (f: HitFilter) => [...rows].filter(compileFilter(store, f));
const dist = (i: number) => distOf(store.cols, i);

describe('distance between two ends', () => {
  it('keeps the hits within both ends, the ends included', () => {
    const known = [...rows].map(dist).filter((d) => !Number.isNaN(d)).sort((a, b) => a - b);
    const lo = known[Math.floor(known.length * 0.3)], hi = known[Math.floor(known.length * 0.7)];
    const got = kept({ distance: [lo, hi] });
    expect(got.length).toBe(known.filter((d) => d >= lo && d <= hi).length);
    expect(got.map(dist)).toContain(lo);
    expect(got.map(dist)).toContain(hi);
    expect(kept({ distance: [null, hi] }).length).toBe(known.filter((d) => d <= hi).length);
    expect(kept({ distance: [lo, null] }).length).toBe(known.filter((d) => d >= lo).length);
    expect(kept({ distance: [null, null] }).length).toBe(rows.length);
  });

  it('hits without a distance: all shown without a range, left out with one, let in when asked', () => {
    const none = [...rows].filter((i) => Number.isNaN(dist(i))).length;
    expect(none).toBeGreaterThan(0);
    const without = kept({ distance: [0, 1000] }).length;
    expect(kept({ distance: [0, 1000], unknown: ['distance'] }).length).toBe(without + none);
    // Only for the number it is asked for.
    expect(kept({ distance: [0, 1000], unknown: ['calibre'] }).length).toBe(without);
  });

  it('works together with the other filters', () => {
    const both = kept({ distance: [300, 1500], calibre: [100, null], results: ['penetration'] });
    const one = new Set(kept({ distance: [300, 1500] })), two = new Set(kept({ calibre: [100, null] })), three = new Set(kept({ results: ['penetration'] }));
    expect(both).toEqual([...rows].filter((i) => one.has(i) && two.has(i) && three.has(i)));
  });

  it('the view counts what the filter keeps, and tells the ends and the unknown of the vehicle, whatever the filter', () => {
    const q = (filter: HitFilter, draft = false): ViewRequest =>
      ({ type: 'view', id: 1, vehicle: 'tank_a', grouping: 'model', platesKey: null, filter, metric: 'rate', centre: 'overall', minHits: 3, compare: null, marks: 100, markBy: 'result', charts: [], top: [], plate: null, heat: null, draft }) as unknown as ViewRequest;
    const all = view(store, q({}), undefined), some = view(store, q({ distance: [500, 900] }), undefined);
    expect(all.kept).toBe(rows.length);
    expect(some.hits).toBe(rows.length);
    expect(some.kept).toBe(kept({ distance: [500, 900] }).length);
    expect(some.spans.distance).toEqual(all.spans.distance);
    // While a slider is dragged the histogram is not sent again.
    expect(view(store, q({ distance: [500, 900] }, true), undefined).spans).toEqual({});
  });
});

describe('the histogram over a slider', () => {
  it('spans the data, and its bars and the unknown add up to every hit', () => {
    const spans = spansOf(store, rows, null);
    for (const f of RANGE_FIELDS) {
      const s = spans[f];
      if (!s) continue;
      expect(s.bins.reduce((a, b) => a + b, 0) + s.unknown).toBe(rows.length);
      expect(s.lo).toBeLessThanOrEqual(s.hi);
    }
    const known = [...rows].map(dist).filter((d) => !Number.isNaN(d));
    expect(spans.distance!.lo).toBeCloseTo(Math.min(...known), 3);
    expect(spans.distance!.hi).toBeCloseTo(Math.max(...known), 3);
    // No armour model, no angles: no slider.
    expect(spans.angle).toBeUndefined();
  });
});

describe('distances', () => {
  it('are kept to a quarter metre in tank fights, to 4 m at a ship\'s or missile\'s range', () => {
    for (const m of [0, 12.25, 850.5, 8000, 8192, 14_300, 38_000, 120_000]) {
      const c = { flags: Uint16Array.of(FLAG_DIST), dist: Uint16Array.of(codeDist(m)) } as unknown as Parameters<typeof distOf>[0];
      expect(Math.abs(distOf(c, 0) - m)).toBeLessThanOrEqual(m < 8192 ? 0.125 : 2);
    }
    expect(distOf({ flags: Uint16Array.of(0), dist: Uint16Array.of(400) } as unknown as Parameters<typeof distOf>[0], 0)).toBeNaN();
  });

  it('of a shell without a shot id: from the shot of its gunner that fits its flight and aim', () => {
    // World units of 30 m: 400 units are 12 km, a flight of about 20 s.
    const fired = new Map([['g|406', [
      { time: 0, x: 0, z: 0, toX: 400, toZ: 0 },
      { time: 2, x: 5, z: 0, toX: 0, toZ: 400 },
    ]]]);
    expect(firedFrom(fired, 'g|406', 20, 400, 2)).toBeCloseTo(Math.hypot(400, 2) * 30, 3);
    expect(firedFrom(fired, 'g|406', 22, 5, 398)).toBeCloseTo(398 * 30, 3);
    // Before any shot, too soon for the way, another gun: unknown rather than guessed.
    expect(firedFrom(fired, 'g|406', -1, 400, 2)).toBeNaN();
    expect(firedFrom(fired, 'g|406', 3, 400, 2)).toBeNaN();
    expect(firedFrom(fired, 'g|152', 20, 400, 2)).toBeNaN();
  });
});

describe('a session\'s filter', () => {
  it('carries the ends and what is let in, and nothing made up', () => {
    const f = cleanFilter({ distance: [100, 900], damage: [null, 20], unknown: ['distance'] });
    expect(f.distance).toEqual([100, 900]);
    expect(f.damage).toEqual([null, 20]);
    expect(f.unknown).toEqual(['distance']);
    expect(cleanFilter({ unknown: ['nonsense'] }).unknown).toBeUndefined();
  });
});
