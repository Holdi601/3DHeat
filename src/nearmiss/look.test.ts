import { describe, expect, it } from 'vitest';
import { VertexBuffer, type Vec3 } from '../race/geometry';
import { missShape } from '../vehicle/scene';
import { MISS_KINDS, MISS_LOOK } from './look';
import { missKindCounts } from '../ui/nearmiss/UnitMisses';
import type { NearMiss } from './model';

function drawn(shape: (typeof MISS_LOOK)['beside']['shape']): { verts: number; ys: number[] } {
  const b = new VertexBuffer();
  const c: Vec3 = [0, 1, 0];
  missShape(b, shape, c, 0.5, 0.1, [1, 1, 1], 1);
  const ys: number[] = [];
  for (let i = 0; i < b.count; i++) ys.push(b.data[i * 7 + 1]);
  return { verts: b.count, ys };
}

describe('near-miss looks (Vehicles unit view)', () => {
  it('gives every kind its own shape and its own colour', () => {
    const shapes = new Set(MISS_KINDS.map((k) => MISS_LOOK[k].shape));
    const colours = new Set(MISS_KINDS.map((k) => MISS_LOOK[k].rgb.join(',')));
    expect(shapes.size).toBe(MISS_KINDS.length);
    expect(colours.size).toBe(MISS_KINDS.length);
    // None is white or grey: hit marks without a colour key are drawn near-white.
    for (const k of MISS_KINDS) {
      const [r, g, b] = MISS_LOOK[k].rgb;
      expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeGreaterThan(0.3);
    }
  });

  it('draws distinct solids: diamond, pyramids up and down, cube, and an open ring on the ground', () => {
    const d = drawn('diamond');
    const up = drawn('up');
    const down = drawn('down');
    const cube = drawn('cube');
    const ring = drawn('ring');
    expect(d.verts).toBe(8 * 3);
    expect(up.verts).toBe(8 * 3);
    expect(cube.verts).toBe(12 * 3);
    expect(ring.verts).toBe(24 * 3);
    // Up points up, down points down (tip beyond the middle on its side only).
    expect(Math.max(...up.ys)).toBeGreaterThan(1.5);
    expect(Math.min(...up.ys)).toBeGreaterThan(0.7);
    expect(Math.min(...down.ys)).toBeLessThan(0.5);
    expect(Math.max(...down.ys)).toBeLessThan(1.3);
    // The ring lies flat, and is open: no vertex at its middle (a filled disc would read as a hit).
    expect(new Set(ring.ys.map((y) => y.toFixed(4))).size).toBe(1);
    const b = new VertexBuffer();
    missShape(b, 'ring', [0, 1, 0], 0.5, 0.1, [1, 1, 1], 1);
    for (let i = 0; i < b.count; i++) expect(Math.hypot(b.data[i * 7], b.data[i * 7 + 2])).toBeGreaterThan(0.2);
  });

  it('counts the marks drawn per kind: placed ones within the range only', () => {
    const m = (kind: NearMiss['kind'], distance: number, local: Vec3 | null = [1, 0, 0]) => ({ kind, distance, local }) as NearMiss;
    const c = missKindCounts([m('beside', 0.3), m('beside', 1.5), m('over', 0.2), m('short', 4), m('cover', 0.1, null)], [0, 1]);
    expect(c).toEqual({ beside: 1, over: 1, under: 0, short: 0, cover: 0 });
    expect(missKindCounts([m('short', 4)], null).short).toBe(1);
  });
});
