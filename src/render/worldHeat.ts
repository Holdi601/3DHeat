/**
 * Surface and volume heat: the heat laid into a grid fixed in the world instead of drawn as sprites on screen.
 *
 * Every heat kind the sprites have - round spots, the direction wedges, line heat, team colours and the signed
 * difference - feeds the same grid. Two outputs read it:
 *
 * - **surface** paints the level: every visible surface (terrain, buildings, a map image) takes the heat of the
 *   world around it. Rows near a surface count; rows high in the air do not reach the ground unless "project down"
 *   flattens the grid onto one layer.
 * - **volume** draws the grid as a coloured cloud, ray-marched through, with a slice slab and an altitude band.
 *
 * The grid lives in the world, so a moving camera changes nothing in it: under motion only the cheap paint or march
 * runs. It is rebuilt (`WorldHeatPlanner`) when what is drawn changes, a budgeted slice of rows a frame, and the
 * published field is replaced only when a build is complete, so the picture never shows a half-built field.
 *
 * This file holds the parts both renderers share: the grid's size from the GPU memory it may take, the kernel's
 * weights, and the planner. The GPU work is in webgpu/worldHeat.ts and webgl2/worldHeat.ts.
 */

import { cutKey } from '../cut/draw';
import { CURVE_LUT_SIZE } from '../state/curve';
import type { Bounds } from '../state/types';
import type { ChunkDrawPlan, FrameParams } from './types';
import { niceWidthUp } from './barSize';
import { barCounts, BARS_MAX, type BarsLook } from './worldBars';

export { niceWidthUp };

/** How the heat is shown: sprites on screen, painted onto the level, a cloud in the air, or bars standing on the level. */
export type HeatDisplay = 'sprites' | 'surface' | 'volume' | 'bars';
export type WorldHeatKind = 'surface' | 'volume' | 'bars';

/** A grid fixed in the world: uniform cells across, layers up (uniform for the cloud, by the data for the paint). */
export interface WorldGrid {
  /** Corner of the grid, x and z; the bottom is `yEdges[0]`. */
  minX: number;
  minZ: number;
  /** Cell width across (x and z), world units. */
  cell: number;
  nx: number;
  ny: number;
  nz: number;
  /** The layers' bottoms and the last one's top, `ny + 1` ascending values. */
  yEdges: Float32Array;
  /** Every layer as thick as the next: the height maps to a layer linearly. */
  uniformY: boolean;
  /** One layer under everything: the rows' heights are ignored. */
  projectDown: boolean;
  /**
   * Bars only (`chooseBarGrid`): the bar lattice this grid was laid out for. Its corner is on the lattice, which is
   * anchored at the world's origin, so every bar's edges are fixed in the world whatever the data's box.
   */
  bar?: { width: number; k: number; hex: boolean };
}

export function gridCells(g: WorldGrid): number {
  return g.nx * g.ny * g.nz;
}

/** Bytes a cell takes on the GPU: the 64-bit sums, the pass between the folds, the field shown and the one being folded (rgba16f). */
export function bytesPerCell(channels: number): number {
  return channels * 8 + channels * 4 + 16;
}

/** Layers a painted grid holds at most: the surfaces need few, and each costs the whole plane. */
export const SURFACE_LAYERS = 48;
/**
 * Layers a painted grid keeps at least when the memory is short. Below 48 every layer given up is a plane of cells
 * the rest get finer by: a radius of a metre over a map kilometres across was painted in cells several metres wide,
 * each spot drawn many times its size (user test 2026-12-12, H1). Twelve still keep a building's floors apart.
 */
export const MIN_SURFACE_LAYERS = 12;

/**
 * The smallest spot a grid can show, world units across, where it is wider than the radius asks for (two cells: a
 * row's heat lies in its cell and is filtered into the next); null where the grid holds the radius.
 */
export function coarseSpot(cell: number, radius: number): number | null {
  return cell > Math.max(0, radius) * 1.25 ? 2 * cell : null;
}
/** Cells across a kernel radius, at most: finer is no truer and costs its square in the fold. */
export const CELLS_PER_RADIUS = 3;

/**
 * The cloud's depth unit, world units: the depth of the hottest colour that takes the opacity setting's share. A third
 * of the kernel radius, so the cloud looks the same on whatever grid the data's extent and the memory give (it was the
 * grid's shortest cell, and a coarse grid made the same data a thicker fog).
 */
export function cloudDepth(radius: number): number {
  return Math.max(1e-6, radius) / CELLS_PER_RADIUS;
}
/**
 * Few rows: each is stamped exactly (no fold) on cells a sixth of a radius across, so a sparse field - single
 * spots, a short time window - keeps the spots' shape to the texel rather than the fold's smoothing of it.
 */
export const SPARSE_ROWS = 600_000;
export const SPARSE_CELLS_PER_RADIUS = 6;

export interface GridOptions {
  bounds: Bounds;
  /** The sprite radius, world units. */
  radius: number;
  kind: WorldHeatKind;
  projectDown: boolean;
  /** The most cells the memory allows (`maxCellsFor`). */
  maxCells: number;
  /** Largest side of a 3D texture. */
  max3D: number;
  /** Some of the rows' heights, for the painted grid's layers; any order. */
  heights?: Float32Array | null;
  /** Cells across a radius where the memory allows (`CELLS_PER_RADIUS` unless given). */
  cellsPerRadius?: number;
}

