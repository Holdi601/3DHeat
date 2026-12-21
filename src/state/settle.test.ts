import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import { followChanges } from './settle';

/** The page drawn once more after a match or a level went, so React's earlier copy of it holds neither (tools/check-unload.mjs checks the page itself). */
describe('the page settles after a match or a level went', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const never = () => false;
  const made = () => create<{ dataset: unknown; level: unknown; t: number }>(() => ({ dataset: null, level: null, t: 0 }));

  it('once, a moment after the last of a run of changes', () => {
    const store = made();
    const settle = vi.fn();
    followChanges(store, never, settle, 500);
    store.setState({ dataset: { rows: 1 } });
    vi.advanceTimersByTime(400);
    store.setState({ level: { name: 'a' } });
    vi.advanceTimersByTime(400);
    expect(settle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(settle).toHaveBeenCalledTimes(1);
    store.setState({ dataset: null, level: null });
    vi.advanceTimersByTime(600);
    expect(settle).toHaveBeenCalledTimes(2);
  });

  it('not for anything else in the store, nor once stopped', () => {
    const store = made();
    const settle = vi.fn();
    const stop = followChanges(store, never, settle, 500);
    store.setState({ t: 1 });
    vi.advanceTimersByTime(1000);
    store.setState({ dataset: {} });
    stop();
    vi.advanceTimersByTime(1000);
    store.setState({ dataset: null });
    vi.advanceTimersByTime(1000);
    expect(settle).not.toHaveBeenCalled();
  });

  it('not for the next second of a live match', () => {
    const store = made();
    const settle = vi.fn();
    followChanges(store, (a, b) => !!a && !!b, settle, 500);
    store.setState({ dataset: { rows: 1 } });
    vi.advanceTimersByTime(600);
    for (let k = 0; k < 5; k++) {
      store.setState({ dataset: { rows: k } });
      vi.advanceTimersByTime(600);
    }
    expect(settle).toHaveBeenCalledTimes(1);
    store.setState({ dataset: null });
    vi.advanceTimersByTime(600);
    expect(settle).toHaveBeenCalledTimes(2);
  });
});
