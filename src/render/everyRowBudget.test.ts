import { describe, expect, it } from 'vitest';
import { everyRowBudget, planFrame } from './sampling';

describe('every row, every frame', () => {
  it('draws every row of a played window, whatever the budget', () => {
    const rows = 1_760_000;
    const budget = everyRowBudget(28_672, rows, true);
    const plan = planFrame({ rowLo: 3_000, rowHi: 3_000 + rows, splatsPerFrame: budget, frameIndex: 7 });
    expect(plan.exact).toBe(true);
    expect(plan.submittedSprites).toBe(rows);
  });
  it('draws every row of the whole data in any heat mode, from any camera', () => {
    // Small sprites, many rows: the rows drawn are the same set on every frame, a moving camera's included.
    const rows = 120_000_000;
    for (let frame = 0; frame < 8; frame++) {
      const plan = planFrame({ rowLo: 0, rowHi: rows, splatsPerFrame: everyRowBudget(4_000_000, rows, true), frameIndex: frame * 37 });
      expect(plan.exact).toBe(true);
      expect(plan.submittedSprites).toBe(rows);
      expect(plan.sampleWeight).toBe(1);
    }
  });
  it("leaves a fixed budget the person set as it is (the developer tools' sampler)", () => {
    expect(everyRowBudget(28_672, 1_760_000, false)).toBe(28_672);
  });
});
