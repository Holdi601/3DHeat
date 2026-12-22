/**
 * A host alone in its room reads the first rows' needs only; every row's are worked out (a slice a frame) once a
 * member is in. A host on its own read 18 million rows again whenever a model pack came while a match played.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Dataset } from '../state/types';
import { inFramesPending, sliceBudget } from '../data/slices';
import { modelNeedsOf } from './neededModels';
import { othersInRoom } from './room';

function big(n: number): Dataset {
  const cats = ['t_80ud', 'm1a2'];
  return {
    attrs: [{ name: 'vehicle', kind: 'category', data: Uint32Array.from({ length: n }, (_, i) => i % 2), min: 0, max: 1, categories: cats }],
    count: n,
    teamLabels: [],
    personId: Uint32Array.from({ length: n }, (_, i) => i % 2),
    personLabels: ['a', 'b'],
  } as unknown as Dataset;
}

const budget = sliceBudget.ms;
afterEach(() => {
  sliceBudget.ms = budget;
  vi.unstubAllGlobals();
});

describe('a host alone in its room', () => {
  it('reads no more than the first rows until someone else is in', () => {
    // A view that draws: work goes a slice a frame (no frame comes here, so the job stays queued).
    sliceBudget.ms = 4;
    vi.stubGlobal('requestAnimationFrame', () => 0);
    const d = big(30_000);
    const before = inFramesPending();
    modelNeedsOf(d, false);
    modelNeedsOf(d, false);
    expect(inFramesPending()).toBe(before);
    modelNeedsOf(d);
    expect(inFramesPending()).toBe(before + 1);
    // Asked again: not queued twice.
    modelNeedsOf(d);
    expect(inFramesPending()).toBe(before + 1);
  });

  it('knows when others are in', () => {
    expect(othersInRoom([{ id: 1, connected: true }], 1)).toBe(false);
    expect(othersInRoom([{ id: 1, connected: true }, { id: 2, connected: false }], 1)).toBe(false);
    expect(othersInRoom([{ id: 1, connected: true }, { id: 2, connected: true }], 1)).toBe(true);
  });
});
