import { describe, expect, it } from 'vitest';
import { align } from './align';
import { lapInfluences, lapState, notRecorded } from './influences';
import type { LapTrace } from './lap';

/** A straight at 50 m/s, a sample every 0.1 s, with channels of `at` seconds. */
function lap(channels: Record<string, (t: number) => number>, game = 'g', id = 'a'): LapTrace {
  const n = 201;
  const make = (f: (t: number) => number) => Float32Array.from({ length: n }, (_, i) => f(i / 10));
  return {
    id, label: id, source: '', game, car: {}, seconds: 20, complete: true, count: n,
    channels: { time: make((t) => t), distance: make((t) => 50 * t), x: make((t) => 50 * t), y: make(() => 0), z: make(() => 0), speed: make(() => 50), ...Object.fromEntries(Object.entries(channels).map(([k, f]) => [k, make(f)])) },
  };
}
const within = (a: number, b: number, v = 1, off = 0) => (t: number) => (t >= a && t < b ? v : off);
const spans = (l: LapTrace) => lapInfluences(align(l, [l]).laps[0]);

describe('what helped or hindered a lap', () => {
  it('finds each span with its times and which way it works', () => {
    const got = spans(lap({ absActive: within(2, 3), drs: within(5, 9), 'puddle.FL': within(10, 11, 0.4), 'puddle.RR': within(10.5, 12, 0.7), pitLimiter: () => 0 }));
    expect(got.map((s) => [s.id, s.effect, Math.round(s.from), Math.round(s.to!)])).toEqual([
      ['abs', 0, 2, 3],
      ['drs', 1, 5, 9],
      ['standing-water', -1, 10, 12],
    ]);
    // The deepest wheel, and it is the recording that says so.
    expect(got[2].level).toBeCloseTo(0.7);
    expect(got.every((s) => s.source === 'recorded' && s.sizeSource === '')).toBe(true);
  });

  it('a car counts as close from the second it is away, and none ahead is no car', () => {
    // 60 m at 50 m/s is more than a second, 40 m less; iRacing writes 0 with nobody ahead.
    const got = spans(lap({ CarDistAhead: (t) => (t < 5 ? 0 : t < 10 ? 60 : t < 12 ? 40 : 60) }));
    expect(got.map((s) => [s.id, s.effect, Math.round(s.from), Math.round(s.to!), s.level])).toEqual([['car-ahead', 0, 10, 12, 40]]);
  });

  it('damage lasts to the end of the lap', () => {
    const got = spans(lap({ damageFront: () => 0, damageLeft: within(4, 6, 12) }));
    expect(got.map((s) => [s.id, s.kind, s.effect, Math.round(s.from), s.to, s.level, s.changes])).toEqual([['damage', 'damage', -1, 4, null, 12, []]]);
    expect(notRecorded([lap({ damageFront: () => 0 })])).not.toContain('damage');
  });

  it('a rear wing that may be opened is not open', () => {
    expect(spans(lap({ DRS_Status: within(3, 8, 2) }))).toEqual([]);
    expect(spans(lap({ DRS_Status: within(3, 8, 3) })).map((s) => s.id)).toEqual(['drs']);
  });

  it('reads the state of the lap, and says what is not there', () => {
    const wheels = (name: string, f: number, r: number) => Object.fromEntries(['FL', 'FR', 'RL', 'RR'].map((w) => [`${name}.${w}`, () => (w[0] === 'F' ? f : r)]));
    const l = lap({ fuel: (t) => 40 - t / 10, absActive: () => 0, ...wheels('tireTemp', 80, 90), ...wheels('tirePressure', 0, 0), ...wheels('tireWear', 0, 0) });
    const s = lapState(l);
    expect([s.fuel, s.fuelShare, ...s.tyreTemp, ...s.tyreWear]).toEqual([40, false, 80, 90, 0, 0]);
    expect(s.tyrePressure[0]).toBeNaN();
    // ABS never cut in: recorded, and never. A pressure of nothing is none.
    expect(notRecorded([l])).toEqual(['tc', 'standing-water', 'car-ahead', 'damage', 'tyre-pressure']);
    expect(lapState(lap({ fuel: () => 0.5 }, 'forza-horizon')).fuelShare).toBe(true);
  });
});
