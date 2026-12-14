import { describe, expect, it } from 'vitest';
import {
  bytesPerCell,
  clipBounds,
  chooseWorldGrid,
  coarseSpot,
  MIN_SURFACE_LAYERS,
  SURFACE_LAYERS,
  foldAcross,
  foldUp,
  gridCells,
  heightToV,
  kernelAt,
  maxCellsFor,
  surfaceLayers,
  worldHeatKind,
  WorldHeatPlanner,
  type KernelShape,
  type PlannerInput,
  worldBudget,
} from './worldHeat';
import { emptyBounds } from '../state/types';

const KERNEL: KernelShape = { centre: 1, edge: 0, falloff: 1.6, smooth: true, curve: null };
const bounds = (x: number, y: number, z: number) => ({ ...emptyBounds(), minX: -x, maxX: x, minY: 0, maxY: y, minZ: -z, maxZ: z });

describe('the world grid', () => {
  it('stays within the cells the memory allows', () => {
    const maxCells = maxCellsFor(64 * 1024 * 1024, 1, 2 ** 31);
    expect(maxCells).toBe(Math.floor((64 * 1024 * 1024) / bytesPerCell(1)));
    for (const kind of ['surface', 'volume'] as const) {
      const g = chooseWorldGrid({ bounds: bounds(20000, 9000, 25000), radius: 40, kind, projectDown: false, maxCells, max3D: 2048 });
      expect(gridCells(g)).toBeLessThanOrEqual(maxCells);
      expect(Math.max(g.nx, g.ny, g.nz)).toBeLessThanOrEqual(2048);
      expect(g.yEdges.length).toBe(g.ny + 1);
    }
  });

  it('takes cells a third of a radius across when the memory has room', () => {
    const g = chooseWorldGrid({ bounds: bounds(100, 10, 100), radius: 10, kind: 'volume', projectDown: false, maxCells: 1e8, max3D: 2048 });
    expect(g.cell).toBeCloseTo(10 / 3, 5);
    expect(g.uniformY).toBe(true);
  });

  it('paints only within the level, the rows far outside it left out', () => {
    const c = clipBounds(bounds(50000, 12000, 50000), { ...emptyBounds(), minX: -2000, maxX: 2000, minY: -10, maxY: 120, minZ: -2000, maxZ: 2000 }, 30);
    expect([c.minX, c.maxX, c.minY, c.maxY]).toEqual([-2030, 2030, 0, 150]);
    // No overlap: the data's own box.
    const d = bounds(10, 10, 10);
    expect(clipBounds(d, { ...emptyBounds(), minX: 100, maxX: 200, minY: 0, maxY: 1, minZ: 100, maxZ: 200 }, 1)).toBe(d);
  });

  it('projects down to one layer', () => {
    const g = chooseWorldGrid({ bounds: bounds(100, 500, 100), radius: 10, kind: 'surface', projectDown: true, maxCells: 1e7, max3D: 2048 });
    expect(g.ny).toBe(1);
    expect(g.projectDown).toBe(true);
  });

  it('keeps the ground in thin layers however high the air rows fly', () => {
    // Most rows on the ground, a fifth of them two kilometres up.
    const h = new Float32Array(10000);
    for (let i = 0; i < h.length; i++) h[i] = i % 5 === 0 ? 2000 + (i % 300) : (i % 7) * 0.5;
    const e = surfaceLayers(h, -15, 2315, 5);
    for (let i = 1; i < e.length; i++) expect(e[i]).toBeGreaterThan(e[i - 1]);
    // The layer holding the ground is thin; a row in the air is in a layer of its own, far from the ground's.
    const ground = Math.floor(heightToV(e, 1) * (e.length - 1));
    expect(e[ground + 1] - e[ground]).toBeLessThanOrEqual(10);
    const air = Math.floor(heightToV(e, 2100) * (e.length - 1));
    expect(e[air]).toBeGreaterThan(10);
  });

  it('puts flat rows in the middle of a layer, never on an edge', () => {
    for (const r of [6, 10, 20, 33.3]) {
      const e = surfaceLayers(new Float32Array(100), -1.5 * r, 1.5 * r, r / 3);
      const v = heightToV(e, 0) * (e.length - 1);
      expect(v - Math.floor(v)).toBeCloseTo(0.5, 4);
      expect(e[0]).toBeLessThanOrEqual(-1.5 * r);
      expect(e[e.length - 1]).toBeGreaterThanOrEqual(1.5 * r);
    }
  });

  it('maps a height to its layer centre', () => {
    const e = Float32Array.of(0, 10, 30, 100);
    expect(heightToV(e, 5)).toBeCloseTo(0.5 / 3, 6);
    expect(heightToV(e, 20)).toBeCloseTo(1.5 / 3, 6);
    expect(heightToV(e, -1)).toBe(0);
    expect(heightToV(e, 200)).toBe(1);
  });
});

