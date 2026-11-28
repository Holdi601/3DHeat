import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRICK, brickId, brickOf, bricksUp, decodeBrick } from './brickFormat';
import { cloudSums } from './cloudGrid';
import type { WorldGrid } from '../worldHeat';

describe('heat brick format', () => {
  it('reads the brick the core wrote (native/vectors/tiles/brick.bin)', () => {
    const b = decodeBrick(new Uint8Array(readFileSync(resolve(__dirname, '../../../native/vectors/tiles/brick.bin'))));
    expect([b.level, b.x, b.y, b.z, b.channels, b.max, b.estimate]).toEqual([2, 1, 3, 0, 2, 70000, false]);
    // Channels summed (cell 1 is 3 + 4), only the cells holding rows.
    expect(Array.from(b.cells)).toEqual([1, BRICK + 2, BRICK * BRICK * 5 + 7]);
    expect(Array.from(b.counts)).toEqual([7, 70000, 9]);
    expect(b.rows).toBe(70016);
  });

  it('packs ids as the protocol does, and counts bricks up as the core', () => {
    expect(brickOf(brickId(4, 15, 3, 9))).toEqual({ level: 4, x: 15, y: 3, z: 9 });
    expect(brickId(1, 1, 0, 0)).toBe((1n << 56n) | 1n);
    expect([bricksUp(70, 1, 1), bricksUp(70, 1, 0), bricksUp(6, 3, 3)]).toEqual([2, 1, 1]);
  });
});

describe('the cloud from bricks', () => {
  const grid = (n: number, cell: number): WorldGrid => ({
    minX: 0,
    minZ: 0,
    cell,
    nx: n,
    ny: n,
    nz: n,
    yEdges: Float32Array.from({ length: n + 1 }, (_, i) => i * cell),
    uniformY: true,
    projectDown: false,
  });
  const read = (s: Uint32Array, i: number) => s[i * 2] + s[i * 2 + 1] * 4294967296;
  const brick = (level: number, cells: number[], counts: number[]) => ({ level, x: 0, y: 0, z: 0, channels: 1, estimate: false, max: 0, rows: 0, cells: Uint32Array.from(cells), counts: Float32Array.from(counts) });

  it('puts a cell of the grid size into its own cell, axes as the rows (x, y across; z up)', () => {
    // Octree of side 64 at level 0: cells of 1, the grid's too. Cell (x 3, y 5, z 2) -> grid x 3, z 5, layer 2.
    const g = grid(64, 1);
    const s = cloudSums(g, { x0: 0, y0: 0, z0: 0, size: 64 }, { sx: 1, sz: 1, sv: 1 }, [brick(0, [(2 * 64 + 5) * 64 + 3], [10])], 4096);
    expect(read(s, (2 * 64 + 5) * 64 + 3)).toBe(40960);
    let total = 0;
    for (let i = 0; i < 64 ** 3; i++) total += read(s, i);
    expect(total).toBe(40960);
  });

  it('spreads a coarse cell over the cells it covers, every row counted once', () => {
    // A cell of 4 over a grid of 1: 64 cells of a sixty-fourth each; a large count needs the high word.
    const g = grid(16, 1);
    const s = cloudSums(g, { x0: 0, y0: 0, z0: 0, size: 256 }, { sx: 1, sz: 1, sv: 1 }, [brick(0, [0], [2 ** 30])], 4096);
    expect(read(s, 0)).toBe((2 ** 30 * 4096) / 64);
    expect(read(s, (3 * 16 + 3) * 16 + 3)).toBe((2 ** 30 * 4096) / 64);
    expect(read(s, 4)).toBe(0);
    expect(s[1]).toBeGreaterThan(0);
  });

  it('flips the axes the placement flips', () => {
    const g = { ...grid(8, 1), minX: -8 };
    const s = cloudSums(g, { x0: 0, y0: 0, z0: 0, size: 64 }, { sx: -1, sz: 1, sv: 1 }, [brick(0, [2], [1])], 1);
    // Data x in [2, 3) -> world X in [-3, -2): grid x 5.
    expect(read(s, 5)).toBe(1);
  });
});
