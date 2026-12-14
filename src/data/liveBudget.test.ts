import { describe, expect, it } from 'vitest';
import type { HostMemory } from './hostMemory';
import {
  checkFit,
  coreFootprint,
  corePageRows,
  detectBudgets,
  estimateFootprint,
  gpuReading,
  MAX_TAB_ARRAY_BYTES,
  NATIVE_PAGE_ROWS,
  nativePageRowsFor,
  setHeldProvider,
  VRAM_HEADROOM_MIN,
} from './memory';
import { emptyColumnMapping } from '../state/types';
import { effectiveGpuBudget } from '../render/budget';
import { leastUsedChunk } from '../render/evict';
import { useStore } from '../state/store';

const GiB = 1024 ** 3;

/** The app's reading of a 16 GiB card on a 64 GiB machine, as `host_memory` gives it. */
const app = (over: Partial<HostMemory> = {}): HostMemory => ({
  totalBytes: 64 * GiB,
  freeBytes: 40 * GiB,
  cpus: 32,
  platform: 'windows',
  vramBytes: 16 * GiB,
  vramSource: 'DXGI budget, GPU memory counters',
  vramBudgetBytes: 15.5 * GiB,
  vramUsedBytes: 4 * GiB,
  vramOwnBytes: 0,
  ...over,
});

describe('the live GPU budget', () => {
  it('is the card less what other programs hold and the headroom, not a share of it', () => {
    const r = gpuReading(app())!;
    expect(r.others).toBe(4 * GiB);
    expect(r.headroom).toBe(VRAM_HEADROOM_MIN);
    // 16 - 4 others - 1 headroom, under the OS's 15.5.
    expect(r.rows).toBeCloseTo(11 * GiB, -6);
    expect(r.live).toBe(true);
  });

  it('never above the OS budget for one process', () => {
    const r = gpuReading(app({ vramUsedBytes: 0 }))!;
    expect(r.rows).toBeCloseTo(14.5 * GiB, -6);
  });

  it('does not count its own rows as taken, so uploading them does not lower it', () => {
    // 6 GiB of rows and 0.5 GiB of level on the card, all of it this app's.
    const held = { gpuRows: 6 * GiB, gpuOther: 0.5 * GiB, ram: 0 };
    const before = gpuReading(app(), { gpuRows: 0, gpuOther: 0.5 * GiB, ram: 0 })!;
    const after = gpuReading(app({ vramUsedBytes: 10.7 * GiB, vramOwnBytes: 6.7 * GiB }), held)!;
    expect(after.rows).toBeCloseTo(before.rows, -6);
    // Nor what its own processes hold beyond that (a pool, a chunk given back but not yet freed): no chain of evictions.
    const pooled = gpuReading(app({ vramUsedBytes: 12.7 * GiB, vramOwnBytes: 8.7 * GiB }), { gpuRows: 4 * GiB, gpuOther: 0.5 * GiB, ram: 0 })!;
    expect(pooled.rows).toBeCloseTo(before.rows, -6);
  });

  it('drops when another program takes memory', () => {
    const quiet = gpuReading(app())!;
    const busy = gpuReading(app({ vramUsedBytes: 9 * GiB }))!;
    expect(busy.rows).toBeCloseTo(quiet.rows - 5 * GiB, -6);
  });

  it('adds back what it holds to a budget that already leaves it out (Vulkan)', () => {
    const vk = app({ vramUsedBytes: null, vramOwnBytes: null, vramBudgetBytes: 8 * GiB, vramBudgetNet: true, vramSource: 'Vulkan memory budget' });
    const r = gpuReading(vk, { gpuRows: 3 * GiB, gpuOther: 0, ram: 0 })!;
    expect(r.rows).toBeCloseTo(10 * GiB, -6);
    // And never past the card.
    expect(gpuReading(vk, { gpuRows: 30 * GiB, gpuOther: 0, ram: 0 })!.rows).toBeCloseTo(15 * GiB, -6);
  });

  it('takes the card less the headroom when only its size is known, and does not cap a choice then', () => {
    const plain = app({ vramBudgetBytes: null, vramUsedBytes: null, vramOwnBytes: null });
    const r = gpuReading(plain)!;
    expect(r.rows).toBeCloseTo(15 * GiB, -6);
    expect(r.live).toBe(false);
    expect(detectBudgets(null, plain).gpuLive).toBeNull();
  });

  it('caps any choice, the user’s too, while it lasts', () => {
    expect(effectiveGpuBudget(14 * GiB, 15 * GiB, 6 * GiB)).toBe(6 * GiB);
    expect(effectiveGpuBudget(4 * GiB, 15 * GiB, 6 * GiB)).toBe(4 * GiB);
    expect(effectiveGpuBudget(14 * GiB, 15 * GiB, null)).toBe(14 * GiB);
  });
});

