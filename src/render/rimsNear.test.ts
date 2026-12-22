import { describe, expect, it } from 'vitest';
import { RIMS_ABOVE_M, RIMS_ALL_M, RIMS_NEAR_M, RimsNear, rimsReach, rimsWay } from './rimsNear';

const line = (x: number) => [x, 0, 0, 1, 1, 1, 1, x, 1, 0, 1, 1, 1, 1];
const lines = (...xs: number[]) => ({ data: Float32Array.from(xs.flatMap(line)), count: xs.length * 2 });

describe('hole outlines from inside a room', () => {
  it('those near the eye, after the lines there are, a little nearer than the wall on the same sight line', () => {
    const r = new RimsNear();
    const before = Float32Array.from(line(100));
    const eye = [1, 0, 5];
    const out = r.after(before, 2, lines(0, RIMS_NEAR_M + 10, 4), eye, 1)!;
    expect(out.count).toBe(6);
    expect([...out.data.subarray(0, 14)]).toEqual([...before]);
    const p = [...out.data.subarray(14, 17)];
    const at = [0, 0, 0];
    const k = (p[2] - eye[2]) / (at[2] - eye[2]);
    expect(k).toBeGreaterThan(0.98);
    expect(k).toBeLessThan(1);
    expect(p[0]).toBeCloseTo(eye[0] + (at[0] - eye[0]) * k, 5);
  });

  it('gathered again as the eye goes on or the holes change, and nothing without any', () => {
    const r = new RimsNear();
    const all = lines(0, 40);
    expect(r.after(null, 0, all, [0, 0, 0], 1)!.count).toBe(2);
    const there = r.after(null, 0, all, [40, 0, 0], 1)!;
    expect(there.count).toBe(2);
    expect(there.data[0]).toBeCloseTo(40, 3);
    expect(r.after(null, 0, lines(39, 40, 41), [40, 0, 0], 1)!.count).toBe(6);
    expect(r.after(null, 0, null, [0, 0, 0], 1)).toBeNull();
  });
});

describe('hole outlines and the people in front of them', () => {
  it('go with the depth tested lines whenever those are made, never over the picture where people are drawn', () => {
    // A figure in front of a shot wall hides the outlines behind it: drawn over the picture they went over faces.
    for (const inside of [false, true]) {
      expect(rimsWay(true, true, inside)).toBe('depth');
      expect(rimsWay(true, false, inside)).toBe('depth');
      expect(rimsWay(false, true, inside)).toBe('none');
    }
    expect(rimsWay(false, false, true)).toBe('none');
    // Only a view without people, from outside, draws them over the picture.
    expect(rimsWay(false, false, false)).toBe('over');
  });

  it('reach: near in the rooms, further over a plan, all from outside', () => {
    expect(rimsReach(true, false)).toBe(RIMS_NEAR_M);
    expect(rimsReach(false, true)).toBe(RIMS_ABOVE_M);
    expect(rimsReach(false, false)).toBe(RIMS_ALL_M);
    const r = new RimsNear();
    expect(r.after(null, 0, lines(0, 5000), [0, 0, 0], 1, RIMS_ALL_M)!.count).toBe(4);
  });
});