/** The cells a budget of bytes holds, under the device's buffer limit. */
export function maxCellsFor(budgetBytes: number, channels: number, maxBinding: number): number {
  const byBudget = Math.floor(budgetBytes / bytesPerCell(channels));
  const byBinding = Math.floor(maxBinding / (channels * 8));
  return Math.max(4096, Math.min(byBudget, byBinding));
}

/**
 * The grid for a dataset's bounds and the sprite radius.
 *
 * Cells are a third of a radius across where the memory allows and grow until the grid fits. A painted grid's layers
 * follow the rows' heights - thin where most rows are, thick where few are - so ground and floors keep layers
 * of their own however high the aircraft over them fly, and a row far above a surface never reaches it. The cloud's
 * layers are even, as a ray-march wants them.
 */
export function chooseWorldGrid(o: GridOptions): WorldGrid {
  const r = Math.max(1e-3, o.radius);
  const b = o.bounds;
  const finite = Number.isFinite(b.minX) && Number.isFinite(b.maxX);
  const pad = r * 1.5;
  const x0 = (finite ? b.minX : -1) - pad;
  const x1 = (finite ? b.maxX : 1) + pad;
  const z0 = (finite ? b.minZ : -1) - pad;
  const z1 = (finite ? b.maxZ : 1) + pad;
  const y0 = (finite ? b.minY : 0) - pad;
  const y1 = (finite ? b.maxY : 0) + pad;
  const w = Math.max(r, x1 - x0);
  const d = Math.max(r, z1 - z0);
  const h = Math.max(r, y1 - y0);
  const max3D = Math.max(16, o.max3D);
  const maxCells = Math.max(4096, o.maxCells);
  const fine = r / (o.cellsPerRadius ?? CELLS_PER_RADIUS);

  if (o.kind === 'volume' && !o.projectDown) {
    // Cubes, as small as the memory allows.
    let c = Math.max(fine, Math.cbrt((w * d * h) / maxCells), w / max3D, d / max3D, h / max3D);
    const dims = () => [Math.ceil(w / c), Math.ceil(h / c), Math.ceil(d / c)];
    let [nx, ny, nz] = dims();
    while (nx * ny * nz > maxCells) {
      c *= 1.02;
      [nx, ny, nz] = dims();
    }
    const yEdges = new Float32Array(ny + 1);
    for (let i = 0; i <= ny; i++) yEdges[i] = y0 + i * c;
    return { minX: x0, minZ: z0, cell: c, nx, ny, nz, yEdges, uniformY: true, projectDown: false };
  }

  // Fewer layers where the memory would otherwise make the cells wider than the radius wants (`MIN_SURFACE_LAYERS`).
  const memLayers = Math.floor((maxCells * fine * fine) / Math.max(1e-9, w * d));
  const maxLayers = Math.max(MIN_SURFACE_LAYERS, Math.min(SURFACE_LAYERS, memLayers));
  const yEdges = o.projectDown ? Float32Array.of(y0, y1) : surfaceLayers(o.heights ?? null, y0, y1, fine, maxLayers);
  const ny = yEdges.length - 1;
  let c = Math.max(fine, Math.sqrt((w * d * ny) / maxCells), w / max3D, d / max3D);
  let nx = Math.ceil(w / c);
  let nz = Math.ceil(d / c);
  while (nx * ny * nz > maxCells) {
    c *= 1.02;
    nx = Math.ceil(w / c);
    nz = Math.ceil(d / c);
  }
  return { minX: x0, minZ: z0, cell: c, nx, ny, nz, yEdges, uniformY: o.projectDown || isUniform(yEdges), projectDown: o.projectDown };
}

function isUniform(e: Float32Array): boolean {
  if (e.length < 3) return true;
  const step = e[1] - e[0];
  for (let i = 2; i < e.length; i++) if (Math.abs(e[i] - e[i - 1] - step) > step * 1e-4) return false;
  return true;
}

/**
 * Layer edges by the rows' heights: each layer holds about as many rows, never thinner than `minThick`. Heights
 * with no rows between them merge into one thick layer, which is what keeps the air off the ground.
 */
