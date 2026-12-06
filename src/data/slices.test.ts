import { afterEach, describe, expect, it } from 'vitest';
import { runSlice, sliceBudget, sliced, sliceFrame, sliceLeft, type SliceJob } from './slices';

/** A job of `n` steps, each `ms` long (busy-waited), counting the steps run. */
function job(n: number, ms: number, done: { steps: number }): SliceJob<number> {
  return (function* () {
    for (let i = 0; i < n; i++) {
      const end = performance.now() + ms;
      while (performance.now() < end) {
        /* a step's work */
      }
      done.steps++;
      yield;
    }
    return n;
  })();
}

describe('sliced work', () => {
  afterEach(() => {
    sliceBudget.ms = Infinity;
  });

  it("keeps to the frame's budget however often a job is asked for in a long frame", () => {
    sliceBudget.ms = 5;
    sliceFrame();
    const done = { steps: 0 };
    const g = job(400, 1, done);
    // A frame held long by other work, the job asked for again and again in it (once per figure):
    // counted over a 12 ms window, the budget came back each time and the job ran whole.
    const start = performance.now();
    for (let k = 0; k < 40 && performance.now() - start < 400; k++) {
      runSlice(g);
      const end = performance.now() + 6;
      while (performance.now() < end) {
        /* the rest of the frame's work */
      }
    }
    // About the 5 ms budget and one step a call: some 45 steps (a budget renewed every 12 ms ran over 100).
    expect(done.steps).toBeLessThan(60);
    // The next frame goes on.
    sliceFrame();
    const before = done.steps;
    runSlice(g);
    expect(done.steps).toBeGreaterThan(before);
  });

  it("says what is left of the frame's budget, so a caller asked many times a frame starts no step once it is spent", () => {
    expect(sliceLeft()).toBe(Infinity);
    sliceBudget.ms = 5;
    sliceFrame();
    expect(sliceLeft()).toBe(5);
    const done = { steps: 0 };
    const g = job(100, 2, done);
    // Forty figures asking in one frame: past the budget, none starts a step (runSlice alone takes one each).
    for (let k = 0; k < 40; k++) if (sliceLeft() > 0) runSlice(g);
    expect(done.steps).toBeLessThanOrEqual(4);
    expect(sliceLeft()).toBeLessThanOrEqual(0);
    sliceFrame();
    expect(sliceLeft()).toBe(5);
  });

  it('gives a result asked for many times a frame one step past the budget, not one each asking', () => {
    sliceBudget.ms = 3;
    sliceFrame();
    const done = { steps: 0 };
    const cache = new WeakMap<object, number>();
    const jobs = new WeakMap<object, SliceJob<number>>();
    const key = {};
    // The motion model, asked once per figure: fifty figures in a frame.
    for (let k = 0; k < 50; k++) sliced(cache, jobs, key, () => job(1000, 1, done));
    expect(done.steps).toBeLessThanOrEqual(5);
    // Each frame moves it on.
    const before = done.steps;
    sliceFrame();
    sliced(cache, jobs, key, () => job(1000, 1, done));
    expect(done.steps).toBeGreaterThan(before);
  });
});
