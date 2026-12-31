import { afterEach, describe, expect, it, vi } from 'vitest';
import { inFrames, inFramesPending, runSlice, sliceBudget, sliceFrame, soon, type SliceJob } from './slices';

/* On a clock of its own (a step's work moves it on), so a busy computer changes nothing. */
describe('a panel somebody waits for, in frames whose own jobs spend the whole budget', () => {
  let time = 1000;
  let over = false;
  let asked: FrameRequestCallback[] = [];

  afterEach(() => {
    over = true;
    sliceBudget.ms = Infinity;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** Steps of 0.05 ms each, until the test is over. */
  function* small(done: { steps: number }): SliceJob<void> {
    while (!over) {
      time += 0.05;
      done.steps++;
      yield;
    }
  }

  /** One frame of `ms`, its engine job taking all the budget there is. */
  function frame(ms: number, engine: SliceJob<void>): void {
    time += ms;
    sliceFrame();
    runSlice(engine);
    const now = asked;
    asked = [];
    for (const f of now) f(time);
  }

  it('gets milliseconds at a turn, not one tiny step, and of a slow frame a small share', () => {
    vi.spyOn(performance, 'now').mockImplementation(() => time);
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => asked.push(f));
    sliceBudget.ms = 4;
    const engine = small({ steps: 0 });
    const panel = { steps: 0 };
    const hidden = { steps: 0 };
    void soon(() => small(panel), {});
    void inFrames(small(hidden));
    frame(16, engine);
    // Half a second at 60 frames a second: a turn every 100 ms, 3 ms of work in each.
    const turns: number[] = [];
    for (let k = 0; k < 30; k++) {
      const had = panel.steps;
      frame(12, engine);
      if (panel.steps > had) turns.push(panel.steps - had);
    }
    expect(turns.length).toBeGreaterThanOrEqual(3);
    for (const steps of turns) expect(Math.abs(steps - 60)).toBeLessThan(3);
    // Two frames a second: 5 % of the frame each. A frame of ten seconds: no more than 30 ms.
    for (const [ms, work] of [[400, 20], [10_000, 30]]) {
      const had = panel.steps;
      frame(ms, engine);
      expect(Math.abs((panel.steps - had) * 0.05 - work)).toBeLessThan(1);
    }
    // Work nobody looks at yet stays behind it.
    expect(hidden.steps).toBe(0);
    over = true;
    for (let n = 0; inFramesPending() && n < 50; n++) frame(16, engine);
    expect(inFramesPending()).toBe(0);
  });
});
