import { describe, expect, it } from 'vitest';
import { BudgetController, planFrame } from './sampling';
import { BLOCK_TEX_WIDTH, MAX_PLAN_BLOCKS, MAX_PLAN_SPRITES, SAMPLE_BLOCK } from './types';

const blocks = (plan: ReturnType<typeof planFrame>['plan']) => plan.reduce((n, p) => n + p.blockCount, 0);

describe('the draw plan past 67M sprites', () => {
  it('carries more than the largest load a tab holds', () => {
    expect(MAX_PLAN_SPRITES).toBe(MAX_PLAN_BLOCKS * SAMPLE_BLOCK);
    expect(MAX_PLAN_SPRITES).toBeGreaterThan(264_636_970);
    expect(Number.isInteger(MAX_PLAN_BLOCKS / BLOCK_TEX_WIDTH)).toBe(true);
  });

  it('draws 100M rows in one plan, exactly, at weight one', () => {
    const r = planFrame({ rowLo: 0, rowHi: 100_000_000, splatsPerFrame: 100_000_000, frameIndex: 3 });
    expect(r.exact).toBe(true);
    expect(r.submittedSprites).toBe(100_000_000);
    expect(r.sampleWeight).toBe(1);
  });

  it('draws every row of 264.6M in one plan', () => {
    const r = planFrame({ rowLo: 0, rowHi: 264_636_970, splatsPerFrame: MAX_PLAN_SPRITES, frameIndex: 0 });
    expect(r.exact).toBe(true);
    expect(r.submittedSprites).toBe(264_636_970);
    expect(blocks(r.plan)).toBeLessThanOrEqual(MAX_PLAN_BLOCKS + r.plan.length);
  });

  it('keeps the expected heat when it samples: weight times sprites is the row count', () => {
    for (const budget of [70e6, 85e6, 100e6, 200e6]) {
      const r = planFrame({ rowLo: 5, rowHi: 264_636_970, splatsPerFrame: budget, frameIndex: 7 });
      expect(r.submittedSprites * r.sampleWeight).toBeCloseTo(r.candidateRows, 3);
    }
  });

  it('samples evenly along the rows at 100M, not the early chunks first', () => {
    const r = planFrame({ rowLo: 0, rowHi: 264_636_970, splatsPerFrame: 100e6, frameIndex: 11 });
    const perChunk = r.plan.map((p) => p.blockCount);
    const full = perChunk.slice(0, -1);
    expect(Math.max(...full) - Math.min(...full)).toBeLessThanOrEqual(2);
    expect(r.plan.length).toBeGreaterThan(30);
  });

  it('never plans past the cap, however much is asked', () => {
    const r = planFrame({ rowLo: 0, rowHi: 2_000_000_000, splatsPerFrame: 1e12, frameIndex: 0 });
    expect(r.submittedSprites).toBeLessThanOrEqual(MAX_PLAN_SPRITES);
  });

  it('lets the adaptive budget reach the new cap', () => {
    const c = new BudgetController(MAX_PLAN_SPRITES);
    c.reset(MAX_PLAN_SPRITES);
    expect(c.value).toBe(MAX_PLAN_SPRITES);
  });
});

describe('a sprite as one triangle', () => {
  it('reaches round the whole unit circle the fragment stage keeps', () => {
    const c: Array<[number, number]> = [[0, 2], [-1.7320508, -1], [1.7320508, -1]];
    for (let i = 0; i < 3; i++) {
      const [ax, ay] = c[i];
      const [bx, by] = c[(i + 1) % 3];
      // Distance from the centre to this edge: at least the sprite's radius of 1.
      const d = Math.abs(ax * by - bx * ay) / Math.hypot(bx - ax, by - ay);
      expect(d).toBeGreaterThanOrEqual(0.99999);
    }
  });
});
