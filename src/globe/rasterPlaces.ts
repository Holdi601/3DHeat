/**
 * A raster as rows for the World map (`Places`). A small one keeps every cell
 * at its own middle; a large one is added into the equal-area grid, each
 * grid cell's share of each country apart, so the total of the whole and of
 * every country stay what the file says to the last digit. A raster of
 * billions of cells is added up in blocks of a few cells first and each block
 * placed whole: the total stays exact, and along a border a block (`block`
 * cells across) counts for the country its middle is in.
 */

import { cellOf, MAX_ORDER, orderFor } from './cells';
import { CellSink, PlaceSink, type Places } from './places';
import type { Raster } from './raster';
import { COAST_REACH, type RegionIndex } from './regions';

/** Rasters with more filled cells than this are added into the grid. */
export const KEEP_CELLS = 400_000;
/** Most rows the grid may make before it goes one size coarser. */
export const MAX_ROWS = 3_000_000;
/** A raster with more cells than this is added up in blocks first. */
export const BLOCK_CELLS = 500_000_000;
/** Columns this many source cells across show no pattern of the source's own grid. */
const SMOOTH = 3;

export interface RasterRead {
  places: Places;
  /** Cells of the file with a value. */
  filled: number;
  sum: number;
  /** Source cells across a block placed whole; 1: every cell for itself. */
  block: number;
}

export async function rasterPlaces(
  r: Raster,
  name: string,
  column: string,
  index: RegionIndex | null,
  opts: { maxRows?: number; keep?: number; blockCells?: number; progress?: (share: number) => void; also?: (y: number, rows: number, data: ArrayLike<number>) => void | Promise<void> } = {},
): Promise<RasterRead> {
  const { info } = r;
  const keep = opts.keep ?? KEEP_CELLS;
  const maxRows = opts.maxRows ?? MAX_ROWS;
  let block = 1;
  while ((info.width / block) * (info.height / block) > (opts.blockCells ?? BLOCK_CELLS) / 8 && info.width * info.height > (opts.blockCells ?? BLOCK_CELLS)) block *= 2;
  const ids = index?.set.regions.map((x) => x.id) ?? [];
  let order = Math.max(0, Math.min(MAX_ORDER, orderFor(info.cellMetres * block * SMOOTH * 1.4)));
  let few: PlaceSink | null = new PlaceSink([column]);
  let grid: CellSink | null = null;
  let filled = 0;
  let sum = 0;
  const at: [number, number] = [0, 0];
  const w = info.width;
  const intoGrid = (lat: number, lon: number, v: number) => grid!.add(cellOf(grid!.order, lat, lon), index ? index.at(lat, lon, COAST_REACH) : -1, v);
  // A row of blocks, each with its sum; placed when its last row of cells is in.
  const across = Math.ceil(w / block);
  const sums = new Float64Array(block > 1 ? across : 0);
  const placeBlocks = (y: number) => {
    const middle = (Math.floor(y / block) * block + y) / 2;
    for (let b = 0; b < across; b++) {
      const v = sums[b];
      if (v === 0) continue;
      sums[b] = 0;
      info.place((b * block + Math.min(w - 1, b * block + block - 1)) / 2, middle, at);
      if (at[1] !== at[1]) continue;
      sum += v;
      if (few) few.add(at[0], at[1], 0, () => v);
      else intoGrid(at[0], at[1], v);
    }
  };
  await r.read(async (y, rows, data) => {
    for (let j = 0; j < rows; j++) {
      const o = j * w;
      if (block > 1) {
        for (let x = 0; x < w; x++) {
          const v = data[o + x];
          if (v === 0 || v !== v || v === info.nodata || v < -1e37 || v > 1e37) continue;
          filled++;
          sums[(x / block) | 0] += v;
        }
        if ((y + j + 1) % block === 0 || y + j === info.height - 1) placeBlocks(y + j);
        continue;
      }
      for (let x = 0; x < w; x++) {
        const v = data[o + x];
        if (v === 0 || v !== v || v === info.nodata || v < -1e37 || v > 1e37) continue;
        info.place(x, y + j, at);
        if (at[1] !== at[1]) continue;
        filled++;
        sum += v;
        if (few) few.add(at[0], at[1], 0, () => v);
        else intoGrid(at[0], at[1], v);
      }
    }
    if (few && few.count > keep) {
      grid = new CellSink(order);
      const p: Places = few.done(name);
      for (let i = 0; i < p.count; i++) intoGrid(p.lat[i] / 1e7, p.lon[i] / 1e7, p.columns[0].data[i]);
      few = null;
    }
    while (grid && grid.size > maxRows && order > 0) {
      grid = grid.coarser();
      order = grid.order;
    }
    if (opts.also) await opts.also(y, rows, data);
    opts.progress?.((y + rows) / info.height);
  });
  let places: Places;
  if (few) {
    places = (few as PlaceSink).done(name);
    places.order = order;
  } else places = (grid as unknown as CellSink).places(name, column, ids);
  places.sourceCells = filled;
  return { places, filled, sum, block };
}
