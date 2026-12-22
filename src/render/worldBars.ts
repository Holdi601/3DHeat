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
  /** The tallest bar's height, times the default (`BAR_TALL` of `span`). */
  height: number;
  /**
   * What the tallest bar is measured against, world units: the wider side of where the action is (actionFrame.ts),
   * or 0 for the grid's wider side. The grid holds every row - a War Thunder battle's airfields 20 km out - and
   * bars a tenth of that stood kilometres tall over a town two across, the first look's camera inside them.
   */
  span?: number;
  /** Kept for saved settings; no shape uses it since the spikes were replaced. */
  sharpness: number;
  /** Every bar stands at this world height (the heat laid on the ground), or null: where its heat is. */
  ground: number | null;
  /** Height on a log scale of the heat (else straight from it), both up to the colour scale's top. */
  log?: boolean;
  /**
   * The heat of a bar holding one row (one row's sprite mass over a bar's area, `barOneRow`): the log scale's foot,
   * so a bar's height counts its rows in powers of ten, from one row to the tallest. 0: not known (a thousandth of
   * the top stands in).
   */
  oneRow?: number;
  /** The place on the colour scale (0..1) the glow starts from, and how strong it is (0..2). */
  glowFrom?: number;
  glow?: number;
  /** Bars the grid may have (`barsMaxFor`): the app's viewport lays them out and lists them all by it. */
  max?: number;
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
export const BARS_MAX = 2048 * 2048;
export const BARS_MAX_GL = 256 * 256;
/** Card bytes a bar takes in the app's viewport: its record in the list (`BAR_BYTES`) and its texel of the meter. */
export const BAR_ROOM_BYTES = 32 + 4;

/**
 * Bars a grid may have in the app's viewport (bound by its hardware only): as many as the grid's 3D texture side lets
 * it have (`max3D` squared: 2048 a side on DirectX 12, the same as a browser's `BARS_MAX`; larger where the card's
 * driver allows it) and the card's room holds (`room`, `BAR_ROOM_BYTES` a bar), as a power of two so the grid is not
 * laid out again for every small change of the room; `held`: the count in use, kept until the room is short of it by
 * a fifth or has room for the next by a quarter. Null `room` (a browser, the card not read): `BARS_MAX`.
 */
export function barsMaxFor(room: number | null, max3D: number, held = BARS_MAX): number {
  if (room === null) return BARS_MAX;
  const wall = Math.max(BARS_MAX_GL, Math.min(2 ** 30, max3D * max3D));
  const fits = (n: number) => n * BAR_ROOM_BYTES;
  let n = Math.min(held, wall);
  if (room < 0.8 * fits(n)) while (n > BARS_MAX_GL && fits(n) > room) n /= 2;
  else while (n * 2 <= wall && room >= 1.25 * fits(n * 2)) n *= 2;
  return Math.max(BARS_MAX_GL, Math.floor(n));
}
/** The tallest bar at height 1: this share of the action's wider side (`BarsLook.span`), else the grid's. */
export const BAR_TALL = 0.12;
/**
 * Columns stand apart by this share of a bar, a fixed part of its width at every distance: only so far that two
 * neighbours' sides never lie in one plane (they would fight for the same pixels). Neighbours read apart by the
 * line drawn round each face. The gap used to close with the distance, which moved every bar's edges as the
 * camera zoomed (2026-12-20).
 */
export const COLUMN_GAP = 0.02;
/** Bars with heat the list holds at most (WebGPU, native): a record each, drawn indirect. */
export const BARS_LISTED = 1 << 20;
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

/**
 * A bar's width, world units: the bars' own grain (`HeatSettings.barSize`), or, unset (0, settings saved before it),
 * the heat's radius as it used to be. Its own slider: the radius sets the spots, the paint and the cloud, and with it
 * also setting the bars every change of the spots' size grew or shrank the towers (user test 2026-12-12, H1).
 */
export function barWidth(h: { barSize?: number; radius: number }): number {
  const w = h.barSize ?? 0;
  return Number.isFinite(w) && w > 0 ? w : h.radius;
}

/** The radius a world heat's field is built with: the bars' width for the bars, the heat's radius for the rest. */
export function worldRadiusFor(kind: 'surface' | 'volume' | 'bars', h: { barSize?: number; radius: number }): number {
  return kind === 'bars' ? barWidth(h) : h.radius;
}

