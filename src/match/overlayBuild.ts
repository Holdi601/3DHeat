/**
 * The figure overlay built without holding the page (capacity benchmark 2026-12-13: at 200 million
 * rows the one-go build held the page 48 s, and about 2 s per 20 million rows before that).
 *
 * The passes over the loaded rows run in steps of a few milliseconds, the page painting and taking
 * input between them; each block of the overlay's rows goes to a worker as it is read, and the worker
 * sorts and finishes the dataset (the longest part) and hands it back by transfer. The progress is
 * reported as it goes (the view's status line, `OverlayBuildStatus`). Where there is no worker (tests),
 * the blocks are built here, the passes still in steps.
 */

import { DatasetBuilder } from '../data/builder';
import { sayDataset } from '../data/msg';
import type { Dataset } from '../state/types';
import {
  finishOverlay,
  groupsWithSteps,
  overlayGroupSteps,
  overlayGroups,
  overlayGroupsKnown,
  overlayName,
  overlayRowSteps,
  type OverlayGroups,
  type OverlayOptions,
  type Steps,
} from './overlay';
import { OverlayBlockEncoder, type OverlayWorkerResponse } from './overlayWorkerCore';

/** How far a build is: reading the loaded rows (`rows`), or sorting the overlay's in the worker (`sort`). */
export interface OverlayProgress {
  stage: 'rows' | 'sort';
  done: number;
  total: number;
}

export interface OverlayBuildOptions {
  /** Ends the build: it answers null. */
  signal?: AbortSignal;
  onProgress?: (p: OverlayProgress) => void;
  /** Milliseconds of work a task at most before the page has its turn. */
  budgetMs?: number;
  /** Picked rows a block takes. */
  sliceRows?: number;
  /** The worker to sort in; false: here (tests). Default: `overlayWorker.ts`, where the page has workers. */
  worker?: false | (() => Worker);
  /** Lets the page have its turn (tests count the turns). */
  yieldToPage?: () => Promise<void>;
}

/** Picked rows a block of the stepped build takes: a few milliseconds of the page's work. */
export const OVERLAY_ASYNC_SLICE = 1 << 16;
/** Milliseconds of work a task of the build takes at most before the page has its turn. */
export const OVERLAY_TASK_MS = 6;
/** Blocks sent to the worker and not taken yet, at most: the page does not outrun it into memory. */
const IN_FLIGHT = 8;
/** Progress reported at most this often (milliseconds). */
const REPORT_MS = 100;

