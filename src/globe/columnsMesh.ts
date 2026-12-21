/**
 * One cell size of the World map's columns, laid out for the GPU: where each
 * column stands, where the column of the next coarser size stood (it splits
 * out of that one when the zoom asks for finer cells), and the cells in runs
 * that lie close together, so whole runs behind the horizon or out of the
 * view are skipped.
 *
 * Places are small floats from their run's own middle, which is kept in
 * double: columns hold still at street level like everything on the globe.
 */

import { cellCentre } from './cells';
import type { LevelScale, LevelValues } from './data';
import { geodeticToEcef, WGS84, type Vec3d } from './geodesy';

export interface CellRun {
  first: number;
  count: number;
  /** The middle, earth-centred metres. */
  centre: Vec3d;
  /** Metres from the middle to the furthest cell. */
  reach: number;
}

export interface CellLayout {
  order: number;
  /** Sorted cell keys. */
  keys: Float64Array;
  /** Six floats a cell: its middle and its coarser cell's middle, from the run's. */
  places: Float32Array;
  runs: CellRun[];
}

/** Four floats a cell: height value, colour value, and both of the coarser cell. */
export interface CellValues {
  order: number;
  values: Float32Array;
  rows: Uint32Array;
  scale: LevelScale;
  parent: LevelScale;
}

/** Stands for "nothing here" (a shader cannot be trusted with NaN). */
export const EMPTY = -1e30;

/** Cells a run holds at most: those of one cell this many sizes up. */
const RUN_ORDERS = 6;

export function layoutCells(order: number, keys: Float64Array): CellLayout {
  const n = keys.length;
  const places = new Float32Array(n * 6);
  const runs: CellRun[] = [];
  const per = 4 ** Math.min(RUN_ORDERS, order);
  const runOrder = Math.max(0, order - RUN_ORDERS);
  const c: [number, number] = [0, 0];
  const p: Vec3d = [0, 0, 0];
  let i = 0;
  while (i < n) {
    const run = Math.floor(keys[i] / per);
    cellCentre(runOrder, run, c);
    const centre = geodeticToEcef(WGS84, c[0], c[1], 0, [0, 0, 0]);
    const first = i;
    let reach = 0;
    let parent = -1;
    let px = 0;
    let py = 0;
    let pz = 0;
    for (; i < n && Math.floor(keys[i] / per) === run; i++) {
      cellCentre(order, keys[i], c);
      geodeticToEcef(WGS84, c[0], c[1], 0, p);
      const o = i * 6;
      const x = p[0] - centre[0];
      const y = p[1] - centre[1];
      const z = p[2] - centre[2];
      places[o] = x;
      places[o + 1] = y;
      places[o + 2] = z;
      reach = Math.max(reach, x * x + y * y + z * z);
      const up = Math.floor(keys[i] / 4);
      if (order === 0) {
        px = x;
        py = y;
        pz = z;
      } else if (up !== parent) {
        parent = up;
        cellCentre(order - 1, up, c);
        geodeticToEcef(WGS84, c[0], c[1], 0, p);
        px = p[0] - centre[0];
        py = p[1] - centre[1];
        pz = p[2] - centre[2];
      }
      places[o + 3] = px;
      places[o + 4] = py;
      places[o + 5] = pz;
    }
    runs.push({ first, count: i - first, centre, reach: Math.sqrt(reach) });
  }
  return { order, keys, places, runs };
}

export function packValues(l: LevelValues): CellValues {
  const n = l.h.length;
  const v = new Float32Array(n * 4);
  const put = (x: number) => (x === x ? x : EMPTY);
  for (let i = 0; i < n; i++) {
    v[i * 4] = put(l.h[i]);
    v[i * 4 + 1] = put(l.c[i]);
    v[i * 4 + 2] = put(l.ph[i]);
    v[i * 4 + 3] = put(l.pc[i]);
  }
  return { order: l.order, values: v, rows: l.rows, scale: l.scale, parent: l.parent };
}
