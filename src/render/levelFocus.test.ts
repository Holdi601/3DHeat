import { describe, expect, it } from 'vitest';
import { focusBounds, levelFocus } from './levelFocus';
import type { LevelPlants } from './plants';

/** A flat grid of `n` x `n` quads over [x0, x0 + size] x [z0, z0 + size]: interleaved position + normal, two triangles a quad. */
function grid(n: number, x0: number, z0: number, size: number, base = 0): { vertices: number[]; indices: number[] } {
  const vertices: number[] = [];
  const indices: number[] = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) vertices.push(x0 + (i / n) * size, 0, z0 + (j / n) * size, 0, 1, 0);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = base + j * (n + 1) + i;
      indices.push(a, a + 1, a + n + 1, a + 1, a + n + 2, a + n + 1);
    }
  return { vertices, indices };
}

function boxOf(v: Float32Array) {
  const b = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
  for (let i = 0; i < v.length; i += 6) {
    b.minX = Math.min(b.minX, v[i]);
    b.maxX = Math.max(b.maxX, v[i]);
    b.minY = Math.min(b.minY, v[i + 1]);
    b.maxY = Math.max(b.maxY, v[i + 1]);
    b.minZ = Math.min(b.minZ, v[i + 2]);
    b.maxZ = Math.max(b.maxZ, v[i + 2]);
  }
  return b;
}

describe('levelFocus', () => {
  it('leaves out a far ring of few triangles: a course 1 km across inside a horizon 50 km across', () => {
    const play = grid(60, -500, -500, 1000);
    // The horizon: a few huge quads 25 km out on every side.
    const far = grid(2, -25_000, -25_000, 50_000, play.vertices.length / 6);
    const vertices = new Float32Array([...play.vertices, ...far.vertices]);
    const level = { vertices, indices: new Uint32Array([...play.indices, ...far.indices]), bounds: boxOf(vertices) };
    expect(level.bounds.maxX - level.bounds.minX).toBe(50_000);
    const f = focusBounds(level);
    expect(f.minX).toBeGreaterThanOrEqual(-500);
    expect(f.maxX).toBeLessThanOrEqual(500);
    expect(f.maxX - f.minX).toBeGreaterThan(900);
    expect(f.maxZ - f.minZ).toBeGreaterThan(900);
  });

  it('counts placed copies by their triangles: a city of placed blocks on a wide ground is framed on the city', () => {
    const ground = grid(4, -1000, -1000, 2000);
    const vertices = new Float32Array(ground.vertices);
    const block = { vertices: new Float32Array(0), colours: new Float32Array(0), indices: new Uint32Array(3 * 5000) };
    const plants = {
      kinds: [{ lods: [block] }],
      firstStructure: 0,
      entries: 4,
      entryKind: new Uint32Array([0, 0, 0, 0]),
      entryCount: new Uint32Array([10, 10, 10, 10]),
      entryBox: new Float32Array([-200, 0, -100, -100, 20, 0, 100, 0, -100, 200, 20, 0, -200, 0, 0, -100, 20, 100, 100, 0, 0, 200, 20, 100]),
    } as unknown as LevelPlants;
    const level = { vertices, indices: new Uint32Array(ground.indices), plants, bounds: boxOf(vertices) };
    const f = focusBounds(level);
    expect(f.minX).toBeGreaterThanOrEqual(-150);
    expect(f.maxX).toBeLessThanOrEqual(150);
    expect(f.minZ).toBeGreaterThanOrEqual(-50);
    expect(f.maxZ).toBeLessThanOrEqual(50);
  });

  it('stays within the bounds and is the bounds for an even level, worked out once per level', () => {
    const g = grid(40, 0, 0, 100);
    const vertices = new Float32Array(g.vertices);
    const level = { vertices, indices: new Uint32Array(g.indices), bounds: boxOf(vertices) };
    const f = levelFocus(level);
    expect(f.minX).toBeGreaterThanOrEqual(0);
    expect(f.maxX).toBeLessThanOrEqual(100);
    expect(f.maxX - f.minX).toBeGreaterThan(95);
    expect(levelFocus(level)).toBe(f);
  });

  it('is the bounds when there is nothing to weigh', () => {
    const bounds = { minX: 0, minY: 0, minZ: 0, maxX: 10, maxY: 1, maxZ: 10 };
    expect(focusBounds({ vertices: new Float32Array(0), bounds })).toEqual(bounds);
  });
});
