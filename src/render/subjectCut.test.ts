import { describe, expect, it } from 'vitest';
import { CUT_ABOVE_M, cutHeight, easeCut } from './subjectCut';
import { cutDrawFor, insideCut } from '../cut/draw';

const off = { enabled: false, axis: 'y' as const, center: 0, thickness: 500, outsideOpacity: 0, clipHeat: true };

describe("the caster's cut through the level (FB12-M7)", () => {
  it('cuts the level, never the data or the figures, above the height', () => {
    const s = cutDrawFor(off, 12)!;
    expect(insideCut(s.level, 1e6, 11.9, -1e6)).toBe(true);
    expect(insideCut(s.level, 0, -1e6, 0)).toBe(true);
    expect(insideCut(s.level, 0, 12.1, 0)).toBe(false);
    expect(s.level![3]).toBe(0);
    expect(s.data).toBeNull();
    expect(cutDrawFor(off, null)).toBeNull();
    expect(cutDrawFor(off, NaN)).toBeNull();
  });

  it("leaves the viewer's own slice as it is", () => {
    const own = cutDrawFor({ ...off, enabled: true, axis: 'x', center: 10, thickness: 4, outsideOpacity: 0.25 }, 12)!;
    for (const side of [own.level!, own.data!]) {
      expect([side[0], side[4], side[3]]).toEqual([8, 12, 0.25]);
      expect(insideCut(side, 10, 500, 0)).toBe(true);
      expect(insideCut(side, 12.5, 0, 0)).toBe(false);
    }
  });

  it("cuts at the chest of the lowest unit filmed, so every one of them is in sight", () => {
    expect(cutHeight([5, -2, 30], 1)).toBeCloseTo(-2 + CUT_ABOVE_M);
    // In inches (Source units): the same metres.
    expect(cutHeight([100], 39.37)).toBeCloseTo(100 + CUT_ABOVE_M * 39.37);
    expect(cutHeight([], 1)).toBeNull();
  });

  it('moves smoothly with the units and jumps only to a new place', () => {
    expect(easeCut(null, 10, 0.016, 1)).toBe(10);
    const next = easeCut(10, 11, 0.016, 1)!;
    expect(next).toBeGreaterThan(10);
    expect(next).toBeLessThan(11);
    expect(easeCut(10, 100, 0.016, 1)).toBe(100);
    expect(easeCut(10, null, 0.016, 1)).toBeNull();
  });
});