export function surfaceLayers(heights: Float32Array | null, y0: number, y1: number, minThick: number, maxLayers = SURFACE_LAYERS): Float32Array {
  const span = Math.max(minThick, y1 - y0);
  const most = Math.max(1, Math.min(SURFACE_LAYERS, Math.floor(maxLayers)));
  if (!heights || heights.length === 0 || span <= minThick * most) {
    const n = Math.max(1, Math.min(most, Math.ceil(span / minThick - 1e-6)));
    const t = span / n;
    // The rows' middle height at a layer's middle, not on an edge between two: flat data (one floor, a 2D log)
    // read on an edge took the mean of its own layer and the next, a tenth of its heat short.
    let start = y0;
    if (heights && heights.length) {
      const mid = Float32Array.from(heights).sort()[heights.length >> 1];
      start = mid - (Math.floor((mid - y0) / t) + 0.5) * t;
      if (start > y0) start -= t;
    }
    const e: number[] = [];
    for (let y = start; e.length === 0 || e[e.length - 1] < y1; y += t) e.push(y);
    return Float32Array.from(e);
  }
  const s = Float32Array.from(heights).sort();
  const edges: number[] = [y0];
  // The lowest rows' own layer starts just under them, not at the padded bottom.
  if (s[0] - minThick * 0.5 > y0 + minThick) edges.push(s[0] - minThick * 0.5);
  for (let k = 1; k < most; k++) {
    const q = s[Math.min(s.length - 1, Math.floor((k / most) * s.length))];
    const prev = edges[edges.length - 1];
    // Within a radius of a row's height on both sides: a layer that a row's spot would cross whole stays apart.
    const at = Math.max(prev + minThick, q + minThick * 0.5);
    if (at < y1 - minThick) edges.push(at);
  }
  edges.push(y1);
  return Float32Array.from(edges);
}

/** The sprite's ramp, centre (0) to rim (1): the same shape the splat draws. */
export interface KernelShape {
  centre: number;
  edge: number;
  falloff: number;
  smooth: boolean;
  /** The ramp's curve (CURVE_LUT_SIZE values, centre to rim) when one replaces the falloff. */
  curve: Float32Array | null;
}

export function rampAt(k: KernelShape, u: number): number {
  if (u > 1) return 0;
  let t: number;
  if (k.curve && k.curve.length === CURVE_LUT_SIZE) {
    const f = Math.max(0, Math.min(1, u)) * (CURVE_LUT_SIZE - 1);
    const i = Math.min(CURVE_LUT_SIZE - 2, Math.floor(f));
    t = k.curve[i] + (k.curve[i + 1] - k.curve[i]) * (f - i);
  } else {
    t = Math.pow(Math.max(0, 1 - u), Math.max(0.01, k.falloff));
    if (k.smooth) t = t * t * (3 - 2 * t);
  }
  return t;
}

/** One spot's heat over its disc per unit of radius² (2π∫ kernel(s) s ds): heatScale.ts `spriteMass` for this shape. */
export function kernelMass(k: KernelShape, steps = 256): number {
  let sum = 0;
  for (let i = 0; i < steps; i++) {
    const u = (i + 0.5) / steps;
    sum += kernelAt(k, u) * u;
  }
  return (2 * Math.PI * sum) / steps;
}

/** The splat's value at a fraction `u` of the radius from a row of weight one. */
export function kernelAt(k: KernelShape, u: number): number {
  if (u > 1) return 0;
  return k.edge + (k.centre - k.edge) * rampAt(k, u);
}

/** Sub-samples a side when a cell's kernel is averaged over where in it the row lay. */
const SUB = 6;

/**
 * The fold across: the kernel at a cell's centre from a row anywhere in a cell `(i, j)` away, averaged over the
 * row's place in its cell. Round, as the splat's sprite is; `(2T + 1)^2` weights, row by row.
 */
export function foldAcross(radius: number, cell: number, k: KernelShape): { T: number; w: Float32Array } {
  const rc = radius / Math.max(1e-9, cell);
  const T = Math.max(0, Math.ceil(rc + 0.71));
  const n = 2 * T + 1;
  const w = new Float32Array(n * n);
  for (let j = -T; j <= T; j++) {
    for (let i = -T; i <= T; i++) {
      let sum = 0;
      for (let b = 0; b < SUB; b++) {
        for (let a = 0; a < SUB; a++) {
          const ux = (a + 0.5) / SUB - 0.5;
          const uz = (b + 0.5) / SUB - 0.5;
          sum += kernelAt(k, Math.hypot(i - ux, j - uz) / rc);
        }
      }
      w[(j + T) * n + (i + T)] = sum / (SUB * SUB);
    }
  }
  return { T, w };
}

/**
 * The fold up, per layer: from a row anywhere in layer `j + o` to the nearest point of layer `j`, the ramp's shape
 * (1 at the row) over the height between them. `ny * (2TY + 1)` weights, layer by layer.
 */
export function foldUp(radius: number, edges: Float32Array, k: KernelShape): { TY: number; w: Float32Array } {
  const ny = edges.length - 1;
  const centre = (j: number) => (edges[j] + edges[j + 1]) * 0.5;
  // Reach: the most layers within a radius of any layer's centre.
  let TY = 0;
  for (let j = 0; j < ny; j++) {
    let o = 1;
    while (j + o < ny && edges[j + o] - centre(j) < radius) o++;
    let m = 1;
    while (j - m >= 0 && centre(j) - edges[j - m + 1] < radius) m++;
    TY = Math.max(TY, o - 1, m - 1);
  }
  TY = Math.min(TY, 16);
  const n = 2 * TY + 1;
  const w = new Float32Array(ny * n);
  if (ny === 1) {
    w[0] = 1;
    return { TY, w };
  }
  for (let j = 0; j < ny; j++) {
      for (let o = -TY; o <= TY; o++) {
      const s = j + o;
      if (s < 0 || s >= ny) continue;
      let sum = 0;
      for (let a = 0; a < SUB * 2; a++) {
        const y = edges[s] + ((a + 0.5) / (SUB * 2)) * (edges[s + 1] - edges[s]);
        // To the nearest point of layer j: a row in a layer reaches all of it, as a stamped row does, so a surface
        // read between two layer centres keeps its rows' full heat.
        sum += rampAt(k, Math.max(0, edges[j] - y, y - edges[j + 1]) / radius);
      }
      w[j * n + (o + TY)] = sum / (SUB * 2);
    }
  }
  return { TY, w };
}

