/**
 * The cloud from heat bricks: the bricks' cells laid into the world grid of volume heat (render/worldHeat.ts) as
 * that grid's sums, so the fold, the field and the ray-march are the rows' own (webgpu/worldHeat.ts).
 *
 * A brick cell is a cube of the octree holding some rows; its rows are spread over the grid cells it overlaps by
 * the share of its volume in each (a coarse brick over many cells, a fine one into its own), so every row counts
 * once whatever the level. The sums are the bin pass's: 64-bit fixed point (`WORLD_SCALE`), low word then high,
 * cell `(layer * nz + z) * nx + x`.
 */

import type { WorldGrid } from '../worldHeat';
import { BRICK, type DecodedBrick } from './brickFormat';

/** Where the octree lies in its columns' units (`HeatPyramid` of bricks). */
export interface BrickFrame {
  x0: number;
  y0: number;
  z0: number;
  size: number;
}

/** The data's columns to the world: X = sx * x, Z = sz * y, up = sv * z (as `tilePlacement` puts rows). */
export interface BrickPlace {
  sx: number;
  sz: number;
  sv: number;
}

/** The world box of data spans [x, y, z] lo/hi, as the rows' bounds would be. */
export function worldBounds(span: readonly number[], p: BrickPlace) {
  const ax = [span[0] * p.sx, span[1] * p.sx];
  const az = [span[2] * p.sz, span[3] * p.sz];
  const ay = [span[4] * p.sv, span[5] * p.sv];
  return { minX: Math.min(ax[0], ax[1]), maxX: Math.max(ax[0], ax[1]), minY: Math.min(ay[0], ay[1]), maxY: Math.max(ay[0], ay[1]), minZ: Math.min(az[0], az[1]), maxZ: Math.max(az[0], az[1]) };
}

/** Grid cells [a, b) in grid units overlaps, with each one's share; written into `at` / `w`, their count returned. */
function overlaps(a: number, b: number, n: number, at: Int32Array, w: Float64Array): number {
  if (b < a) [a, b] = [b, a];
  const len = b - a;
  if (len <= 1e-12) {
    const i = Math.floor(a);
    if (i < 0 || i >= n) return 0;
    at[0] = i;
    w[0] = 1;
    return 1;
  }
  let k = 0;
  const i0 = Math.max(0, Math.floor(a));
  const i1 = Math.min(n - 1, Math.ceil(b) - 1);
  for (let i = i0; i <= i1 && k < at.length; i++) {
    const s = Math.min(b, i + 1) - Math.max(a, i);
    if (s <= 0) continue;
    at[k] = i;
    w[k++] = s / len;
  }
  return k;
}

/**
 * The grid's sums from `bricks` (each drawn whole: a set covering every row once), each row weighing `scale`
 * (the frame gain times the fixed-point scale). Returns `2 * cells` words.
 */
export function cloudSums(g: WorldGrid, f: BrickFrame, p: BrickPlace, bricks: readonly DecodedBrick[], scale: number): Uint32Array {
  const cells = g.nx * g.ny * g.nz;
  const acc = new Float64Array(cells);
  const y0 = g.yEdges[0];
  const layer = (g.yEdges[g.ny] - y0) / g.ny;
  const inv = 1 / g.cell;
  const MAX = 4096;
  const ax = new Int32Array(MAX);
  const wx = new Float64Array(MAX);
  const ay = new Int32Array(MAX);
  const wy = new Float64Array(MAX);
  const az = new Int32Array(MAX);
  const wz = new Float64Array(MAX);
  for (const b of bricks) {
    const c = f.size / (BRICK * 2 ** b.level);
    const bx = f.x0 + b.x * BRICK * c;
    const by = f.y0 + b.y * BRICK * c;
    const bz = f.z0 + b.z * BRICK * c;
    for (let k = 0; k < b.cells.length; k++) {
      const i = b.cells[k];
      const cx = i % BRICK;
      const cy = (i >> 6) % BRICK;
      const cz = i >> 12;
      const x = bx + cx * c;
      const y = by + cy * c;
      const z = bz + cz * c;
      const nX = overlaps((x * p.sx - g.minX) * inv, ((x + c) * p.sx - g.minX) * inv, g.nx, ax, wx);
      const nZ = overlaps((y * p.sz - g.minZ) * inv, ((y + c) * p.sz - g.minZ) * inv, g.nz, az, wz);
      const nY = overlaps((z * p.sv - y0) / layer, ((z + c) * p.sv - y0) / layer, g.ny, ay, wy);
      const v = b.counts[k] * scale;
      for (let jy = 0; jy < nY; jy++) {
        const vy = v * wy[jy];
        const rowY = ay[jy] * g.nz;
        for (let jz = 0; jz < nZ; jz++) {
          const vz = vy * wz[jz];
          const row = (rowY + az[jz]) * g.nx;
          for (let jx = 0; jx < nX; jx++) acc[row + ax[jx]] += vz * wx[jx];
        }
      }
    }
  }
  // In place: each cell's 8 bytes become its low and high word.
  const out = new Uint32Array(acc.buffer);
  for (let i = 0; i < cells; i++) {
    const v = Math.round(acc[i]);
    const hi = Math.floor(v / 4294967296);
    out[i * 2] = v - hi * 4294967296;
    out[i * 2 + 1] = hi;
  }
  return out;
}
