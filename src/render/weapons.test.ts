import { describe, expect, it } from 'vitest';
import { VertexBuffer } from '../race/geometry';
import { expand, InstanceBatches } from '../figures/instances';
import { seeThrough } from './figureShaders';
import { ball, ballAlpha, ballMesh, muzzleFlash } from './weapons';

describe('weapon balls as instances', () => {
  it('draws the same triangles as one instance of the ball mesh as it did as triangles', () => {
    const tris = new VertexBuffer();
    ball(tris, [10, 20, 30], 4, [1, 0.55, 0.15], 0.6);
    const batches = new InstanceBatches();
    const origin = [1, 2, 3];
    // The mesh, placed as the renderers place an instance, is the triangles' own.
    batches.add(ballMesh(), { o: [10 - origin[0], 20 - origin[1], 30 - origin[2]], f: [1, 0, 0], r: [0, 0, 1], u: [0, 1, 0] }, 4, [1, 0.55, 0.15], 0.6);
    const placed = new VertexBuffer();
    expand(batches.list[0], placed);
    expect(placed.count).toBe(tris.count);
    for (let v = 0; v < tris.count; v++) {
      for (let k = 0; k < 7; k++) {
        const want = k < 3 ? tris.data[v * 7 + k] - origin[k] : tris.data[v * 7 + k];
        // The ball's own alpha is a hair under one: a see-through part, whatever it is blended at.
        expect(placed.data[v * 7 + k], `vertex ${v} float ${k}`).toBeCloseTo(k === 6 ? want * 0.99 : want, 4);
      }
    }
  });

  // Drawn among the solid parts, a fading flash hid the ship behind it: ships with an atlas are drawn after the balls.
  it('draws the balls as see-through parts, front and back together as thick as asked', () => {
    expect(seeThrough(ballMesh().data)).toBe(true);
    for (const a of [0, 0.3, 0.95, 1]) expect(1 - (1 - ballAlpha(a)) ** 2).toBeCloseTo(a, 6);
  });

  it('draws a muzzle flash as a core in a flame, the flame first where they are blended', () => {
    const radii = (blended: boolean) => {
      const r: number[] = [];
      muzzleFlash((_, rr) => r.push(rr), [0, 0, 0], 10, 0.9, blended);
      return r;
    };
    expect(radii(true)).toEqual([10, 6]);
    expect(radii(false)).toEqual([6, 10]);
  });
});
