/** "Where they were hit" as a figure (bodyShares.ts): the game's part names summed into head, chest, arms and legs. */

import { describe, expect, it } from 'vitest';
import { bodyShares } from './bodyShares';

const row = (key: string, value: number, count = 1, amount: number | null = value) => ({ key, value, count, amount });

describe('the parts of a person struck', () => {
  it('sum the game\'s words into four parts, the most struck one full', () => {
    const s = bodyShares([row('head', 100), row('neck', 20), row('chest', 60), row('stomach', 30), row('left_leg', 15), row('right_leg', 15), row('generic', 50), row('', 10)]);
    expect(s.map((x) => [x.part, x.value, x.count])).toEqual([
      ['head', 120, 2],
      ['chest', 90, 2],
      ['arms', 0, 0],
      ['legs', 30, 2],
    ]);
    expect(s[0].share).toBe(1);
    expect(s[3].share).toBeCloseTo(0.25);
    expect(s[2].amount).toBeNull();
  });

  it('give no figure when no part named is a body part (a vehicle, gear only)', () => {
    expect(bodyShares([row('turret', 3), row('body_side', 4), row('generic', 1)])).toEqual([]);
  });
});
