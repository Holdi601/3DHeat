import { afterEach, describe, expect, it, vi } from 'vitest';
import { inFrames, inFramesPending, originOf, REFUSED_AGAIN_MS, runSlice, sliceBudget, sliced, sliceFrame, sliceFrameEnd, sliceLeft, soon, type SliceJob } from './slices';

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

  it('says where a job was asked for, its stack written out only when asked', () => {
    sliceBudget.ms = 5;
    sliceFrame();
    const g = job(3, 0, { steps: 0 });
    function askedHere() {
      runSlice(g);
    }
    askedHere();
    expect(originOf(g)).toContain('askedHere');
    expect(originOf({})).toBe('?');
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

  it('takes one step only in a frame whose own work is long already', () => {
    sliceBudget.ms = 5;
    sliceFrame();
    // The frame's own work (the first frame of the replay): 13 ms before any slice.
    const end = performance.now() + 13;
    while (performance.now() < end) {
      /* the frame's work */
    }
    expect(sliceLeft()).toBeLessThanOrEqual(0);
    const done = { steps: 0 };
    runSlice(job(20, 0.5, done));
    expect(done.steps).toBe(1);
  });

  it('begins a job the page had no memory for again, and never keeps nothing as its result', () => {
    const now = vi.spyOn(performance, 'now');
    let clock = 5000;
    now.mockImplementation(() => clock);
    try {
      const cache = new WeakMap<object, number>();
      const jobs = new WeakMap<object, SliceJob<number>>();
      const key = {};
      let full = true;
      const ask = () =>
        sliced(cache, jobs, key, function* () {
          yield;
          if (full) throw new RangeError('Array buffer allocation failed');
          return 7;
        });
      expect(ask).toThrow(RangeError);
      expect(ask()).toBeUndefined();
      expect(cache.has(key)).toBe(false);
      full = false;
      clock += REFUSED_AGAIN_MS;
      expect(ask()).toBe(7);
    } finally {
      now.mockRestore();
    }
  });

  it("gives the slices what the frames' own work leaves", () => {
    sliceBudget.ms = 5;
    const t = 1000;
    // A frame whose own work took 11 ms: the next ones' slices get 2 ms of the 13.
    sliceFrame(t);
    sliceFrameEnd(t + 11);
    sliceFrame(performance.now());
    expect(sliceLeft()).toBeGreaterThan(1.5);
    expect(sliceLeft()).toBeLessThanOrEqual(2);
    // Light frames bring the full budget back, slowly.
    for (let i = 0; i < 100; i++) {
      sliceFrame(t);
      sliceFrameEnd(t + 1);
    }
    sliceFrame(performance.now());
    expect(sliceLeft()).toBeCloseTo(5, 1);
    for (let i = 0; i < 100; i++) {
      sliceFrame(t);
      sliceFrameEnd(t);
    }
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

describe('work between frames', () => {
  afterEach(() => {
    sliceBudget.ms = Infinity;
    vi.unstubAllGlobals();
  });

  /** A frame loop by hand: `frame()` runs what asked for the next frame, after the engine's frame start. */
  function frames(): { frame: () => void } {
    let asked: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => {
      asked.push(f);
      return asked.length;
    });
    return {
      frame: () => {
        sliceFrame();
        const now = asked;
        asked = [];
        for (const f of now) f(performance.now());
      },
    };
  }

  it('runs a job whole at once without the frame loop (tests, tools)', async () => {
    const done = { steps: 0 };
    expect(await inFrames(job(20, 0, done))).toBe(20);
    expect(done.steps).toBe(20);
    expect(soon(() => job(5, 0, { steps: 0 }), {})).toEqual({ value: 5 });
  });

  it("keeps a frame's queued jobs within its budget, a slice a frame, until done", async () => {
    const loop = frames();
    sliceBudget.ms = 4;
    const done = { steps: 0 };
    const result = inFrames(job(30, 1, done));
    expect(done.steps).toBe(0);
    let n = 0;
    while (inFramesPending() && n < 100) {
      const before = done.steps;
      loop.frame();
      n++;
      // About the budget a frame: four 1 ms steps and the one that crosses it.
      expect(done.steps - before).toBeLessThanOrEqual(6);
    }
    expect(await result).toBe(30);
    expect(n).toBeGreaterThan(4);
  });

  it('works out what a panel on show asks for before the background work already queued', async () => {
    const loop = frames();
    sliceBudget.ms = 4;
    const ground = { steps: 0 };
    const background = inFrames(job(60, 1, ground));
    loop.frame();
    const order: string[] = [];
    void background.then(() => order.push('ground fit'));
    const later = inFrames(job(3, 1, { steps: 0 })).then(() => order.push('later background'));
    const first = (soon(() => job(8, 1, { steps: 0 }), {}) as Promise<number>).then(() => order.push('damage window'));
    const second = (soon(() => job(3, 1, { steps: 0 }), {}) as Promise<number>).then(() => order.push('unit card'));
    let n = 0;
    while (inFramesPending() && n++ < 200) loop.frame();
    await Promise.all([background, later, first, second]);
    // Panels in the order asked, then the background work in the order asked.
    expect(order).toEqual(['damage window', 'unit card', 'ground fit', 'later background']);
    expect(ground.steps).toBe(60);
  });

  it('a panel somebody waits for gets on in frames whose own jobs spend it all: milliseconds at a turn, not one tiny step', () => {
    const loop = frames();
    sliceBudget.ms = 4;
    let over = false;
    const small = (done: { steps: number }) =>
      (function* (): SliceJob<void> {
        while (!over) {
          const end = performance.now() + 0.05;
          while (performance.now() < end) {
            /* a step's work */
          }
          done.steps++;
          yield;
        }
      })();
    const tiny = { steps: 0 };
    void soon(() => small(tiny), {});
    const hidden = { steps: 0 };
    void inFrames(small(hidden));
    loop.frame();
    // Every frame's engine jobs take the whole budget from here on, for half a second.
    const engine = (function* (): SliceJob<void> {
      for (;;) yield;
    })();
    const before = tiny.steps;
    let turns = 0;
    const until = performance.now() + 500;
    let asked: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => asked.push(f));
    loop.frame();
    while (performance.now() < until) {
      sliceFrame();
      runSlice(engine);
      const had = tiny.steps;
      const now = asked;
      asked = [];
      for (const f of now) f(performance.now());
      if (tiny.steps > had) turns++;
      expect(tiny.steps - had).toBeLessThanOrEqual(3 / 0.05 + 1);
    }
    expect(turns).toBeGreaterThan(2);
    expect((tiny.steps - before) / turns).toBeGreaterThan(5);
    expect(hidden.steps).toBe(0);
    // Nothing is left in the queue for the next test.
    over = true;
    for (let n = 0; inFramesPending() && n < 50; n++) {
      sliceFrame();
      const now = asked;
      asked = [];
      for (const f of now) f(performance.now());
    }
    expect(inFramesPending()).toBe(0);
  });

  it('tells the asker of a job that failed, and goes on with the ones behind it', async () => {
    const loop = frames();
    sliceBudget.ms = 4;
    const bad = inFrames(
      (function* (): SliceJob<number> {
        yield;
        throw new RangeError('Array buffer allocation failed');
      })(),
    );
    const good = inFrames(job(2, 0, { steps: 0 }));
    const said = expect(bad).rejects.toThrow('allocation failed');
    for (let i = 0; i < 6 && inFramesPending(); i++) loop.frame();
    await said;
    expect(await good).toBe(2);
    expect(inFramesPending()).toBe(0);
  });

  it('works a value out once however many ask for it, and answers at once when it is worked out', async () => {
    const loop = frames();
    sliceBudget.ms = 4;
    const cache = new WeakMap<object, number>();
    const key = {};
    let started = 0;
    const steps = (k: object): SliceJob<number> =>
      (function* () {
        const hit = cache.get(k);
        if (hit !== undefined) return hit;
        started++;
        for (let i = 0; i < 10; i++) {
          const end = performance.now() + 1;
          while (performance.now() < end) {
            /* a step's work */
          }
          yield;
        }
        cache.set(k, 42);
        return 42;
      })();
    const a = soon(steps, key);
    const b = soon(steps, key);
    expect(a).toBeInstanceOf(Promise);
    expect(b).toBe(a);
    for (let i = 0; i < 50 && inFramesPending(); i++) loop.frame();
    expect(await a).toBe(42);
    expect(started).toBe(1);
    expect(soon(steps, key)).toEqual({ value: 42 });
  });
});
