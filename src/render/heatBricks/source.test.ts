import { describe, expect, it } from 'vitest';
import { brickKey, brickOf } from './brickFormat';
import type { CloudJob, CloudReply } from './cloudJobs';
import { bricksOver, brickRoom, HeatBrickSource, levelFor, MAX_BRICKS, type BrickInfo, type BrickTransport } from './source';
import type { WorldGrid } from '../worldHeat';

/**
 * An octree of leaf 1 over a cube of 1000: level 0 one brick of 100 rows, level 1 two of its eight children holding
 * them (60 and 40), the rest empty. The worker is stood in for: a decoded brick's rows are the ones listed here.
 */
const ROWS: Record<string, number> = { '0/0/0/0': 100, '1/0/0/0': 60, '1/1/1/0': 40 };

function setup() {
  const info: BrickInfo = { key: 'o1', x0: 0, y0: 0, z0: 0, size: 1000, leafLevel: 1, zCells: 128, complete: true, estimateLevels: 0, rowsCounted: 100, rowsTotal: 100, fraction: 1, how: 'full', error: '', span: [0, 1000, 0, 1000, 0, 1000] };
  const asked: string[][] = [];
  const transport: BrickTransport = {
    query: async () => info,
    read: async (_key, ids) => {
      asked.push(ids.map((id) => brickKey(...(Object.values(brickOf(id)) as [number, number, number, number]))));
      const bricks = ids.filter((id) => ROWS[keyOf(id)]).map((id) => ({ id, bytes: new Uint8Array(1) }));
      return { bricks, empty: ids.filter((id) => !ROWS[keyOf(id)]), pending: [], deferred: [] };
    },
  };
  const sums: string[][] = [];
  const runner = async (job: CloudJob): Promise<CloudReply> => {
    if (job.kind === 'decode') return { kind: 'decoded', seq: job.seq, heads: job.items.map((i) => ({ key: i.key, rows: ROWS[i.key] ?? 0, max: 1, estimate: false, ok: true })) };
    if (job.kind === 'drop') return { kind: 'dropped', seq: job.seq };
    sums.push([...job.keys].sort());
    return { kind: 'sums', seq: job.seq, sums: new Uint32Array(2), bricks: job.keys.length, rows: job.keys.reduce((a, k) => a + (ROWS[k] ?? 0), 0) };
  };
  const src = new HeatBrickSource(transport, { sx: 1, sz: 1, sv: 1 }, () => {}, runner);
  return { src, asked, sums };
}

function keyOf(id: bigint): string {
  const b = brickOf(id);
  return brickKey(b.level, b.x, b.y, b.z);
}

const grid = (cell: number): WorldGrid => ({ minX: 0, minZ: 0, cell, nx: 1, ny: 1, nz: 1, yEdges: Float32Array.of(0, cell), uniformY: true, projectDown: false });
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('heat brick source', () => {
  it('reads coarse first, then the children the camera wants; every row drawn once', async () => {
    const { src, asked, sums } = setup();
    src.start();
    await settle();
    const near = [100, 100, 100];
    let now = 0;
    const step = async (cam: number[], cell: number) => {
      for (let k = 0; k < 6; k++) {
        src.frame({ cameraPos: cam, grid: grid(cell), gridKey: `g${cell}`, scale: 1, now: (now += 1000) });
        await settle();
        await settle();
      }
    };
    await step(near, 1);
    // Level 0 first, then its eight children (two hold rows, six empty), then the children drawn instead of it.
    expect(asked[0]).toEqual(['0/0/0/0']);
    expect(asked[1].length).toBe(8);
    expect(sums[0]).toEqual(['0/0/0/0']);
    expect(sums[sums.length - 1]).toEqual(['1/0/0/0', '1/1/1/0']);
    expect(src.frame({ cameraPos: near, grid: grid(1), gridKey: 'g1', scale: 1, now: (now += 1000) })?.rows).toBe(100);
    expect(src.settled).toBe(true);
    // A grid too coarse for the children's cells: the parent alone, still every row.
    await step(near, 600);
    expect(sums[sums.length - 1]).toEqual(['0/0/0/0']);
    // Far away: the parent (the ring), no new reads.
    const reads = asked.length;
    await step([1e6, 0, 0], 1);
    expect(sums[sums.length - 1]).toEqual(['0/0/0/0']);
    expect(asked.length).toBe(reads);
    src.dispose();
  });

  it('reads no finer than the grid shows', () => {
    const info = { x0: 0, y0: 0, z0: 0, size: 64 * 16, leafLevel: 4 };
    expect([levelFor(info, 1, 16), levelFor(info, 1, 2), levelFor(info, 1, 1), levelFor(info, 1, 0.5)]).toEqual([0, 3, 4, 4]);
  });
});

describe('the bricks kept', () => {
  const GB = 1024 ** 3;
  const host = { totalBytes: 64 * GB, freeBytes: 40 * GB, cpus: 16, platform: 'win32', vramBytes: 16 * GB, vramSource: 't' };
  const held = { gpuRows: 0, gpuOther: 0, ram: 4 * GB };
  const order = (n: number, bytes: number) => Array.from({ length: n }, () => ({ bytes }));

  it('a browser keeps 6,000', () => {
    expect(MAX_BRICKS).toBe(6000);
    expect(brickRoom(0, host, held, false)).toBeNull();
    expect(bricksOver(20_000, 20_000 * 100_000, order(19_000, 100_000), null)).toBe(14_000);
    expect(bricksOver(6000, 1e12, order(6000, 1), null)).toBe(0);
  });

  it('the app keeps every brick its memory has room for: 20,000 of 100 kB in 2 GB all stay', () => {
    const room = brickRoom(2e9, host, held, true)!;
    // A quarter of free memory (the bricks counted as free), within the page's arrays' wall less the rows' columns.
    expect(room).toBeCloseTo(Math.min((40 * GB + 2e9) / 4, 12 * GB - 4 * GB), -3);
    expect(bricksOver(20_000, 2e9, order(19_000, 100_000), room)).toBe(0);
    // Past the room the farthest go until the rest fit, never under a browser's count.
    expect(bricksOver(20_000, room + 1e9, order(19_000, 100_000), room)).toBe(10_000);
    expect(bricksOver(20_000, 1e15, order(19_000, 100_000), room)).toBe(14_000);
    // The wall: a page whose columns fill it keeps a browser's count.
    expect(brickRoom(2e9, host, { ...held, ram: 12 * GB }, true)).toBe(0);
  });
});
