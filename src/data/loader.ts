import { useStore } from '../state/store';
import type { ColumnMapping, Dataset } from '../state/types';
import type { WorkerRequest, WorkerResponse } from './ingestWorker';
import { msg, say, sayDataset } from './msg';
import type { SelectionSize, SourcePreview } from './sourcePreview';
import type { SynthOptions } from './synth';
import type { ColumnProfile } from './columnProfile';
import type { MatchCount, RowFilterClause } from './rowFilter';
import type { DataSource } from './dataSource';
import { coreEndpoint, inNativeApp, type CoreEndpoint } from './native/core';
import type { NativeFileRef } from './native/files';
import { nativeRefs } from './native/files';
import type { NativeLoad } from './native/readers';
import type { PartRequest, StreamedLoad } from './native/blocks';
import { expandContainerFiles, isContainer } from './container';
import { corePageRows, MAX_TAB_ARRAY_BYTES } from './memory';
import { openColumns } from './packed';
import { leaveInFiles } from './pageColumns';
import { rootOf } from '../state/lineage';

/** How a load may parse: files at once, and the RAM budget they share. */
export interface ParseBudget {
  threads: number;
  /** Bytes. */
  ram: number;
  /** Rows the page keeps of a load the core builds, where fewer do than there is room for. */
  pageRows?: number;
}

export interface LoaderProgress {
  label: string;
  fraction: number | null;
  rows: number;
}

/**
 * `Omit` over a union collapses it to the intersection of its members' keys, so
 * it has to be distributed by hand to keep each request variant intact.
 */
type UnidentifiedRequest = WorkerRequest extends infer R
  ? R extends { id: number }
    ? Omit<R, 'id'>
    : never
  : never;

/**
 * Main-thread client for the ingest worker.
 *
 * One long-lived worker rather than one per job: spinning up a worker costs tens
 * of milliseconds and, more importantly, re-parses and re-JITs the parser each
 * time, which is measurable against the files this handles. A load of several
 * files with more than one parser thread starts parser workers of its own from
 * there, for that load only; that cost is paid once per load, not per file.
 *
 * The worker speaks in messages, having no language of its own; they are said
 * here, in the viewer's, before anything reaches the UI.
 */
/**
 * The tables to read for `files`: each `.3dheat` container replaced by its
 * tables, as the pickers do (`expandContainers`). Done here as well, so a
 * caller that hands the loader a container itself (the dev hooks, a probe, a
 * drop that bypassed the picker) never has it read as text. Files that hold no
 * container come back as they are, without a wait.
 */
export async function tablesOf(files: File[]): Promise<File[]> {
  return files.some((f) => isContainer(f.name)) ? expandContainerFiles(files) : files;
}

/** Shortest gap between two progress reports of one job, in milliseconds. */
const PROGRESS_MS = 100;

export class Loader implements DataSource {
  readonly kind: DataSource['kind'] = 'local';
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    {
      resolve: (v: never) => void;
      reject: (e: Error) => void;
      onProgress?: (p: LoaderProgress) => void;
    }
  >();

  private ensure(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./ingestWorker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (ev: MessageEvent<WorkerResponse>) => this.handle(ev.data);
    w.onerror = (ev) => {
      // A worker-level error kills every job it was running.
      const err = new Error(ev.message || say(msg('data.loader.crashed')));
      for (const [, p] of this.pending) p.reject(err);
      this.pending.clear();
    };
    this.worker = w;
    return w;
  }

