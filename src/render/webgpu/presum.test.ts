import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SAMPLE_BLOCK } from '../types';
import {
  PRESUM_WGSL,
  cellBytes,
  cellEdge,
  chooseLevel,
  gridBits,
  groupBits,
  heldRadius,
  laneBits,
  leafRows,
  leavesFor,
  specExtraBytes,
  specServes,
  splitWindow,
  valueScale,
  type PresumView,
} from './presum';
import { PRESUM_WEB_BYTES, edgePlan } from './presumGpu';

// The same cases as presum.rs's tests: the browser's sums follow the desktop's rules.
describe('pre-summed heat helpers', () => {
  it('make cells about cubes within the key', () => {
    const b = gridBits([5000, 320, 5000], 12, 29);
    expect(b[0] + b[1] + b[2]).toBe(29);
    expect(b).toEqual([10, 8, 11]);
    expect(gridBits([1000, 0, 1000], 12, 31)).toEqual([12, 0, 12]);
    expect(gridBits([10, 10, 10], 10, 31)).toEqual([10, 10, 10]);
    expect(gridBits([10, 10, 10], 12, 30)).toEqual([10, 10, 10]);
  });

  it('fit groups in six bits and lanes in ten', () => {
    expect([groupBits(0), groupBits(1), groupBits(2), groupBits(63), groupBits(64)]).toEqual([0, 1, 2, 6, null]);
    expect([laneBits(0), laneBits(1), laneBits(2), laneBits(1023), laneBits(1024)]).toEqual([1, 1, 2, 10, null]);
  });

  it('scale values to a power of two at most 2^30 steps', () => {
    for (const m of [1e-6, 0.37, 1, 3, 1000, 7.5e9]) {
      const s = valueScale(m)!;
      expect(m * s).toBeLessThanOrEqual(2 ** 30);
      expect(m * s).toBeGreaterThan(2 ** 29);
      expect(Number.isInteger(Math.log2(s))).toBe(true);
    }
    expect(valueScale(0)).toBe(1);
    expect(valueScale(Infinity)).toBeNull();
    expect(valueScale(NaN)).toBeNull();
  });

  it('size leaves by the cells, never the rows', () => {
    expect(leavesFor(2_000_000, 2 ** 30, 0)).toBe(32);
    expect(leavesFor(4_250_000, 2 ** 30, 0)).toBe(16);
    expect(leavesFor(20_000_000, 2 ** 30, 0)).toBe(2);
    expect(leavesFor(200_000_000, 2 ** 30, 0)).toBe(1);
    expect([leavesFor(6_500_000, 2 ** 30, 0), leavesFor(6_500_000, 2 ** 30, 12)]).toEqual([16, 8]);
    expect([cellBytes(32), cellBytes(1)]).toEqual([140, 16]);
    expect(leafRows(400_000_000, 32) % SAMPLE_BLOCK).toBe(0);
    expect(leafRows(400_000_000, 32) * 32).toBeGreaterThanOrEqual(400_000_000);
  });

  it('serve frames that need no more than was summed', () => {
    const plain = { lane: '', weight: '' };
    const lane = { lane: 'weapon', weight: '' };
    const value = { lane: '', weight: 'damage' };
    expect(specServes(lane, plain) && specServes(lane, lane)).toBe(true);
    expect(specServes(plain, lane)).toBe(false);
    expect(specServes(lane, { lane: 'map', weight: '' })).toBe(false);
    expect(specServes(plain, value) || specServes(value, plain)).toBe(false);
    expect(specServes(value, value)).toBe(true);
    expect([specExtraBytes(plain), specExtraBytes(lane), specExtraBytes(value)]).toEqual([0, 8, 4]);
  });

  it('split a window into whole leaves and the rows it cuts', () => {
    const B = SAMPLE_BLOCK;
    const total = 1000 * B;
    const lr = leafRows(total, 10);
    expect(lr).toBe(100 * B);
    expect(splitWindow(0, total, lr, 10, total)).toEqual({ a: 0, b: 10, edges: [] });
    expect(splitWindow(0, 350 * B, lr, 10, total)).toEqual({ a: 0, b: 3, edges: [[300 * B, 350 * B]] });
    expect(splitWindow(120 * B, 180 * B, lr, 10, total)).toBeNull();
    const w = splitWindow(150 * B + 7, 720 * B + 3, lr, 10, total)!;
    expect(w).toEqual({ a: 2, b: 7, edges: [[150 * B + 7, 200 * B], [700 * B, 720 * B + 3]] });
    const short = 1000 * B - 5;
    expect(splitWindow(0, short, lr, 10, short)).toEqual({ a: 0, b: 10, edges: [] });
  });

  it('keep the plan blocks that touch a window edge, their rows narrowed', () => {
    const B = SAMPLE_BLOCK;
    const chunk = 8 * B;
    const starts = Uint32Array.from({ length: 8 }, (_, b) => b * B);
    const plan = [
      { chunk: 0, blockStarts: starts.slice(3), blockCount: 5, minRow: 3 * B, maxRow: chunk },
      { chunk: 1, blockStarts: starts, blockCount: 8, minRow: 0, maxRow: chunk },
    ];
    const edges: [number, number][] = [
      [3 * B + B / 2, 6 * B],
      [10 * B, 11 * B + B / 4],
    ];
    const out = edgePlan(plan, (c) => c * chunk, edges);
    expect(out.map((e) => [e.chunk, e.minRow, e.maxRow, [...e.blockStarts]])).toEqual([
      [0, 3 * B + B / 2, 6 * B, [3 * B, 4 * B, 5 * B]],
      [1, 2 * B, 3 * B + B / 4, [2 * B, 3 * B]],
    ]);
    expect(out.every((e) => e.blockCount === e.blockStarts.length)).toBe(true);
  });

  it('pick the level by the sprite, with a band against flipping', () => {
    const edges = Array.from({ length: 8 }, (_, k) => 1.2 * 2 ** k);
    expect(chooseLevel(edges, 40, 0.125, null)).toBe(2);
    expect(chooseLevel(edges, 400, 0.125, null)).toBe(5);
    expect(chooseLevel(edges, 5, 0.125, null)).toBeNull();
    expect(chooseLevel(edges, 37, 0.125, 2)).toBe(2);
    expect(chooseLevel(edges, 37, 0.125, null)).toBe(1);
    expect(chooseLevel(edges, 40, 0.125, 1)).toBe(1);
    expect(chooseLevel(edges, 60, 0.125, 1)).toBe(2);
  });

  it('hold cells against the radius on screen', () => {
    const v: PresumView = { perspective: true, proj5: 1.5, heatW: 1000, heatH: 600, maxPx: 24, radius: 30, camera: [0, 3000, 0], ground: false };
    const lo = [-2500, 0, -2500];
    const hi = [2500, 320, 2500];
    expect(heldRadius(v, lo, hi)).toBe(30);
    const r = heldRadius({ ...v, camera: [0, 400, 0] }, lo, hi)!;
    expect(r).toBeLessThan(30);
    expect(r).toBeGreaterThan(1);
    expect(heldRadius({ ...v, camera: [0, 100, 0] }, lo, hi)).toBeNull();
    expect(heldRadius({ ...v, camera: [0, 100, 0], ground: true }, lo, hi)).not.toBeNull();
    expect(heldRadius({ ...v, perspective: false, proj5: 2 / 5000 }, [0, 0, 0], [1, 1, 1])).toBe(30);
    expect(heldRadius({ ...v, perspective: false, proj5: 2 / 200 }, [0, 0, 0], [1, 1, 1])).toBeCloseTo(24 / ((2 / 200) * 300), 4);
    expect(cellEdge([5000, 320, 5000], [11, 0, 10], true)).toBe(5000 / 1024);
    expect(cellEdge([5000, 320, 5000], [11, 0, 10], false)).toBe(320);
  });

  it('keep every entry point within eight storage buffers', () => {
    // WebGPU's default maxStorageBuffersPerShaderStage: the browser builds the sums on any adapter.
    const storage = new Map<number, string>();
    for (const m of PRESUM_WGSL.matchAll(/@binding\((\d+)\) var<storage[^>]*> (\w+)/g)) storage.set(Number(m[1]), m[2]);
    const fns = new Map<string, string>();
    for (const m of PRESUM_WGSL.matchAll(/fn (\w+)\([^)]*\)[^{]*\{([\s\S]*?)\n\}/g)) fns.set(m[1], m[2]);
    const uses = (name: string, seen = new Set<string>()): Set<string> => {
      const out = new Set<string>();
      if (seen.has(name)) return out;
      seen.add(name);
      const body = fns.get(name) ?? '';
      for (const v of storage.values()) if (new RegExp(`\\b${v}\\b`).test(body)) out.add(v);
      for (const f of fns.keys()) if (f !== name && new RegExp(`\\b${f}\\(`).test(body)) for (const v of uses(f, seen)) out.add(v);
      return out;
    };
    for (const entry of ['csKeys', 'csCompact', 'csAccumRows', 'csAccumCells', 'csFinish', 'csWeights']) {
      expect(fns.has(entry), entry).toBe(true);
      expect(uses(entry).size, `${entry}: ${[...uses(entry)].join(', ')}`).toBeLessThanOrEqual(8);
    }
  });

  // The browser's first build with these sums (2026-12-14): the finish pass bound one placeholder to three
  // written bindings, WebGPU refused the dispatch, and with it the frame's whole command buffer.
  it('never bind one buffer to two written bindings of a dispatch', () => {
    const written = new Set<number>();
    for (const m of PRESUM_WGSL.matchAll(/@binding\((\d+)\) var<storage, read_write>/g)) written.add(Number(m[1]));
    const src = readFileSync(new URL('./presumGpu.ts', import.meta.url), 'utf8');
    const calls = [...src.matchAll(/this\.run\(encoder, [^\[]*(\[\[[\s\S]*?\]\])/g)].map((m) => m[1]);
    expect(calls.length).toBeGreaterThanOrEqual(6);
    for (const c of calls) {
      const seen = new Map<string, number>();
      for (const e of c.matchAll(/\[(\d+), ([^\]]+)\]/g)) {
        if (!written.has(Number(e[1]))) continue;
        const buf = e[2].trim();
        expect(seen.get(buf), `${buf} at ${seen.get(buf)} and ${e[1]}`).toBeUndefined();
        seen.set(buf, Number(e[1]));
      }
    }
  });
});

describe('the sums\' room', () => {
  it('a browser keeps 256 MiB; the app\'s viewport takes the card\'s account\'s room, not 1 GiB', () => {
    expect(PRESUM_WEB_BYTES).toBe(256 * 1024 * 1024);
    const rs = readFileSync(new URL('../../../native/crates/viewport/src/renderer.rs', import.meta.url), 'utf8');
    const ps = readFileSync(new URL('../../../native/crates/viewport/src/presum.rs', import.meta.url), 'utf8');
    // Points and lines both ask the account (`sums_room`), the fixed GiB only without a budget.
    expect(rs.match(/self\.sums_room\(self\.(line_)?presum\.held\)/g)?.length).toBe(2);
    expect(ps).toMatch(/let budget = sums_budget\(room, self\.peak, self\.budgeted,/);
    expect(ps).toMatch(/if budgeted \{ u64::MAX \} else \{ PRESUM_BYTES \}/);
  });
});
