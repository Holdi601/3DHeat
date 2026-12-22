/**
 * The figure overlay built without holding the page (capacity benchmark 2026-12-13: at 200 million
 * rows the one-go build held the page 48 s, and about 2 s per 20 million rows before that).
 *
 * The passes over the loaded rows run in steps of a few milliseconds, the page painting and taking
 * input between them; each block of the overlay's rows goes to a worker as it is read, and the worker
 * sorts and finishes the dataset (the longest part) and hands it back by transfer. The progress is
 * reported as it goes (the view's status line, `OverlayBuildStatus`). Where there is no worker (tests),
 * the blocks are built here, the passes still in steps. In the app the blocks go to the core instead,
 * which sorts and holds the overlay, the page keeping a thinned copy (`overlayCore.ts`).
 */

import { DatasetBuilder } from '../data/builder';
import { sayDataset } from '../data/msg';
import type { Dataset } from '../state/types';
import {
  figuresAtLeastSteps,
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
import { coreOverlaySink, OVERLAY_CORE_SLICE, overlayPageRows, type OverlayCoreSink, type OverlayPageByKeys } from './overlayCore';
import { unitsPerMetreOf } from '../data/worldUnits';
import { GPU_TRACKS_FROM_OVERLAY, gpuTracksForced } from '../render/gpuTracks/forced';
import { positionRows } from '../figures/motion';
import { PAGE_COLUMN_ROOM } from '../data/pageColumns';
import { MOUNT_COLUMNS } from '../figures/mounts';
import { POSTURE_COLUMNS } from '../figures/personMotion';
import { NAME_COLUMN, TYPE_COLUMN } from '../figures/replay';
import { EVENT_COLUMNS } from '../render/gpuTracks/extras';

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
  /**
   * Where the blocks go to be finished and held: the app's core (`overlayCore.ts`; default: where the
   * page shares memory with it), or null for the page and its worker.
   */
  core?: OverlayCoreSink | null;
  /** Said once when the overlay is built on the page where the core should have built it, or with fewer columns. */
  onNote?: (n: OverlayNote) => void;
}

/** Why an overlay was built on the page, how big with every column, and whether only the columns the figures draw from came along. */
export interface OverlayNote {
  why: string;
  rows: number;
  bytes: number;
  slim: boolean;
  /** Every how many of each unit's positions are kept (1: all); shots, hits and explosions all stay. */
  step: number;
}

/** Bytes an overlay built on the page may take before it takes only the columns the figures draw from. */
export const OVERLAY_PAGE_ROOM = PAGE_COLUMN_ROOM / 2;
/** Bytes a row of the overlay takes besides its columns: position, time, pair, team, group (and the sort's copy). */
const OVERLAY_ROW_BYTES = 48;

/** Columns the figures, their shots and explosions read (`gpuTracks/store.ts`, `extras.ts`), and who is on which side. */
const FIGURE_COLUMNS = new Set([...MOUNT_COLUMNS, ...EVENT_COLUMNS, ...POSTURE_COLUMNS].map((c) => c.toLowerCase()));
const SIDE_COLUMN = /^(team|side|alive|health|hp|life|roll|speed|unitKind|unitType)$/i;

/**
 * The bytes an overlay of `d` built on the page takes, and which columns it takes along: every one where that fits
 * `room`, else those the figures draw from. Every one at 43 War Thunder battles was 18 million rows of 161 columns on
 * top of the loaded data's: the page's arrays at their end and not one unit drawn (2026-12-21).
 */
export function overlayPageColumns(d: Dataset, room = OVERLAY_PAGE_ROOM): { bytes: number; all: number; keep: ((name: string) => boolean) | null; step: number } {
  // 4 bytes a column a row: the overlay's columns are, whatever the loaded ones are kept in (1 or 2 for few labels).
  const per = d.attrs.reduce((n, a) => n + (a.data ? 4 : 0), OVERLAY_ROW_BYTES);
  if (d.count * per <= room) return { bytes: d.count * per, all: d.count * per, keep: null, step: 1 };
  const keep = (name: string) => {
    const n = name.trim();
    return FIGURE_COLUMNS.has(n.toLowerCase()) || NAME_COLUMN.test(n) || TYPE_COLUMN.test(n) || SIDE_COLUMN.test(n);
  };
  const slim = d.attrs.reduce((n, a) => n + (a.data && keep(a.name) ? 4 : 0), OVERLAY_ROW_BYTES);
  // Not even those fit: every few of each unit's positions (the slim build of 43 War Thunder battles held 18.7 GB, 2026-12-22).
  const step = d.count * slim <= room ? 1 : Math.ceil((d.count * slim) / room);
  return { bytes: Math.ceil((d.count * slim) / step), all: d.count * per, keep, step };
}

/**
 * The rows an overlay built on the page keeps at `step` (`OverlayOptions.thin`): every `step`th position of each
 * unit, and every row that is not a position - a shot, a hit, an explosion, a death - whatever the step. Null at 1.
 */
