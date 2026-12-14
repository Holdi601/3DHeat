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

  // Close zoom at 100M rows (2026-12-14): with the fold cheap, cost no longer brought the level down, and
  // the rows by the camera (several times the typical sprite) were splatted one by one past the fold's reach.
  it('keeps the nearest sprites within the fold reach, without flipping at the mark', () => {
    const l = new HeatLevel(16, 1 / 16, 24, 32);
    // Typical sprites of 24 pixels, the nearest 140: 1/8 would hold them at 17.5 texels but leave the
    // typical ones 3, below the least the cap goes to (4 texels): 1/4.
    expect(l.update(24, null, 7, 140)).toBe(0.25);
    // The nearest 120: level 1/4 holds them at 30 texels.
    expect(l.update(24, null, 7, 120)).toBe(0.25);
    // Far out the nearest are as the rest: full resolution again.
    expect(l.update(6, null, 7, 9)).toBe(1);
    // A camera inside the data with no widest sprite set: the nearest without end, the level not to its least.
    expect(l.update(24, null, 7, Infinity)).toBe(0.25);
    expect(l.update(6, null, 7, 9)).toBe(1);
    // Sitting at the mark (64 pixels at level 1/2): down past it once, then one level, not two in turn.
    const seen: number[] = [];
    for (let i = 0; i < 200; i++) seen.push(l.update(24, null, 7, 64 * (1 + 0.05 * Math.sin(i))));
    const changes = seen.filter((v, i) => i > 0 && v !== seen[i - 1]).length;
    expect(changes).toBeLessThanOrEqual(1);
    for (const [i, level] of seen.entries()) expect(64 * (1 + 0.05 * Math.sin(i)) * level).toBeLessThanOrEqual(32);
  });

  // Capacity benchmark 2026-12-13: at 1 and 2 million rows the heat was cheap at the lower level, so the
  // texel target crept back up into the level above, which cost seven times as much (fold: texels and the
  // sprites' size in them) and was trimmed again - one frame in ten of a pan at 20-27 ms of GPU time.
  it('does not climb back into a level that was over the budget for sprites of this size', () => {
    const l = new HeatLevel(16, 1 / 16, 24);
    // Level 1 costs 22 ms, level 1/2 costs 3 ms: the budget (13 ms) fits only the lower one.
    const cost = (level: number) => (level >= 1 ? 22 : level >= 0.5 ? 3 : 1);
    let dear = 0;
    let level = l.update(17, null, 13);
    for (let i = 0; i < 1500; i++) {
      level = l.update(17, cost(level), 13);
      if (i > 120 && level === 1) dear++;
    }
    // Trimmed once, early; never back up within the half minute a level's cost is remembered.
    expect(level).toBe(0.5);
    expect(dear).toBe(0);
    // Sprites of another size (the camera far out): the remembered cost says nothing of them.
    for (let i = 0; i < 400; i++) level = l.update(6, level >= 1 ? 5 : 1, 13);
    expect(level).toBe(1);
  });
});
