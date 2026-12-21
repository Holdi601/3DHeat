import { describe, expect, it } from 'vitest';
import { fullHeat } from './heatScale';

/** Spots of heat: `n` corners of `area` each at `heat`. */
const of = (spots: { n: number; area: number; heat: number }[]) => {
  const all = spots.flatMap((s) => Array.from({ length: s.n }, () => s));
  return fullHeat(all.length, (i) => all[i].heat, (i) => all[i].area);
};

describe('the heat that fills the ramp', () => {
  it('leaves single hits to be seen beside a hundred on one finely cut part', () => {
    // The part: 5,000 corners of a square millimetre at 100 hits; round it 1,000 corners of a square decimetre at one.
    const top = of([{ n: 5000, area: 1e-6, heat: 100 }, { n: 1000, area: 1e-2, heat: 1 }]);
    expect(1 / top).toBeGreaterThan(0.15);
    // The hot spot still stands out.
    expect(top).toBeGreaterThan(3);
  });

  it('is the high percentile where the surface is cut evenly', () => {
    const top = fullHeat(1000, (i) => i / 1000, () => 1);
    expect(top).toBeGreaterThan(0.95);
    expect(top).toBeLessThan(1);
  });

  it('takes cold and unknown corners for nothing, and says 0 without heat', () => {
    expect(fullHeat(4, (i) => [0, NaN, 2, 0][i], () => 1)).toBe(2);
    expect(fullHeat(3, () => 0, () => 1)).toBe(0);
    expect(fullHeat(2, () => 3, () => 0)).toBe(3);
  });
});
