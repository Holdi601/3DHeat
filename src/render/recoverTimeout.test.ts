import { describe, expect, it, vi } from 'vitest';
import { RECOVER_CREATE_MS, withTimeout } from './engine';

// FB12-R1: a renderer request that never answered left the view without a renderer for good.
describe('renderer take-over is bounded', () => {
  it('rejects a creation that never answers', async () => {
    vi.useFakeTimers();
    const never = new Promise<number>(() => {});
    const p = withTimeout(never, RECOVER_CREATE_MS, 'the renderer').catch((e: Error) => e.message);
    vi.advanceTimersByTime(RECOVER_CREATE_MS + 1);
    expect(await p).toMatch(/did not answer/);
    vi.useRealTimers();
  });
  it('passes an answer through', async () => {
    expect(await withTimeout(Promise.resolve(3), 1000, 'x')).toBe(3);
    await expect(withTimeout(Promise.reject(new Error('no')), 1000, 'x')).rejects.toThrow('no');
  });
});
