import { expect, it } from 'vitest';
import { markCarsAhead } from './carAhead';
import type { LapTrace } from './lap';

const drive = (from: number, seconds: number, metres: (t: number) => number, side = 0, t0 = 0) => {
  const n = Math.round(seconds * 10) + 1;
  const col = (f: (t: number) => number) => Float32Array.from({ length: n }, (_, i) => f(i / 10));
  return { time: col((t) => t0 + t), x: col((t) => from + metres(t)), z: col(() => side), speed: col(() => 50) };
};
const lap = (channels: Record<string, Float32Array>) => ({ channels, count: channels.time.length }) as unknown as LapTrace;

it('measures the nearest car ahead on the clock the whole session shares', () => {
  const laps = [lap(drive(0, 10, (t) => 50 * t)), lap(drive(500, 10, (t) => 50 * t))];
  // One 40 m ahead that pulls away in the second lap, one behind, one coming the other way beside the road.
  const ahead = drive(40, 20, (t) => (t < 10 ? 50 * t : 500 + 60 * (t - 10)));
  markCarsAhead(laps, [ahead, drive(-30, 20, (t) => 50 * t), drive(1000, 20, (t) => -50 * t, 6)]);
  expect(laps[0].channels.carAhead[50]).toBeCloseTo(40, 3);
  expect(laps[1].channels.carAhead[0]).toBeCloseTo(40, 3);
  expect(laps[1].channels.carAhead[50]).toBeCloseTo(90, 3);
});

it('does not take the clock of the others for one that starts with a whole lap, unless the file says when it began', () => {
  // Ten seconds on the grid come first: the other car stood 40 m ahead and drove off with the player.
  const ahead = drive(40, 30, (t) => 50 * Math.max(0, t - 10));
  const whole = () => ({ ...lap(drive(0, 10, (t) => 50 * t)), complete: true });
  const unsaid = whole();
  markCarsAhead([unsaid], [ahead]);
  expect(unsaid.channels.carAhead).toBeUndefined();
  const said = [whole(), { ...lap(drive(500, 10, (t) => 50 * t)), complete: true }];
  markCarsAhead(said, [ahead], [10, 20]);
  expect(said[0].channels.carAhead[50]).toBeCloseTo(40, 3);
  expect(said[1].channels.carAhead[50]).toBeCloseTo(40, 3);
});

it('says nothing where a lap does not go on from the one before, or without other cars', () => {
  const laps = [lap(drive(0, 10, (t) => 50 * t)), lap(drive(2000, 10, (t) => 50 * t))];
  markCarsAhead(laps, []);
  expect(laps[0].channels.carAhead).toBeUndefined();
  markCarsAhead(laps, [drive(40, 20, (t) => 50 * t)]);
  expect(laps[0].channels.carAhead).toBeDefined();
  expect(laps[1].channels.carAhead).toBeUndefined();
});
