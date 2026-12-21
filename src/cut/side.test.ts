import { describe, expect, it } from 'vitest';
import { cutDrawFor, cutFrom, cutKey, cutParts, CUT_LANES, insideCut, lanes, type CutSettings } from './draw';
import { alongScreen, anyCut, boxFrom, boxOf, handleOf, movedBox, pushed, reachOf, sideFacing, sideFrom } from './side';

const off: CutSettings = { enabled: false, axis: 'y', center: 0, thickness: 500, outsideOpacity: 0.18, clipHeat: true };
const map = { minX: 0, maxX: 40, minZ: 0, maxZ: 20 };

describe('the cuts from the side', () => {
  it('take the front away as seen by the one looking, at every height', () => {
    // Looking north-east from the south-west corner, through the middle.
    const side = sideFacing({ x: 3, z: 3 }, { x: 20, z: 10 });
    expect(Math.hypot(side.x, side.z)).toBeCloseTo(1);
    const c = cutDrawFor({ ...off, side }, null)!;
    for (const lanes of [c.level, c.data]) {
      expect(insideCut(lanes, 19, 0, 10)).toBe(false);
      expect(insideCut(lanes, 21, 900, 10)).toBe(true);
    }
    // The map keeps a trace and a line where it is cut; the data neither.
    expect([c.level![3], c.level![7], c.data![3], c.data![7]].map((v) => +v.toFixed(2))).toEqual([0.18, 2, 0, 1]);
  });

  it('go together with the height, the open roofs and each other', () => {
    const side = sideFacing({ x: 1, z: 0 }, { x: 10, z: 0 });
    const box = { minX: 5, maxX: 15, minZ: 2, maxZ: 8 };
    const c = cutDrawFor({ ...off, enabled: true, center: 1.5, thickness: 3, mapTop: 2.5, side, box }, null)!;
    expect(insideCut(c.data, 12, 1, 5)).toBe(true);
    for (const p of [[8, 1, 5], [12, 4, 5], [12, 1, 9], [16, 1, 5]]) expect(insideCut(c.data, p[0], p[1], p[2])).toBe(false);
    expect([insideCut(c.data, 12, 2.8, 5), insideCut(c.level, 12, 2.8, 5)]).toEqual([true, false]);
    // Roofs open by themselves stay open behind the side cut, and are not of the data.
    const roofs = cutDrawFor({ ...off, side }, 6)!;
    expect([insideCut(roofs.level, 12, 7, 0), insideCut(roofs.data, 12, 7, 0)]).toEqual([false, true]);
    expect(cutKey(roofs.data)).not.toBe(cutKey(c.data));
  });

  it('take what the switch says: the map, the data or both', () => {
    const box = { minX: 5, maxX: 15, minZ: 2, maxZ: 8 };
    expect(cutDrawFor({ ...off, box, clipLevel: false }, null)).toMatchObject({ level: null });
    expect(cutDrawFor({ ...off, box, clipHeat: false }, null)).toMatchObject({ data: null });
    // Not by the side and not by height: nothing drawn differently from before.
    expect(cutDrawFor(off, null)).toBeNull();
  });

  it('keep only a slab when asked', () => {
    const c = cutDrawFor({ ...off, side: { x: 1, z: 0, from: 10, deep: 5 } }, null)!;
    expect([9, 12, 16].map((x) => insideCut(c.data, x, 0, 0))).toEqual([false, true, false]);
  });
});

describe('moving them', () => {
  const side = { x: 1, z: 0, from: 10 };
  it('never pushes the side cut off the map', () => {
    expect(reachOf(side, map)).toEqual([0, 40]);
    expect(pushed(side, 5, map).from).toBe(15);
    expect(pushed(side, 500, map).from).toBe(40);
    expect(pushed(side, -500, map).from).toBe(0);
    expect(pushed({ x: -1, z: 0, from: -10 }, 500, map).from).toBeCloseTo(0);
  });

  it('keeps its handle on the line, beside what is looked at', () => {
    expect(handleOf(side, { x: 3, z: 7 })).toEqual({ x: 10, z: 7 });
    const s = sideFacing({ x: 1, z: 1 }, { x: 5, z: 5 });
    const p = handleOf(s, { x: 9, z: -3 });
    expect(p.x * s.x + p.z * s.z).toBeCloseTo(s.from);
  });

  it('follows the pointer along the direction as drawn, and up is away where that has no length', () => {
    // One unit away is 20 px up and 10 right.
    expect(alongScreen(10, -20, [100, 100], [110, 80], 0.05)).toBeCloseTo(1);
    // Across it nothing moves.
    expect(alongScreen(20, 10, [100, 100], [110, 80], 0.05)).toBeCloseTo(0);
    expect(alongScreen(0, -10, [100, 100], [100, 100.5], 0.05)).toBeCloseTo(0.5);
    expect(alongScreen(0, -10, [100, 100], null, 0.05)).toBeCloseTo(0.5);
  });

  it('makes a box of any two corners, wide enough to see into, and moves it whole', () => {
    expect(boxOf({ x: 9, z: 8 }, { x: 3, z: 2 }, 1)).toEqual({ minX: 3, maxX: 9, minZ: 2, maxZ: 8 });
    expect(boxOf({ x: 5, z: 5 }, { x: 5, z: 5 }, 2)).toEqual({ minX: 4, maxX: 6, minZ: 4, maxZ: 6 });
    expect(movedBox(map, 2, -3)).toEqual({ minX: 2, maxX: 42, minZ: -3, maxZ: 17 });
  });
});

describe('drawn relative to the camera', () => {
  it('cuts the same places, whatever the origin', () => {
    const cut = lanes({ minY: 2, maxY: 5 });
    cut.set([1, 0.6, 0.8, 10, 14], 7);
    const from = [100, 20, -300];
    const rel = new Float32Array(CUT_LANES);
    cutFrom(cut, from, rel);
    for (const p of [[2, 3, 13], [2, 3, 20], [2, 6, 13], [2, 3, 5]]) expect(insideCut(rel, p[0] - from[0], p[1] - from[1], p[2] - from[2]), String(p)).toBe(insideCut(cut, p[0], p[1], p[2]));
    expect(insideCut(cut, 2, 3, 13)).toBe(true);
  });
});

describe('from a session or a saved view', () => {
  it('comes back as it was, and anything odd is no cut', () => {
    const side = { x: 0, z: 1, from: 4, deep: 2 };
    expect(cutParts(JSON.parse(JSON.stringify({ side, box: map })))).toMatchObject({ side, box: map });
    for (const bad of [null, 'x', {}, { x: 0, z: 0, from: 1 }, { x: 1, z: 0, from: null }]) expect(sideFrom(bad)).toBeUndefined();
    for (const bad of [null, {}, { ...map, maxX: -1 }, { ...map, minZ: '3' }]) expect(boxFrom(bad)).toBeUndefined();
    // One from before has neither, and one arriving without them takes them away.
    expect(cutParts({ enabled: true })).toMatchObject({ side: undefined, box: undefined });
    expect([anyCut({ enabled: false }), anyCut({ enabled: false, box: map })]).toEqual([false, true]);
  });
});
