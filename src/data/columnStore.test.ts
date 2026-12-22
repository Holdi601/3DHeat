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
  let s = { dataset: null as Dataset | null, filters: [] as unknown[], split: { kind: 'teams' }, heat: { weightBy: null }, lines: { column: null }, budgets: { ram: 1e12 }, setFilters: () => {} };
  const store = { getState: () => s, subscribe: (f: () => void) => (subs.add(f), () => subs.delete(f)) } as unknown as ColumnHost & { subscribe: (f: () => void) => () => void };
  const set = (p: object) => {
    s = { ...s, ...p };
    for (const f of subs) f();
  };
  const undo = installColumnDemand(store);
  undoLast = undo;
  set({ dataset });
  return { dataset, set, undo };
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