  private handle(res: WorkerResponse): void {
    if (res.kind === 'part') {
      // A part of a block the worker asks this thread to send (`relayParts`): not the job's answer.
      void this.sendPart(res).then(
        (rows) => this.worker?.postMessage({ id: res.id, kind: 'part-done', seq: res.seq, rows }),
        (err: unknown) => this.worker?.postMessage({ id: res.id, kind: 'part-done', seq: res.seq, error: err instanceof Error ? err.message : String(err) }),
      );
      return;
    }
    const entry = this.pending.get(res.id);
    if (!entry) return;
    if (res.kind !== 'progress') {
      const slot = this.lastProgress.get(res.id);
      if (slot?.timer) clearTimeout(slot.timer);
      this.lastProgress.delete(res.id);
    }
    switch (res.kind) {
      case 'progress':
        this.progress(res.id, entry, { label: say(res.label), fraction: res.fraction, rows: res.rows });
        break;
      case 'preview':
        this.pending.delete(res.id);
        (entry.resolve as (v: SourcePreview) => void)(res.preview);
        break;
      case 'measure':
        this.pending.delete(res.id);
        (entry.resolve as (v: SelectionSize) => void)(res.size);
        break;
      case 'profile':
        this.pending.delete(res.id);
        (entry.resolve as (v: ColumnProfile[]) => void)(res.profile);
        break;
      case 'count':
        this.pending.delete(res.id);
        (entry.resolve as (v: MatchCount) => void)(res.count);
        break;
      case 'dataset':
        this.pending.delete(res.id);
        openColumns(res.dataset);
        sayDataset(res.dataset);
        (entry.resolve as (v: Dataset) => void)(res.dataset);
        break;
      case 'streamed':
        this.pending.delete(res.id);
        (entry.resolve as (v: StreamedLoad) => void)(res.load);
        break;
      case 'error':
        this.pending.delete(res.id);
        entry.reject(new Error(say(res.message)));
        break;
    }
  }

  /** Sends a part of a block for the worker: only the app's loads (`NativeDataSource`) have any. */
  protected sendPart(_part: PartRequest): Promise<number> {
    return Promise.reject(new Error('no core to send a block to'));
  }

  /**
   * Progress at most every `PROGRESS_MS` per job, the latest one winning.
   *
   * Each report re-renders the load panel on the main thread, and a mass load
   * of many files in parallel parser threads sends hundreds a second: frames
   * of 100 ms and more while 200 matches loaded. Nobody reads a progress line
   * faster than this, so nothing is lost but the hitches.
   */
  private readonly lastProgress = new Map<number, { at: number; timer: ReturnType<typeof setTimeout> | null; next: LoaderProgress | null }>();

  private progress(id: number, entry: { onProgress?: (p: LoaderProgress) => void }, p: LoaderProgress): void {
    if (!entry.onProgress) return;
    const now = performance.now();
    let slot = this.lastProgress.get(id);
    if (!slot) {
      slot = { at: -Infinity, timer: null, next: null };
      this.lastProgress.set(id, slot);
    }
    if (now - slot.at >= PROGRESS_MS) {
      slot.at = now;
      slot.next = null;
      entry.onProgress(p);
      return;
    }
    slot.next = p;
    if (slot.timer) return;
    const s = slot;
    s.timer = setTimeout(() => {
      s.timer = null;
      if (!s.next || !this.pending.has(id)) return;
      s.at = performance.now();
      const q = s.next;
      s.next = null;
      entry.onProgress?.(q);
    }, PROGRESS_MS - (now - slot.at));
  }

