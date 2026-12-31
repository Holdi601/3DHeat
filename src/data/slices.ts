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
/**
 * Milliseconds from a frame's start (`sliceFrame`) after which its slices take one step each and no more: a frame
 * whose own work is long already (the first frame of the replay as the Match tab opens: 20 ms) is not made longer
 * by the budget on top of it.
 */
const FRAME_WORK_MS = 12;
/**
 * What a frame's own work and its slices together aim to stay under (`sliceFrameEnd`): the slices get what the
 * frame's own work leaves of it, at least `MIN_SLICE_MS`. In the app a frame's own work (the viewport's packet
 * besides the picture) is 10-12 ms, and the full budget on top made every other frame miss the display's refresh
 * for as long as a job ran (the motion model after a load).
 */
const FRAME_TARGET_MS = 13;
const MIN_SLICE_MS = 1;
/** The frames' own work, ms: up at once with a long frame, down slowly. */
let ownMs = 0;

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

/** A frame's work is done (the engine's, after its layers): its own part, without its slices, sets the next budgets. */
export function sliceFrameEnd(now = performance.now()): void {
  if (!frameDriven) return;
  const own = Math.max(0, now - windowStart - spent);
  ownMs = own > ownMs ? own : ownMs * 0.9 + own * 0.1;
}

/** This frame's budget: the engine's, less what its own work leaves no room for. */
function budget(): number {
  return Math.max(MIN_SLICE_MS, Math.min(sliceBudget.ms, FRAME_TARGET_MS - ownMs));
}
/**
 * The longest single step seen, ms: what a slice cannot split. `long` keeps the steps over `LONG_STEP_MS`
 * (at most 20), each with where its job was asked for (`jobOrigin`), for probes to find a frame's hitch
 * (`window.__heat3dSlices`; read by `native/tools/probe-native-load.mjs`).
 */
export const sliceStats = { longest: 0, steps: 0, long: [] as { ms: number; at: string }[] };
const LONG_STEP_MS = 8;

/**
 * Where each job was asked for, recorded when the job starts: the stack is captured then but written out as text
 * only for a step that ran long (`originOf`). Written out for every job, it cost a figure overlay's frames the
 * time of a stack trace per new job.
 */
const origins = new WeakMap<object, Error>();
function noteOrigin(g: object): void {
  if (origins.has(g)) return;
  origins.set(g, new Error());
}
/** A few lines of where `g` was asked for. */
export function originOf(g: object): string {
  const e = origins.get(g);
  return e ? (e.stack ?? '').split('\n').slice(2, 6).join(' < ') : '?';
}
if (typeof globalThis !== 'undefined') (globalThis as { __heat3dSlices?: typeof sliceStats }).__heat3dSlices = sliceStats;

/**
 * What a job yields before a step it cannot split (a figure's model built
 * whole): that step starts a slice of its own, not the end of a spent one.
 */
export const FRESH = 1;

/** What a job yields while it waits for something elsewhere (a worker): the slice ends, the next frame asks again. */
export const WAIT = 2;

/** A job: yields at its checkpoints, `FRESH` before a big step it cannot split, `WAIT` while it waits. */
export type SliceJob<T> = Generator<void | typeof FRESH | typeof WAIT, T, void>;

/**
 * Runs `g` for what is left of this frame's budget: its value when done, else `undefined` (more next frame).
 * `atLeast`: milliseconds it goes on whatever the budget.
 */