describe('a re-check of the machine', () => {
  it('moves a budget left at the detected figure, keeps one the user chose, and caps both', () => {
    const s = useStore.getState();
    s.setBudgets(detectBudgets(null, app()));
    expect(useStore.getState().budgets.gpu).toBeCloseTo(11 * GiB, -6);
    // Another program takes 5 GiB: the default follows.
    s.refreshBudgets(detectBudgets(null, app({ vramUsedBytes: 9 * GiB })));
    expect(useStore.getState().budgets.gpu).toBeCloseTo(6 * GiB, -6);
    expect(useStore.getState().budget.gpuBudgetLive).toBeCloseTo(6 * GiB, -6);
    // The user chooses 13 GiB; the program goes; the choice stays, the live figure caps it.
    s.setBudgets({ ...useStore.getState().budgets, gpu: 13 * GiB });
    s.refreshBudgets(detectBudgets(null, app()));
    const b = useStore.getState();
    expect(b.budgets.gpu).toBe(13 * GiB);
    expect(effectiveGpuBudget(b.budget.gpuBudgetBytes, b.budget.gpuBudgetMax, b.budget.gpuBudgetLive)).toBeCloseTo(11 * GiB, -6);
  });

  it('sets nothing when nothing moved', () => {
    const s = useStore.getState();
    s.setBudgets(detectBudgets(null, app()));
    const before = useStore.getState().budgets;
    s.refreshBudgets(detectBudgets(null, app({ freeBytes: 40 * GiB + 10 * 1024 ** 2 })));
    expect(useStore.getState().budgets).toBe(before);
  });
});

describe('the page rows of a core-built load', () => {
  it('follow free memory, after what the core needs', () => {
    const host = app({ freeBytes: 20 * GiB });
    // 400M rows: the core's 16 GB leave about 2 GB for the page; 500M nothing: the 10M floor.
    expect(nativePageRowsFor(host, 400_000_000, 200_000_000)).toBe(Math.floor((20 * GiB - 3.2 * GiB - 16e9) / 30));
    expect(nativePageRowsFor(host, 500_000_000, 200_000_000)).toBe(10_000_000);
    // 50M rows: 2 GB for the core, the rest for the page, up to the cap.
    expect(nativePageRowsFor(host, 50_000_000, 200_000_000)).toBe(200_000_000);
    // Every row within the cap: the page shares the core's columns, free memory does not thin it.
    expect(nativePageRowsFor(app({ freeBytes: 12 * GiB }), 100_000_000, 200_000_000)).toBe(200_000_000);
    expect(nativePageRowsFor(null, 100_000_000, 200_000_000)).toBe(200_000_000);
  });

  it('never thin a load the page can share whole (2026-12-14: 300M rows thinned took 45 B a row, shared 28)', () => {
    // 22 GiB free, 300M rows: the core's 12 GB fit; sharing every row adds nothing, a thinned copy would.
    const host = app({ freeBytes: 22 * GiB });
    expect(nativePageRowsFor(host, 300_000_000, NATIVE_PAGE_ROWS)).toBeGreaterThanOrEqual(300_000_000);
    // Past the tab's wall (12 GiB at 30 B a row: 429M rows) the copy is still thinned by free memory.
    expect(nativePageRowsFor(host, 500_000_000, NATIVE_PAGE_ROWS)).toBeLessThan(500_000_000);
  });

  it('count no page bytes for a page that shares every row', () => {
    const m = { ...emptyColumnMapping(), x: 'x', y: 'y', z: 'z', time: 'time', personId: 'player', teamId: 'team' };
    const fp = estimateFootprint(m, 300_000_000, 30);
    const b = detectBudgets(null, app({ freeBytes: 22 * GiB }));
    expect(coreFootprint(fp, b, { pageRows: 300_000_000 }).pageBytes).toBe(0);
    expect(coreFootprint(fp, b, { pageRows: 150_000_000 }).pageBytes).toBeGreaterThan(0);
  });
});

