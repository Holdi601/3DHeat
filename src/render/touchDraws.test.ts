import { describe, expect, it } from 'vitest';
import { TOUCH_INDICES, touchDraws } from './levelSlabs';

// A new slab is touched (drawn into one pixel) a share a frame: its 30M indices at once held the card 108 ms.
describe('touchDraws', () => {
  it('a slab over frames, no frame past the budget, every index once', () => {
    expect(TOUCH_INDICES).toBeLessThanOrEqual(4 * 1024 * 1024);
    const counts = [9_000_000, 0, 1_200_000];
    const t = { set: 0, at: 0 };
    const seen = [0, 0, 0];
    let frames = 0;
    while (t.set < counts.length) {
      const draws = touchDraws(counts, t, TOUCH_INDICES);
      expect(draws.reduce((a, [, , k]) => a + k, 0)).toBeLessThanOrEqual(TOUCH_INDICES);
      for (const [set, at, k] of draws) {
        expect(at).toBe(seen[set]);
        expect(k % 3).toBe(0);
        seen[set] += k;
      }
      frames++;
    }
    expect(seen).toEqual(counts);
    expect(frames).toBe(Math.ceil(10_200_000 / TOUCH_INDICES));
  });

  it('a small slab in one frame, done at once', () => {
    const t = { set: 0, at: 0 };
    expect(touchDraws([300, 0, 30], t, TOUCH_INDICES)).toEqual([[0, 0, 300], [2, 0, 30]]);
    expect(t.set).toBe(3);
  });
});
