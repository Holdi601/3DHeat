import { describe, expect, it } from 'vitest';
import { governLevelBias, LEVEL_BIAS_MAX, LEVEL_BIAS_MIN, levelBias } from './levelDetail';

describe('level detail', () => {
  it('Full draws as the game (the planner reads Infinity so), Simplified the coarsest, Automatic what the governor says', () => {
    expect(levelBias('full', 0.5)).toBe(Infinity);
    expect(levelBias('simple', 1.5)).toBe(0);
    expect(levelBias('auto', 0.5)).toBe(0.5);
    // Automatic never draws finer than the game: Full is never the coarser of the two.
    expect(LEVEL_BIAS_MAX).toBe(1);
  });

  it('late frames shrink the distances fast, frames with room stretch them slowly, 60 Hz holds', () => {
    let b = 1;
    for (let i = 0; i < 5; i++) b = governLevelBias(b, 30);
    expect(b).toBeLessThan(0.65);
    for (let i = 0; i < 200; i++) b = governLevelBias(b, 30);
    expect(b).toBe(LEVEL_BIAS_MIN);
    const held = governLevelBias(0.8, 16.7);
    expect(held).toBe(0.8);
    for (let i = 0; i < 1000; i++) b = governLevelBias(b, 7);
    expect(b).toBe(LEVEL_BIAS_MAX);
    // One step up is smaller than one step down: no swinging about the budget.
    expect(governLevelBias(1, 7) - 1).toBeLessThan(1 - governLevelBias(1, 30));
    expect(governLevelBias(NaN, 16)).toBe(1);
  });
});
