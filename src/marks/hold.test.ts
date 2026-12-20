// The marks on a unit that is gone stay where the unit was last (`Engine.unitFrame`): its GPU track evaluated
// past its last sample holds that sample's pose, also far past the few seconds a figure is still drawn; before
// its first sample there is no pose. The CPU path holds the same way (`MotionModel.at` keeps the last knot).

import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { emptySample, MotionModel } from '../figures/motion';
import { emptyPose } from '../render/gpuTracks/evaluate';
import { gpuTrackStore } from '../render/gpuTracks/store';
import { poseHeld } from './hold';

function ship(): Dataset {
  const rows: { t: number; x: number; z: number }[] = [];
  for (let t = 5; t <= 30; t += 0.5) rows.push({ t, x: t * 10, z: Math.sin(t) * 20 });
  const n = rows.length;
  return {
    id: 'h', name: 'h', count: n,
    px: Float32Array.from(rows, (r) => r.x), py: new Float32Array(n), pz: Float32Array.from(rows, (r) => r.z),
    time: Float32Array.from(rows, (r) => r.t), personId: new Uint32Array(n),
    personLabels: ['ship'], personShared: null, personTeam: null, personSlot: null,
    teamSizes: null, sessionId: null, lifetime: null, yaw: null, pitch: null,
    bounds: { minX: -1e4, minY: -10, minZ: -1e4, maxX: 1e4, maxY: 10, maxZ: 1e4 },
    timeRange: [5, 30], attrs: [],
  } as unknown as Dataset;
}

describe('a unit gone from the data', () => {
  it('holds its last pose for the marks on it (GPU tracks), and has none before it exists', () => {
    const d = ship();
    const s = gpuTrackStore(d, { maxKeys: 1e9 })!;
    const i = s.trackOf[0];
    const p = emptyPose();
    expect(poseHeld(s, i, 4, p)).toBe(false);
    expect(poseHeld(s, i, 30, p)).toBe(true);
    const last = { x: p.x, z: p.z, f: [...p.f] };
    for (const t of [31, 60, 600]) {
      expect(poseHeld(s, i, t, p)).toBe(true);
      expect(p.x).toBeCloseTo(last.x, 3);
      expect(p.z).toBeCloseTo(last.z, 3);
      expect(p.f[0]).toBeCloseTo(last.f[0], 3);
    }
  });

  it('holds its last place on the CPU path too', () => {
    const m = MotionModel.of(ship())!;
    const a = emptySample();
    expect(m.at(0, 30, -1, a)).toBe(true);
    const b = emptySample();
    expect(m.at(0, 300, -1, b)).toBe(true);
    expect(b.x).toBeCloseTo(a.x, 3);
    expect(m.at(0, 2, -1, b)).toBe(false);
  });
});
