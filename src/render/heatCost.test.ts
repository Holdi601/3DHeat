import { describe, expect, it } from 'vitest';
import { HeatLevel, planFrame } from './sampling';
import { SAMPLE_BLOCK } from './types';

describe('planFrame run partition', () => {
  it('draws every block exactly once over a run', () => {
    const rows = 1000 * SAMPLE_BLOCK + 17;
    const budget = 70 * SAMPLE_BLOCK;
    const first = planFrame({ rowLo: 0, rowHi: rows, splatsPerFrame: budget, frameIndex: 0, runFrame: 0 });
    const frames = first.frames!;
    expect(frames).toBe(16);
    const seen = new Map<number, number>();
    for (let k = 0; k < frames; k++) {
      const r = planFrame({ rowLo: 0, rowHi: rows, splatsPerFrame: budget, frameIndex: 99 + k, runFrame: k });
      for (const p of r.plan) {
        for (const s of p.blockStarts) {
          const key = p.chunk * 1e9 + s;
          seen.set(key, (seen.get(key) ?? 0) + 1);
        }
      }
    }
    expect([...seen.values()].every((n) => n === 1)).toBe(true);
    // 1001 blocks, the last a partial one; none split here, as the range is one chunk or splits at block edges.
    expect(seen.size).toBeGreaterThanOrEqual(1001);
  });

  it('leaves frames unset without a run', () => {
    const r = planFrame({ rowLo: 0, rowHi: 100 * SAMPLE_BLOCK, splatsPerFrame: 10 * SAMPLE_BLOCK, frameIndex: 3 });
    expect(r.frames).toBeUndefined();
  });
});

describe('HeatLevel', () => {
  it('holds still without a cost reading', () => {
    const l = new HeatLevel();
    for (let i = 0; i < 100; i++) l.update(10, null, 7);
    expect(l.value).toBe(1);
  });

  it('drops the resolution on the frame the sprites grow', () => {
    const l = new HeatLevel();
    expect(l.update(10, null, 7)).toBe(1);
    // Ten times the target radius: three levels down at once, not one per hold.
    expect(l.update(160, null, 7)).toBe(1 / 8);
  });

  it('does not flip on a size sitting at a boundary', () => {
    const l = new HeatLevel();
    const seen = new Set<number>();
    // Around 1.41 x the target, the geometric middle between level 1 and 1/2.
    for (let i = 0; i < 200; i++) seen.add(l.update(16 * Math.SQRT2 * (1 + 0.15 * Math.sin(i)), null, 7));
    expect(seen.size).toBe(1);
  });

  it('never leaves a sprite wider than its cap in texels: the heat bins up to it', () => {
    const l = new HeatLevel(16, 1 / 16, 24);
    const seen = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const px = 16 * Math.SQRT2 * (1 + 0.15 * Math.sin(i));
      const level = l.update(px, null, 7);
      expect(px * level).toBeLessThanOrEqual(24);
      seen.add(level);
    }
    // Down once past the cap, and not back up while the size stays.
    expect([...seen]).toEqual([1, 0.5]);
  });

  it('trims the texel target while the cost is over budget, inside a dead band', () => {
    const l = new HeatLevel();
    // Within the band nothing moves.
    for (let i = 0; i < 100; i++) l.update(20, 6, 7);
    expect(l.value).toBe(1);
    // Twice the budget, for long enough: the level comes down.
    for (let i = 0; i < 100; i++) l.update(20, 14, 7);
    expect(l.value).toBeLessThan(1);
  });
});
