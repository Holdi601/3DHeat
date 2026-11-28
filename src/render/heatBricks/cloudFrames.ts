/**
 * The engine's side of the cloud from heat bricks: the world grid the rows' cloud would have for the same data and
 * radius (render/worldHeat.ts `chooseWorldGrid`), its fold, and this frame's draw - the bricks' sums for the
 * renderer to upload and fold (`WorldHeatDraw.upload`) instead of rows to bin.
 */

import { CELLS_PER_RADIUS, chooseWorldGrid, foldAcross, foldUp, maxCellsFor, type KernelShape, type WorldGrid, type WorldHeatDraw } from '../worldHeat';
import { worldBounds } from './cloudGrid';
import type { HeatBrickSource } from './source';

export interface BrickCloudInput {
  radius: number;
  kernel: KernelShape;
  kernelKey: string;
  weight: number;
  /** The fixed-point scale of the renderer's sums (webgpu/worldHeat.ts `WORLD_SCALE`). */
  sumScale: number;
  budgetBytes: number;
  limits: { maxBinding: number; max3D: number };
  cameraPos: ArrayLike<number>;
  now: number;
  volume: WorldHeatDraw['volume'];
  /** The renderer lays the sums itself from the bricks (the native viewport). */
  idsOnly?: boolean;
}

export interface BrickCloudFrame {
  draw: WorldHeatDraw;
  /** More frames are wanted: bricks on their way or sums being laid. */
  busy: boolean;
  bricks: number;
  rows: number;
}

export class BrickCloudFrames {
  private grid: WorldGrid | null = null;
  private gridKey = '';
  private fold: WorldHeatDraw['fold'] | null = null;
  private foldKey = '';

  frame(src: HeatBrickSource, i: BrickCloudInput): BrickCloudFrame | null {
    const info = src.info;
    if (!info || !info.key || info.error || info.span.length !== 6) return null;
    const bounds = worldBounds(info.span, src.place);
    const maxCells = maxCellsFor(i.budgetBytes, 1, i.limits.maxBinding);
    // As the rows' cloud keys its grid (worldHeat.ts `WorldHeatFrames`): the same data, radius and memory, the same grid.
    const gridKey = ['volume', 0, 'd', i.radius, bounds.minX, bounds.minY, bounds.minZ, bounds.maxX, bounds.maxY, bounds.maxZ, maxCells, i.limits.max3D, 'bricks', info.key].join('|');
    if (gridKey !== this.gridKey || !this.grid) {
      this.gridKey = gridKey;
      this.grid = chooseWorldGrid({ bounds, radius: i.radius, kind: 'volume', projectDown: false, maxCells, max3D: i.limits.max3D, cellsPerRadius: CELLS_PER_RADIUS });
    }
    const g = this.grid;
    const foldKey = `${gridKey}|${i.kernelKey}`;
    if (foldKey !== this.foldKey || !this.fold) {
      this.foldKey = foldKey;
      const a = foldAcross(i.radius, g.cell, i.kernel);
      const up = foldUp(i.radius, g.yEdges, i.kernel);
      this.fold = { T: a.T, xz: a.w, TY: up.TY, y: up.w };
    }
    const sums = src.frame({ cameraPos: i.cameraPos, grid: g, gridKey: foldKey, scale: i.weight * i.sumScale, now: i.now, idsOnly: i.idsOnly });
    const fits = !!sums && sums.gridKey === foldKey;
    return {
      draw: {
        kind: 'volume',
        grid: g,
        gridKey: `${gridKey}|1`,
        channels: 1,
        reset: false,
        plan: [],
        stamp: false,
        publish: false,
        ready: fits,
        weight: i.weight,
        radius: i.radius,
        kernel: i.kernel,
        fold: this.fold,
        volume: i.volume,
        upload: fits ? { sums: sums.sums, version: sums.version } : undefined,
        bricks: fits ? { key: sums.key, ids: sums.ids, version: sums.version, scale: sums.scale, place: src.place } : undefined,
      },
      busy: !src.settled || !fits,
      bricks: sums?.bricks ?? 0,
      rows: sums?.rows ?? 0,
    };
  }
}
