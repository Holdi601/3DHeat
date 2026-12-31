import { describe, expect, it } from 'vitest';
import { CANON } from '../data/canonical';
import { runSlice } from '../data/slices';
import { synthMatches } from '../insights/standout.synth';
import type { CompareScope } from '../volumes/compare';
import { placesSteps } from './places';

const ALL: CompareScope = { timeLo: -Infinity, timeHi: Infinity, lifetimeNow: null, defaultLifetime: 0, filters: [], groupShown: null, session: -1 };
const run = (...a: Parameters<typeof placesSteps>) => {
  const g = placesSteps(...a);
  for (;;) {
    const r = runSlice(g);
    if (r) return r.value;
  }
};

describe('the busiest places', () => {
  const ds = synthMatches({ matches: 6, seed: 2, samples: 10 });
  const event = ds.attrs.find((a) => a.name === CANON.event)!;
  const kill = event.categories!.indexOf('kill');

  it('counts every shown row once, and each place as a count by hand does', () => {
    const r = run(ds, ALL, 'kills', 500);
    const kills = Array.from(event.data).filter((v) => v === kill).length;
    expect(r.total).toBe(kills);
    expect(r.places.reduce((n, p) => n + p.count, 0)).toBe(kills);
    expect(r.places.map((p) => p.count)).toEqual([...r.places.map((p) => p.count)].sort((a, b) => b - a));
  });

  it('puts the place where the events are', () => {
    // A hundred kills moved onto one spot.
    const one = synthMatches({ matches: 6, seed: 2, samples: 10 });
    const e = one.attrs.find((a) => a.name === CANON.event)!;
    let left = 100;
    for (let i = 0; i < one.count && left; i++)
      if (e.data[i] === kill) {
        one.px[i] = 700;
        one.pz[i] = 300;
        left--;
      }
    const [p] = run(one, ALL, 'kills', 1).places;
    expect(p.count).toBeGreaterThanOrEqual(100);
    expect(Math.hypot(p.x - 700, p.z - 300)).toBeLessThan(p.radius);
  });

  it('tells places apart where a few planes are far out', () => {
    const one = synthMatches({ matches: 6, seed: 2, samples: 10 });
    const rows = [...one.attrs.find((a) => a.name === CANON.event)!.data].flatMap((v, i) => (v === kill ? [i] : []));
    const before = run(one, ALL, 'kills', 1).places[0];
    for (const i of rows.slice(0, 5)) one.px[i] = 5e6;
    const far = { ...one, bounds: { ...one.bounds, maxX: 5e6 } };
    const r = run(far, ALL, 'kills', 1);
    expect(r.total).toBe(rows.length);
    expect(r.places[0].radius).toBeLessThan(2 * before.radius);
    expect(r.places[0].count).toBeLessThan(rows.length / 2);
  });

  it('keeps to the time shown, and says nothing where there is nothing', () => {
    const some = run(ds, { ...ALL, timeLo: 0, timeHi: 600 }, 'rows', 3);
    expect(some.total).toBeGreaterThan(0);
    expect(some.total).toBeLessThan(ds.count);
    expect(run(ds, { ...ALL, timeLo: 1e9 }, 'rows', 3)).toEqual({ total: 0, places: [] });
  });
});
