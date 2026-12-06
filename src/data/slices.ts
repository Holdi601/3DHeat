/**
 * Work too big for one frame, done a slice a frame: a generator that yields
 * at cheap checkpoints, run until the frame's share of time is spent. Every
 * job shares one budget per frame, so five of them at once still cost one
 * slice; what is not done waits for the next frame.
 *
 * The budget is Infinity until the engine sets it (`sliceBudget.ms`): tests
 * and tools that ask for a result get it at once, whole.
 */

export const sliceBudget = { ms: Infinity };

/** The window the budget is counted over: a frame, about. */
const WINDOW_MS = 12;
/** With the engine saying when its frames start (`sliceFrame`): the window is its frame, and only this long a gap starts a new one. */
const FRAME_FALLBACK_MS = 100;

let windowStart = -Infinity;
let spent = 0;
let frameDriven = false;

/**
 * A frame starts: the budget is the frame's from here. Counted over a time
 * window alone, a frame held long by other work renewed the budget every
 * 12 ms, and a job asked for many times in it (the motion model, once per
 * figure) ran whole in that one frame: half a second on a jump in the replay.
 */
export function sliceFrame(now = performance.now()): void {
  frameDriven = true;
  windowStart = now;
  spent = 0;
}
/** The longest single step seen, ms: what a slice cannot split. */
export const sliceStats = { longest: 0, steps: 0 };

/**
 * What a job yields before a step it cannot split (a figure's model built
 * whole): that step starts a slice of its own, not the end of a spent one.
 */
export const FRESH = 1;

/** What a job yields while it waits for something elsewhere (a worker): the slice ends, the next frame asks again. */
export const WAIT = 2;

/** A job: yields at its checkpoints, `FRESH` before a big step it cannot split, `WAIT` while it waits. */
export type SliceJob<T> = Generator<void | typeof FRESH | typeof WAIT, T, void>;

/** Runs `g` for what is left of this frame's budget: its value when done, else `undefined` (more next frame). */
export function runSlice<T>(g: SliceJob<T>): { value: T } | undefined {
  if (sliceBudget.ms === Infinity) {
    for (;;) {
      const r = g.next();
      if (r.done) return { value: r.value };
      // Nothing to wait for without a frame loop: the jobs that wait only do so in the viewer.
    }
  }
  const now = performance.now();
  if (now - windowStart > (frameDriven ? FRAME_FALLBACK_MS : WINDOW_MS)) {
    windowStart = now;
    spent = 0;
  }
  const end = now + Math.max(0, sliceBudget.ms - spent);
  let t = now;
  // One step at least a frame, so a job always moves on.
  for (;;) {
    const r = g.next();
    const after = performance.now();
    sliceStats.steps++;
    if (after - t > sliceStats.longest) sliceStats.longest = after - t;
    t = after;
    if (r.done) {
      spent += t - now;
      return { value: r.value };
    }
    if (t >= end || r.value === WAIT || (r.value === FRESH && t - now > 1)) break;
  }
  spent += t - now;
  return undefined;
}

/**
 * Milliseconds of this frame's budget left (Infinity without a budget): what
 * a caller asked many times a frame checks before starting a step, since
 * `runSlice` always takes one.
 */
export function sliceLeft(now = performance.now()): number {
  if (sliceBudget.ms === Infinity) return Infinity;
  if (now - windowStart > (frameDriven ? FRAME_FALLBACK_MS : WINDOW_MS)) return sliceBudget.ms;
  return sliceBudget.ms - spent;
}

/** Jobs not done yet: the engine keeps drawing frames while there are any, so they finish while nothing moves. */
let pendingAt = -Infinity;
export function slicePending(): boolean {
  return performance.now() - pendingAt < 250;
}
/** Work under way elsewhere (a worker) whose answer the next frames show: the engine keeps drawing a while. */
export function markSlicePending(): void {
  pendingAt = performance.now();
}

/** The frame (`windowStart`) each job last took a step in (`sliced`). */
const steppedIn = new WeakMap<object, number>();

/**
 * A result worked out a slice a frame, once per key: the result when done,
 * `undefined` while it is being worked out.
 */
export function sliced<K extends object, T>(cache: WeakMap<K, T>, jobs: WeakMap<K, SliceJob<T>>, key: K, start: () => SliceJob<T>): T | undefined {
  if (cache.has(key)) return cache.get(key);
  let g = jobs.get(key);
  if (!g) {
    g = start();
    jobs.set(key, g);
  }
  // Its one step past the budget taken this frame already: asked again (the motion model, once per figure), it
  // waits for the next. Each asking took a step, and a frame that drew fifty figures spent a tenth of a second.
  if (sliceLeft() <= 0 && steppedIn.get(g) === windowStart) {
    pendingAt = performance.now();
    return undefined;
  }
  const r = runSlice(g);
  steppedIn.set(g, windowStart);
  if (!r) {
    pendingAt = performance.now();
    return undefined;
  }
  jobs.delete(key);
  cache.set(key, r.value);
  return r.value;
}
