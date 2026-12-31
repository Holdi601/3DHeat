/** The ground wire goes by how far apart its lines are on the screen: never a white net over a dense terrain. */
import { describe, expect, it } from 'vitest';
import { groundEdgeLength, groundWireDefault, groundWireFadeOf, wirePx, WIRE_DEFAULT_OPACITY, WIRE_FULL_PX, WIRE_LEAST_PX } from './groundWire';

/** A square grid ground of `n` x `n` cells of `cell` units, at `x0, z0`: position and normal per vertex. */
function grid(n: number, cell: number, x0 = 0, z0 = 0, first = 0): { vertices: number[]; indices: number[] } {
  const vertices: number[] = [];
  const indices: number[] = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) vertices.push(x0 + i * cell, 0, z0 + j * cell, 0, 1, 0);
  const at = (i: number, j: number) => first + j * (n + 1) + i;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) indices.push(at(i, j), at(i + 1, j), at(i, j + 1), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
  return { vertices, indices };
}

const ground = (...parts: Array<{ vertices: number[]; indices: number[] }>) => ({
  vertices: Float32Array.from(parts.flatMap((p) => p.vertices)),
  indices: Uint32Array.from(parts.flatMap((p) => p.indices)),
});

describe('the ground wire', () => {
  it('is off by default on a dense terrain: 4 m cells over 2 km', () => {
    const g = ground(grid(500, 4));
    expect(groundEdgeLength(g.vertices, g.indices)).toBeCloseTo(4, 0);
    expect(groundWireDefault(g.vertices, g.indices, { minX: 0, maxX: 2000, minZ: 0, maxZ: 2000 })).toBe(0);
  });

  it('is on by default on a coarse ground whose lines stay apart: 40 m cells over 2 km', () => {
    const g = ground(grid(50, 40));
    expect(groundWireDefault(g.vertices, g.indices, { minX: 0, maxX: 2000, minZ: 0, maxZ: 2000 })).toBe(WIRE_DEFAULT_OPACITY);
  });

  it('judges by the fine part where a fine battle area lies in a coarse surround', () => {
    // A War Thunder level: 4 m cells over 1 km inside 128 m cells over 64 km - most of the triangles are not the coarse ones,
    // but the default and the fade go by the fine ones.
    const fine = grid(250, 4, 0, 0);
    const coarse = grid(500, 128, -32_000, -32_000, fine.vertices.length / 6);
    const g = ground(fine, coarse);
    expect(groundEdgeLength(g.vertices, g.indices)).toBeLessThan(10);
    expect(groundWireDefault(g.vertices, g.indices, { minX: -32_000, maxX: 32_000, minZ: -32_000, maxZ: 32_000 })).toBe(0);
  });

  it('picks the same length a full sort would', () => {
    let s = 7;
    const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const n = 9_000;
    const vertices = Float32Array.from({ length: n * 6 }, () => rnd() * 400);
    const indices = Uint32Array.from({ length: n }, () => Math.floor(rnd() * n));
    const all: number[] = [];
    for (let t = 0; t < n; t += 3)
      for (let e = 0; e < 3; e++) {
        const p = indices[t + e] * 6;
        const q = indices[t + ((e + 1) % 3)] * 6;
        const d = Math.hypot(vertices[p] - vertices[q], vertices[p + 1] - vertices[q + 1], vertices[p + 2] - vertices[q + 2]);
        if (d > 0) all.push(d);
      }
    all.sort((a, b) => a - b);
    expect(groundEdgeLength(vertices, indices)).toBeCloseTo(all[Math.floor(all.length * 0.1)], 3);
  });

  it('fades out by distance so its lines are never closer than a few pixels on the screen', () => {
    const focal = 700;
    const [start, end] = groundWireFadeOf(4, focal)!;
    expect(start).toBeLessThan(end);
    expect(wirePx(4, start, focal)).toBeCloseTo(WIRE_FULL_PX);
    expect(wirePx(4, end, focal)).toBeCloseTo(WIRE_LEAST_PX);
    // Past the end it is not drawn: nowhere closer than WIRE_LEAST_PX.
    expect(wirePx(4, end * 1.01, focal)).toBeLessThan(WIRE_LEAST_PX);
    // A bigger window draws the same lines further apart: it reaches further.
    expect(groundWireFadeOf(4, 1400)![1]).toBeCloseTo(end * 2);
    expect(groundWireFadeOf(0, focal)).toBeNull();
    expect(groundWireFadeOf(4, 0)).toBeNull();
  });
});