describe('the fold', () => {
  it('is the splat at a row averaged over its cell, round and symmetric', () => {
    const { T, w } = foldAcross(10, 5, KERNEL);
    const n = 2 * T + 1;
    expect(T).toBe(3);
    const at = (i: number, j: number) => w[(j + T) * n + (i + T)];
    expect(at(0, 0)).toBeGreaterThan(at(1, 0));
    expect(at(1, 0)).toBeCloseTo(at(0, 1), 6);
    expect(at(-1, 2)).toBeCloseTo(at(2, 1), 6);
    expect(at(T, T)).toBe(0);
    // Averaged over the cell, the centre is a little under the sprite's centre.
    expect(at(0, 0)).toBeLessThan(kernelAt(KERNEL, 0));
    expect(at(0, 0)).toBeGreaterThan(0.5);
  });

  it('reaches up only as far as the radius', () => {
    const e = Float32Array.of(0, 5, 10, 15, 20, 1000, 3000);
    const { TY, w } = foldUp(10, e, KERNEL);
    const n = 2 * TY + 1;
    const at = (j: number, from: number) => (Math.abs(from - j) > TY ? 0 : w[j * n + (from - j + TY)]);
    // From the air layers to the ground layers: nothing.
    expect(at(0, 5)).toBe(0);
    expect(at(1, 6)).toBe(0);
    // A layer to itself, most.
    expect(at(1, 1)).toBeGreaterThan(at(1, 2));
    expect(at(1, 2)).toBeGreaterThan(0);
  });
});

describe('the planner', () => {
  const input = (p: Partial<PlannerInput>): PlannerInput => ({ sig: 'a', windowKey: 'w', rowLo: 0, rowHi: 100_000, growing: false, rowsPerFrame: 40_000, now: 0, ...p });

  it('bins every row once, a budget a frame, then publishes', () => {
    const pl = new WorldHeatPlanner();
    const steps = [pl.step(input({})), pl.step(input({ now: 16 })), pl.step(input({ now: 32 }))];
    expect(steps[0].reset).toBe(true);
    expect(steps.map((s) => [s.lo, s.hi])).toEqual([
      [0, 40_000],
      [40_000, 80_000],
      [80_000, 100_000],
    ]);
    expect(steps.map((s) => s.publish)).toEqual([false, false, true]);
    const idle = pl.step(input({ now: 48 }));
    expect(idle.busy).toBe(false);
    expect(idle.hi - idle.lo).toBe(0);
    expect(idle.publish).toBe(false);
  });

  it('starts over at once on new settings', () => {
    const pl = new WorldHeatPlanner();
    pl.step(input({}));
    const s = pl.step(input({ sig: 'b' }));
    expect(s.reset).toBe(true);
    expect(s.lo).toBe(0);
  });

  it('adds only the new rows of a growing window', () => {
    const pl = new WorldHeatPlanner();
    for (let i = 0; i < 3; i++) pl.step(input({ growing: true, now: i * 16 }));
    const s = pl.step(input({ growing: true, rowHi: 120_000, windowKey: 'w2', now: 200 }));
    expect(s.reset).toBe(false);
    expect([s.lo, s.hi]).toEqual([100_000, 120_000]);
    expect(s.publish).toBe(true);
  });

  it('finishes a build before a moved window starts the next', () => {
    const pl = new WorldHeatPlanner();
    pl.step(input({}));
    const moved = pl.step(input({ windowKey: 'w2', rowLo: 10, rowHi: 90_010, now: 16 }));
    expect(moved.reset).toBe(false);
    expect(moved.lo).toBe(40_000);
    const done = pl.step(input({ windowKey: 'w2', rowLo: 10, rowHi: 90_010, now: 32 }));
    expect(done.publish).toBe(true);
    const next = pl.step(input({ windowKey: 'w2', rowLo: 10, rowHi: 90_010, now: 48 }));
    expect(next.reset).toBe(true);
    expect(next.lo).toBe(10);
    expect(next.ready).toBe(true);
  });
});

describe('which heat is drawn in the world', () => {
  it('only a heat mode, with data, on a renderer that has it; the rate map painted, never a cloud', () => {
    expect(worldHeatKind('surface', true, 'heat-simple', false, false, true)).toBe('surface');
    expect(worldHeatKind('volume', true, 'heat-lines', false, false, true)).toBe('volume');
    expect(worldHeatKind('sprites', true, 'heat-simple', false, false, true)).toBeNull();
    expect(worldHeatKind('surface', true, 'team', false, false, true)).toBeNull();
    expect(worldHeatKind('surface', true, 'heat-difference', false, true, true)).toBe('surface');
    expect(worldHeatKind('volume', true, 'heat-difference', false, true, true)).toBeNull();
    expect(worldHeatKind('surface', true, 'heat-simple', false, false, false)).toBeNull();
    expect(worldHeatKind('surface', false, 'heat-simple', false, false, true)).toBeNull();
  });
});