/** Field cells across a bar where the memory allows (fewer, then wider bars, where it does not). */
export const BAR_CELLS = 3;
/** Layers a bar grid holds: they only say how high a bar's foot stands, its value is every layer's sum. */
export const BAR_LAYERS = 16;
export const MIN_BAR_LAYERS = 4;
const SQRT3 = Math.sqrt(3);

export interface BarGridOptions {
  bounds: Bounds;
  /** The bar width asked for, world units. */
  width: number;
  hex: boolean;
  maxCells: number;
  max3D: number;
  /** Bars the renderer draws at most (`BARS_MAX`, `BARS_MAX_GL`). */
  maxBars: number;
  heights?: Float32Array | null;
}

/**
 * The grid bars stand on: cells exactly `width / k` across, its corner on the bar lattice - squares `width` apart,
 * hexagons `width` across their flats with rows `width * sqrt(3) / 2` apart, both anchored at the world's origin - so
 * a bar's edges are the same lines in the world for any data box, any build and any camera, and a bar is exactly as
 * wide as asked. `k` falls from `BAR_CELLS` to 1 and the layers to `MIN_BAR_LAYERS` before the bars widen, which
 * they do in the 1-1.25-1.5-2... series when even that does not fit the memory or the most bars drawn.
 */
export function chooseBarGrid(o: BarGridOptions): WorldGrid {
  const b = o.bounds;
  const finite = Number.isFinite(b.minX) && Number.isFinite(b.maxX);
  const bx0 = finite ? b.minX : -1;
  const bx1 = finite ? b.maxX : 1;
  const bz0 = finite ? b.minZ : -1;
  const bz1 = finite ? b.maxZ : 1;
  const by0 = finite ? b.minY : 0;
  const by1 = finite ? b.maxY : 0;
  const max3D = Math.max(16, o.max3D);
  const maxCells = Math.max(4096, o.maxCells);
  let w = Math.max(1e-3, o.width);
  for (let guard = 0; guard < 200; guard++) {
    const pz = o.hex ? SQRT3 * w : w;
    const x0 = Math.floor((bx0 - w) / w) * w;
    const z0 = Math.floor((bz0 - w) / pz) * pz;
    const y0 = by0 - w;
    const y1 = by1 + w;
    for (const minLayers of [MIN_SURFACE_LAYERS, MIN_BAR_LAYERS]) {
      for (let k = BAR_CELLS; k >= 1; k--) {
        const cell = w / k;
        const nx = Math.max(1, Math.ceil((bx1 + w - x0) / cell));
        const nz = Math.max(1, Math.ceil((bz1 + w - z0) / cell));
        if (nx > max3D || nz > max3D) continue;
        const [bnx, bnz] = barCounts(nx, nz, k, o.hex);
        if (bnx * bnz > o.maxBars) continue;
        const memLayers = Math.floor(maxCells / (nx * nz));
        if (memLayers < minLayers) continue;
        const yEdges = surfaceLayers(o.heights ?? null, y0, y1, w / 3, Math.min(BAR_LAYERS, memLayers));
        const ny = yEdges.length - 1;
        if (nx * ny * nz > maxCells) continue;
        return { minX: x0, minZ: z0, cell, nx, ny, nz, yEdges, uniformY: isUniform(yEdges), projectDown: false, bar: { width: w, k, hex: o.hex } };
      }
    }
    w = niceWidthUp(w);
  }
  throw new Error('bar grid: no size fits');
}

/** The layer a height falls in, and how far up it: a texture coordinate, layer centres at (j + 0.5) / ny. */
export function heightToV(edges: Float32Array, y: number): number {
  const ny = edges.length - 1;
  if (y <= edges[0]) return 0;
  if (y >= edges[ny]) return 1;
  let lo = 0;
  let hi = ny;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (edges[m] <= y) lo = m;
    else hi = m;
  }
  return (lo + (y - edges[lo]) / Math.max(1e-9, edges[lo + 1] - edges[lo])) / ny;
}

/** What a frame of surface or volume heat asks the renderer for (`FrameParams.worldHeat`). */
/**
 * What a shown field's colours hang on besides the colour scale: the difference's sign, the team colours, the rate
 * map's sums and the gain its rows were binned at. Each is part of a build's signature, so a field is folded for one
 * look, and it is drawn with that look until the next field takes its place. Drawn with the frame's instead, a switch
 * to Difference (or the teams, or a new radius's gain) showed the old field in the new mode's colours for as long as
 * the new one took to build (user test 2026-12-12, H4: "the cloud goes haywire when clicking Difference").
 */
