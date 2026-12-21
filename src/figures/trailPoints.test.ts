import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { emptySample, MotionModel } from './motion';

/**
 * A trail takes as many points as its curve bends. At 25 points a second whatever the unit did, a few hundred
 * soldiers' trails were 25 ms of a frame (Arma, 2026-12-21); most of them stood still or walked on straight.
 */
function track(at: (t: number) => [number, number, number], seconds: number, dt: number): Dataset {
  const n = Math.round(seconds / dt) + 1;
  const px = new Float32Array(n);
  const py = new Float32Array(n);
  const pz = new Float32Array(n);
  const time = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    time[i] = i * dt;
    [px[i], py[i], pz[i]] = at(i * dt);
  }
  return {
    id: 't', name: 't', count: n, px, py, pz, time, personId: new Uint32Array(n), personLabels: ['a'], personShared: null, personTeam: null,
    personSlot: null, teamSizes: null, sessionId: null, sessionLabels: [], lifetime: null, yaw: null, pitch: null,
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 }, timeRange: [0, seconds], attrs: [],
  } as unknown as Dataset;
}

function points(d: Dataset, from: number, to: number) {
  const m = MotionModel.of(d)!;
  const out: { t: number; x: number; y: number; z: number }[] = [];
  m.trail(0, from, to, 0.04, emptySample(), (s, t) => {
    out.push({ t, x: s.x, y: s.y, z: s.z });
    return true;
  });
  return { m, out };
}

describe('trail points', () => {
  it('takes a point a sample where the unit stands or goes straight on', () => {
    expect(points(track(() => [5, 1, 5], 30, 1), 0, 30).out.length).toBeLessThanOrEqual(31);
    expect(points(track((t) => [t * 1.5, 0, t * 3], 30, 1), 0, 30).out.length).toBeLessThanOrEqual(31);
  });

  it('starts and ends where it is asked to', () => {
    const { out } = points(track((t) => [t * 1.5, 0, 0], 30, 1), 10.4, 20.7);
    expect(out[0].t).toBeCloseTo(10.4, 5);
    expect(out.at(-1)!.t).toBeCloseTo(20.7, 5);
    expect(out.at(-1)!.x).toBeCloseTo(20.7 * 1.5, 2);
  });

  it('stays within a hand of the curve in every turn', () => {
    // A runner's tight circle, a jet's wide one, a sharp zigzag.
    const ways: ((t: number) => [number, number, number])[] = [
      (t) => [Math.cos(t) * 4, 0, Math.sin(t) * 4],
      (t) => [Math.cos(t * 0.15) * 1500, t * 10, Math.sin(t * 0.15) * 1500],
      (t) => [t * 4 + Math.sin(t * 2.3), 0, Math.abs((t % 4) - 2) * 6],
    ];
    for (const way of ways) {
      const { m, out } = points(track(way, 20, 1), 1, 19);
      const s = emptySample();
      let worst = 0;
      for (let i = 1; i < out.length; i++) {
        const a = out[i - 1];
        const b = out[i];
        const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 + (b.z - a.z) ** 2;
        for (let k = 1; k < 8; k++) {
          m.at(0, a.t + ((b.t - a.t) * k) / 8, -1, s);
          const u = l2 ? Math.max(0, Math.min(1, ((s.x - a.x) * (b.x - a.x) + (s.y - a.y) * (b.y - a.y) + (s.z - a.z) * (b.z - a.z)) / l2)) : 0;
          worst = Math.max(worst, Math.hypot(s.x - a.x - u * (b.x - a.x), s.y - a.y - u * (b.y - a.y), s.z - a.z - u * (b.z - a.z)));
        }
      }
      // 3 cm, or what 25 points a second gave where that is coarser (the jet, 225 m/s).
      expect(worst).toBeLessThan(0.06);
      expect(out.length).toBeGreaterThan(30);
    }
  });
});