describe('a load the native core builds', () => {
  // The row-ceiling tables as a person maps them: positions, time, player, team, one kept column, seven on demand.
  const m = { ...emptyColumnMapping(), x: 'x', y: 'y', z: 'z', time: 'time', personId: 'player', teamId: 'team', extra: ['m0'], onDemand: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'] };
  const rows = 200_000_000;
  const files = 20;
  const fp = estimateFootprint(m, rows, files);
  const roomyGpu = (b: ReturnType<typeof detectBudgets>) => ({ ...b, gpu: 64 * GiB, gpuCeiling: 64 * GiB, gpuLive: null });

  it('takes its RAM budget from the machine, not the tab', () => {
    const b = detectBudgets(null, app());
    // 40 GiB free less the 3.2 GiB margin; the tab's wall holds the page's budget at 12 GiB.
    expect(b.ram).toBe(MAX_TAB_ARRAY_BYTES);
    expect(b.ramCore).toBeCloseTo(40 * GiB - 3.2 * GiB, -6);
    // No host, no machine reading: nothing for the core beyond the tab's figure.
    expect(detectBudgets(null).ramCore).toBeNull();
  });

  it('needs no stride where the machine holds every row, while the tab would need one', () => {
    const b = roomyGpu(detectBudgets(null, app()));
    const tab = checkFit(fp, b);
    expect(tab.verdict).toBe('too-big');
    expect(tab.suggestedStride).toBeGreaterThan(1);
    const core = checkFit(fp, b, { pageRows: corePageRows(m, rows, files, b.ram, app()) });
    expect(core.verdict).not.toBe('too-big');
    expect(core.suggestedStride).toBe(1);
  });

  it('keeps the page’s copy inside the tab, however wide the rows', () => {
    const wide = { ...m, extra: Array.from({ length: 60 }, (_, i) => `a${i}`) };
    const perRow = estimateFootprint(wide, 1, files).steadyPerRow;
    const pageRows = corePageRows(wide, rows, files, MAX_TAB_ARRAY_BYTES, app({ totalBytes: 512 * GiB, freeBytes: 500 * GiB }));
    expect(pageRows * perRow).toBeLessThanOrEqual(MAX_TAB_ARRAY_BYTES);
    expect(pageRows).toBeLessThan(NATIVE_PAGE_ROWS);
    // A narrow load: what the tab's arrays hold of it, no fixed row count (FB12-D1: hardware only).
    const narrow = corePageRows(m, rows, files, MAX_TAB_ARRAY_BYTES, app({ totalBytes: 512 * GiB, freeBytes: 500 * GiB }));
    expect(narrow).toBe(Math.floor(MAX_TAB_ARRAY_BYTES / Math.max(30, estimateFootprint(m, 1, files).steadyPerRow)));
    expect(narrow).toBeGreaterThan(200_000_000);
  });

  it('still strides where the machine runs out, and says so against the machine’s budget', () => {
    const tight = app({ freeBytes: 12 * GiB });
    const b = roomyGpu(detectBudgets(null, tight));
    const big = estimateFootprint(m, 1_000_000_000, files);
    const fit = checkFit(big, b, { pageRows: corePageRows(m, big.rows, files, b.ram, tight) });
    expect(fit.verdict).toBe('too-big');
    expect(fit.limitedBy).toBe('ram');
    expect(fit.suggestedStride).toBeGreaterThan(1);
    const strided = Math.floor(big.rows / fit.suggestedStride);
    const c = coreFootprint(estimateFootprint(m, strided, files), b, { pageRows: corePageRows(m, strided, files, b.ram, tight) });
    expect(c.coreBytes + c.pageBytes).toBeLessThanOrEqual(c.budget);
  });

  it('keeps the GPU budget binding', () => {
    const b = { ...detectBudgets(null, app()), gpu: 1 * GiB, gpuCeiling: 1 * GiB, gpuLive: null };
    const fit = checkFit(fp, b, { pageRows: NATIVE_PAGE_ROWS });
    expect(fit.limitedBy).toBe('gpu');
    expect(fit.suggestedStride).toBeGreaterThan(1);
  });

  it('respects a RAM budget the user set lower', () => {
    const b = roomyGpu(detectBudgets(null, app()));
    const low = { ...b, ram: 2 * GiB };
    expect(coreFootprint(fp, low, { pageRows: NATIVE_PAGE_ROWS }).budget).toBe(2 * GiB);
    expect(checkFit(fp, low, { pageRows: NATIVE_PAGE_ROWS }).verdict).toBe('too-big');
  });

  it('changes nothing in a browser: no machine reading, the tab’s check', () => {
    const b = roomyGpu({ ...detectBudgets(null), ram: 8 * GiB });
    expect(checkFit(fp, b, { pageRows: NATIVE_PAGE_ROWS })).toEqual(checkFit(fp, b));
  });
});

describe('the chunk given back first', () => {
  it('is the least recently drawn, the latest in time of a tie, and none twice', () => {
    const chunks = [
      { drawnFrame: 10, start: 0, evicted: false },
      { drawnFrame: 4, start: 100, evicted: false },
      { drawnFrame: 4, start: 200, evicted: false },
      { drawnFrame: 2, start: 300, evicted: true },
    ];
    expect(leastUsedChunk(chunks)).toBe(2);
    chunks[2].evicted = true;
    expect(leastUsedChunk(chunks)).toBe(1);
    chunks[1].evicted = true;
    chunks[0].evicted = true;
    expect(leastUsedChunk(chunks)).toBe(-1);
  });
});

describe('what is held', () => {
  it('comes from the provider the app registers, and nothing when none is', () => {
    setHeldProvider(() => ({ gpuRows: 2 * GiB, gpuOther: 0, ram: 0 }));
    try {
      const r = detectBudgets(null, app({ vramUsedBytes: 6 * GiB, vramOwnBytes: 2 * GiB }));
      expect(r.gpuMax).toBeCloseTo(11 * GiB, -6);
    } finally {
      setHeldProvider(null);
    }
  });
});