export interface WorldLook {
  signed: boolean;
  teams: boolean;
  rate: boolean;
  gain: number;
}

export function worldLookOf(params: Pick<FrameParams, 'mode' | 'heat' | 'heatGain'>): WorldLook {
  return { signed: params.mode === 'heat-difference' || params.heat.signed, teams: params.heat.teamColors, rate: !!params.heat.rate, gain: params.heatGain };
}

/**
 * The frame's parameters as the field shown (`look`, null: none yet) was folded for: what its paint, cloud or bars
 * and the composite over them read. The same object when nothing differs.
 */
export function withWorldLook<P extends Pick<FrameParams, 'mode' | 'heat' | 'heatGain'>>(params: P, look: WorldLook | null): P {
  if (!look) return params;
  const now = worldLookOf(params);
  // The rate map's settings live in the frame (they are the composite's alone): a field of its sums drawn without
  // them has nothing to draw them with, so that one difference is left as it is.
  const rate = look.rate === now.rate || look.rate ? params.heat.rate : null;
  if (now.signed === look.signed && now.teams === look.teams && now.gain === look.gain && rate === params.heat.rate) return params;
  return {
    ...params,
    // The difference's mode is what makes it signed; a field folded unsigned is drawn as the plain heat.
    mode: !look.signed && params.mode === 'heat-difference' ? 'heat-simple' : params.mode,
    heatGain: look.gain,
    heat: { ...params.heat, signed: look.signed, teamColors: look.teams, rate },
  };
}

export interface WorldHeatDraw {
  kind: WorldHeatKind;
  grid: WorldGrid;
  /** Changes when the grid's size does: its buffers are made again. */
  gridKey: string;
  /** Four sums a cell (the team colours) or one. */
  channels: 1 | 4;
  /** Zero the sums before this frame's rows. */
  reset: boolean;
  /** The rows to add this frame, by the heat shaders' rules; empty when none. */
  plan: ChunkDrawPlan[];
  /** Each row stamps its own spot, wedge or segment into the cells it covers, rather than one cell then a fold. */
  stamp: boolean;
  /** Fold the sums and publish the field this frame. */
  publish: boolean;
  /** A field has been published since the grid was made: the paint and the cloud have something to show. */
  ready: boolean;
  /** The weight of a row: the frame gain, every row counted once. */
  weight: number;
  radius: number;
  kernel: KernelShape;
  fold: { T: number; xz: Float32Array; TY: number; y: Float32Array };
  /** The rate map's three sums (render/rateMap.ts) instead of the heat and the team colours; stamped. */
  rate?: boolean;
  /** The sprites are drawn too: until the first field is shown, and while it fades in over them. */
  sprites?: boolean;
  /** How far the field has faded in over the sprites, 0..1. */
  fade?: number;
  /**
   * The sums laid elsewhere (the cloud from heat bricks, heatBricks/cloudGrid.ts), `2 * cells` words: written into
   * the grid a slice a frame, folded and shown once whole; a new `version` replaces them. No rows are binned then.
   */
  upload?: { sums: Uint32Array; version: number };
  /**
   * What `upload`'s sums were laid from (the octree's key, the bricks' ids, a row's weight in them, the placement):
   * the native viewport lays them itself from the core's octree rather than take them through the page.
   */
  bricks?: { key: string; ids: bigint[]; version: number; scale: number; place: { sx: number; sz: number; sv: number } };
  /** The bars' look (render/worldBars.ts), when `kind` is 'bars'. */
  bars?: BarsLook | null;
  /**
   * The data's cut the rows of this build are taken by (`cut/draw.ts`): the one it was started with, while
   * `FrameParams.cut` is where the cut is now. A field half built with one cut and half with the next would be
   * neither; the cloud is cut at the draw besides, so it follows at once.
   */
  cut?: Float32Array | null;
  /** The cloud's look and altitude band. */
  volume: {
    opacity: number;
    /** Heights the cloud is drawn between; null: all of it. */
    band: [number, number] | null;
  };
}

/** How long the first paint or cloud takes to fade in over the sprites, ms. */
export const WORLD_FADE_MS = 400;

/** Rows a frame adds to the grid at most: one cell a row, or every cell a row's spot covers. */
export const BIN_ROWS_PER_FRAME = 16 * 1024 * 1024;
export const STAMP_ROWS_PER_FRAME = 2 * 1024 * 1024;
/** While played, the field is folded and published at most this often, ms. */
export const PLAYED_PUBLISH_MS = 66;

export interface PlannerInput {
  /** Everything that decides the field but the time window. */
  sig: string;
  /** The time window and anything else that moves with the playhead. */
  windowKey: string;
  rowLo: number;
  rowHi: number;
  /** The data's cut (`cut/draw.ts` cutKey): moved, the build starts over once the one under way is done, as a window that jumps does - dragging it would otherwise never finish one. */
  cutKey?: string;
  /** The window only grows (cumulative playback): rows already in the grid stay. */
  growing: boolean;
  rowsPerFrame: number;
  now: number;
  /**
   * The renderer is folding the last build into the field to show: no new build may start (its reset would zero the
   * sums the fold is still reading, and a field of the old rows and the first of the new would be shown - the cloud
   * jumping when Difference was clicked, user test 2026-12-12, H4). It starts once the fold is done.
   */
  hold?: boolean;
}

