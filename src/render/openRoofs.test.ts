import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import type { Level } from './level';
import type { LevelDraw } from './types';
import { amongPeople, fromInside, heightsOf, linesUnder, roofCut, roofsCanOpen, ROOF_ABOVE_FEET_M, besideSomeone } from './openRoofs';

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
    // Structures that are placed kinds (a baked level's cells with detail steps) count as rooms too.
    const cells = { kinds: [{ lods: [{ indices: new Uint32Array(3 * 200_000) }] }], firstStructure: 0, entries: 2, entryKind: new Uint32Array(2), entryCount: new Uint32Array([1, 1]) };
    expect(roofsCanOpen(level({ structureTriangles: 1000, plants: cells }), people(), 1)).toBe(true);
    expect(roofsCanOpen(level({ structureTriangles: 1000, plants: { ...cells, firstStructure: 1 } }), people(), 1)).toBe(false);
  });

  it('is no help from inside a room: there the level is whole and its walls are solid', () => {
    const cut = roofCut(people(), 1, null);
    // Standing on the upper floor, on the lower one, and looking in from above.
    expect(amongPeople(false, 4 + 1.7, cut, 1)).toBe(true);
    expect(amongPeople(false, 1.7, cut, 1)).toBe(true);
    expect(amongPeople(false, 12, cut, 1)).toBe(false);
    expect(amongPeople(false, 1.7, null, 1)).toBe(false);
    // At the edge it stays what it was.
    expect([amongPeople(false, 6.7, cut, 1), amongPeople(true, 6.7, cut, 1)]).toEqual([false, true]);
    const shell = { opacity: 1, structure: { faceOpacity: 0.2, wireOpacity: 0.5, tint: [0.5, 0.6, 0.7], showFaces: true, showWire: false, flat: true, textured: false } } as unknown as LevelDraw;
    expect(fromInside(shell).structure).toMatchObject({ textured: true, faceOpacity: 1, showWire: false });
    // The viewer's own look is left alone: more solid already, or without faces.
    for (const own of [{ faceOpacity: 0.6 }, { showFaces: false }, { textured: true }]) {
      const l = { ...shell, structure: { ...shell.structure, ...own } } as LevelDraw;
      expect(fromInside(l)).toBe(l);
    }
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

describe('someone on the roof', () => {
  const people = [{ x: 10, y: 12, z: -4 }];
  it('the eye at their height beside them is among people: what they stand on is not cut away', () => {
    expect(besideSomeone(false, [12, 13.7, -4], people, 1)).toBe(true);
    expect(besideSomeone(false, [12, 13.7, -4], [], 1)).toBe(false);
  });
  it('from above and from afar the roofs stay open', () => {
    expect(besideSomeone(false, [12, 17, -4], people, 1)).toBe(false);
    expect(besideSomeone(false, [18, 13.7, -4], people, 1)).toBe(false);
    expect(besideSomeone(false, [12, 10, -4], people, 1)).toBe(false);
  });
  it('leaves a little later than it enters, and goes by metres', () => {
    expect(besideSomeone(true, [16.5, 13.7, -4], people, 1)).toBe(true);
    expect(besideSomeone(false, [16.5, 13.7, -4], people, 1)).toBe(false);
    expect(besideSomeone(false, [212, 170, -4], [{ x: 10, y: 12, z: -4 }], 100)).toBe(true);
  });
});
