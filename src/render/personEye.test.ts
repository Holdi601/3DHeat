import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { FollowRig, type RigCamera } from './followRig';
import { PERSON_CLIP_M, eyeOverPoint, pointOverFloor } from './personEye';
import { cockpitClip, onFoot } from './tactical';

const camera = (): RigCamera => ({ position: { x: 0, y: 0, z: 0, set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; } }, yaw: 0, pitch: 0, roll: 0, moved: false });

describe('out of a person\'s eyes', () => {
  it('stands at eye height whether the point is the feet or the middle of the body', () => {
    const feet = pointOverFloor(6, () => 0.02);
    const middle = pointOverFloor(6, (i) => (i === 3 ? 1.4 : 0.98));
    expect(feet).toBe(0);
    expect(middle).toBeCloseTo(0.98);
    expect(0.98 + eyeOverPoint(middle)).toBeCloseTo(1.62);
    expect(eyeOverPoint(feet)).toBeCloseTo(1.62);
    // Sitting, whatever the recording's points are: placed by the feet, the eyes lower.
    expect(eyeOverPoint(middle, true)).toBeCloseTo(1.22);
  });

  it('says nothing with too few people over a floor, and takes the feet then', () => {
    expect(pointOverFloor(5, (i) => (i < 2 ? 0.98 : null))).toBeNull();
    expect(eyeOverPoint(null)).toBeCloseTo(1.62);
  });

  it('keeps the eye over the feet with the head down', () => {
    const c = camera();
    const p = -1;
    new FollowRig().update(c, { mode: 'cockpit', person: 1, pos: [5, 1.62, 7], fwd: [0, Math.sin(p), -Math.cos(p)], up: [0, Math.cos(p), Math.sin(p)], target: null, distance: 10, units: 1, eyeAhead: 0, eyeUp: 0, reset: 0 });
    expect([c.position.x, c.position.y, c.position.z]).toEqual([5, 1.62, 7]);
    expect(c.pitch).toBeCloseTo(p);
  });

  // The near plane was scaled by the data's units twice: 80 km in a level in centimetres, a black picture.
  it('clips metres whatever units the table is in, and for somebody on foot no wall of the room', () => {
    for (const metresPerUnit of [0.01, 1]) {
      expect(cockpitClip(table('soldier', 1, metresPerUnit), 0)).toBe(PERSON_CLIP_M);
      expect(cockpitClip(table('tank', 1, metresPerUnit), 0)).toBe(8);
    }
    expect(PERSON_CLIP_M).toBeLessThan(0.35);
  });

  it('knows somebody on foot by the pace where the word says nothing', () => {
    expect(onFoot(table('officer', 2, 0.01), 0)).toBe(true);
    expect(onFoot(table('officer', 30, 0.01), 0)).toBe(false);
  });
});

/** One unit going `speed` m/s straight for a minute, its kind as told. */
function table(kind: string, speed: number, metresPerUnit: number): Dataset {
  const n = 61;
  const px = Float32Array.from({ length: n }, (_, i) => (i * speed) / metresPerUnit);
  return {
    count: n, px, py: new Float32Array(n), pz: new Float32Array(n), personId: new Uint32Array(n), personLabels: ['a'], sessionLabels: ['s'], sessionId: new Uint32Array(n),
    attrs: [{ name: 'kind', kind: 'category', categories: [kind], data: new Uint32Array(n) }],
    time: Float32Array.from({ length: n }, (_, i) => i), timeRange: [0, 60], metresPerUnit,
  } as unknown as Dataset;
}