// User test 2026-12-12 (H1): a radius of a metre was painted in cells several metres wide on a big map.
describe('the paint keeps its spots near the radius when the memory is short', () => {
  // A ground map two kilometres across, rows on it and up to 200 m over it, a 1 m radius, a typical grid budget.
  const heights = new Float32Array(20000);
  for (let i = 0; i < heights.length; i++) heights[i] = (i % 97) * 2 + (i % 5 === 0 ? 150 : 0);
  const maxCells = maxCellsFor(256 * 1024 * 1024, 1, 2 ** 31);
  const g = chooseWorldGrid({ bounds: bounds(1000, 350, 1000), radius: 1, kind: 'surface', projectDown: false, maxCells, max3D: 8192, heights, cellsPerRadius: 3 });

  it('gives up layers for finer cells, down to the least kept', () => {
    expect(g.ny).toBeGreaterThanOrEqual(MIN_SURFACE_LAYERS - 1);
    expect(g.ny).toBeLessThan(SURFACE_LAYERS);
    expect(gridCells(g)).toBeLessThanOrEqual(maxCells);
    // 48 layers made the cell sqrt(2000^2 * 48 / maxCells): at least half again finer now.
    const old = Math.sqrt((2003 * 2003 * SURFACE_LAYERS) / maxCells);
    expect(g.cell).toBeLessThan(old * 0.6);
  });

  it('keeps every layer where the memory has room', () => {
    const roomy = chooseWorldGrid({ bounds: bounds(100, 350, 100), radius: 2, kind: 'surface', projectDown: false, maxCells: 1e8, max3D: 8192, heights, cellsPerRadius: 3 });
    expect(roomy.cell).toBeCloseTo(2 / 3, 5);
    expect(roomy.ny).toBeGreaterThan(MIN_SURFACE_LAYERS);
  });

  it('says how wide a spot is drawn where the grid cannot hold the radius', () => {
    expect(coarseSpot(0.3, 1)).toBeNull();
    expect(coarseSpot(1.2, 1)).toBeNull();
    expect(coarseSpot(4, 1)).toBe(8);
  });
});

// User test 2026-12-12 (H4): clicking Difference over the cloud started a build while the last was being folded, its
// reset zeroing the sums the fold still read: a field of a few new rows was shown, then the whole one.
describe('no new build while the last is folded', () => {
  const input = (p: Partial<PlannerInput>): PlannerInput => ({ sig: 'a', windowKey: 'w', rowLo: 0, rowHi: 100_000, growing: false, rowsPerFrame: 200_000, now: 0, ...p });

  it('holds new settings until the fold is done, then starts over', () => {
    const pl = new WorldHeatPlanner();
    expect(pl.step(input({})).publish).toBe(true);
    // Folding: the new mode waits, nothing is reset or binned.
    for (let f = 0; f < 3; f++) {
      const s = pl.step(input({ sig: 'diff', hold: true, now: 16 * f }));
      expect(s.reset).toBe(false);
      expect(s.hi - s.lo).toBe(0);
      expect(s.publish).toBe(false);
      expect(s.busy).toBe(true);
    }
    const go = pl.step(input({ sig: 'diff', now: 64 }));
    expect(go.reset).toBe(true);
    expect(go.publish).toBe(true);
  });

  it('holds a moved window too, but lets a growing one add its rows', () => {
    const pl = new WorldHeatPlanner();
    pl.step(input({}));
    expect(pl.step(input({ windowKey: 'w2', rowLo: 50_000, rowHi: 150_000, hold: true })).reset).toBe(false);
    const g = new WorldHeatPlanner();
    g.step(input({ growing: true }));
    const s = g.step(input({ growing: true, windowKey: 'w2', rowHi: 120_000, hold: true, now: 100 }));
    expect(s.reset).toBe(false);
    expect(s.hi - s.lo).toBe(20_000);
  });

  it('changes nothing when not folding', () => {
    const pl = new WorldHeatPlanner();
    pl.step(input({}));
    expect(pl.step(input({ sig: 'b', hold: false })).reset).toBe(true);
  });
});

describe('worldBudget', () => {
  const MB = 1024 * 1024;
  const GB = 1024 * MB;
  it('keeps an eighth of the budget, 64 MB to 768 MB, while the rows leave room', () => {
    expect(worldBudget(10 * GB)).toBe(768 * MB);
    expect(worldBudget(10 * GB, 4.8 * GB)).toBe(768 * MB);
    expect(worldBudget(1 * GB)).toBe(128 * MB);
    expect(worldBudget(0)).toBe(64 * MB);
  });
  it('takes at most half of what the rows leave (700M rows filled the card and lost the device, 2026-12-13)', () => {
    // 10 GB budget, 8.8 GB of rows: 1.2 GB left, the sums take half, the grid at most 600 MB -> 512 MB.
    expect(worldBudget(10 * GB, 8.8 * GB)).toBe(512 * MB);
    expect(worldBudget(10 * GB, 9.6 * GB)).toBe(128 * MB);
    // Nothing left: the smallest grid, which the viewport makes only where the card takes it.
    expect(worldBudget(10 * GB, 12 * GB)).toBe(64 * MB);
  });
  it('moves in powers of two below 768 MB while the rows arrive', () => {
    const seen = new Set<number>();
    for (let held = 0; held <= 10 * GB; held += 50 * MB) seen.add(worldBudget(10 * GB, held));
    expect(seen.size).toBeLessThanOrEqual(6);
  });
});