  protected send<T>(req: UnidentifiedRequest, onProgress?: (p: LoaderProgress) => void): Promise<T> {
    const id = this.nextId++;
    const worker = this.ensure();
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: never) => void,
        reject,
        onProgress,
      });
      worker.postMessage({ ...req, id } as WorkerRequest);
    });
  }

  async preview(file: File, delimiter?: string): Promise<SourcePreview> {
    // A container previews as its first table.
    const [table = file] = await tablesOf([file]);
    return this.send<SourcePreview>({ kind: 'preview', file: table, delimiter });
  }

  /** Exact row totals from Parquet footers; estimates for CSV. */
  async measure(files: File[]): Promise<SelectionSize> {
    return this.send<SelectionSize>({ kind: 'measure', files: await tablesOf(files) });
  }

  /** Every column of a Parquet file, for the pre-filter and the column costs. */
  async profile(file: File): Promise<ColumnProfile[]> {
    const [table = file] = await tablesOf([file]);
    return this.send<ColumnProfile[]>({ kind: 'profile', file: table });
  }

  /** Rows a row filter keeps across a selection; a sample past `timeMs`. */
  async count(files: File[], clauses: RowFilterClause[], timeMs?: number): Promise<MatchCount> {
    return this.send<MatchCount>({ kind: 'count', files: await tablesOf(files), clauses, timeMs });
  }

  ingest(
    picked: File[],
    mapping: ColumnMapping,
    columns: string[],
    name: string,
    stride: number,
    expectedRows: number,
    onProgress?: (p: LoaderProgress) => void,
    /**
     * The parser threads and RAM budget to load within. The budgets chosen in
     * the resource panel unless given, which is what every load should use.
     */
    budget?: ParseBudget,
  ): Promise<Dataset> {
    // Containers opened first; without one the request goes out at once, as it always did.
    if (picked.some((f) => isContainer(f.name))) {
      return tablesOf(picked).then((files) => this.ingest(files, mapping, columns, name, stride, expectedRows, onProgress, budget));
    }
    const files = picked;
    const chosen = useStore.getState().budgets;
    const { threads, ram } = budget ?? { threads: chosen.cpu, ram: chosen.ram };
    const send = (native?: NativeLoad) =>
      this.send<Dataset>(
        { kind: 'ingest', files, mapping, columns, name, stride, expectedRows, threads, ramBudget: ram, ...(native ? { native } : {}) },
        onProgress,
      );
    // Sent at once without a core, as it always was.
    const core = this.withCore(files);
    return core ? core.then(send) : send();
  }

  /** The core a load is read with, if any: none in a browser. */
  protected withCore(_files: File[]): Promise<NativeLoad | undefined> | null {
    return null;
  }

  synth(opts: SynthOptions, onProgress?: (p: LoaderProgress) => void): Promise<Dataset> {
    return this.send<Dataset>({ kind: 'synth', opts }, onProgress);
  }

  /**
   * Drop the worker and reject anything outstanding.
   *
   * Used to cancel: there is no way to interrupt a synchronous parse loop from
   * outside, so terminating the thread is the only real cancel available. The
   * parser workers a load started belong to that thread and end with it.
   */
  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    for (const [, p] of this.pending) p.reject(new Error(say(msg('data.loader.cancelled'))));
    this.pending.clear();
  }
}

/**
 * The native app's data source: the same worker and readers, with the app's
 * core reading every file it can be given by name (`data/native`). Files it
 * cannot be given - made in the page, or on a system that does not hand over
 * paths - are read in the worker as in a browser.
 */
export class NativeDataSource extends Loader {
  override readonly kind: DataSource['kind'] = 'native';
  /** The datasets the core holds for this page, given back once the view no longer shows them (`NativeHolds`). */
  private holds = new NativeHolds();
  private watching = false;

  protected override withCore(files: File[]): Promise<NativeLoad | undefined> {
    return Promise.all([nativeRefs(files), coreEndpoint()]).then(([refs, core]) => (refs.some((r) => r) ? { core, refs } : undefined));
  }

  /**
   * A Parquet selection the core can build is built there whole (`nativeBuild`):
   * the page takes the finished columns and the engine the finished chunks.
   * Anything else - CSV, Tacview, OCAP, the geo formats, ISO-8601 times, a file
   * the core cannot open, a mix - the worker parses as it always did, and the
   * core builds the dataset of its blocks (`blockBuild`, FB12-D1). Either way the
   * rows are the core's, judged against the machine (`buildsInCore`).
   */
  override ingest(
    picked: File[],
    mapping: ColumnMapping,
    columns: string[],
    name: string,
    stride: number,
    expectedRows: number,
    onProgress?: (p: LoaderProgress) => void,
    budget?: ParseBudget,
  ): Promise<Dataset> {
    const here = (files: File[]) => super.ingest(files, mapping, columns, name, stride, expectedRows, onProgress, budget);
    if (!sharedOrServer() || nativeBuildOff()) return here(picked);
    return (async () => {
      const files = await tablesOf(picked);
      // Loaded with the app only: the browser's bundle never carries it.
      const { buildPath, isRefusal, nativeBuild } = await import('./native/build');
      const [refs, core] = await Promise.all([nativeRefs(files), coreEndpoint()]);
      const { path, why } = buildPath(files, refs, mapping, { blocks: blockBuildOff() });
      if (path === 'page') {
        console.info(`[3dheat native] built in the page: ${why}`);
        return here(files);
      }
      if (path === 'blocks') {
        console.info(`[3dheat native] built in the core of the page's blocks: ${why}`);
        return this.blockBuild(files, refs, core, mapping, columns, name, stride, expectedRows, onProgress, budget);
      }
      try {
        // A load too large for the page leaves the columns no view reads in the files, before any row is left out.
        const kept = leaveInFiles(mapping, expectedRows / Math.max(1, stride), files.length);
        const { ram } = useStore.getState().budgets;
        const pageRows = budget?.pageRows ?? nativePageRows(corePageRows(kept, expectedRows, files.length, ram));
        const ds = await nativeBuild({ core, files, refs: refs as NativeFileRef[], mapping: kept, name, stride, expectedRows, onProgress, pageRows, pageRoom: budget?.pageRows ? 0 : nativePageRoom(ram) });
        this.hold(ds, core);
        return ds;
      } catch (err) {
        if (!isRefusal(err)) throw err;
        console.info(`[3dheat native] built in the page: ${(err as Error).message}`);
        return here(files);
      }
    })();
  }

