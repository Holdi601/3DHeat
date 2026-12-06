import { describe, expect, it } from 'vitest';
import { VertexBuffer } from '../race/geometry';
import { expand, InstanceBatches } from '../figures/instances';
import { ball, ballMesh } from './weapons';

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
        expect(placed.data[v * 7 + k], `vertex ${v} float ${k}`).toBeCloseTo(want, 4);
      }
    }
  });
});
