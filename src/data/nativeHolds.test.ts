import { describe, expect, it } from 'vitest';
import { NativeHolds, heldHandle } from './loader';
import { deriveFrom } from '../state/lineage';
import type { Dataset } from '../state/types';

// FB12-R2: each core-built load kept the dataset before it in the app's memory for good.
describe('NativeHolds', () => {
  it('gives back the dataset the view leaves, even when the next was built before the switch', () => {
    const h = new NativeHolds<string>();
    h.ingested(1, 'core');
    expect(h.shown(null, 1)).toEqual([]);
    // B is built (held) before the view switches to it: A must still go back.
    h.ingested(2, 'core');
    expect(h.shown(1, 2)).toEqual([{ handle: 1, core: 'core' }]);
    h.ingested(3, 'core');
    expect(h.shown(2, 3)).toEqual([{ handle: 2, core: 'core' }]);
    expect(h.shown(3, null)).toEqual([{ handle: 3, core: 'core' }]);
    expect(h.size).toBe(0);
  });

  it('keeps a dataset built but not shown yet, and gives back a discarded one', () => {
    const h = new NativeHolds<string>();
    h.ingested(1, 'c');
    h.shown(null, 1);
    h.ingested(7, 'c'); // a throwaway sample
    h.ingested(8, 'c'); // a load on its way to the view
    expect(h.discard(7)).toEqual({ handle: 7, core: 'c' });
    expect(h.discard(7)).toBeNull();
    expect(h.shown(1, 8)).toEqual([{ handle: 1, core: 'c' }]);
    expect(h.size).toBe(1);
    expect(h.shown(8, 8)).toEqual([]);
  });

  // Capacity benchmark 2026-12-13: the figure overlay standing in for a core-built load (20M rows and more)
  // gave the load's shared columns back while it was still the data: they read as empty, and nothing drew after.
  it('keeps the loaded dataset while a dataset made from it stands in for it', () => {
    const loaded = { count: 1, native: { handle: 5 } } as unknown as Dataset;
    const overlay = { count: 1 } as unknown as Dataset;
    deriveFrom(overlay, loaded);
    expect(heldHandle(overlay)).toBe(5);
    expect(heldHandle(null)).toBeNull();
    const h = new NativeHolds<string>();
    h.ingested(5, 'c');
    h.shown(null, heldHandle(loaded));
    expect(h.shown(heldHandle(loaded), heldHandle(overlay))).toEqual([]);
    expect(h.shown(heldHandle(overlay), heldHandle(loaded))).toEqual([]);
    expect(h.size).toBe(1);
    // A new load: the old one goes back, from the overlay as from itself.
    h.ingested(6, 'c');
    expect(h.shown(heldHandle(overlay), 6)).toEqual([{ handle: 5, core: 'c' }]);
  });

  // 2026-12-14: the overlay built by the core has a handle of its own; showing it must not give the load back.
  it('keeps the loaded dataset while an overlay the core holds stands in for it', () => {
    const loaded = { count: 1, native: { handle: 5 } } as unknown as Dataset;
    const overlay = { count: 1, native: { handle: 9 } } as unknown as Dataset;
    deriveFrom(overlay, loaded);
    expect(heldHandle(overlay)).toBe(5);
    const h = new NativeHolds<string>();
    h.ingested(5, 'c');
    expect(h.shown(heldHandle(loaded), heldHandle(overlay))).toEqual([]);
    expect(h.shown(heldHandle(overlay), heldHandle(loaded))).toEqual([]);
    expect(h.size).toBe(1);
  });
});
