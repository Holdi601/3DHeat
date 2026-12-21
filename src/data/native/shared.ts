/**
 * Shared memory from the native core (WebView2 shared buffers, Windows).
 *
 * The core writes a column or a packed chunk straight into memory the page
 * sees as an `ArrayBuffer`, and posts it tagged `{"heat3d":"shared","id":N}`;
 * the reply to the request names the same id. Nothing is copied on the way.
 * Buffers arrive on the main thread only, and may arrive before the reply that
 * names them, so they are kept here until asked for.
 */

interface SharedEvent {
  additionalData: { heat3d?: string; id?: number } | null;
  getBuffer(): ArrayBuffer;
}

interface SharedWebview {
  addEventListener(type: 'sharedbufferreceived', fn: (e: SharedEvent) => void): void;
  releaseBuffer(b: ArrayBuffer): void;
}

function webview(): SharedWebview | null {
  const w = globalThis as unknown as { chrome?: { webview?: SharedWebview & { releaseBuffer?: unknown } } };
  return w.chrome?.webview && typeof w.chrome.webview.releaseBuffer === 'function' ? w.chrome.webview : null;
}

const arrived = new Map<number, ArrayBuffer>();
const waiting = new Map<number, (b: ArrayBuffer) => void>();
/** Ids given up on (their wait timed out): a buffer arriving for one later is given straight back, never kept. */
const abandoned = new Set<number>();
let listening = false;

/**
 * Where a buffer that just arrived goes: to its waiter, kept for the ask still to come, or - asked
 * for and given up on - released at once (R2: such late buffers, a whole column or frame each,
 * stayed in the page for good). Exported for the regression test.
 */
export function routeShared(id: number, buf: ArrayBuffer, release: (b: ArrayBuffer) => void): 'taken' | 'kept' | 'released' {
  const w = waiting.get(id);
  if (w) {
    waiting.delete(id);
    w(buf);
    return 'taken';
  }
  if (abandoned.delete(id)) {
    release(buf);
    return 'released';
  }
  arrived.set(id, buf);
  return 'kept';
}

/** Whether this page can take shared buffers (the app's window on Windows, main thread). */
export function sharedAvailable(): boolean {
  return typeof document !== 'undefined' && webview() !== null;
}

function listen(): void {
  if (listening) return;
  const wv = webview();
  if (!wv) return;
  listening = true;
  wv.addEventListener('sharedbufferreceived', (e) => {
    const d = e.additionalData;
    if (d?.heat3d !== 'shared' || typeof d.id !== 'number') return;
    routeShared(d.id, e.getBuffer(), releaseShared);
  });
}

/** Start listening, before the first request that will name a buffer. */
export function prepareShared(): void {
  listen();
}

/** The buffer the core posted as `id`; rejects after `timeoutMs`. */
export function takeShared(id: number, timeoutMs = 120_000): Promise<ArrayBuffer> {
  listen();
  const got = arrived.get(id);
  if (got) {
    arrived.delete(id);
    return Promise.resolve(got);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      abandoned.add(id);
      // The set stays small: ids are never reused, and a buffer that never comes at all is rare.
      if (abandoned.size > 4096) abandoned.delete(abandoned.values().next().value as number);
      reject(new Error(`shared buffer ${id} never arrived`));
    }, timeoutMs);
    waiting.set(id, (b) => {
      clearTimeout(timer);
      resolve(b);
    });
  });
}

/** Gives a buffer back at once (a chunk on the GPU), rather than when it is collected. */
export function releaseShared(b: ArrayBuffer): void {
  try {
    webview()?.releaseBuffer(b);
  } catch {
    /* already released */
  }
}

/**
 * The shared buffers each of the core's datasets gave the page (its columns), by handle: given back
 * all at once when the core's dataset is closed (`closeNative`). Left to the collector they stayed:
 * the app's memory did not fall after a smaller load replaced a large one (FB12-R1 soak), as anything
 * still pointing at the old dataset - a cache, the undo of a view - kept every column alive.
 */
const owned = new Map<number, ArrayBuffer[]>();

/** `buf` belongs to the core's dataset `handle`. */
export function holdShared(handle: number, buf: ArrayBuffer): void {
  let list = owned.get(handle);
  if (!list) owned.set(handle, (list = []));
  list.push(buf);
}

/** The dataset no longer holds `buf` (a column given back to the files): freed once nothing reads it any more. */
export function disownShared(handle: number, buf: ArrayBufferLike): void {
  const list = owned.get(handle);
  const i = list?.indexOf(buf as ArrayBuffer) ?? -1;
  if (i >= 0) list!.splice(i, 1);
}

/** Gives back every buffer of dataset `handle`; how many. */
export function releaseOwned(handle: number, release: (b: ArrayBuffer) => void = releaseShared): number {
  const list = owned.get(handle);
  owned.delete(handle);
  for (const b of list ?? []) release(b);
  return list?.length ?? 0;
}

/** Bytes of the core's columns mapped into the page now: the core's one copy, not memory of the page's own. */
export function mappedBytes(): number {
  let n = 0;
  for (const list of owned.values()) for (const b of list) n += b.byteLength;
  return n;
}

/** Buffers held for dataset `handle` (tests, the Memory panel). */
export function ownedCount(handle: number): number {
  return owned.get(handle)?.length ?? 0;
}
