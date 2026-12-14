/**
 * The figure overlay built by the app's core (`docs/native-app.md`): its blocks go to a build in the
 * core as they are read, as a load the page parses does (`BeginBuild`, `AppendBlock` through memory
 * shared with the core), and the core sorts and finishes it (`FinishBuild`) and holds its rows. The
 * page keeps only a thinned copy (`overlayPageRows`): from 1,000 figures, where the GPU places them
 * from the core's keys over every row (`render/native/nativeTracks.ts`), each unit's rows as its keys
 * keep them at the narrowest tolerance that fits the copy, and every event row (`PageByKeys`). Before
 * (2026-12-14) the page held the whole overlay: 50.6 bytes a row where the GPU places the figures,
 * with a peak of about 53 in the worker that sorted it.
 */

import type { SourceBlock } from '../data/builder';
import type { Dataset } from '../state/types';
import { GPU_TRACKS_FROM_OVERLAY, gpuTracksForced } from '../render/gpuTracks/forced';

/** Where the overlay's blocks go instead of the page's worker (`buildOverlayAsync`). */
export interface OverlayCoreSink {
  /** Starts the build. */
  begin(rows: number): Promise<void>;
  /** Sends a block: its rows are copied at once (the step's arrays are scratch). */
  append(block: SourceBlock): void;
  /** Resolves once at most `OVERLAY_CORE_QUEUE_BYTES` wait to be sent; throws once a send failed. */
  room(): Promise<void>;
  /** Every block sent, the dataset the core finished; `pageRows` of it for the page. */
  finish(o: { name: string; rows: number; pageRows: number; byKeys: OverlayPageByKeys | null; onSort?: (fraction: number) => void }): Promise<Dataset>;
  /** Gives the build up (stopped or failed). */
  drop(): void;
}

/** How the page's copy is chosen by the keys (`FinishBuild.page_by_keys`). */
export interface OverlayPageByKeys {
  units: number;
  events: string;
  own: string[];
}

/** Bytes of blocks waiting to be sent at most before the build's next step waits for them. */
export const OVERLAY_CORE_QUEUE_BYTES = 64 << 20;
/** Bytes a payload buffer is made with at least, and how many are kept for the next parts. */
const OVERLAY_POOL_BYTES = 16 << 20;
const OVERLAY_POOL_KEPT = 8;
/** Rows a block of the core's build takes: about 10 MB, a few milliseconds to read, one shared part. */
export const OVERLAY_CORE_SLICE = 1 << 18;
/** The page's copy holds at least this many rows (all of a smaller overlay)... */
export const OVERLAY_PAGE_MIN_ROWS = 1 << 20;
/** ...and else this share of them: about 6 bytes a row on the page, labels within the keys' tolerance of the figures. */
export const OVERLAY_PAGE_PART = 1 / 10;

/**
 * Rows of an overlay of `rows` rows and `figures` figures the page keeps. Where the page places the
 * figures on the CPU (under 1,000, or `?gputracks=0`) every row: its motion model draws them. Where the
 * GPU places them it draws them from the core's keys over every row, and the page's copy serves the
 * labels, the picks and the cards.
 */
export function overlayPageRows(rows: number, figures: number, forced: boolean | null = gpuTracksForced()): number {
  const gpu = forced !== false && (forced === true || figures >= GPU_TRACKS_FROM_OVERLAY);
  if (!gpu) return rows;
  return Math.min(rows, Math.max(OVERLAY_PAGE_MIN_ROWS, Math.ceil(rows * OVERLAY_PAGE_PART)));
}

/** Off by `localStorage['heat3d.overlayCore'] = 'off'` (built on the page and in its worker, as before; for comparing). */
export function overlayCoreOff(): boolean {
  try {
    return globalThis.localStorage?.getItem('heat3d.overlayCore') === 'off';
  } catch {
    return false;
  }
}