/** Lets the page paint and take input: a message round trip, not a 4 ms-clamped timeout. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      resolve();
    };
    ch.port2.postMessage(null);
  });
}

class Stopped extends Error {}
class WorkerFailed extends Error {}

/** `buildOverlay` without holding the page; null when there is nothing to overlay, or when `signal` ended it. */
export async function buildOverlayAsync(d: Dataset, opts: OverlayOptions, o: OverlayBuildOptions = {}): Promise<Dataset | null> {
  const budget = o.budgetMs ?? OVERLAY_TASK_MS;
  const pause = o.yieldToPage ?? nextTask;
  const known = overlayGroupsKnown(d);
  const total = (known ? 0 : d.count) + (opts.only ? d.count : 0) + d.count;
  let base = 0;
  let reported = -Infinity;
  const report = (p: OverlayProgress, force = false) => {
    const now = performance.now();
    if (!force && now - reported < REPORT_MS) return;
    reported = now;
    o.onProgress?.(p);
  };
  const stopped = () => !!o.signal?.aborted;
  let worker: Worker | null = null;
  let waiting: (() => void) | null = null;
  let inFlight = 0;
  /** The worker's failure: the build stops waiting for it and goes on here (`WorkerFailed`). */
  let broken: Error | null = null;
  // Runs `steps` a budget's worth a task; between tasks the page has its turn.
  const drive = async <T>(steps: Steps<T>): Promise<T> => {
    let t0 = performance.now();
    for (;;) {
      if (stopped()) throw new Stopped();
      if (broken) throw new WorkerFailed(broken.message);
      const r = steps.next();
      if (r.done) return r.value;
      if (performance.now() - t0 >= budget) {
        report({ stage: 'rows', done: base + r.value, total });
        await pause();
        // The worker behind: wait for it to take some.
        while (inFlight > IN_FLIGHT && !stopped() && !broken) await new Promise<void>((res) => (waiting = res));
        t0 = performance.now();
      }
    }
  };
  report({ stage: 'rows', done: 0, total }, true);
  try {
    const g = await drive(overlayGroupSteps(d));
    if (!known) base += d.count;
    if (!g || !d.time) return null;
    const mine = opts.only ? await drive(groupsWithSteps(d, g, opts.only)) : null;
    if (opts.only) base += d.count;
    if (o.worker !== false && typeof Worker !== 'undefined') {
      try {
        worker = o.worker ? o.worker() : new Worker(new URL('./overlayWorker.ts', import.meta.url), { type: 'module' });
      } catch {
        worker = null;
      }
    }
    let finished: Promise<Dataset> | null = null;
    let local: DatasetBuilder | null = null;
    const encoder = new OverlayBlockEncoder();
    if (worker) {
      const w = worker;
      finished = new Promise<Dataset>((resolve, reject) => {
        w.onmessage = (ev: MessageEvent<OverlayWorkerResponse>) => {
          const m = ev.data;
          if (m.kind === 'took') {
            inFlight--;
            const go = waiting;
            waiting = null;
            go?.();
          } else if (m.kind === 'phase') {
            if (m.done !== undefined && m.total) report({ stage: 'sort', done: m.done, total: m.total });
          } else if (m.kind === 'done') resolve(m.dataset);
          else fail(new Error(m.message));
        };
        const fail = (e: Error) => {
          broken ??= e;
          const go = waiting;
          waiting = null;
          go?.();
          reject(e);
        };
        w.onerror = (e) => fail(new Error(e.message || 'the overlay worker did not start'));
        w.onmessageerror = () => fail(new Error('a message from the overlay worker could not be read'));
      });
      // Not left unhandled while the rows are still being read (a worker that failed early).
      finished.catch(() => {});
    }
    const plan = await drive(
      overlayRowSteps(d, opts, g, mine, o.sliceRows ?? OVERLAY_ASYNC_SLICE, (block, n) => {
        if (worker) {
          const { message, transfer } = encoder.encode(block, n);
          inFlight++;
          worker.postMessage(message, transfer);
        } else {
          local ??= new DatasetBuilder(n);
          local.append(block);
        }
      }),
    );
    if (!plan) return null;
    report({ stage: 'sort', done: 0, total: 1 }, true);
    let out: Dataset;
    if (worker && finished) {
      worker.postMessage({ kind: 'finish', name: overlayName(d) });
      const stop = new Promise<never>((_, reject) => o.signal?.addEventListener('abort', () => reject(new Stopped()), { once: true }));
      out = await Promise.race([finished, stop]).catch((e: unknown) => {
        throw e instanceof Stopped ? e : new WorkerFailed(String((e as Error)?.message ?? e));
      });
      // Said in the viewer's language here, as a load the ingest worker built.
      sayDataset(out);
    } else {
      await pause();
      if (stopped() || !local) return null;
      out = (local as DatasetBuilder).finish(overlayName(d));
    }
    if (stopped()) return null;
    return finishOverlay(out, d);
  } catch (e) {
    if (e instanceof Stopped || stopped()) return null;
    // The worker failed: built here instead, in steps still (its sort holds the page, as the one-go build did).
    if (e instanceof WorkerFailed && o.worker !== false) {
      console.warn('figure overlay: the worker failed, built on the page', e.message);
      worker?.terminate();
      worker = null;
      return buildOverlayAsync(d, opts, { ...o, worker: false });
    }
    throw e;
  } finally {
    worker?.terminate();
    const go = waiting as (() => void) | null;
    waiting = null;
    go?.();
  }
}

/** Runs `steps` a budget's worth a task, the page having its turn between tasks. */
export async function runStepsAsync<T>(steps: Steps<T>, budgetMs = OVERLAY_TASK_MS, pause: () => Promise<void> = nextTask): Promise<T> {
  let t0 = performance.now();
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    if (performance.now() - t0 >= budgetMs) {
      await pause();
      t0 = performance.now();
    }
  }
}

const groupsUnderWay = new WeakMap<Dataset, Promise<OverlayGroups | null>>();

/** `overlayGroups(d)` without holding the page: one pass per dataset however many ask. */
export function overlayGroupsAsync(d: Dataset): Promise<OverlayGroups | null> {
  if (overlayGroupsKnown(d)) return Promise.resolve(overlayGroups(d));
  let p = groupsUnderWay.get(d);
  if (!p) {
    p = runStepsAsync(overlayGroupSteps(d));
    groupsUnderWay.set(d, p);
  }
  return p;
}