export interface PlannerStep {
  reset: boolean;
  /** Rows to add this frame, [lo, hi). */
  lo: number;
  hi: number;
  publish: boolean;
  /** More frames are wanted: rows are left to add or a field to publish. */
  busy: boolean;
  /** A field has been published for the current settings at least once. */
  ready: boolean;
}

/**
 * When the grid is rebuilt, and with which rows a frame.
 *
 * - New settings (`sig`) start over at once.
 * - A window that grows adds its new rows to the sums.
 * - A window that moves otherwise starts over, but only once the build under way is done: a sliding window played
 *   back changes every frame, and starting over each frame would never finish a build. The picture trails the
 *   playhead by one build instead, and never shows a half-built field.
 */
export class WorldHeatPlanner {
  private sig = '';
  private windowKey = '';
  private cutKey = '';
  private lo = 0;
  private hi = 0;
  private cursor = 0;
  private unpublished = false;
  private ready = false;
  private lastPublish = -Infinity;
  /** Set when the window moved during a build: start over once it is done. */
  private stale = false;
  private pending: { windowKey: string; cutKey: string; lo: number; hi: number } | null = null;

  /** Forget everything: the next step starts over. */
  clear(): void {
    this.sig = '';
    this.ready = false;
  }

  step(i: PlannerInput): PlannerStep {
    const cutKey = i.cutKey ?? '';
    if (i.hold && this.wouldReset(i)) return { reset: false, lo: this.cursor, hi: this.cursor, publish: false, busy: true, ready: this.ready };
    let reset = false;
    if (i.sig !== this.sig) {
      this.sig = i.sig;
      this.ready = false;
      this.begin(i.windowKey, cutKey, i.rowLo, i.rowHi);
      reset = true;
    } else if (cutKey !== this.cutKey || i.windowKey !== this.windowKey || i.rowLo !== this.lo || i.rowHi !== this.hi) {
      const building = this.cursor < this.hi;
      if (i.growing && cutKey === this.cutKey && i.rowLo === this.lo && i.rowHi >= this.hi && !this.stale) {
        // More rows at the end: added to what is there.
        this.hi = i.rowHi;
        this.windowKey = i.windowKey;
      } else if (building) {
        this.stale = true;
        this.pending = { windowKey: i.windowKey, cutKey, lo: i.rowLo, hi: i.rowHi };
      } else {
        this.begin(i.windowKey, cutKey, i.rowLo, i.rowHi);
        reset = true;
      }
    }
    if (this.stale && this.cursor >= this.hi && !this.unpublished && this.pending) {
      const p = this.pending;
      this.begin(p.windowKey, p.cutKey, p.lo, p.hi);
      reset = true;
    }
    const lo = this.cursor;
    const hi = Math.min(this.hi, lo + Math.max(SAMPLE_ALIGN, i.rowsPerFrame));
    this.cursor = hi;
    if (hi > lo || reset) this.unpublished = true;
    let publish = false;
    if (this.cursor >= this.hi && this.unpublished) {
      // A build done publishes at once; a played window's growth at a steady pace.
      const played = this.ready && !reset && lo > this.lo;
      if (!played || i.now - this.lastPublish >= PLAYED_PUBLISH_MS || hi === lo) {
        publish = true;
        this.unpublished = false;
        this.lastPublish = i.now;
        this.ready = true;
      }
    }
    const busy = this.cursor < this.hi || this.unpublished || (this.stale && !!this.pending);
    return { reset, lo, hi, publish, busy, ready: this.ready };
  }

  /** Whether `step` would start a build over (zero the sums) for this input. */
  private wouldReset(i: PlannerInput): boolean {
    if (i.sig !== this.sig) return true;
    const cut = (i.cutKey ?? '') !== this.cutKey;
    if (cut || i.windowKey !== this.windowKey || i.rowLo !== this.lo || i.rowHi !== this.hi) {
      const append = i.growing && !cut && i.rowLo === this.lo && i.rowHi >= this.hi && !this.stale;
      if (!append && this.cursor >= this.hi) return true;
    }
    return this.stale && this.cursor >= this.hi && !this.unpublished && !!this.pending;
  }

  private begin(windowKey: string, cutKey: string, lo: number, hi: number): void {
    this.windowKey = windowKey;
    this.cutKey = cutKey;
    this.lo = lo;
    this.hi = Math.max(lo, hi);
    this.cursor = lo;
    this.stale = false;
    this.pending = null;
    this.unpublished = true;
  }
}

/** The least rows a frame takes, so a tiny budget still moves. */
const SAMPLE_ALIGN = 4096;

/** Some of the rows' heights, evenly through them, for the painted grid's layers. */
export function sampleHeights(py: Float32Array, lo: number, hi: number, max = 65536): Float32Array {
  const n = Math.max(0, hi - lo);
  const take = Math.min(n, max);
  const out = new Float32Array(take);
  const step = n / Math.max(1, take);
  for (let k = 0; k < take; k++) out[k] = py[lo + Math.floor(k * step)];
  return out;
}

