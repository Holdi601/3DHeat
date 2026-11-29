import { describe, expect, it } from 'vitest';
import { appSlices } from './viewSlices';
import { useStore } from '../state/store';

describe('the cut slice', () => {
  const slice = appSlices(() => null).find((s) => s.key === 'cut')!;
  const camera = (projection: 'orthographic' | 'perspective', depth: number, slab = 0) =>
    useStore.getState().patchCamera({ projection, cut: { depth, slab } });

  it("carries the host's cut to a member in a parallel view", () => {
    camera('orthographic', 0);
    slice.apply({ depth: 42, slab: 8 });
    expect(useStore.getState().camera.cut).toEqual({ depth: 42, slab: 8 });
    expect(slice.capture()).toEqual({ depth: 42, slab: 8 });
  });

  it('a member in 3D keeps it for later, and leaving the parallel view is not sent as "no cut"', () => {
    camera('orthographic', 12, 0);
    expect(slice.capture()).toEqual({ depth: 12, slab: 0 });
    // Leaving the parallel view ends this viewer's cut: what it shares stays the last one.
    camera('perspective', 0, 0);
    expect(slice.capture()).toEqual({ depth: 12, slab: 0 });
    slice.apply({ depth: 30, slab: 0 });
    expect(useStore.getState().camera.cut).toEqual({ depth: 0, slab: 0 });
    expect(slice.capture()).toEqual({ depth: 30, slab: 0 });
  });

  it('refuses what is not a cut', () => {
    camera('orthographic', 5, 0);
    slice.apply({ depth: -1, slab: 0 });
    slice.apply({ depth: 'x', slab: 0 });
    expect(useStore.getState().camera.cut).toEqual({ depth: 5, slab: 0 });
  });
});
