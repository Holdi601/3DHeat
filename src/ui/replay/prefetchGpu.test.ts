import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Dataset } from '../../state/types';
import type { Engine } from '../../render/engine';
import { MotionModel } from '../../figures/motion';
import { warmReplay } from './prefetch';

function walkers(n: number): Dataset {
  const steps = 64;
  const count = n * steps;
  const px = new Float32Array(count);
  const py = new Float32Array(count);
  const pz = new Float32Array(count);
  const time = new Float32Array(count);
  const pid = new Uint32Array(count);
  let r = 0;
  for (let k = 0; k < steps; k++)
    for (let p = 0; p < n; p++) {
      px[r] = p * 10 + k;
      pz[r] = p * 5;
      time[r] = k / 16;
      pid[r] = p;
      r++;
    }
  return {
    id: 'w',
    name: 'w',
    count,
    px,
    py,
    pz,
    time,
    personId: pid,
    personLabels: Array.from({ length: n }, (_, p) => `u${p}`),
    personShared: null,
    personTeam: null,
    personSlot: null,
    teamSizes: null,
    teamId: null,
    teamLabels: [],
    sessionId: null,
    sessionLabels: [],
    lifetime: null,
    yaw: null,
    pitch: null,
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1000, maxY: 10, maxZ: 1000 },
    timeRange: [0, 4],
    attrs: [],
    warnings: [],
  } as unknown as Dataset;
}

describe('warming a replay', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** How often the motion model was asked for while the replay warmed, the engine placing the units on the GPU or not. */
  async function motionAsks(gpu: boolean): Promise<number> {
    vi.useFakeTimers();
    const of = vi.spyOn(MotionModel, 'of');
    const engine = { warmFigures: () => null, placesOnGpu: () => gpu } as unknown as Engine;
    const stop = warmReplay(engine, walkers(20), -1, []);
    for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(60);
    stop();
    return of.mock.calls.length;
  }

  it('makes no motion model where the GPU places the units (about 31 bytes a row nothing there reads)', async () => {
    expect(await motionAsks(true)).toBe(0);
  });

  it('makes it where the units are placed on the CPU', async () => {
    expect(await motionAsks(false)).toBeGreaterThan(0);
  });
});
