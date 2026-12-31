import { describe, expect, it } from 'vitest';
import type { Clip } from './clips';
import { downKeys, halfway, planted, slides } from './footPlant';

/** Hips and two legs with knees and toes; metres, x forward, y up, z right. */
const JOINTS = ['Pelvis', 'thigh_LE', 'calf_LE', 'foot_LE', 'ball_LE', 'thigh_RI', 'calf_RI', 'foot_RI', 'ball_RI'];
const PLACE = [[0, 0.9, 0], [0, 0, -0.1], [0, -0.45, 0], [0, -0.45, 0], [0.12, -0.03, 0], [0, 0, 0.1], [0, -0.45, 0], [0, -0.45, 0], [0.12, -0.03, 0]];
/** Turned forward about the right axis. */
const bend = (a: number) => [0, 0, Math.sin(a / 2), Math.cos(a / 2)];

/** A walk as a recorded one is: its legs swing like a pendulum, so the foot on the ground is never at one speed. */
function walk(keys: number, metres = 1.3, late = 0): Clip {
  const data = new Float32Array(keys * JOINTS.length * 7);
  for (let k = 0; k < keys; k++) {
    const f = (2 * Math.PI * k) / (keys - 1) - late;
    const leg = (at: number) => {
      const lift = Math.max(0, -Math.sin(at));
      return [bend(0.38 * Math.cos(at) + 0.5 * lift), bend(-0.15 - 0.9 * lift), bend(0.15 - 0.38 * Math.cos(at) + 0.4 * lift), bend(0)];
    };
    [bend(0), ...leg(f), ...leg(f + Math.PI)].forEach((q, j) => data.set([...q, ...PLACE[j]], (k * JOINTS.length + j) * 7));
  }
  return { name: 'made/walk:f', seconds: 1, keys, joints: JOINTS, data, facts: { seconds: 1, loop: true, speed: metres } };
}

describe('feet on the ground', () => {
  it('stand still while they are down, in long steps and short ones, coarse clips and fine', () => {
    for (const keys of [21, 61])
      for (const metres of [1, 1.3]) {
        const c = walk(keys, metres);
        expect(slides(c, 0)).toBeGreaterThan(0.1);
        for (const step of [1, 0.4]) {
          const p = planted(c, 0, step)!;
          expect(slides(p, 0), `${keys} keys, ${metres} m, step ${step}`).toBeLessThan(0.05);
          expect(p.facts!.speed).toBeCloseTo(metres * step, 6);
        }
      }
  });

  it('leave the clip a loop, its turns whole, no leg out of joint', () => {
    const p = planted(walk(21), 0)!;
    const row = JOINTS.length * 7;
    expect([...p.data.subarray(0, row)]).toEqual([...p.data.subarray((p.keys - 1) * row)]);
    for (let o = 0; o < p.data.length; o += 7) expect(Math.hypot(p.data[o], p.data[o + 1], p.data[o + 2], p.data[o + 3])).toBeCloseTo(1, 4);
    // No joint turns in a jump from one key to the next.
    let most = 0;
    for (let k = 0; k + 1 < p.keys; k++)
      for (let j = 1; j < JOINTS.length; j++) {
        let same = 0;
        for (let m = 0; m < 4; m++) same += p.data[k * row + j * 7 + m] * p.data[(k + 1) * row + j * 7 + m];
        most = Math.max(most, 2 * Math.acos(Math.min(1, Math.abs(same))));
      }
    expect(most).toBeLessThan((25 * Math.PI) / 180);
  });

  it('do nothing where there are no knees or no speed', () => {
    const c = walk(21);
    const none = { ...c, joints: c.joints.map((j) => j.replace('calf', 'x')) };
    expect(planted(none, 0)).toBe(none);
    const still = { ...c, facts: { seconds: 1, loop: true } };
    expect(planted(still, 0)).toBe(still);
  });

  it('stand still in the cycle halfway between two whose feet come down at different times', () => {
    const [a, b] = [planted(walk(41, 0.7), 0)!, planted(walk(61, 1.5, 0.6), 0)!];
    const mixed = halfway(a, b, [0, 0])!;
    expect(slides(mixed, 0)).toBeGreaterThan(0.08);
    expect(slides(planted(mixed, 0)!, 0)).toBeLessThan(0.05);
    // Its step is the middle of the two; across the way it is shorter, as the two go apart.
    expect(mixed.facts!.speed! * mixed.seconds).toBeCloseTo(1.1, 6);
    expect(halfway(a, b, [0, Math.PI / 2])!.facts!.speed).toBeCloseTo(Math.hypot(0.7, 1.5) / 2, 6);
    const row = JOINTS.length * 7;
    expect([...mixed.data.subarray(0, row)]).toEqual([...mixed.data.subarray((mixed.keys - 1) * row)]);
    expect(halfway(a, { ...b, facts: undefined }, [0, 0])).toBe(null);
  });

  it('are down on their low way back only', () => {
    const along = [1, 0.5, 0, -0.5, -1, -0.5, 0, 0.5, 1];
    expect(downKeys(along, [0, 0, 0, 0.01, 0.1, 0.2, 0.01, 0.01, 0])).toEqual([true, true, true, true, false, false, false, false]);
  });
});
