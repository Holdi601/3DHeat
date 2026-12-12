import { describe, expect, it, vi } from 'vitest';
import { routeShared, takeShared } from './shared';

// FB12-R2: a shared buffer arriving after its wait timed out was kept in the page for good.
describe('shared buffers', () => {
  it('releases a buffer that arrives after its wait was given up', async () => {
    vi.useFakeTimers();
    const p = takeShared(9001, 50).catch((e: Error) => e.message);
    vi.advanceTimersByTime(60);
    expect(await p).toMatch(/never arrived/);
    vi.useRealTimers();
    const release = vi.fn();
    expect(routeShared(9001, new ArrayBuffer(8), release)).toBe('released');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('keeps a buffer that arrives before its ask, and hands one to its waiter', async () => {
    const release = vi.fn();
    expect(routeShared(9002, new ArrayBuffer(4), release)).toBe('kept');
    expect((await takeShared(9002)).byteLength).toBe(4);
    const p = takeShared(9003, 1000);
    expect(routeShared(9003, new ArrayBuffer(2), release)).toBe('taken');
    expect((await p).byteLength).toBe(2);
    expect(release).not.toHaveBeenCalled();
  });
});
