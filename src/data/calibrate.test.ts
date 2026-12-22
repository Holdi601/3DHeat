import { describe, expect, it } from 'vitest';
import { BOX_MAX_M, calibrate, cameraForExtent, LOOK_MAX_M } from './calibrate';
import type { Bounds, Dataset } from '../state/types';

function bounds(width: number, height = 100): Bounds {
  return {
    minX: -width / 2,
    maxX: width / 2,
    minY: 0,
    maxY: height,
    minZ: -width / 2,
    maxZ: width / 2,
  };
}

const START = { near: 0.5, far: 40_000, flySpeed: 120 };

describe('cameraForExtent', () => {
  it('leaves a frustum alone when the level already fits', () => {
    // Same object back, not a copy: this runs inside a store update, where a new
    // object would re-render every camera subscriber on every level load.
    const same = cameraForExtent(START, bounds(2_000));
    expect(same).toBe(START);
  });

  it('widens far enough to frame a kilometre-scale map', () => {
    // A level several kilometres across. Framing it at a 65 degree field of
    // view needs ~314k units of distance, against a 40k default far plane.
    const widened = cameraForExtent(START, bounds(400_000));
    expect(widened.far).toBeGreaterThan(314_000);
    expect(widened.flySpeed).toBeGreaterThan(START.flySpeed);
  });

  it('keeps the near plane where it was set: reverse-Z needs no ratio', () => {
    // A near plane moved out with a million-unit far plane cut the ground in
    // front of the camera. The classic depth layout's floor is the engine's
    // (viewNearFor), applied only where the depth buffer needs it.
    const widened = cameraForExtent(START, bounds(3_000_000));
    expect(widened.near).toBe(START.near);
    expect(widened.far).toBeGreaterThan(START.far);
  });

  it('never narrows a frustum a dataset already widened', () => {
    // A big dataset with a small level loaded next to it: the level must not
    // pull the far plane back in front of the data.
    const calibrated = { near: 5, far: 500_000, flySpeed: 4_000 };
    expect(cameraForExtent(calibrated, bounds(1_000))).toBe(calibrated);
  });
});

describe('a recording that gives no size', () => {
  const data = (width: number, more: Partial<Dataset> = {}) => ({ count: 1000, bounds: bounds(width), ...more }) as unknown as Dataset;

  it('keeps boxes and look lines person-sized on a 30 km map (was: 60 m boxes walling the view)', () => {
    const cal = calibrate(data(30_000));
    expect(cal.cubeSize).toBe(BOX_MAX_M);
    expect(cal.lookLength).toBe(LOOK_MAX_M);
    // Never above a vehicle's size either way.
    expect(cal.cubeSize).toBeLessThanOrEqual(12);
  });

  it("holds them in the data's own units where the hints say what a unit is", () => {
    // A unit of 15 m (World of Warships): a 2 m box is 2/15 of a unit.
    const cal = calibrate(data(3_000, { metresPerUnit: 15 }));
    expect(cal.cubeSize).toBeCloseTo(BOX_MAX_M / 15, 9);
  });

  it("leaves a small map's share, and a size the data gives, as they were", () => {
    expect(calibrate(data(400)).cubeSize).toBeCloseTo(400 / 500, 9);
    expect(calibrate(data(30_000, { entitySize: 32 })).cubeSize).toBe(32);
    expect(calibrate(data(30_000, { entitySize: 32 })).lookLength).toBe(128);
  });
});
