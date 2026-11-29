/**
 * Bars: the heat as hexagonal or square columns standing on the level, one a cell of the ground.
 *
 * They are drawn from the paint's grid (render/worldHeat.ts) once its field is shown. A pass on the GPU folds each
 * column of the field into a bar: the field's mean over the bar's footprint (every field cell belongs to exactly one
 * bar - the square or the hexagon its centre lies in - and counts with its hottest layer, so every row counts once),
 * and the height it stands at (where the hottest of those cells has its heat, a layer's precision refined from its
 * neighbours, so bars stand on the floor the action was on). That runs once a new field is shown; under motion only
 * the instanced draw runs, every bar built in the vertex shader from its own record. Height and colour come from the
 * same mapping the composite colours heat with (saturation, response, floor, the palette and the difference's two
 * sides), so the legend reads the same.
 *
 * This file holds what every renderer shares: the bar grid's size, the shapes' vertex counts and the CPU reference
 * of the fold the shaders run (`collapseBars`, for the tests). The GPU work is in webgpu/worldBars.ts (the native
 * viewport runs the same WGSL) and webgl2/worldBars.ts.
 */

import type { WorldGrid } from './worldHeat';

/** Hexagonal columns on a hexagon grid (the default), or square ones on a square grid. */
export type BarStyle = 'hexagons' | 'columns';

/** What a frame of bars asks the renderer for (`WorldHeatDraw.bars`). */
export interface BarsLook {
  style: BarStyle;
  /** The tallest bar's height, times the default (`BAR_TALL` of the grid's wider side). */
  height: number;
  /** Kept for saved settings; no shape uses it since the spikes were replaced. */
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

/** A square column: the top and four sides, two triangles each. */
export const COLUMN_VERTS = 30;
/** A hexagonal column: the top as six triangles from its middle, and six sides of two. */
export const HEX_VERTS = 54;
export function barVerts(style: BarStyle): number {
  return style === 'hexagons' ? HEX_VERTS : COLUMN_VERTS;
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
const SQRT3 = Math.sqrt(3);

export interface BarLayout {
  /** Field cells a bar is across (a square's side, a hexagon's width across its flat sides). */
  k: number;
  /** Bars across x and z (hexagons: columns and rows of the grid, odd rows half a hexagon to the right). */
  nx: number;
  nz: number;
  /** A bar's width, world units. */
  width: number;
  hex: boolean;
}

/** Bars across and down for `k` field cells a bar. */
function counts(g: Pick<WorldGrid, 'nx' | 'nz'>, k: number, hex: boolean): [number, number] {
  if (!hex) return [Math.ceil(g.nx / k), Math.ceil(g.nz / k)];
  // Rows 1.5 R apart (R = k / sqrt 3, a corner's distance), one more of each for the half-hexagon offsets.
  return [Math.ceil(g.nx / k) + 1, Math.ceil(g.nz / ((1.5 * k) / SQRT3)) + 1];
}

/**
 * The bar grid on a field's grid: a bar the heat's radius across (the spot's size), in whole field cells, wider
 * only when there would be more than `max` of them.
 */
export function barLayout(g: Pick<WorldGrid, 'nx' | 'nz' | 'cell'>, radius: number, max: number, hex = false): BarLayout {
  let k = Math.max(1, Math.round(Math.max(0, radius) / Math.max(1e-9, g.cell)));
  while (counts(g, k, hex)[0] * counts(g, k, hex)[1] > max) k++;
  const [nx, nz] = counts(g, k, hex);
  return { k, nx, nz, width: k * g.cell, hex };
}

/**
 * The hexagon a point lies in (pointy-topped hexagons `k` across their flat sides, odd rows shifted right by half a
 * hexagon; field cell units), held to the grid: the WGSL `hexOf` and the GLSL copy are the same steps.
 */
export function hexOf(px: number, pz: number, k: number, nx: number, nz: number): [number, number] {
  const R = k / SQRT3;
  const q = ((SQRT3 / 3) * px - pz / 3) / R;
  const r = ((2 / 3) * pz) / R;
  const s = -q - r;
  let rq = Math.round(q);
  let rr = Math.round(r);
  const rs = Math.round(s);
  const dq = Math.abs(rq - q);
  const dr = Math.abs(rr - r);
  const ds = Math.abs(rs - s);
  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  const col = rq + (rr - (rr & 1)) / 2;
  return [Math.min(nx - 1, Math.max(0, col)), Math.min(nz - 1, Math.max(0, rr))];
}

/** A hexagon's middle, field cell units. */
export function hexCentre(col: number, row: number, k: number): [number, number] {
  return [k * (col + 0.5 * (row & 1)), ((1.5 * k) / SQRT3) * row];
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
      // The field cells this bar holds: a square of them, or those whose middles lie in its hexagon.
      let x0 = bx * lay.k;
      let x1 = Math.min(g.nx, x0 + lay.k);
      let z0 = bz * lay.k;
      let z1 = Math.min(g.nz, z0 + lay.k);
      if (lay.hex) {
        const [cx, cz] = hexCentre(bx, bz, lay.k);
        const rz = lay.k / Math.sqrt(3);
        x0 = Math.max(0, Math.floor(cx - lay.k / 2 - 1));
        x1 = Math.min(g.nx, Math.ceil(cx + lay.k / 2 + 1));
        z0 = Math.max(0, Math.floor(cz - rz - 1));
        z1 = Math.min(g.nz, Math.ceil(cz + rz + 1));
      }
      for (let z = z0; z < z1; z++) {
        for (let x = x0; x < x1; x++) {
          if (lay.hex) {
            const [hx, hz] = hexOf(x + 0.5, z + 0.5, lay.k, lay.nx, lay.nz);
            if (hx !== bx || hz !== bz) continue;
          }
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
