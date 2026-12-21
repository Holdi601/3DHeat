/** The tag on a marked piece of ground (AreaTag.tsx): its two sides, whichever way it lies. */

import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../../volumes/volume';
import { areaSize } from './AreaTag';

const turned = (deg: number, pts: Vec2[]): Vec2[] => {
  const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
  return pts.map(([x, z]) => [x * c - z * s + 100, x * s + z * c - 40]);
};
const size = (points: Vec2[]) => areaSize({ shape: { kind: 'prism', points, floor: 2, ceil: 6 } })!;

describe('the size of a marked area', () => {
  it('is its long and its short side, however it is turned', () => {
    for (const deg of [0, 17, 45, 90, 200]) {
      const s = size(turned(deg, [[0, 0], [38, 0], [38, 22], [0, 22]]));
      expect([s.long, s.short]).toEqual([expect.closeTo(38, 6), expect.closeTo(22, 6)]);
    }
  });

  it('stands in its middle, on its ground', () => {
    const { at } = size([[0, 0], [10, 0], [10, 4], [0, 4]]);
    expect(at).toEqual([expect.closeTo(5), 2, expect.closeTo(2)]);
  });

  it('has none for another shape', () => {
    expect(areaSize({ shape: { kind: 'sphere', center: [0, 0, 0], radius: 3 } })).toBeNull();
  });
});
