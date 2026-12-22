import { describe, expect, it } from 'vitest';
import { groundUnder } from './pick';

/** Surfaces one over the other under every point: height and whether it is a structure's. */
const stack = (floors: [number, boolean][]) => (ray: { origin: { x: number; y: number; z: number } }) => {
  const f = [...floors].sort((a, b) => b[0] - a[0]).find(([y]) => y < ray.origin.y - 1e-9);
  return f ? { t: ray.origin.y - f[0], point: { x: ray.origin.x, y: f[0], z: ray.origin.z }, structure: f[1] } : null;
};
const down = { origin: { x: 1, y: 500, z: 2 }, dir: { x: 0, y: -1, z: 0 } };

describe('the ground under what stands on it', () => {
  it('goes through a roof and the floors under it', () => {
    expect(groundUnder(down, stack([[30, true], [20, true], [10, true], [2, false], [-50, false]]))).toEqual({ x: 1, y: 2, z: 2 });
  });
  it('is the surface itself in the open', () => {
    expect(groundUnder(down, stack([[2, false]]))!.y).toBe(2);
  });
  it('is the lowest surface where nothing but structures lies there, and none over nothing', () => {
    expect(groundUnder(down, stack([[30, true], [20, true]]))!.y).toBe(20);
    expect(groundUnder(down, stack([]))).toBeNull();
  });
});
