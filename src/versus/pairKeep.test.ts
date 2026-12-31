import { expect, it, vi } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';

vi.mock('./pairRun', async (of) => {
  const m = await of<typeof import('./pairRun')>();
  // No worker here: the same pass on this thread.
  return { ...m, runPair: async (ds: Dataset, p: ReturnType<typeof m.preparePair>) => {
    const st = m.pairState(p.job);
    const { chunkAt } = await import('./run');
    return m.pairCodes(st, chunkAt(ds, p.p, 0, ds.count).chunk);
  } };
});

import { useStore } from '../state/store';
import { setColumnAsk } from '../data/columnWant';
import { useColumnStore } from '../data/columnStore';
import { pairOf, pairRecipe, pairSplit } from './pair';
import { usePair } from './pairKeep';

// Ordinary measures stay in the files until something needs them: a saved picture of "damage over 50" against "under"
// said there was no such column.
// The module it loads on first use takes seconds on a busy PC.
it('two groups by a column that still waits in the files are worked out once it is here', async () => {
  const f = (v: number[]) => Float32Array.from(v);
  const ds = {
    id: 'k', name: 'k', count: 3, px: f([1, 2, 3]), py: f([0, 0, 0]), pz: f([0, 0, 0]), time: null, epochMs: null, lifetime: null, personId: null, teamId: null, teamLabels: [], personLabels: [],
    sessionId: null, sessionLabels: [], attrs: [], warnings: [], bounds: { minX: 0, minY: 0, minZ: 0, maxX: 3, maxY: 1, maxZ: 1 }, timeRange: [0, 1], timeSorted: true, teamSizes: new Uint32Array(0),
  } as unknown as Dataset;
  const asked: string[] = [];
  setColumnAsk((names) => {
    const waits = names.filter((n) => n.toLowerCase() === 'damage' && !ds.attrs.length);
    asked.push(...waits);
    return waits.length > 0;
  });
  const split = pairSplit(pairRecipe({ label: 'hard', filter: 'damage > 50' }, { label: 'soft', filter: 'damage <= 50' }, []));
  useStore.setState({ dataset: ds, mode: 'heat-difference', split });
  await vi.waitFor(() => expect(asked).toContain('damage'), 20_000);
  expect(usePair.getState().error).toBeNull();
  ds.attrs.push({ name: 'damage', kind: 'number', data: f([80, 20, 60]), min: 20, max: 80 } as AttributeColumn);
  useColumnStore.setState((c) => ({ version: c.version + 1 }));
  await vi.waitFor(() => expect(pairOf(ds, split.column)?.codes).toEqual(Uint8Array.from([1, 2, 1])), 20_000);
  expect(usePair.getState()).toEqual({ progress: null, error: null });
  setColumnAsk(null);
}, 45_000);
