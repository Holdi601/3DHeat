import { describe, expect, it } from 'vitest';
import { CUT_ABOVE_M, cutHeight, easeCut, sliceDrawFor } from './subjectCut';

const off = { enabled: false, axis: 'y' as const, center: 0, thickness: 500, outsideOpacity: 0, clipHeat: true };

describe("the caster's cut through the level (FB12-M7)", () => {
  it('cuts the level, never the data or the figures, above the height', () => {
    const s = sliceDrawFor(off, 12)!;
    expect(s.axis).toBe(1);
    expect(s.max).toBe(12);
    expect(s.min).toBeLessThan(-1e20);
    expect(s.outside).toBe(0);
    expect(s.clipHeat).toBe(false);
    expect(sliceDrawFor(off, null)).toBeNull();
    expect(sliceDrawFor(off, NaN)).toBeNull();
  });

  it("leaves the viewer's own slice as it is", () => {
    const own = sliceDrawFor({ ...off, enabled: true, axis: 'x', center: 10, thickness: 4, outsideOpacity: 0.3 }, 12)!;
    expect(own).toEqual({ axis: 0, min: 8, max: 12, outside: 0.3, clipHeat: true });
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