  /**
   * The files parsed by the worker, each block sent to a build in the core
   * (`streamFiles`), which merges and finishes them (`finishBlockBuild`). The page
   * holds the blocks in flight, then its copy of the finished columns.
   */
  private async blockBuild(
    files: File[],
    refs: Array<NativeFileRef | null>,
    core: CoreEndpoint,
    mapping: ColumnMapping,
    columns: string[],
    name: string,
    stride: number,
    expectedRows: number,
    onProgress?: (p: LoaderProgress) => void,
    budget?: ParseBudget,
  ): Promise<Dataset> {
    const [{ finishBlockBuild }, { sharedAvailable }] = await Promise.all([import('./native/build'), import('./native/shared')]);
    const chosen = useStore.getState().budgets;
    const { threads, ram } = budget ?? { threads: chosen.cpu, ram: chosen.ram };
    const token = `s${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      const load = await this.send<StreamedLoad>(
        { kind: 'stream', files, mapping, columns, name, stride, expectedRows, threads, ramBudget: ram, native: { core, refs, build: { token, shared: sharedAvailable() } } },
        onProgress,
      );
      const pageRows = budget?.pageRows ?? nativePageRows(corePageRows(mapping, expectedRows, files.length, ram));
      const ds = await finishBlockBuild({ core, files, load, mapping, name, stride, expectedRows, onProgress, pageRows, pageRoom: budget?.pageRows ? 0 : nativePageRoom(ram) });
      this.hold(ds, core);
      return ds;
    } catch (err) {
      // A load that failed or was cancelled: the rows the core merged so far go.
      void import('./native/blocks').then((m) => m.dropBuild(core, token));
      throw err;
    }
  }

  /**
   * What `ingest` decides first, before the fit check: whether the core builds
   * the load - a Parquet selection it reads itself, or (FB12-D1) any other the
   * page parses for it. Then the rows are judged against the machine, not the tab.
   */
  async buildsInCore(picked: File[], mapping: ColumnMapping): Promise<boolean> {
    if (!sharedOrServer() || nativeBuildOff()) return false;
    const files = await tablesOf(picked);
    const { buildPath } = await import('./native/build');
    return buildPath(files, await nativeRefs(files), mapping, { blocks: blockBuildOff() }).path !== 'page';
  }

  /** A part of a block, written into memory shared with the core (`sendPartShared`). */
  protected override async sendPart(part: PartRequest): Promise<number> {
    const [{ sendPartShared }, core] = await Promise.all([import('./native/blocks'), coreEndpoint()]);
    return sendPartShared(core, part.body, part.payload);
  }

  /** Gives the core's copy back once the view shows another dataset. */
  private hold(ds: Dataset, core: CoreEndpoint): void {
    if (!this.watching) {
      this.watching = true;
      useStore.subscribe((s, prev) => {
        if (s.dataset === prev.dataset) return;
        for (const h of this.holds.shown(heldHandle(prev.dataset), heldHandle(s.dataset))) this.close(h);
      });
    }
    if (ds.native) this.holds.ingested(ds.native.handle, core);
  }

  discard(ds: Dataset): void {
    if (ds.native && ds.native.handle !== heldHandle(useStore.getState().dataset)) this.close(this.holds.discard(ds.native.handle));
  }

  private close(h: { handle: number; core: CoreEndpoint } | null): void {
    if (h) void import('./native/build').then((m) => m.closeNative(h.core, h.handle));
  }
}

/**
 * The core's dataset `d` shows: its own, or - for a dataset made from a loaded one (the figure
 * overlay standing in for it, `state/lineage.ts`) - the loaded one's. The overlay is a copy the page
 * built, but the loaded data is still the data and comes back when its mode ends: giving its
 * columns back when the overlay took the view emptied them, and nothing drew afterwards
 * (capacity benchmark 2026-12-13, 20 million rows and more).
 */
export function heldHandle(d: Dataset | null | undefined): number | null {
  if (!d) return null;
  // The loaded one's first: an overlay the core built holds a handle of its own (`match/overlayCore.ts`),
  // which its builder gives back (`ui/replay/FigureOverlay.tsx`), never the load's holds.
  return rootOf(d).native?.handle ?? d.native?.handle ?? null;
}

/**
 * Which of the core's datasets to give back (R2: each load used to keep the one before it in the
 * app's memory for good, as `hold` overwrote it before the view had switched). A dataset is given
 * back when the view stops showing it, or when it is discarded unshown; one built but not shown yet
 * (a load between its build and its frame) is kept.
 */
export class NativeHolds<C = CoreEndpoint> {
  private held = new Map<number, C>();

  ingested(handle: number, core: C): void {
    this.held.set(handle, core);
  }

  /** The view went from `prev` to `next`: the ones to give back. */
  shown(prev: number | null, next: number | null): Array<{ handle: number; core: C }> {
    if (prev === null || prev === next) return [];
    const core = this.held.get(prev);
    if (core === undefined) return [];
    this.held.delete(prev);
    return [{ handle: prev, core }];
  }

  /** A dataset never shown: give it back. */
  discard(handle: number): { handle: number; core: C } | null {
    const core = this.held.get(handle);
    if (core === undefined) return null;
    this.held.delete(handle);
    return { handle, core };
  }

  get size(): number {
    return this.held.size;
  }
}

/** Builds in the core unless switched off (`localStorage['heat3d.nativeBuild'] = 'off'`, for comparing). */
function nativeBuildOff(): boolean {
  try {
    return globalThis.localStorage?.getItem('heat3d.nativeBuild') === 'off';
  } catch {
    return false;
  }
}

/**
 * Loads the core does not read itself built in the page, as before FB12-D1
 * (`localStorage['heat3d.blockBuild'] = 'off'`, for comparing).
 */
function blockBuildOff(): boolean {
  try {
    return globalThis.localStorage?.getItem('heat3d.blockBuild') === 'off';
  } catch {
    return false;
  }
}

/**
 * The page's row ceiling for a core-built load: `heat3d.nativePageRows` when set,
 * else what free memory allows (`nativePageRowsFor`, at most `NATIVE_PAGE_ROWS`).
 */
function nativePageRows(fallback: number): number {
  try {
    const v = Number(globalThis.localStorage?.getItem('heat3d.nativePageRows'));
    return v > 0 ? v : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Bytes of a core-built load's columns the page has room for: `pageRows` is worked out before the files are read, a
 * whole column for each; the core knows what they take packed (`packed.ts`) and keeps every row for the page where
 * that fits. None with `heat3d.nativePageRows` set: that is the page's rows then.
 */
function nativePageRoom(ram: number): number {
  return nativePageRows(0) > 0 ? 0 : Math.min(ram, MAX_TAB_ARRAY_BYTES) / 2;
}

/** The core build runs on the page's main thread (where shared buffers arrive). */
function sharedOrServer(): boolean {
  return typeof document !== 'undefined';
}

/** Where the viewer's data comes from: this page's worker, or in the native app its core. */
export const loader: DataSource = inNativeApp() ? new NativeDataSource() : new Loader();

// What the app's smoke run drives (`data/native/devHook.ts`): the app only.
if (inNativeApp()) {
  // Only the smoke's: a page loaded again while its network process restarts goes on without it (reports of 2026-12-12).
  void import('./native/devHook').then((m) => m.installNativeHook()).catch((e) => console.warn('native hook:', e));
}
