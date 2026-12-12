import { describe, expect, it, vi } from 'vitest';
import { holdShared, ownedCount, releaseOwned } from './shared';

// FB12-R1 soak: the app's memory did not fall after a smaller load replaced a large one. The page's
// shared columns of a core dataset are now given back with it, not left to the collector.
describe('shared columns of a core dataset', () => {
  it('are all given back when the dataset is, once', () => {
    const release = vi.fn();
    const a = new ArrayBuffer(8);
    const b = new ArrayBuffer(16);
    holdShared(41, a);
    holdShared(41, b);
    holdShared(42, new ArrayBuffer(4));
    expect(ownedCount(41)).toBe(2);
    expect(releaseOwned(41, release)).toBe(2);
    expect(release).toHaveBeenCalledWith(a);
    expect(release).toHaveBeenCalledWith(b);
    // Another dataset's stay; a second give-back of the same handle releases nothing.
    expect(ownedCount(42)).toBe(1);
    expect(releaseOwned(41, release)).toBe(0);
    expect(release).toHaveBeenCalledTimes(2);
    releaseOwned(42, release);
  });
});
