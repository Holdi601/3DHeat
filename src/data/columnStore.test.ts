import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';

vi.mock('./native/core', () => ({ coreEndpoint: async () => ({}) }));
vi.mock('./native/build', () => ({
  readOnDemand: async (_: unknown, handle: number, name: string): Promise<AttributeColumn> => {
    const data = new Float32Array(1000);
    holdShared(handle, data.buffer);
    return { name, kind: 'number', data, min: 0, max: 1 } as AttributeColumn;
  },
}));

import { ensureColumns, installColumnDemand, keepRead, useColumnStore, type ColumnHost } from './columnStore';
import { columnsPending, columnsRead } from './columnWant';
import { filterIsActive } from '../render/filterTables';
import { holdShared, mappedBytes, releaseOwned } from './native/shared';

let handle = 7;
/** The last store's demand, undone after each test even where it failed half way. */
let undoLast = () => {};
const KEEP = keepRead.bytes;

/** A core-built load of 1,000 rows with `later` left in its files, shown in a store of its own. */
function shown(later: string[]) {
  const dataset = {
    count: 1000,
    px: new Float32Array(1000),
    pz: new Float32Array(1000),
    time: null,
    attrs: [],
    native: { handle: ++handle, onDemand: later.map((name) => ({ name, kind: 'number' })) },
  } as unknown as Dataset;
  const subs = new Set<() => void>();
  const set = (p: object) => {
    s = { ...s, ...p };
    for (const f of subs) f();
  };
  let s = { dataset: null as Dataset | null, filters: [] as unknown[], split: { kind: 'teams' }, heat: { weightBy: null }, lines: { column: null }, budgets: { ram: 1e12 }, setFilters: (filters: unknown[]) => (told.push(filters), set({ filters })) };
  const told: unknown[][] = [];
  const store = { getState: () => s, subscribe: (f: () => void) => (subs.add(f), () => subs.delete(f)) } as unknown as ColumnHost & { subscribe: (f: () => void) => () => void };
  const undo = installColumnDemand(store);
  undoLast = undo;
  set({ dataset });
  return { dataset, set, undo, told, state: () => s };
}

/**
 * Asks as a reader does, then waits for the reads that started (no clock: the first read imports the core's module,
 * which took longer than a hundred timer turns on a busy machine).
 */
async function read(names: readonly string[]): Promise<void> {
  if (!columnsPending(names)) return;
  await ensureColumns(names);
  expect(columnsPending(names), `${names} arrived`).toBe(false);
}

afterEach(() => {
  undoLast();
  keepRead.bytes = KEEP;
  releaseOwned(handle, () => {});
});

describe('columns read once go back to the files', () => {
  const HITS = ['hitLocalX', 'turretYaw'], AIM = ['turretYaw', 'viewYaw'];

  it('a load that fills the page: each once its last reader is through, its memory with it', async () => {
    keepRead.bytes = 0;
    const { dataset, undo } = shown(['hitLocalX', 'turretYaw', 'viewYaw']);
    await Promise.all([read(HITS), read(AIM)]);
    expect(dataset.attrs.map((a) => a.name).sort()).toEqual(['hitLocalX', 'turretYaw', 'viewYaw']);
    expect(mappedBytes()).toBe(3 * 4000);
    columnsRead(HITS);
    await Promise.resolve();
    // The turrets' aim still reads their angle.
    expect(dataset.attrs.map((a) => a.name).sort()).toEqual(['turretYaw', 'viewYaw']);
    columnsRead(AIM);
    await Promise.resolve();
    expect(dataset.attrs).toEqual([]);
    expect(mappedBytes()).toBe(0);
    // Asked for again they come again.
    await read(['viewYaw']);
    expect(dataset.attrs.map((a) => a.name)).toEqual(['viewYaw']);
    undo();
  });

  it('never one the view filters by', async () => {
    keepRead.bytes = 0;
    const { dataset, set, undo } = shown(['hitLocalX', 'turretYaw']);
    await read(HITS);
    set({ filters: [{ kind: 'range', column: 'hitLocalX' }] });
    columnsRead(HITS);
    await Promise.resolve();
    expect(dataset.attrs.map((a) => a.name)).toEqual(['hitLocalX']);
    undo();
  });

  it('a load with room keeps them', async () => {
    const { dataset, undo } = shown(['hitLocalX', 'turretYaw']);
    await read(HITS);
    columnsRead(HITS);
    await Promise.resolve();
    expect(dataset.attrs).toHaveLength(2);
    expect(useColumnStore.getState().entries.turretYaw.state).toBe('resident');
    undo();
  });
});

/** Longer than arrivals are gathered. */
const settled = () => new Promise((r) => setTimeout(r, 60));
const speed = (over: object = {}) => ({ kind: 'range', column: 'speed', min: 0, max: 1, ...over });

describe('who is told that a column is here', () => {
  it('nobody, for columns no setting reads', async () => {
    const { set, undo, told, dataset } = shown(['a', 'b', 'c']);
    set({ filters: [{ kind: 'teams', allowed: [0] }] });
    await ensureColumns(['a', 'b', 'c']);
    await settled();
    expect(dataset.attrs).toHaveLength(3);
    expect(told).toHaveLength(0);
    undo();
  });

  it('the view, once, for a filter, a split, a weight or a line set before its column was there', async () => {
    for (const over of [{ filters: [speed()] }, { split: { kind: 'range', column: 'speed', positive: [0, 1], negative: [1, 2] } }, { heat: { weightBy: 'speed' } }, { lines: { column: 'speed' } }]) {
      const { set, undo, told, dataset, state } = shown(['speed', 'other']);
      const before = state().filters;
      // Setting it asks for the column.
      set(over);
      await ensureColumns(['speed']);
      await settled();
      expect(dataset.attrs.map((a) => a.name)).toEqual(['speed']);
      expect(told, JSON.stringify(over)).toHaveLength(1);
      // The same filters in a new list.
      expect(told[0]).toEqual('filters' in over ? over.filters : before);
      expect(told[0]).not.toBe('filters' in over ? over.filters : before);
      undo();
    }
  });

  it('once for several that come together, used and unused', async () => {
    const { set, undo, told } = shown(['speed', 'height', 'other']);
    set({ filters: [speed(), speed({ column: 'height' })] });
    await ensureColumns(['speed', 'height', 'other']);
    await settled();
    expect(told).toHaveLength(1);
    undo();
  });

  it('nobody again for a filter set on a column already here: it applies at once', async () => {
    const { set, undo, told, dataset } = shown(['speed']);
    await ensureColumns(['speed']);
    await settled();
    set({ filters: [speed()] });
    await settled();
    expect(told).toHaveLength(0);
    expect(filterIsActive(dataset, speed({ max: 0.5 }) as never)).toBe(true);
    undo();
  });

  it('a filter waits for its column and applies once it is here', async () => {
    const { set, undo, dataset } = shown(['speed']);
    const f = speed({ max: 0.5 }) as never;
    set({ filters: [f] });
    expect(filterIsActive(dataset, f)).toBe(false);
    await ensureColumns(['speed']);
    expect(filterIsActive(dataset, f)).toBe(true);
    undo();
  });
});
