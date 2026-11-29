/**
 * Bars: the heat as columns or peaks standing on the level, one a cell of the ground.
 *
 * They are drawn from the paint's grid (render/worldHeat.ts) once its field is shown. A pass on the GPU folds each
 * column of the field into a bar: the field's mean over the bar's footprint (every cell under it, the hottest layer
 * of each, so every row in the footprint counts once), and the height it stands at (where the hottest of those
 * cells has its heat, a layer's precision refined from its neighbours, so bars stand on the floor the action was
 * on). That runs once a new field is shown; under motion only the instanced draw runs, every bar built in the
 * vertex shader from its own record. Height and colour come from the same mapping the composite colours heat with
 * (saturation, response, floor, the palette and the difference's two sides), so the legend reads the same.
 *
 * This file holds what every renderer shares: the bar grid's size, the shapes' vertex counts and the CPU reference
 * of the fold the shaders run (`collapseBars`, for the tests). The GPU work is in webgpu/worldBars.ts (the native
 * viewport runs the same WGSL) and webgl2/worldBars.ts.
 */

import type { WorldGrid } from './worldHeat';

export type BarStyle = 'columns' | 'peaks';

/** What a frame of bars asks the renderer for (`WorldHeatDraw.bars`). */
export interface BarsLook {
  style: BarStyle;
  /** The tallest bar's height, times the default (`BAR_TALL` of the grid's wider side). */
  height: number;
  /** Peaks: how thin they get towards the tip (the profile's exponent), 1 a cone. */
  sharpness: number;
  /** Every bar stands at this world height (the heat laid on the ground), or null: where its heat is. */
  ground: number | null;
  /** Height on a log scale of the heat (else straight from it), both up to the colour scale's top. */
  log?: boolean;
  /** The place on the colour scale (0..1) the glow starts from, and how strong it is (0..2). */
  glowFrom?: number;
  glow?: number;
}

/** The halo round the glowing bars is drawn at this fraction of the picture's size, then blurred over. */
export const HALO_SCALE = 4;

/** Sides around a peak, and rings up it (the tip apart). */
export const PEAK_SIDES = 8;
export const PEAK_RINGS = 4;
/** A column: the top and four sides, two triangles each. */
export const COLUMN_VERTS = 30;
export function peakVerts(sides = PEAK_SIDES, rings = PEAK_RINGS): number {
  return sides * (2 * (rings - 1) + 1) * 3;
}
export function barVerts(style: BarStyle, sides = PEAK_SIDES, rings = PEAK_RINGS): number {
  return style === 'peaks' ? peakVerts(sides, rings) : COLUMN_VERTS;
}

/**
 * Bars a grid has at most: WebGPU draws only those with heat (a list built on the GPU, drawn indirect); WebGL2,
 * with no indirect draw, runs every bar's vertices and drops the empty ones, so it takes fewer.
 */
export const BARS_MAX = 512 * 512;
export const BARS_MAX_GL = 256 * 256;
/** The tallest bar at height 1: this share of the grid's wider side. */
export const BAR_TALL = 0.12;
/** Columns stand apart by this share of a cell, so neighbours read as bars rather than a block. */
export const COLUMN_GAP = 0.14;

export interface BarLayout {
  /** Field cells a bar's side covers. */
  k: number;
  /** Bars across x and z. */
  nx: number;
  nz: number;
  /** A bar's width, world units. */
  width: number;
}

/**
 * The bar grid on a field's grid: a bar the heat's radius across (the spot's size), in whole field cells, wider
 * only when there would be more than `max` of them.
 */
export function barLayout(g: Pick<WorldGrid, 'nx' | 'nz' | 'cell'>, radius: number, max: number): BarLayout {
  let k = Math.max(1, Math.round(Math.max(0, radius) / Math.max(1e-9, g.cell)));
  const count = () => Math.ceil(g.nx / k) * Math.ceil(g.nz / k);
  while (count() > max) k++;
  return {
    k,
    nx: Math.ceil(g.nx / k),
    nz: Math.ceil(g.nz / k),
    width: k * g.cell,
  };
}

/** The tallest bar's height, world units. */
export function barTallest(g: Pick<WorldGrid, 'nx' | 'nz' | 'cell'>, height: number): number {
  return BAR_TALL * Math.max(g.nx, g.nz) * g.cell * Math.max(0.01, height);
}

/** A bar: the field's four channels over its footprint, and the height it stands at (relative to the grid's bottom). */
export interface Bar {
  v: [number, number, number, number];
  base: number;
  bx: number;
  bz: number;
}

/**
 * The fold of a field into bars, as the GPU runs it (webgpu/worldBars.ts `csBars`): `field` holds four floats a
 * cell, x fastest, then layers, then z (the 3D texture's order). Only bars with heat are returned.
 */
export function collapseBars(
  field: Float32Array,
  g: Pick<WorldGrid, 'nx' | 'ny' | 'nz' | 'yEdges'>,
  lay: BarLayout,
  ground: number | null,
  maxSink: number,
): Bar[] {
  const out: Bar[] = [];
  const at = (x: number, j: number, z: number) => ((z * g.ny + j) * g.nx + x) * 4;
  const centre = (j: number) => (g.yEdges[j] + g.yEdges[j + 1]) * 0.5 - g.yEdges[0];
  for (let bz = 0; bz < lay.nz; bz++) {
    for (let bx = 0; bx < lay.nx; bx++) {
      const sum = [0, 0, 0, 0];
      let n = 0;
      let best = -1;
      let bestAt = [0, 0, 0];
      for (let z = bz * lay.k; z < Math.min(g.nz, bz * lay.k + lay.k); z++) {
        for (let x = bx * lay.k; x < Math.min(g.nx, bx * lay.k + lay.k); x++) {
          let m = 0;
          let mj = 0;
          for (let j = 0; j < g.ny; j++) {
            const a = Math.abs(field[at(x, j, z)]);
            if (a > m) {
              m = a;
              mj = j;
            }
          }
          const i = at(x, mj, z);
          for (let c = 0; c < 4; c++) sum[c] += field[i + c];
          n++;
          if (m > best) {
            best = m;
            bestAt = [x, mj, z];
          }
        }
      }
      const v = sum.map((s) => s / Math.max(1, n)) as Bar['v'];
      if (!(Math.abs(v[0]) > 0)) continue;
      let base: number;
      if (ground !== null) base = ground - g.yEdges[0];
      else {
        const [x, j0, z] = bestAt;
        let ws = 0;
        let ys = 0;
        for (let j = Math.max(0, j0 - 1); j <= Math.min(g.ny - 1, j0 + 1); j++) {
          const a = Math.abs(field[at(x, j, z)]);
          ws += a;
          ys += a * centre(j);
        }
        // Down to the floor its heat stands on: half a layer, at most maxSink (half a spot).
        base = ys / Math.max(1e-20, ws) - Math.min(0.5 * (g.yEdges[j0 + 1] - g.yEdges[j0]), maxSink);
      }
      out.push({ v, base, bx, bz });
    }
  }
  return out;
}