/** The sink into the app's core, where the page shares memory with it; null in a browser. */
export async function coreOverlaySink(): Promise<OverlayCoreSink | null> {
  if (typeof document === 'undefined' || overlayCoreOff()) return null;
  const { inNativeApp, coreEndpoint } = await import('../data/native/core');
  if (!inNativeApp()) return null;
  const { sharedAvailable } = await import('../data/native/shared');
  if (!sharedAvailable()) return null;
  const [core, blocks, build] = await Promise.all([coreEndpoint(), import('../data/native/blocks'), import('../data/native/build')]);
  const { call } = await import('../data/native/core');
  const shared = await import('../data/native/shared');
  // Where the build's time goes (the capacity probe reads it, `__heat3dOverlayCore`).
  const stats = { parts: 0, bytes: 0, uploadMs: 0, takeMs: 0, appendMs: 0, finishMs: 0, sendMs: 0 };
  (globalThis as { __heat3dOverlayCore?: typeof stats }).__heat3dOverlayCore = stats;
  const timed = async <T>(key: 'uploadMs' | 'takeMs' | 'appendMs', p: Promise<T>): Promise<T> => {
    const t0 = performance.now();
    try {
      return await p;
    } finally {
      stats[key] += performance.now() - t0;
    }
  };
  const io = {
    call: ((at, body, expect, payload) => timed(body.case === 'shareUpload' ? 'uploadMs' : 'appendMs', call(at, body, expect, payload))) as typeof call,
    take: (id: number) => timed('takeMs', shared.takeShared(id)),
    release: shared.releaseShared,
    prepare: shared.prepareShared,
  };
  const token = `o${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let chain: Promise<void> = Promise.resolve();
  let waiting = 0;
  let failed: unknown = null;
  const waiters: Array<() => void> = [];
  // The parts' payloads in a few buffers used again once sent: a load of 200 million rows made
  // gigabytes of them for the page's garbage collector otherwise (about 50 bytes a row at the peak).
  const pool: ArrayBuffer[] = [];
  const alloc = (bytes: number) => {
    const i = pool.findIndex((b) => b.byteLength >= bytes);
    const buf = i >= 0 ? pool.splice(i, 1)[0] : new ArrayBuffer(Math.max(bytes, OVERLAY_POOL_BYTES));
    return new Uint8Array(buf, 0, bytes);
  };
  const wake = () => {
    while ((waiting <= OVERLAY_CORE_QUEUE_BYTES || failed) && waiters.length) waiters.shift()!();
  };
  return {
    async begin(rows) {
      await call(core, { case: 'beginBuild', value: { token, expectedRows: BigInt(Math.max(0, Math.floor(rows))) } }, 'buildBegun');
    },
    append(block) {
      const parts = blocks.blockRequests(token, block, undefined, blocks.SHARED_PART_BYTES, alloc);
      const bytes = parts.reduce((n, p) => n + p.payload.byteLength, 0);
      waiting += bytes;
      chain = chain.then(async () => {
        try {
          if (failed) return;
          const t0 = performance.now();
          for (const q of parts) {
            await blocks.sendPartShared(core, q.body, q.payload, io);
            stats.parts++;
            stats.bytes += q.payload.byteLength;
          }
          stats.sendMs += performance.now() - t0;
        } catch (e) {
          failed ??= e;
        } finally {
          for (const q of parts) if (pool.length < OVERLAY_POOL_KEPT) pool.push(q.payload.buffer as ArrayBuffer);
          waiting -= bytes;
          wake();
        }
      });
    },
    async room() {
      if (failed) throw failed;
      if (waiting > OVERLAY_CORE_QUEUE_BYTES) await new Promise<void>((resolve) => waiters.push(resolve));
      if (failed) throw failed;
    },
    async finish({ name, rows, pageRows, byKeys, onSort }) {
      await chain;
      if (failed) throw failed;
      const t0 = performance.now();
      const out = await build.finishMadeBlocks({
        core,
        token,
        rows,
        name,
        pageRows,
        ...(byKeys ? { pageByKeys: byKeys } : {}),
        onProgress: (p) => p.fraction !== null && onSort?.(p.fraction),
      });
      stats.finishMs = performance.now() - t0;
      return out;
    },
    drop() {
      failed ??= new Error('stopped');
      wake();
      void chain.then(() => blocks.dropBuild(core, token));
    },
  };
}
