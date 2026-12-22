/**
 * The ground check's state lets the dataset before go as soon as another is loaded in its place, even while the
 * new one's check is still running (or never finishes): CI's unload check found the first match held through it.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Dataset } from '../state/types';
import type { Level } from '../render/level';

// The new dataset's check never finishes here: only what is said before it may count.
vi.mock('./slices', async (orig) => ({ ...(await orig<typeof import('./slices')>()), inFrames: () => new Promise(() => {}) }));

const { installGroundFit, useGroundFit } = await import('./groundFitRun');

const bounds = { minX: 0, maxX: 10, minY: 0, maxY: 2, minZ: 0, maxZ: 10 };
const dataset = (name: string): Dataset =>
  ({ name, count: 4, bounds, attrs: [], personLabels: [], teamLabels: [], warnings: [], py: new Float32Array(4) }) as unknown as Dataset;
const plain = { kind: 'plane', name: 'flat' } as unknown as Level;
const model = { kind: 'model', name: 'rooms', vertices: new Float32Array(9), indices: new Uint32Array(3) } as unknown as Level;

function host(dataset: Dataset | null, level: Level | null) {
  let s = { dataset, level };
  const fns = new Set<() => void>();
  return {
    getState: () => s,
    setState: (p: { dataset: Dataset }) => {
      s = { ...s, ...p };
      fns.forEach((f) => f());
    },
    put: (p: Partial<typeof s>) => {
      s = { ...s, ...p };
      fns.forEach((f) => f());
    },
    subscribe: (fn: () => void) => (fns.add(fn), () => fns.delete(fn)),
  };
}

describe('ground check state', () => {
  it('says the new dataset at once, not the one it replaced', () => {
    const first = dataset('first');
    const store = host(first, plain);
    const stop = installGroundFit(store);
    expect(useGroundFit.getState().dataset).toBe(first);
    const second = dataset('second');
    store.put({ dataset: second, level: model });
    expect(useGroundFit.getState().dataset).toBe(second);
    expect(useGroundFit.getState().checks).toEqual([]);
    stop();
  });
});
