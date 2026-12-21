/**
 * How high the raised countries stand, place by place, for the names on the
 * map: a name stands on top of its country's block, and one behind a taller
 * block is not written at all. A grid of quarter degrees, made once per set
 * of shapes (nothing is read back from the GPU).
 */

import { ecefToGeodetic, WGS84 } from './geodesy';
import { regionArea, ringTest, type RegionIndex } from './regions';

export const TOP_STEP = 0.25;
const COLS = 360 / TOP_STEP;
const ROWS = 180 / TOP_STEP;
/** Pieces of land wider than this on either side stand at their full height anyway (the tallest setting is lower). */
const WIDE = 12;

export interface TopGrid {
  /** Region per cell, -1 none. South to north, west to east. */
  region: Int16Array;
  /** The highest a block may stand here, metres (src/globe/shapesGl.ts: small islands stay low). */
  cap: Float32Array;
}

export function topGrid(index: RegionIndex, reach: number): TopGrid {
  const region = new Int16Array(COLS * ROWS);
  const cap = new Float32Array(COLS * ROWS).fill(Infinity);
  for (let row = 0, i = 0; row < ROWS; row++) for (let col = 0; col < COLS; col++, i++) region[i] = index.at((row + 0.5) * TOP_STEP - 90, (col + 0.5) * TOP_STEP - 180, reach);
  index.set.shapes.forEach((polys, r) => {
    for (const poly of polys) {
      const ring = poly[0];
      let w = Infinity;
      let e = -Infinity;
      let s = Infinity;
      let n = -Infinity;
      for (let i = 0; i < ring.length; i += 2) {
        if (ring[i] < w) w = ring[i];
        if (ring[i] > e) e = ring[i];
        if (ring[i + 1] < s) s = ring[i + 1];
        if (ring[i + 1] > n) n = ring[i + 1];
      }
      if (e - w > WIDE || n - s > WIDE) continue;
      const most = 2 * Math.sqrt(regionArea([poly]));
      const inside = ringTest(ring);
      let hit = false;
      for (let row = Math.floor((s + 90) / TOP_STEP); row <= Math.min(ROWS - 1, Math.floor((n + 90) / TOP_STEP)); row++) {
        for (let c = Math.floor((w + 180) / TOP_STEP); c <= Math.floor((e + 180) / TOP_STEP); c++) {
          const at = row * COLS + ((c + COLS) % COLS);
          if (region[at] !== r || !inside((row + 0.5) * TOP_STEP - 90, (c + 0.5) * TOP_STEP - 180)) continue;
          cap[at] = most;
          hit = true;
        }
      }
      // An island between the middles of the cells: the cell it is in.
      if (!hit) {
        const lat = (s + n) / 2;
        const lon = (w + e) / 2;
        const at = Math.min(ROWS - 1, Math.floor((lat + 90) / TOP_STEP)) * COLS + ((Math.floor((lon + 180) / TOP_STEP) + COLS) % COLS);
        if (region[at] === -1 || region[at] === r) {
          region[at] = r;
          cap[at] = Math.min(cap[at], most);
        }
      }
    }
  });
  return { region, cap };
}

export class RaisedTops {
  /** The highest block, metres. */
  readonly top: number;

  /** `height`: metres of each region's block, 0 for none. */
  constructor(
    private readonly grid: TopGrid,
    private readonly height: Float32Array,
  ) {
    this.top = height.reduce((a, b) => Math.max(a, b), 0);
  }

  private cell(row: number, col: number): number {
    const at = Math.max(0, Math.min(ROWS - 1, row)) * COLS + ((col + COLS) % COLS);
    const r = this.grid.region[at];
    return r < 0 ? 0 : Math.min(this.height[r], this.grid.cap[at]);
  }

  /** Height of the block at a place, metres. */
  at(lat: number, lon: number): number {
    return this.cell(Math.floor((lat + 90) / TOP_STEP), Math.floor((lon + 180) / TOP_STEP));
  }

  /** The same for a name: one on the coast (its cell's middle in the sea) has the height of the land beside it. */
  under(lat: number, lon: number): number {
    const own = this.at(lat, lon);
    if (own > 0) return own;
    const row = Math.floor((lat + 90) / TOP_STEP);
    const col = Math.floor((lon + 180) / TOP_STEP);
    let best = 0;
    for (const [y, x] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) best = Math.max(best, this.cell(row + y, col + x));
    return best;
  }

  /** Whether a block stands between the eye and a point (both earth-fixed, metres). */
  hides(eye: ArrayLike<number>, p: ArrayLike<number>): boolean {
    const dx = eye[0] - p[0];
    const dy = eye[1] - p[1];
    const dz = eye[2] - p[2];
    const long = Math.hypot(dx, dy, dz);
    const step = 20_000;
    // Past the highest block nothing can be in the way; no line of sight stays lower for longer than this.
    for (let s = step; s < Math.min(long, 4e6); s += step) {
      const g = ecefToGeodetic(WGS84, p[0] + (dx * s) / long, p[1] + (dy * s) / long, p[2] + (dz * s) / long);
      if (g[2] > this.top) return false;
      if (this.at(g[0], g[1]) > g[2] + 2000) return true;
    }
    return false;
  }
}
