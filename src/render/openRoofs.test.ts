import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import type { Level } from './level';
import { heightsOf, linesUnder, roofCut, roofsCanOpen, ROOF_ABOVE_FEET_M } from './openRoofs';

/** People on two floors, 0 and 4 m, a few on the roof at 9 m. */
const people = (scale = 1, spread = 60) => {
  const n = 1000;
  const at = (f: (i: number) => number) => Float32Array.from({ length: n }, (_, i) => f(i) * scale);
  return { count: n, px: at((i) => (i % 50) * (spread / 50)), py: at((i) => (i % 20 === 0 ? 9 : i % 2 ? 4 : 0)), pz: at((i) => (i % 37) * (spread / 37)) } as unknown as Dataset;
};
const level = (p: Record<string, unknown> = {}) =>
  ({ kind: 'model', structureTriangles: 1_000_000, structureOpacity: 0.2, bounds: { minX: 0, minY: -5, minZ: 0, maxX: 60, maxY: 12, maxZ: 60 }, ...p }) as unknown as Level;

describe('open roofs', () => {
  it('cuts over the highest floor much used, not over the few on the roof', () => {
    expect(heightsOf(people())!.top).toBe(4);
    expect(roofCut(people(), 1, null)).toBe(4 + ROOF_ABOVE_FEET_M);
    expect(roofCut(people(40), 40, null)).toBe((4 + ROOF_ABOVE_FEET_M) * 40);
  });

  it('comes down to the floor of the one followed', () => {
    expect(roofCut(people(), 1, 0)).toBe(ROOF_ABOVE_FEET_M);
  });

  it('opens a level of rooms, never a landscape, a small level, a solid town or one with nothing over the people', () => {
    expect(roofsCanOpen(level(), people(), 1)).toBe(true);
    expect(roofsCanOpen(level(), people(1, 3000), 1)).toBe(false);
    expect(roofsCanOpen(level({ structureTriangles: 1000 }), people(), 1)).toBe(false);
    expect(roofsCanOpen(level({ structureTexture: true, structureOpacity: 1 }), people(), 1)).toBe(false);
    expect(roofsCanOpen(level({ bounds: { maxY: 5 } }), people(), 1)).toBe(false);
    expect(roofsCanOpen(level({ placement: {} }), people(), 1)).toBe(false);
    expect(roofsCanOpen(null, people(), 1)).toBe(false);
  });

  it('takes the outlines on what is cut away along', () => {
    const line = (y: number) => [0, y, 0, 1, 1, 1, 1, 1, y, 0, 1, 1, 1, 1];
    const all = { data: Float32Array.from([...line(1), ...line(7), ...line(3)]), count: 6 };
    const left = linesUnder(all, 6)!;
    expect(left.count).toBe(4);
    expect([left.data[1], left.data[15]]).toEqual([1, 3]);
    expect(linesUnder(all, 0)).toBeNull();
  });
});
