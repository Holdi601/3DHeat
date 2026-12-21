import { describe, expect, it } from 'vitest';
import { eventsSince } from './ReplayOverlay';

describe('events over the view', () => {
  it('every event of the last ten seconds comes out, more than the old 60', () => {
    // 1,000 events: one each 20 ms from 0 to 20 s.
    const time = Float64Array.from({ length: 1000 }, (_, i) => i * 0.02);
    const rows = Uint32Array.from({ length: 1000 }, (_, i) => i);
    const [from, to] = eventsSince(rows, time, 15, 10);
    expect(to - from).toBe(501);
    expect(time[rows[from]]).toBeCloseTo(5, 6);
    expect(time[rows[to - 1]]).toBeCloseTo(15, 6);
  });
  it('none yet, and none after now', () => {
    const time = Float64Array.from([3, 4, 30]);
    const rows = Uint32Array.from([0, 1, 2]);
    expect(eventsSince(rows, time, 2, 10)).toEqual([0, 0]);
    expect(eventsSince(rows, time, 20, 10)).toEqual([2, 2]);
  });
});
