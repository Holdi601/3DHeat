import { describe, expect, it } from 'vitest';
import { POSE_ROW, POSE_WORDS, type PoseSet } from './clipFigure';
import { PoseStore } from './poseStore';

const set = (rows: number): PoseSet => ({ joints: 3, clips: {}, rows, data: new Uint16Array(rows * POSE_ROW * POSE_WORDS) });
const ROW = POSE_ROW * POSE_WORDS * 2;

describe('pose store', () => {
  it('draws from a set only once all of it is written, a slice a frame', () => {
    const s = new PoseStore(16);
    const a = set(3);
    expect(s.baseOf(a)).toBe(-1);
    s.uploader(true);
    expect(s.baseOf(a)).toBe(-1);
    expect([...s.next(2 * ROW)].map((x) => [x.y, x.rows, x.data.length])).toEqual([[0, 2, 2 * POSE_ROW * POSE_WORDS]]);
    expect(s.baseOf(a)).toBe(-1);
    expect([...s.next(2 * ROW)].map((x) => [x.y, x.rows])).toEqual([[2, 1]]);
    expect(s.baseOf(a)).toBe(0);
    expect([...s.next()]).toEqual([]);
  });

  it('writes everything again for a new renderer', () => {
    const s = new PoseStore(16);
    s.uploader(true);
    const a = set(1);
    s.baseOf(a);
    [...s.next()];
    s.uploader(true);
    expect(s.baseOf(a)).toBe(-1);
    expect([...s.next()]).toHaveLength(1);
  });

  it('never takes the place of a set that is drawn, but that of an idle one', () => {
    const s = new PoseStore(4);
    s.uploader(true);
    const [a, b, c] = [set(2), set(2), set(2)];
    s.baseOf(a);
    s.baseOf(b);
    [...s.next()];
    expect(s.baseOf(c)).toBe(-1);
    for (let i = 0; i < 700; i++) {
      s.baseOf(a);
      [...s.next()];
    }
    s.baseOf(c);
    [...s.next()];
    expect([s.baseOf(a), s.baseOf(c)]).toEqual([0, 2 * POSE_ROW]);
  });
});