export function runSlice<T>(g: SliceJob<T>, atLeast = 0): { value: T } | undefined {
  if (sliceBudget.ms === Infinity) {
    for (;;) {
      const r = g.next();
      if (r.done) return { value: r.value };
      // Nothing to wait for without a frame loop: the jobs that wait only do so in the viewer.
    }
  }
  noteOrigin(g);
  const now = performance.now();
  if (now - windowStart > (frameDriven ? FRAME_FALLBACK_MS : WINDOW_MS)) {
    windowStart = now;
    spent = 0;
  }
  const end = Math.max(now + atLeast, Math.min(now + Math.max(0, budget() - spent), frameDriven ? windowStart + FRAME_WORK_MS : Infinity));
  let t = now;
  // One step at least a frame, so a job always moves on.
  for (;;) {
    const r = g.next();
    const after = performance.now();
    sliceStats.steps++;
    if (after - t > sliceStats.longest) sliceStats.longest = after - t;
    if (after - t > LONG_STEP_MS && sliceStats.long.length < 20) sliceStats.long.push({ ms: Math.round(after - t), at: originOf(g) });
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
  if (now - windowStart > (frameDriven ? FRAME_FALLBACK_MS : WINDOW_MS)) return budget();
  return Math.min(budget() - spent, frameDriven ? windowStart + FRAME_WORK_MS - now : Infinity);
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

/** When a key's job had no memory for a step: begun again `REFUSED_AGAIN_MS` later. */
const refusedAt = new WeakMap<object, number>();
export const REFUSED_AGAIN_MS = 2000;

/**
 * A result worked out a slice a frame, once per key: the result when done,
 * `undefined` while it is being worked out. A job the page had no memory for throws once and is begun again
 * a little later: a generator that threw is at its end, and its "result" was kept as the answer for good.
 */
export function sliced<K extends object, T>(cache: WeakMap<K, T>, jobs: WeakMap<K, SliceJob<T>>, key: K, start: () => SliceJob<T>): T | undefined {
  if (cache.has(key)) return cache.get(key);
  let g = jobs.get(key);
  const refused = refusedAt.get(key);
  if (refused !== undefined) {
    if (performance.now() - refused < REFUSED_AGAIN_MS) {
      pendingAt = performance.now();
      return undefined;
    }
    refusedAt.delete(key);
  }
  if (!g) {
    g = start();
    jobs.set(key, g);
    noteOrigin(g);
  }
  // Its one step past the budget taken this frame already: asked again (the motion model, once per figure), it
  // waits for the next. Each asking took a step, and a frame that drew fifty figures spent a tenth of a second.
  if (sliceLeft() <= 0 && steppedIn.get(g) === windowStart) {
    pendingAt = performance.now();
    return undefined;
  }
  let r: { value: T } | undefined;
  try {
    r = runSlice(g);
  } catch (e) {
    if (e instanceof RangeError) {
      jobs.delete(key);
      refusedAt.set(key, performance.now());
    }
    throw e;
  }
  steppedIn.set(g, windowStart);
  if (!r) {
    pendingAt = performance.now();
    return undefined;
  }
  jobs.delete(key);
  cache.set(key, r.value);
  return r.value;
}

/**
 * One job for whoever asks while it is under way: each asker's steps move the same one on, and its result is kept in
 * `cache`. Several jobs of a load ask for the same index at once; each made its own, and all but one were dropped.
 */
export function* shared<K extends object, T, Y>(cache: WeakMap<K, T>, jobs: WeakMap<K, Generator<Y, T, void>>, key: K, make: () => Generator<Y, T, void>): Generator<Y, T, void> {
  for (;;) {
    if (cache.has(key)) return cache.get(key)!;
    let g = jobs.get(key);
    if (!g) jobs.set(key, (g = make()));
    let r: IteratorResult<Y, T>;
    try {
      r = g.next();
    } catch (e) {
      // No memory for it: the next to ask begins again.
      jobs.delete(key);
      throw e;
    }
    if (r.done) {
      jobs.delete(key);
      cache.set(key, r.value);
      return r.value;
    }
    yield r.value;
  }
}

/** A job asked of `inFrames`: its generator and who waits for it. */
interface Queued {
  g: SliceJob<unknown>;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  /** Asked for by a panel on show: before the work nobody looks at yet. */
  shown: boolean;
}

const queued: Queued[] = [];
let pumping = false;
/** When a queued job last took a step: one is taken whatever the budget once it waited this long. */
let lastQueuedStep = -Infinity;
/** Milliseconds a queued job waits at most while the frames' jobs spend the whole budget. */
const STARVED_MS = 100;
/**
 * What a panel's job gets then, ms: not one step, however small. A step is a fraction of a millisecond, and 600 of
 * them at ten a second kept the damage window of a big Arma mission at "Reading the damage" for a minute.
 */
const SHOWN_MS = 3;
/** ... and of a slow frame this share, up to `SHOWN_MAX_MS`: at a frame a second, 3 ms each took minutes again. */
const SHOWN_SHARE = 0.05;
const SHOWN_MAX_MS = 30;
/** When the queue last had its turn, or its first job came. */
let lastPump = 0;

/**
 * Runs the queued jobs in what the frame's budget leaves. Asked for by the frame after the engine's own (its
 * request was made first), so the engine's sliced jobs have taken their share and this one takes the rest:
 * the frame's jobs together stay within the one budget.
 */
function pump(): void {
  pumping = false;
  const now = performance.now();
  const starved = now - lastQueuedStep >= STARVED_MS;
  const shownMs = Math.min(SHOWN_MAX_MS, Math.max(SHOWN_MS, (now - lastPump) * SHOWN_SHARE));
  lastPump = now;
  if (sliceLeft(now) <= 0 && !starved) {
    schedule();
    return;
  }
  while (queued.length) {
    const job = queued[0];
    let r: { value: unknown } | undefined;
    try {
      r = runSlice(job.g, starved && job.shown ? shownMs : 0);
    } catch (e) {
      // Its asker is told, and the jobs behind it go on.
      queued.splice(queued.indexOf(job), 1);
      job.reject(e);
      continue;
    }
    lastQueuedStep = performance.now();
    if (!r) break;
    // Not the first any more where its own step asked for another.
    queued.splice(queued.indexOf(job), 1);
    job.resolve(r.value);
    if (sliceLeft() <= 0) break;
  }
  if (queued.length) schedule();
}

function schedule(): void {
  if (pumping) return;
  pumping = true;
  requestAnimationFrame(pump);
}

/**
 * Work nobody draws from this frame (the panels' lists, the ground fit) done a slice a frame between the
 * engine's frames, in the same budget as the frame's own jobs (`runSlice`): a panel that opens, or data that
 * settles after a load, never holds a frame. Jobs run one after another in the order asked, a panel's (`shown`) first. Without a frame
 * loop (tests, tools) the job runs whole at once.
 *
 * Chained on timers instead, slices ran back to back while the browser put its frames off: a ground fit's
 * 6 ms slices held one frame for 130 ms.
 */
export function inFrames<T>(g: SliceJob<T>, shown = false): Promise<T> {
  if (!slicing()) return Promise.resolve(drainJob(g));
  noteOrigin(g);
  return new Promise<T>((resolve, reject) => {
    const job: Queued = { g, resolve: resolve as (v: unknown) => void, reject, shown };
    // Behind the panels' other jobs, before the rest: a click's 80 ms of work waited 15 s and more for the ground
    // fit of a big battle (War Thunder's damage window stayed at "Reading the damage").
    if (!queued.length) lastPump = performance.now();
    const behind = shown ? queued.findIndex((q) => !q.shown) : -1;
    if (behind >= 0) queued.splice(behind, 0, job);
    else queued.push(job);
    schedule();
  });
}

/** Whether work goes a slice a frame: the viewer's frame loop runs (`sliceBudget` set). Tests and tools: no. */
export function slicing(): boolean {
  return sliceBudget.ms !== Infinity && typeof requestAnimationFrame === 'function';
}

/** Runs a job to its end, now. */
function drainJob<T>(g: SliceJob<T>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** Jobs queued for `inFrames` and not done: tests and probes wait for none. */
export function inFramesPending(): number {
  return queued.length;
}

/** Jobs of `soon` under way: per kind of work, per key. */
const soonJobs = new Map<(k: never) => SliceJob<unknown>, WeakMap<object, Promise<unknown>>>();

/**
 * A value worked out between frames (`inFrames`), once for each kind of work and key: `{ value }` when it is
 * worked out (a job whose first step finds it cached ends there), else the promise of the one job working it
 * out, which every asker shares.
 */
export function soon<K extends object, T>(steps: (k: K) => SliceJob<T>, key: K): { value: T } | Promise<T> {
  let byKey = soonJobs.get(steps as (k: never) => SliceJob<unknown>);
  if (!byKey) soonJobs.set(steps as (k: never) => SliceJob<unknown>, (byKey = new WeakMap()));
  const running = byKey.get(key) as Promise<T> | undefined;
  if (running) return running;
  const g = steps(key);
  // Without the frame loop (tests, tools) whole, now.
  if (!slicing()) return { value: drainJob(g) };
  noteOrigin(g);
  const first = g.next();
  if (first.done) return { value: first.value };
  const job = inFrames(g, true);
  byKey.set(key, job);
  const through = () => void byKey.delete(key);
  void job.then(through, through);
  return job;
}