export function overlayThin(d: Dataset, step: number): OverlayOptions['thin'] {
  if (step <= 1) return null;
  const ev = d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?$/i.test(a.name.trim()));
  const { own } = positionRows(d);
  const events = ev && own ? (ev.data as Uint32Array) : null;
  const person = d.personId;
  const seen = new Uint32Array(Math.max(1, d.personLabels.length));
  return {
    rows: Math.ceil(d.count / step),
    keep: (row) => {
      if (events && !own![events[row]]) return true;
      const p = person ? person[row] : 0;
      return seen[p]++ % step === 0;
    },
  };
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
  let total = (known ? 0 : d.count) + (opts.only ? d.count : 0) + d.count;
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
  const drive = async <T>(steps: Steps<T>, held?: () => Promise<void> | null): Promise<T> => {
    let t0 = performance.now();
    for (;;) {
      if (stopped()) throw new Stopped();
      if (broken) throw new WorkerFailed(broken.message);
      const r = steps.next();
      if (r.done) return r.value;
      // The core behind (its blocks waiting to be sent): wait for it.
      const w = held?.();
      if (w) {
        await w;
        t0 = performance.now();
      }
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
    // In the app, an overlay whose figures the GPU places goes to the core (`overlayCore.ts`); one the CPU
    // draws needs every row on the page anyway, and is built here as before.
    let core = o.core === undefined ? await coreOverlaySink().catch(() => null) : o.core;
    if (core && o.core === undefined) {
      const forced = gpuTracksForced();
      if (forced !== true) {
        total += d.count;
        const gpu = forced !== false && (await drive(figuresAtLeastSteps(d, opts, g, mine, GPU_TRACKS_FROM_OVERLAY)));
        base += d.count;
        if (!gpu) core = null;
      }
    }
    if (core) {
      try {
        return await buildInCore(d, opts, g, mine, core, drive, report, stopped, o.sliceRows);
      } catch (e) {
        core.drop();
        if (e instanceof Stopped || stopped()) return null;
        // The core could not take it: built here and in the worker, as in a browser.
        const why = String((e as Error)?.message ?? e);
        console.warn('figure overlay: the core did not build it, built on the page', why);
        const fit = overlayPageColumns(d);
        o.onNote?.({ why, rows: d.count, bytes: fit.all, slim: !!fit.keep, step: fit.step });
        return buildOverlayAsync(d, { ...opts, columns: fit.keep, thin: overlayThin(d, fit.step) }, { ...o, core: null });
      }
    }
    if (opts.columns === undefined) {
      // On the page from the start (a browser, a small overlay): all its columns where they fit, else the figures'.
      const fit = overlayPageColumns(d);
      opts = { ...opts, columns: fit.keep, thin: opts.thin ?? overlayThin(d, fit.step) };
      if (fit.keep) o.onNote?.({ why: '', rows: d.count, bytes: fit.all, slim: true, step: fit.step });
    }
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

/**
 * The overlay's blocks into the app's core (`overlayCore.ts`), which sorts and holds its rows; the
 * dataset of the page's copy of them.
 */
async function buildInCore(
  d: Dataset,
  opts: OverlayOptions,
  g: OverlayGroups,
  mine: Set<number> | null,
  core: OverlayCoreSink,
  drive: <T>(steps: Steps<T>, held?: () => Promise<void> | null) => Promise<T>,
  report: (p: OverlayProgress, force?: boolean) => void,
  stopped: () => boolean,
  sliceRows?: number,
): Promise<Dataset | null> {
  await core.begin(d.count);
  let figures = 0;
  // Each block goes as it is read; a step waits while the core is behind (`room`).
  const behind = { wait: null as Promise<void> | null };
  const plan = await drive(
    overlayRowSteps(d, opts, g, mine, sliceRows ?? OVERLAY_CORE_SLICE, (block) => {
      figures = block.personLabels.length;
      core.append(block);
      behind.wait = core.room();
      behind.wait.catch(() => {});
    }),
    () => behind.wait,
  );
  if (!plan) {
    core.drop();
    return null;
  }
  if (behind.wait) await behind.wait;
  if (stopped()) throw new Stopped();
  report({ stage: 'sort', done: 0, total: 1 }, true);
  const pageRows = overlayPageRows(plan.rows, figures);
  const out = await core.finish({
    name: overlayName(d),
    rows: plan.rows,
    pageRows,
    byKeys: pageRows < plan.rows ? pageByKeysOf(d) : null,
    onSort: (f) => report({ stage: 'sort', done: Math.round(f * 1000), total: 1000 }),
  });
  if (stopped()) {
    // Built, but no longer wanted: the core gives its rows back.
    const n = out.native;
    if (n) void import('../data/native/build').then(async (m) => m.closeNative(await (await import('../data/native/core')).coreEndpoint(), n.handle));
    return null;
  }
  return finishOverlay(out, d);
}

/** The page's copy chosen by the keys (`PageByKeys`): the data's units a metre, its events column and the labels that are own positions. */
export function pageByKeysOf(d: Dataset): OverlayPageByKeys {
  const ev = d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?$/i.test(a.name.trim()));
  const { own } = positionRows(d);
  const labels = ev && own ? ev.categories!.filter((_, i) => own[i]).map((c) => c.trim()) : [];
  return { units: unitsPerMetreOf(d), events: ev && own ? ev.name : '', own: labels };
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
