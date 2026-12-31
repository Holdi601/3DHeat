import { describe, expect, it } from 'vitest';
import { LEVEL_BIAS_MAX, LEVEL_BIAS_MIN, levelBias, LevelGovernor } from './levelDetail';

describe('level detail', () => {
  it('Full draws as the game (the planner reads Infinity so), Simplified the coarsest, Automatic what the governor says', () => {
    expect(levelBias('full', 0.5)).toBe(Infinity);
    expect(levelBias('simple', 1.5)).toBe(0);
    expect(levelBias('auto', 0.5)).toBe(0.5);
    // Automatic never draws finer than the game: Full is never the coarser of the two.
    expect(LEVEL_BIAS_MAX).toBe(1);
  });

  const run = (g: LevelGovernor, frames: number, frameMs: number, cpu: number, gpu: number | null) => {
    for (let i = 0; i < frames; i++) g.step(frameMs, cpu, gpu);
    return g.bias;
  };

  it('late frames shrink the distances fast, frames with room stretch them slowly', () => {
    const g = new LevelGovernor();
    expect(run(g, 12, 30, 5, 30)).toBeLessThan(0.65);
    expect(run(g, 200, 30, 5, 30)).toBe(LEVEL_BIAS_MIN);
    const up = run(g, 40, 7, 3, 6);
    expect(up).toBeGreaterThan(LEVEL_BIAS_MIN);
    expect(up).toBeLessThan(0.65);
    expect(run(g, 1000, 7, 3, 6)).toBe(LEVEL_BIAS_MAX);
    expect(run(g, 3, NaN, 3, 6)).toBe(LEVEL_BIAS_MAX);
  });

  it('one hitch changes nothing', () => {
    const g = new LevelGovernor();
    run(g, 100, 16.7, 4, 5);
    expect(run(g, 1, 900, 4, 5)).toBe(1);
    expect(run(g, 100, 16.7, 4, 5)).toBe(1);
  });

  it('on a 60 Hz display it comes back to the game\'s distances after late frames, and holds where the card has no room', () => {
    const g = new LevelGovernor();
    run(g, 60, 60, 40, 9);
    expect(g.bias).toBe(LEVEL_BIAS_MIN);
    expect(run(g, 300, 16.7, 4, 5)).toBe(LEVEL_BIAS_MAX);
    run(g, 12, 30, 4, 30);
    run(g, 60, 16.7, 4, 15);
    const held = g.bias;
    expect(held).toBeLessThan(1);
    expect(run(g, 5000, 16.7, 4, 15)).toBe(held);
  });

  it('without the card\'s times it finds the finest that stays on time, and leaves the next one alone for a minute', () => {
    const g = new LevelGovernor();
    run(g, 60, 60, 4, null);
    expect(g.bias).toBe(LEVEL_BIAS_MIN);
    expect(run(new LevelGovernor(), 5000, 16.7, 4, null)).toBe(1);
    // A card that is late from 0.7 on.
    let late = 0;
    const frames = 6000;
    for (let i = 0; i < frames; i++) {
      const slow = g.bias > 0.7;
      if (slow) late++;
      g.step(slow ? 33 : 16.7, 4, null);
    }
    expect(g.bias).toBeGreaterThan(0.45);
    expect(g.bias).toBeLessThanOrEqual(0.7);
    expect(late).toBeLessThan(frames * 0.005);
    // Nothing late any more: all the way up.
    expect(run(g, 6000, 16.7, 4, null)).toBe(1);
  });
});
