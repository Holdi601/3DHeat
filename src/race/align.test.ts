import { describe, expect, it } from 'vitest';
import { project, referencePath } from './align';
import type { LapTrace } from './lap';
import { DEMO_CARS, syntheticLap } from './synthetic';

const [CAR] = DEMO_CARS;

/** The lap with its sample `at` repeated `count` times: a car standing there. */
function standing(lap: LapTrace, at: number, count: number): LapTrace {
  const channels: Record<string, Float32Array> = {};
  for (const [name, v] of Object.entries(lap.channels)) {
    const out = new Float32Array(lap.count + count);
    out.set(v.subarray(0, at + 1));
    out.fill(v[at], at + 1, at + 1 + count);
    out.set(v.subarray(at + 1), at + 1 + count);
    channels[name] = out;
  }
  return { ...lap, count: lap.count + count, channels };
}

/** Every `keep`-th sample of a lap: a slower recorder. */
function thinned(lap: LapTrace, keep: number): LapTrace {
  const at = Array.from({ length: Math.ceil(lap.count / keep) }, (_, i) => i * keep);
  const channels = Object.fromEntries(Object.entries(lap.channels).map(([name, v]) => [name, Float32Array.from(at, (i) => v[i])]));
  return { ...lap, count: at.length, channels };
}

/** The furthest any sample's place along the reference is from where it was driven, m. */
function worst(reference: LapTrace, lap: LapTrace): number {
  const { s } = project(referencePath(reference), lap);
  let most = 0;
  for (let i = 0; i < lap.count; i++) most = Math.max(most, Math.abs(s[i] - lap.channels.distance[i]));
  return most;
}

describe('laps on one distance axis', () => {
  const lap = syntheticLap(CAR, {}, 'lap');
  const reference = syntheticLap(CAR, {}, 'ref');

  it('places a lap on the reference metre by metre', () => {
    expect(worst(reference, lap)).toBeLessThan(2);
  });

  it('keeps its place past where the reference stood still', () => {
    // Two seconds at the start line and two more half way round, at 60 samples a second.
    expect(worst(standing(reference, 0, 120), lap)).toBeLessThan(2);
    expect(worst(standing(reference, 1500, 120), lap)).toBeLessThan(2);
  });

  it('keeps up when the lap has far fewer samples than the reference', () => {
    expect(worst(reference, thinned(lap, 60))).toBeLessThan(2);
  });
});
