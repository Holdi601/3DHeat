/**
 * A triangle a little past its image's edge is still drawn from its image (`atlasShift`): hair cards run their
 * coordinates past the edge (Snake's to -0.044), and 13 % of his were drawn as plain white quads, pale patches in his hair.
 */
import { describe, expect, it } from 'vitest';
import { atlasShift, packSkinUv, unpackSkinUv, UV_OVER } from './skinLayout';

describe('a triangle in its image', () => {
  it('inside: as it is, or moved by whole images', () => {
    expect(atlasShift(0.1, 0.9)).toBe(0);
    expect(atlasShift(0, 1)).toBe(0);
    expect(atlasShift(2.2, 2.7)).toBe(2);
    expect(atlasShift(-0.8, -0.1)).toBe(-1);
  });
  it('a little past an edge: the move that leaves least outside, the rest clamped', () => {
    expect(atlasShift(-0.044, 0.3)).toBe(0);
    expect(atlasShift(0.7, 1.02)).toBe(0);
    expect(atlasShift(0.98, 1.6)).toBe(1);
    expect(atlasShift(-0.04, 1.02)).toBe(0);
    // Clamped to the cell's edge, never into the next cell.
    const cell = { x: 64, y: 128, w: 256, h: 512 };
    const [, v] = unpackSkinUv(packSkinUv(cell, 0.5, -0.044, 1024, 1024))!;
    expect(v * 1024).toBeGreaterThanOrEqual(127.5);
  });
  it('a tiled texture, far past its edges, is drawn without it', () => {
    expect(atlasShift(0, 4)).toBeNull();
    expect(atlasShift(-0.5, 0.6)).toBeNull();
    expect(atlasShift(0, 1 + UV_OVER + 0.01)).toBeNull();
    expect(atlasShift(NaN, 0.5)).toBeNull();
  });
});
