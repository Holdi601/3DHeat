import { describe, expect, it } from 'vitest';
import { labelSigns, NEAR_SIGNS } from './labelRules';

describe('labelSigns', () => {
  it('puts the line of what acts on a unit only on the units in question and the nearest few in view', () => {
    // Followed, selected, paired: always, also out of view.
    for (const rank of [0, 1, 2]) expect(labelSigns(rank, false, 99)).toBe(true);
    // The rest: the first NEAR_SIGNS in view, nearest first; none out of view.
    for (let near = 0; near < NEAR_SIGNS; near++) expect(labelSigns(4, true, near)).toBe(true);
    expect(labelSigns(4, true, NEAR_SIGNS)).toBe(false);
    expect(labelSigns(4, false, 0)).toBe(false);
  });
});