/** Bars across and down a grid of `nx` by `nz` cells, `k` cells a bar. */
export function barCounts(nx: number, nz: number, k: number, hex: boolean): [number, number] {
  if (!hex) return [Math.ceil(nx / k), Math.ceil(nz / k)];
  // Rows 1.5 R apart (R = k / sqrt 3, a corner's distance), one more of each for the half-hexagon offsets.
  return [Math.ceil(nx / k) + 1, Math.ceil(nz / ((1.5 * k) / SQRT3)) + 1];
}

/**
 * The bar grid on a field's grid. A grid made for bars (`chooseBarGrid`) says it: `k` cells a bar, the lattice on its
 * corner. Any other: a bar `radius` across in whole field cells, wider only when there would be more than `max`.
 * Always the grid of the field shown, never the settings of a build still under way: a bar width dragged while the
 * old field was shown re-laid the old field's bars at once, then again when the new one came (2026-12-20).
 */
export function barLayout(g: Pick<WorldGrid, 'nx' | 'nz' | 'cell' | 'bar'>, radius: number, max: number, hex = false): BarLayout {
  if (g.bar) {
    const [nx, nz] = barCounts(g.nx, g.nz, g.bar.k, g.bar.hex);
    return { k: g.bar.k, nx, nz, width: g.bar.k * g.cell, hex: g.bar.hex };
  }
  let k = Math.max(1, Math.round(Math.max(0, radius) / Math.max(1e-9, g.cell)));
  while (barCounts(g.nx, g.nz, k, hex)[0] * barCounts(g.nx, g.nz, k, hex)[1] > max) k++;
  const [nx, nz] = barCounts(g.nx, g.nz, k, hex);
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

/** A bar's footprint, square metres: a hexagon `width` across its flat sides, or a square. */
export function barArea(lay: Pick<BarLayout, 'width' | 'hex'>): number {
  return lay.hex ? (SQRT3 / 2) * lay.width * lay.width : lay.width * lay.width;
}

/** The heat of a bar holding one row: one row's sprite mass (heat x m², `spriteMass` x r²) spread over the bar. */
export function barOneRow(rowMass: number, lay: Pick<BarLayout, 'width' | 'hex'>): number {
  const a = barArea(lay);
  return rowMass > 0 && a > 0 ? rowMass / a : 0;
}

/** The log scale's span: the scale's top (the tallest bar) in bars of one row, at least 1. */
export function barLogRange(saturation: number, oneRow: number): number {
  return oneRow > 0 ? Math.max(1, saturation / oneRow) : 1000;
}

/**
 * A bar's height, 0..1 of the tallest, from `k` (its heat over the scale's top): straight, or on a log scale from a
 * bar of one row (`range`, `barLogRange`) to the top, log(1 + k range) / log(1 + range) - the shaders' steps. A
 * bar ten times another's stands a fixed step taller wherever it is on the scale, so the ordinary places and the
 * hot ones both read: real heat spans thousands to one between a spawn and the open ground (2026-12-06: linear,
 * nine bars in ten stood under a tenth of the tallest; exposed from the 98th percentile, the top 2 % stood equally
 * tall).
 */
export function barHeightOf(k: number, log: boolean, range: number): number {
  const x = Math.max(0, k);
  if (!log) return Math.min(1, x);
  const r = Math.max(1, range);
  return Math.min(1, Math.log(1 + x * r) / Math.log(1 + r));
}

/** The heat over the scale's top that stands at `h` (0..1) of the tallest: `barHeightOf`'s inverse, for the legend. */
export function barHeightInverse(h: number, log: boolean, range: number): number {
  const x = Math.min(1, Math.max(0, h));
  if (!log) return x;
  const r = Math.max(1, range);
  return (Math.pow(1 + r, x) - 1) / r;
}

/** The tallest bar's height, world units. */
export function barTallest(g: Pick<WorldGrid, 'nx' | 'nz' | 'cell'>, height: number, span = 0): number {
  return BAR_TALL * (span > 0 ? span : Math.max(g.nx, g.nz) * g.cell) * Math.max(0.01, height);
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
  /** Every layer of a cell added (rows counted in their own cell, `chooseBarGrid`), else its hottest layer alone. */
  sumLayers = false,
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
          if (sumLayers) {
            for (let j = 0; j < g.ny; j++) for (let c = 0; c < 4; c++) sum[c] += field[at(x, j, z) + c];
          } else {
            const i = at(x, mj, z);
            for (let c = 0; c < 4; c++) sum[c] += field[i + c];
          }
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
