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
import type { BodyInit } from '../data/native/core';
import type { Dataset } from '../state/types';
import { GPU_TRACKS_FROM_OVERLAY, gpuTracksForced } from '../render/gpuTracks/forced';

/** Where the overlay's blocks go instead of the page's worker (`buildOverlayAsync`). */
export interface OverlayCoreSink {
  /** Starts the build. */
  begin(rows: number, byHand: string[]): Promise<void>;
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
const OVERLAY_POOL_KEPT = 4;
/** Rows a block of the core's build takes: about 30 MB, one shared part (each part waits for the page's tasks twice). */
export const OVERLAY_CORE_SLICE = 1 << 20;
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

/** Where the build's time goes (the capacity probe reads it, `__heat3dOverlayCore`). */
export interface OverlayCoreStats {
  parts: number;
  bytes: number;
  uploadMs: number;
  takeMs: number;
  appendMs: number;
  finishMs: number;
  sendMs: number;
}

/** What the sender asks of the core: its calls, and the memory it shares (`data/native/shared.ts`). */
export interface OverlayPartIo {
  /** Memory for `bytes`, its id once the core shared it. */
  upload(bytes: number): Promise<bigint>;
  take(id: number): Promise<ArrayBuffer>;
  release(buf: ArrayBuffer): void;
  /** `AppendBlock` with its payload in the memory shared as `shared`, kept by the core for a later part (`keep_shared`). */
  append(body: BodyInit, shared: bigint): Promise<void>;
}

/** A part of a block: its request, its payload (in a buffer `pool` may use again once copied). */
export interface OverlayPart {
  body: BodyInit;
  payload: Uint8Array;
}

/** Memory shared with the core the parts take turns in: one written while the core reads the other. */
export const OVERLAY_SHARED_RING = 2;

/**
 * Sends the build's parts in two steps a part, each in order: its payload into memory shared with
 * the core, then the core told to take it. The next part's payload goes while the core takes the
 * last, and the parts take turns in a few pieces of memory the core keeps shared for the build
 * (`OVERLAY_SHARED_RING`). Every answer waits for the page's current task: one part at a time in
 * memory shared afresh for each spent most of the build waiting (20M rows: 4.0 s of sending for
 * 610 MB, 2026-12-14). `close` gives the memory back.
 */
export function overlayPartSender(io: OverlayPartIo, stats: OverlayCoreStats, recycle: (buf: ArrayBuffer) => void = () => {}) {
  let staged: Promise<unknown> = Promise.resolve();
  let chain: Promise<void> = Promise.resolve();
  let waiting = 0;
  let firstAt: number | null = null;
  let failed: unknown = null;
  const waiters: Array<() => void> = [];
  const wake = () => {
    while ((waiting <= OVERLAY_CORE_QUEUE_BYTES || failed) && waiters.length) waiters.shift()!();
  };
  // The memory the parts take turns in: free once the core has read the part written into it.
  const ring: Array<{ id: bigint; buf: ArrayBuffer; free: Promise<void> } | undefined> = [];
  let turn = 0;
  const stage = async (payload: Uint8Array, read: Promise<void>): Promise<bigint> => {
    const k = turn++ % OVERLAY_SHARED_RING;
    let slot = ring[k];
    if (slot) await slot.free;
    if (!slot || slot.buf.byteLength < payload.byteLength) {
      // The first part, or one larger than this memory (the core keeps the old till the build ends).
      if (slot) io.release(slot.buf);
      ring[k] = undefined;
      const id = await io.upload(Math.ceil(payload.byteLength / (1 << 20)) * (1 << 20));
      slot = { id, buf: await io.take(Number(id)), free: read };
      ring[k] = slot;
    }
    slot.free = read;
    new Uint8Array(slot.buf, 0, payload.byteLength).set(payload);
    return slot.id;
  };
  return {
    send(parts: OverlayPart[]): void {
      firstAt ??= performance.now();
      for (const q of parts) {
        waiting += q.payload.byteLength;
        let readDone = () => {};
        const read = new Promise<void>((resolve) => (readDone = resolve));
        const id = staged.then(async () => {
          try {
            return failed ? null : await stage(q.payload, read);
          } catch (e) {
            failed ??= e;
            return null;
          } finally {
            // Copied (or given up): its buffer serves a later part.
            recycle(q.payload.buffer as ArrayBuffer);
          }
        });
        staged = id;
        chain = chain.then(async () => {
          try {
            const sid = await id;
            if (failed || sid === null) return;
            await io.append(q.body, sid);
            stats.parts++;
            stats.bytes += q.payload.byteLength;
            stats.sendMs = performance.now() - (firstAt ?? 0);
          } catch (e) {
            failed ??= e;
          } finally {
            readDone();
            waiting -= q.payload.byteLength;
            wake();
          }
        });
      }
    },
    /** Resolves once at most `OVERLAY_CORE_QUEUE_BYTES` wait to be sent; throws once a send failed. */
    async room(): Promise<void> {
      if (failed) throw failed;
      if (waiting > OVERLAY_CORE_QUEUE_BYTES) await new Promise<void>((resolve) => waiters.push(resolve));
      if (failed) throw failed;
    },
    /** Every part sent; throws if one failed. */
    async done(): Promise<void> {
      await chain;
      if (failed) throw failed;
    },
    /** Sends nothing more; resolves once the parts under way are done. */
    stop(): Promise<void> {
      failed ??= new Error('stopped');
      wake();
      return chain;
    },
    /** Gives the shared memory back (the parts sent, or given up). */
    async close(): Promise<void> {
      await chain.catch(() => {});
      await staged.catch(() => {});
      for (const slot of ring.splice(0)) if (slot) io.release(slot.buf);
    },
  };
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
  const stats: OverlayCoreStats = { parts: 0, bytes: 0, uploadMs: 0, takeMs: 0, appendMs: 0, finishMs: 0, sendMs: 0 };
  (globalThis as { __heat3dOverlayCore?: OverlayCoreStats }).__heat3dOverlayCore = stats;
  const timed = async <T>(key: 'uploadMs' | 'takeMs' | 'appendMs', p: Promise<T>): Promise<T> => {
    const t0 = performance.now();
    try {
      return await p;
    } finally {
      stats[key] += performance.now() - t0;
    }
  };
  const token = `o${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const io: OverlayPartIo = {
    upload: async (bytes) => {
      // Listening before the core posts the memory, which it does before it answers.
      shared.prepareShared();
      const u = await timed('uploadMs', call(core, { case: 'shareUpload', value: { token, bytes: BigInt(bytes) } }, 'uploadShared'));
      return u.body.sharedId;
    },
    take: (id) => timed('takeMs', shared.takeShared(id)),
    release: shared.releaseShared,
    append: async (body, sid) => {
      if (body.case !== 'appendBlock') throw new Error(`not a block part: ${body.case}`);
      await timed('appendMs', call(core, { case: 'appendBlock', value: { ...body.value, shared: sid, keepShared: true } }, 'blockAppended'));
    },
  };
  // The parts' payloads in a few buffers used again once copied: a load of 200 million rows made
  // gigabytes of them for the page's garbage collector otherwise (about 50 bytes a row at the peak).
  const pool: ArrayBuffer[] = [];
  const alloc = (bytes: number) => {
    const i = pool.findIndex((b) => b.byteLength >= bytes);
    const buf = i >= 0 ? pool.splice(i, 1)[0] : new ArrayBuffer(Math.max(bytes, OVERLAY_POOL_BYTES));
    return new Uint8Array(buf, 0, bytes);
  };
  const sender = overlayPartSender(io, stats, (buf) => {
    if (pool.length < OVERLAY_POOL_KEPT) pool.push(buf);
  });
  return {
    async begin(rows, byHand) {
      await call(core, { case: 'beginBuild', value: { token, expectedRows: BigInt(Math.max(0, Math.floor(rows))), byHand } }, 'buildBegun');
    },
    append(block) {
      sender.send(blocks.blockRequests(token, block, undefined, blocks.SHARED_PART_BYTES, alloc));
    },
    room: () => sender.room(),
    async finish({ name, rows, pageRows, byKeys, onSort }) {
      try {
        await sender.done();
      } finally {
        await sender.close();
      }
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
      void sender
        .stop()
        .then(() => sender.close())
        .then(() => blocks.dropBuild(core, token));
    },
  };
}