export interface WorldFrameInput {
  kind: WorldHeatKind;
  projectDown: boolean;
  dataset: { id: string; count: number; bounds: Bounds; py: Float32Array };
  /**
   * Where there is something to paint: the level's box. The painted grid covers only that much of the data, so a
   * level a few kilometres across under aircraft flying fifty is painted at the level's own detail.
   */
  clip?: Bounds | null;
  radius: number;
  kernel: KernelShape;
  /** Changes when the kernel's shape does. */
  kernelKey: string;
  channels: 1 | 4;
  /** Each row stamps its shape (wedges, line heat) rather than a cell and a fold. */
  stamp: boolean;
  /** What decides the field but the window (`PlannerInput.sig`). */
  sig: string;
  windowKey: string;
  /** The data's side of the cut now; null: none. */
  cut?: Float32Array | null;
  rowLo: number;
  rowHi: number;
  growing: boolean;
  now: number;
  weight: number;
  budgetBytes: number;
  limits: { maxBinding: number; max3D: number };
  volume: WorldHeatDraw['volume'];
  bars?: BarsLook | null;
  /** Rows a frame for this grid, where the renderer wants other than the defaults (WebGL2 stamps every kind). */
  rowsPerFrame?: (grid: WorldGrid, stamp: boolean) => number;
  /** The renderer is still folding the last build (`PlannerInput.hold`). */
  folding?: boolean;
  /** Bars the renderer draws at most (`BARS_MAX` unless given). */
  maxBars?: number;
}

export interface WorldFrame {
  draw: WorldHeatDraw;
  /** More frames are wanted. */
  busy: boolean;
  /** The first field for these settings was published this frame: time to meter the exposure. */
  firstReady: boolean;
  /** A field was published this frame: the picture changes. */
  changed: boolean;
}

/** The engine's side of surface and volume heat: the grid, its kernel and the planner, a frame at a time. */
export class WorldHeatFrames {
  private readonly planner = new WorldHeatPlanner();
  private grid: WorldGrid | null = null;
  private gridKey = '';
  private fold: WorldHeatDraw['fold'] | null = null;
  private foldKey = '';
  private wasReady = false;
  /** The cut the build under way was started with. */
  private cut: Float32Array | null = null;
  /** The grid and kernel of the last field published: another one's is metered anew (`WorldFrame.firstReady`). */
  private readyKey = '';

  clear(): void {
    this.planner.clear();
    this.wasReady = false;
    this.readyKey = '';
  }

