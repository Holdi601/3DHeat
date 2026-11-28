import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HeatTileSource, type PyramidInfo, type TileBatch } from './source';
import { tileOf } from './tileFormat';

const vector = new Uint8Array(readFileSync(resolve(__dirname, '../../../native/vectors/tiles/tile.bin')));
/** The shared vector re-labelled as tile (level, x, y): the header is outside the zstd frame. */
function tileBytes(level: number, x: number, y: number, estimate = false): Uint8Array {
  const b = vector.slice();
  b[7] = estimate ? 1 : 0;
  const dv = new DataView(b.buffer);
  b[8] = level;
  dv.setUint32(12, x, true);
  dv.setUint32(16, y, true);
  return b;
}

const info: PyramidInfo = {
  key: 'k',
  x0: -1000,
  y0: -1000,
  size: 2000,
  leafLevel: 3,
  complete: true,
  estimateLevels: 0,
  levelMax: [],
  rowsCounted: 1,
  fraction: 1,
  how: 'full',
  error: '',
};
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('heat tile source', () => {
  it('asks coarse first within the budget, draws ancestors meanwhile', async () => {
    const asked: bigint[][] = [];
    const budgets: number[] = [];
    const src = new HeatTileSource(
      {
        query: async () => info,
        read: async (_k, ids, budget): Promise<TileBatch> => {
          asked.push(ids);
          budgets.push(budget);
          return {
            tiles: ids.map((id) => ({
              id,
              bytes: tileBytes(tileOf(id).level, tileOf(id).x, tileOf(id).y),
              estimate: false,
            })),
            empty: [],
            pending: [],
            deferred: [],
          };
        },
      },
      { sx: 1, sz: 1, ground: 0 },
      { bytesPerSecond: 1e6, cellPx: 1.5 },
    );
    src.start();
    await flush();
    // Straight down from high up: a parallel view sees all of it, cells of 2000/256/8 world units at 4 px a unit.
    const vp = new Float32Array([0.0009, 0, 0, 0, 0, 0, -0.0001, 0, 0, 0.0009, 0, 0, 0, 0, 0.5, 1]);
    const view = {
      viewProj: vp,
      cameraPos: new Float32Array([0, 5000, 0]),
      perspective: false,
      pxPerUnit: 4,
      cellPx: 0,
      maxTiles: 0,
    };
    const first = src.frame(view)!;
    expect(first.tiles.length).toBe(0);
    await flush();
    expect(asked.length).toBe(1);
    // Ordered coarse first, all from the finest level wanted.
    expect(asked[0].map((id) => tileOf(id).level)).toEqual([...asked[0].map((id) => tileOf(id).level)].sort());
    expect(budgets[0]).toBeLessThanOrEqual(0.5e6);
    const second = src.frame(view)!;
    expect(second.tiles.length).toBe(asked[0].length);
    expect(second.tiles.every((t) => t.perCount > 0)).toBe(true);
    src.dispose();
  });

  it('asked again (a time window), draws the old pyramid until the new one can draw the view whole', async () => {
    const reads: string[] = [];
    let hold = true;
    const waiting: (() => void)[] = [];
    const transport = (key: string) => ({
      query: async () => ({ ...info, key }),
      read: async (k: string, ids: bigint[]): Promise<TileBatch> => {
        reads.push(k);
        // The new pyramid's tiles held back until let go.
        if (k === 'k2' && hold) await new Promise<void>((r) => waiting.push(r));
        return { tiles: ids.map((id) => ({ id, bytes: tileBytes(tileOf(id).level, tileOf(id).x, tileOf(id).y), estimate: false })), empty: [], pending: [], deferred: [] };
      },
    });
    const src = new HeatTileSource(transport('k1'), { sx: 1, sz: 1, ground: 0 }, { bytesPerSecond: 1e9 });
    const swapped: HeatTileSource[] = [];
    src.onSwap = (n) => swapped.push(n);
    src.start();
    await flush();
    const vp = new Float32Array([0.0009, 0, 0, 0, 0, 0, -0.0001, 0, 0, 0.0009, 0, 0, 0, 0, 0.5, 1]);
    const view = { viewProj: vp, cameraPos: new Float32Array([0, 5000, 0]), perspective: false, pxPerUnit: 4, cellPx: 0, maxTiles: 0 };
    src.frame(view);
    await flush();
    await flush();
    const old = src.frame(view)!;
    expect(old.pyramid).toBe('k1');
    expect(old.tiles.length).toBeGreaterThan(0);
    const next = src.requery(transport('k2'));
    expect(src.pending).toBe(next);
    await flush();
    // The new one's tiles not here: every frame still the old pyramid, whole.
    for (let i = 0; i < 3; i++) {
      const d = src.frame(view)!;
      expect(d.pyramid).toBe('k1');
      expect(d.tiles.length).toBe(old.tiles.length);
      await flush();
    }
    expect(reads).toContain('k2');
    expect(swapped).toEqual([]);
    hold = false;
    waiting.forEach((r) => r());
    await flush();
    await flush();
    const d = src.frame(view)!;
    expect(swapped).toEqual([next]);
    expect(d.pyramid).toBe('k2');
    expect(d.tiles.length).toBe(old.tiles.length);
    expect(src.pending).toBe(null);
    next.dispose();
    src.dispose();
  });

  it('draws the estimate until the tiles of the whole pyramid replace it', async () => {
    let complete = false;
    let held: (() => void) | null = null;
    const src = new HeatTileSource(
      {
        query: async () => (complete ? info : { ...info, complete: false, estimateLevels: 4 }),
        read: async (_k, ids): Promise<TileBatch> => {
          // The whole pyramid's tiles held back until let go.
          if (complete) await new Promise<void>((r) => (held = r));
          return { tiles: ids.map((id) => ({ id, bytes: tileBytes(tileOf(id).level, tileOf(id).x, tileOf(id).y, !complete), estimate: !complete })), empty: [], pending: [], deferred: [] };
        },
      },
      { sx: 1, sz: 1, ground: 0 },
      { bytesPerSecond: 1e9 },
    );
    src.start();
    await flush();
    const vp = new Float32Array([0.0009, 0, 0, 0, 0, 0, -0.0001, 0, 0, 0.0009, 0, 0, 0, 0, 0.5, 1]);
    const view = { viewProj: vp, cameraPos: new Float32Array([0, 5000, 0]), perspective: false, pxPerUnit: 4, cellPx: 0, maxTiles: 0 };
    src.frame(view);
    await flush();
    await flush();
    const est = src.frame(view)!;
    expect(est.tiles.length).toBeGreaterThan(0);
    expect(est.tiles.every((t) => t.estimate)).toBe(true);
    complete = true;
    await new Promise((r) => setTimeout(r, 200));
    // Whole now, its tiles not here yet: the estimate still drawn, never a hole.
    const meanwhile = src.frame(view)!;
    expect(src.info?.complete).toBe(true);
    expect(meanwhile.tiles.length).toBeGreaterThanOrEqual(est.tiles.length);
    await flush();
    expect(held).not.toBe(null);
    held!();
    await flush();
    await flush();
    const whole = src.frame(view)!;
    expect(whole.tiles.length).toBeGreaterThan(0);
    expect(whole.tiles.some((t) => !t.estimate)).toBe(true);
    src.dispose();
  });

  it("gives the + side's share of the rows from the root tile (the rate map's overall share with tiles alone)", async () => {
    const src = new HeatTileSource(
      {
        query: async () => info,
        read: async (_k, ids): Promise<TileBatch> => ({ tiles: ids.map((id) => ({ id, bytes: tileBytes(tileOf(id).level, tileOf(id).x, tileOf(id).y), estimate: false })), empty: [], pending: [], deferred: [] }),
      },
      { sx: 1, sz: 1, ground: 0 },
      { bytesPerSecond: 1e9 },
    );
    src.start();
    await flush();
    expect(src.sideShare(Int8Array.from([1, -1]))).toBe(null);
    const vp = new Float32Array([0.0009, 0, 0, 0, 0, 0, -0.0001, 0, 0, 0.0009, 0, 0, 0, 0, 0.5, 1]);
    src.frame({ viewProj: vp, cameraPos: new Float32Array([0, 5000, 0]), perspective: false, pxPerUnit: 4, cellPx: 0, maxTiles: 0 });
    await flush();
    await flush();
    // The shared vector: channel 0 holds 3 + 70000 rows, channel 1 holds 4.
    expect(src.sideShare(Int8Array.from([1, -1]))).toBeCloseTo(70003 / 70007, 9);
    expect(src.sideShare(Int8Array.from([-1, 1]))).toBeCloseTo(4 / 70007, 9);
    expect(src.sideShare(Int8Array.from([1, 0]))).toBe(1);
    src.dispose();
  });
});
