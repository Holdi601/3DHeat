/** How many model workers build a load's kinds side by side: the app takes the machine, a browser a quarter of it. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MODEL_WORKER_BYTES, MODEL_WORKERS_ARRAY_ROOM, modelWorkerCount } from './store';

describe('the model workers', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('are every core but two in the app, as many as a quarter of the free memory and the page array room hold', () => {
    // A page and its workers share one wall of array memory, whatever the machine has: 14 workers at 43 War Thunder
    // battles met it (2026-12-22).
    const room = Math.floor(MODEL_WORKERS_ARRAY_ROOM / MODEL_WORKER_BYTES);
    expect(modelWorkerCount({ app: true, cores: 32, freeBytes: 40e9 })).toBe(room);
    expect(modelWorkerCount({ app: true, cores: 4, freeBytes: 40e9 })).toBe(2);
    // Little memory free: fewer, at least one.
    expect(modelWorkerCount({ app: true, cores: 32, freeBytes: 8 * MODEL_WORKER_BYTES })).toBe(2);
    expect(modelWorkerCount({ app: true, cores: 32, freeBytes: 1e8 })).toBe(1);
    // No reading of the memory: the cores alone.
    expect(modelWorkerCount({ app: true, cores: 12, freeBytes: null })).toBe(Math.min(10, room));
    expect(modelWorkerCount({ app: true, cores: 2, freeBytes: null })).toBe(1);
  });

  it('are a quarter of the cores in a browser, 1 to 4', () => {
    expect(modelWorkerCount({ app: false, cores: 32 })).toBe(4);
    expect(modelWorkerCount({ app: false, cores: 8 })).toBe(2);
    expect(modelWorkerCount({ app: false, cores: 2 })).toBe(1);
  });

  it('are as many as a probe asks for', () => {
    vi.stubGlobal('localStorage', { getItem: () => '1' });
    expect(modelWorkerCount({ app: true, cores: 32, freeBytes: 40e9 })).toBe(1);
  });
});