  frame(i: WorldFrameInput, plan: (lo: number, hi: number) => ChunkDrawPlan[]): WorldFrame {
    // Paint and bars lay their layers by the rows' heights within the level's box; bars have a grid of their own on
    // the bar lattice (`chooseBarGrid`).
    const layered = i.kind !== 'volume';
    const bars = i.kind === 'bars';
    const hex = (i.bars?.style ?? 'hexagons') === 'hexagons';
    const b = layered && i.clip ? clipBounds(i.dataset.bounds, i.clip, i.radius) : i.dataset.bounds;
    // The rows the window holds, not the whole data: a short window or a lifetime is a sparse field.
    const sparse = Math.max(0, i.rowHi - i.rowLo) <= SPARSE_ROWS;
    // Bars count the rows in each cell (a fold of one tap), however many the window holds: stamped spots would spread
    // a row over its neighbours' bars, and a window growing past `SPARSE_ROWS` would change how every bar is made.
    const stamp = i.stamp || (sparse && !bars);
    const maxCells = maxCellsFor(i.budgetBytes, i.channels, i.limits.maxBinding);
    const maxBars = i.maxBars ?? BARS_MAX;
    const gridKey = [
      bars ? `bars:${hex ? 'h' : 's'}:${maxBars}` : layered ? 'surface' : i.kind,
      i.projectDown ? 1 : 0,
      bars ? '' : sparse ? 's' : 'd',
      i.radius,
      b.minX,
      b.minY,
      b.minZ,
      b.maxX,
      b.maxY,
      b.maxZ,
      maxCells,
      i.limits.max3D,
      i.dataset.id,
      i.dataset.count,
    ].join('|');
    if (gridKey !== this.gridKey || !this.grid) {
      this.gridKey = gridKey;
      const heights = layered && !i.projectDown ? sampleHeights(i.dataset.py, 0, i.dataset.count).filter((y) => y >= b.minY && y <= b.maxY) : null;
      this.grid = bars
        ? chooseBarGrid({ bounds: b, width: i.radius, hex, maxCells, max3D: i.limits.max3D, maxBars, heights })
        : chooseWorldGrid({
            bounds: b,
            radius: i.radius,
            kind: i.kind,
            projectDown: i.projectDown,
            maxCells,
            max3D: i.limits.max3D,
            cellsPerRadius: sparse ? SPARSE_CELLS_PER_RADIUS : CELLS_PER_RADIUS,
            heights,
          });
    }
    const g = this.grid;
    // The bars' width as drawn (wider than asked only where the memory or the most bars say so): their stamps' radius too.
    const radius = g.bar ? g.bar.width : i.radius;
    const foldKey = `${gridKey}|${i.kernelKey}|${stamp ? 1 : 0}`;
    if (foldKey !== this.foldKey || !this.fold) {
      this.foldKey = foldKey;
      if (stamp) {
        this.fold = { T: 0, xz: Float32Array.of(1), TY: 0, y: new Float32Array(g.ny).fill(1) };
      } else if (g.bar) {
        // Each row's mass (the spot's heat over its disc) laid on its own cell: a bar's mean is then its rows' mass over
        // its area, the heat the spots would give it spread evenly, and nothing reaches a neighbour.
        const m = kernelMass(i.kernel) * radius * radius;
        this.fold = { T: 0, xz: Float32Array.of(m / (g.cell * g.cell)), TY: 0, y: new Float32Array(g.ny).fill(1) };
      } else {
        const a = foldAcross(i.radius, g.cell, i.kernel);
        const up = g.projectDown ? { TY: 0, w: Float32Array.of(1) } : foldUp(i.radius, g.yEdges, i.kernel);
        this.fold = { T: a.T, xz: a.w, TY: up.TY, y: up.w };
      }
    }
    const st = this.planner.step({
      sig: `${i.sig}|${foldKey}|${i.channels}`,
      windowKey: i.windowKey,
      cutKey: cutKey(i.cut),
      rowLo: i.rowLo,
      rowHi: i.rowHi,
      growing: i.growing,
      rowsPerFrame: i.rowsPerFrame ? i.rowsPerFrame(g, stamp) : stamp ? STAMP_ROWS_PER_FRAME : BIN_ROWS_PER_FRAME,
      now: i.now,
      hold: i.folding,
    });
    // A match of up to a frame's rows is built and published in one step, so `ready` never reads false between two
    // widths: the new bars then stood on the old width's scale until the camera next moved, and glided to theirs
    // while it stood still (2026-12-21).
    const readyKey = `${foldKey}|${i.channels}`;
    if (st.reset) this.cut = i.cut ?? null;
    const firstReady = (st.ready && !this.wasReady) || (st.publish && readyKey !== this.readyKey);
    this.wasReady = st.ready;
    if (st.publish) this.readyKey = readyKey;
    return {
      draw: {
        kind: i.kind,
        grid: g,
        gridKey: `${gridKey}|${i.channels}`,
        channels: i.channels,
        reset: st.reset,
        plan: st.hi > st.lo ? plan(st.lo, st.hi) : [],
        stamp,
        publish: st.publish,
        ready: st.ready,
        weight: i.weight,
        radius,
        kernel: i.kernel,
        fold: this.fold,
        cut: this.cut,
        volume: i.volume,
        bars: i.kind === 'bars' ? (i.bars ?? null) : null,
      },
      busy: st.busy,
      firstReady,
      changed: st.publish,
    };
  }
}

/**
 * The world grid's share of the GPU memory the rows may take: an eighth, between 64 MB and 768 MB, and at most half
 * of what the rows held (`heldBytes`) leave of it - the heat's sums take the other half. Below 768 MB it is a power of
 * two, so a load whose rows still arrive changes the grid a few times at most. Without the rows' share the grid of a
 * load that filled the card (700M rows) went past the card's memory, and the driver lost the device (capacity
 * benchmark 2026-12-13).
 */
export function worldBudget(gpuBudgetBytes: number, heldBytes = 0): number {
  const mb = 1024 * 1024;
  const budget = Math.max(0, gpuBudgetBytes || 0);
  const room = Math.max(0, budget - Math.max(0, heldBytes || 0));
  const cap = Math.min(768 * mb, budget / 8, room / 2);
  if (cap >= 768 * mb) return 768 * mb;
  return Math.max(64 * mb, 2 ** Math.floor(Math.log2(Math.max(1, cap))));
}

/**
 * Which world heat a frame draws, or null for the sprites: asked for, with rows to draw, in a heat mode, on a
 * renderer that has it. The rate map is painted but never a cloud.
 */
export function worldHeatKind(display: HeatDisplay, hasData: boolean, mode: string, raceTab: boolean, rateMap: boolean, supported: boolean): WorldHeatKind | null {
  if (display === 'sprites' || !hasData || mode === 'team' || raceTab || !supported) return null;
  // The rate map is painted (its sums laid like the heat's); its colours are not a density a cloud can carry.
  if (rateMap && (display === 'volume' || display === 'bars')) return null;
  return display;
}

/** The data's box within the level's, a radius around it kept; the data's own where the two do not meet. */
export function clipBounds(data: Bounds, clip: Bounds, radius: number): Bounds {
  const r = Math.max(0, radius);
  const out: Bounds = {
    minX: Math.max(data.minX, clip.minX - r),
    maxX: Math.min(data.maxX, clip.maxX + r),
    minY: Math.max(data.minY, clip.minY - r),
    maxY: Math.min(data.maxY, clip.maxY + r),
    minZ: Math.max(data.minZ, clip.minZ - r),
    maxZ: Math.min(data.maxZ, clip.maxZ + r),
  };
  return out.minX < out.maxX && out.minZ < out.maxZ && out.minY <= out.maxY ? out : data;
}
