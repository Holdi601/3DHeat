import { describe, expect, it } from 'vitest';
import { inaccuracyParts, inaccuracyPartsMissing } from './inaccuracy';
import type { ShotInaccuracy } from './volleys';

const shot = (p: Partial<ShotInaccuracy>): ShotInaccuracy => ({
  total: 0.02, base: NaN, scope: NaN, air: NaN, fire: NaN, rest: NaN, recoilIndex: 0, recoilMagnitude: NaN, recoilAngleVariance: NaN, ...p,
});

describe('inaccuracyParts', () => {
  it('shows the recorded total alone without the game files, and says the parts are missing', () => {
    const s = shot({});
    expect(inaccuracyParts(s)).toEqual([{ key: 'total', value: 0.02, source: 'recorded' }]);
    expect(inaccuracyPartsMissing(s)).toBe(true);
  });

  it('names where each part comes from; movement only as the rest; zero scope and air left out', () => {
    const s = shot({ base: 0.01, scope: 0, air: 0, fire: 0.004, rest: 0.006 });
    expect(inaccuracyParts(s).map((p) => `${p.key}:${p.source}`)).toEqual(['total:recorded', 'base:files', 'fire:worked', 'rest:rest']);
    expect(inaccuracyPartsMissing(s)).toBe(false);
    const parts = inaccuracyParts(shot({ base: 0.01, scope: -0.008, air: 0.3, fire: 0, rest: 0.1 }));
    expect(parts.map((p) => p.key)).toEqual(['total', 'base', 'scope', 'air', 'fire', 'rest']);
  });

  it('has nothing for a shot without the total', () => {
    expect(inaccuracyParts(null)).toEqual([]);
    expect(inaccuracyParts(shot({ total: NaN }))).toEqual([]);
    expect(inaccuracyPartsMissing(null)).toBe(false);
  });
});
