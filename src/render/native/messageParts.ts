/**
 * A large message to the native viewport in parts (`loader::Parts` in
 * `native/crates/viewport/src/loader.rs`). Each part: message id, total bytes, offset, 0, then its
 * bytes; sent one after the other.
 *
 * Through the IPC, a part is at most `IPC_PART_BYTES`: WebView2 reads one large request body
 * slowly, at about 30 MB/s, and holds up its browser process meanwhile - the page's input,
 * DevTools, every other request. A 200 MB level froze the page for tens of seconds that way, and a
 * larger one did not come back. So from `SHARED_UPLOAD_MIN` up, where the app has WebView2 shared
 * memory (Windows), each part of up to `SHARED_PART_BYTES` goes in a shared buffer instead: the app
 * makes it (`viewport_upload`), the part is written into it, the page lets its view go and names
 * the command it is for (`viewport_upload_done`). If a buffer cannot be had, the IPC carries the
 * rest under the same id, and the viewport puts the parts together whichever way they came.
 */

/** Bytes of one IPC part at most. */
export const IPC_PART_BYTES = 4 * 1024 * 1024;
/** Messages from this size up go in shared memory where the app has it. */
export const SHARED_UPLOAD_MIN = 1024 * 1024;
/** One shared buffer of such a message at most (the app takes up to 1 GB). */
export const SHARED_PART_BYTES = 256 * 1024 * 1024;

export interface PartSender {
  invoke(cmd: string, args?: unknown): Promise<unknown>;
  /** The app's shared memory, or null where there is none (the browser, Linux). */
  shared: {
    prepare(): void;
    take(id: number, timeoutMs: number): Promise<ArrayBuffer>;
    release(b: ArrayBuffer): void;
  } | null;
  /** Unknown until the first upload, false once one failed before any worked: the IPC from then on. */
  sharedWorks: boolean | null;
  warn?(msg: string, e: unknown): void;
}

/** Sends `bytes` as message `id` to `cmd`, while `go` holds. */
export async function sendMessageParts(s: PartSender, cmd: string, id: number, bytes: Uint8Array, go: () => boolean = () => true, sizes = { ipc: IPC_PART_BYTES, sharedMin: SHARED_UPLOAD_MIN, shared: SHARED_PART_BYTES }): Promise<void> {
  let at = 0;
  if (s.shared && bytes.byteLength >= sizes.sharedMin && s.sharedWorks !== false) {
    at = await sendShared(s, cmd, id, bytes, go, sizes.shared);
    if (at < 0) return;
  }
  for (; at === 0 || at < bytes.byteLength; ) {
    if (at > 0 && !go()) return;
    const n = Math.min(sizes.ipc, bytes.byteLength - at);
    const part = new Uint8Array(16 + n);
    new Uint32Array(part.buffer, 0, 4).set([id, bytes.byteLength, at, 0]);
    part.set(bytes.subarray(at, at + n), 16);
    await s.invoke(cmd, part);
    at += n;
    if (n === 0) break;
  }
}

/** The shared-memory parts; the offset reached (the IPC sends the rest), -1 when `go` stopped it. */
async function sendShared(s: PartSender, cmd: string, id: number, bytes: Uint8Array, go: () => boolean, partBytes: number): Promise<number> {
  const shared = s.shared!;
  shared.prepare();
  let at = 0;
  while (at < bytes.byteLength) {
    if (at > 0 && !go()) return -1;
    const n = Math.min(partBytes, bytes.byteLength - at);
    let key: number;
    let buf: ArrayBuffer;
    try {
      key = (await s.invoke('viewport_upload', { bytes: 16 + n })) as number;
      buf = await shared.take(key, 30_000);
    } catch (e) {
      if (s.sharedWorks === null) {
        s.sharedWorks = false;
        s.warn?.('native viewport: no shared memory for large messages, the IPC carries them', e);
      }
      return at;
    }
    s.sharedWorks = true;
    new Uint32Array(buf, 0, 4).set([id, bytes.byteLength, at, 0]);
    new Uint8Array(buf, 16, n).set(bytes.subarray(at, at + n));
    shared.release(buf);
    await s.invoke('viewport_upload_done', { id: key, cmd });
    at += n;
  }
  return at;
}
