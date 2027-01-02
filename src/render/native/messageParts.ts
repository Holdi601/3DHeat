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
 *
 * A message may be given as its pieces in order (`MessageBytes`), so a level's arrays go into the
 * parts as they are, never first copied into one message of their own; and the bytes are copied
 * `COPY_SLICE_BYTES` at a time, the thread handed back once a copy has run `COPY_TASK_MS`, so a big
 * level costs the page's frames a few milliseconds each and not one copy of hundreds of megabytes (a 1.45 GB
 * theatre's message was a 400 ms frame).
 */

/** Bytes of one IPC part at most. */
export const IPC_PART_BYTES = 4 * 1024 * 1024;
/** One IPC part at least, after refusals made the parts smaller. */
export const LEAST_PART_BYTES = 64 * 1024;
/** Messages from this size up go in shared memory where the app has it. */
export const SHARED_UPLOAD_MIN = 1024 * 1024;
/** One shared buffer of such a message at most (the app takes up to 1 GB). */
export const SHARED_PART_BYTES = 256 * 1024 * 1024;
/**
 * Bytes copied before the clock is looked at again. 1 MB slices into a fresh shared buffer took 20-46 ms each now and
 * then in the app (the memory's pages faulted in on first write; the app now writes each page once before the page
 * has the buffer, `prefault` in viewport.rs): a slice this small keeps a slow one under a few milliseconds.
 */
export const COPY_SLICE_BYTES = 256 * 1024;
/**
 * Milliseconds of copying between two hand-backs of the thread. A fixed 16 MB a task took 30-47 ms
 * in the app: the shared memory is fresh, and each of its pages costs a fault when first written.
 */
export const COPY_TASK_MS = 6;

/**
 * A message: its bytes, or its pieces in order. A piece may be a Blob (a raw atlas's levels, `levelMessages.ts`
 * `imageLevels`): read `BLOB_READ_BYTES` at a time as it is copied, never whole - a big level's two atlases read
 * whole were 700 MB of buffers at once on the page as the level came in, and a garbage collection of 10-27 ms.
 * Or bytes worked out as they are copied (`MadeBytes`).
 */
export type MessageBytes = Uint8Array | readonly MessagePiece[];
export type MessagePiece = Uint8Array | Blob | MadeBytes;

/** A piece whose bytes are made a range at a time (`nativePlants.ts`: 300 MB of indices, each moved by its shape's first corner). */
export interface MadeBytes {
  byteLength: number;
  /** `n` bytes from `from` on, in an array nobody else keeps. */
  part(from: number, n: number): Uint8Array;
}

/** Bytes of a Blob piece read at a time. */
export const BLOB_READ_BYTES = 4 * 1024 * 1024;

/** The bytes of a typed array, as they lie. */
export function bytesOf(a: ArrayBufferView): Uint8Array {
  return new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
}

/** The pieces of a message, its length, and `copy` of a range of it into `dst` at `to`. */
class Pieces {
  readonly length: number;
  private readonly starts: number[] = [];
  /** The Blob bytes read last: its piece, where they start in it, the bytes. */
  private read: { piece: Blob; at: number; bytes: Uint8Array } | null = null;
  constructor(private readonly parts: readonly MessagePiece[]) {
    let n = 0;
    for (const p of parts) {
      this.starts.push(n);
      n += p instanceof Blob ? p.size : p.byteLength;
    }
    this.length = n;
  }
  /** `n` bytes from `from` of piece `p` (a Blob), read a window at a time. */
  private async blobBytes(p: Blob, from: number, n: number): Promise<Uint8Array> {
    const r = this.read;
    if (!r || r.piece !== p || from < r.at || from + n > r.at + r.bytes.length) {
      const end = Math.min(p.size, from + Math.max(n, BLOB_READ_BYTES));
      this.read = null;
      this.read = { piece: p, at: from, bytes: new Uint8Array(await p.slice(from, end).arrayBuffer()) };
    }
    const w = this.read!;
    return w.bytes.subarray(from - w.at, from - w.at + n);
  }
  async copy(dst: Uint8Array, to: number, from: number, n: number): Promise<void> {
    for (let i = 0; i < this.parts.length && n > 0; i++) {
      const p = this.parts[i];
      const s = this.starts[i];
      const size = p instanceof Blob ? p.size : p.byteLength;
      if (from >= s + size) continue;
      const k = Math.min(n, s + size - from);
      dst.set(p instanceof Blob ? await this.blobBytes(p, from - s, k) : p instanceof Uint8Array ? p.subarray(from - s, from - s + k) : p.part(from - s, k), to);
      to += k;
      from += k;
      n -= k;
    }
    // A Blob's window let go once the copy has passed it.
    if (this.read && n === 0 && from >= this.length) this.read = null;
  }
}

const nextTask = () => new Promise<void>((r) => setTimeout(r, 0));

/** `n` bytes of the message from `from` into `dst` at `to`, a slice at a time, the thread handed back every `COPY_TASK_MS`. */
async function copySliced(src: Pieces, dst: Uint8Array, to: number, from: number, n: number, slice: number): Promise<void> {
  let until = performance.now() + COPY_TASK_MS;
  for (let o = 0; o < n; o += slice) {
    if (o > 0 && performance.now() >= until) {
      await nextTask();
      until = performance.now() + COPY_TASK_MS;
    }
    await src.copy(dst, to + o, from + o, Math.min(slice, n - o));
  }
}

export interface PartSender {
  invoke(cmd: string, args?: unknown): Promise<unknown>;
  /** The app's shared memory, or null where there is none (the browser, Linux). */
  shared: {
    prepare(): void;
    take(id: number, timeoutMs: number): Promise<ArrayBuffer>;
    release(b: ArrayBuffer): void;
  } | null;
  /** A shared buffer asked for and not handed in: the app lets it go (it kept each until the window closed). */
  drop?(id: number): void;
  /** Unknown until the first upload, false once one failed before any worked: the IPC from then on. */
  sharedWorks: boolean | null;
  warn?(msg: string, e: unknown): void;
  /**
   * A part was refused for the `tries`-th time in a row (no memory to write it, or the app did not take it): waits, and
   * the part goes again, smaller. Without it the message fails.
   */
  refused?(e: unknown, tries: number, at: { cmd: string; id: number; sent: number; bytes: number }): Promise<void>;
  /** A message refused before is whole in the app now, or no longer wanted. */
  over?(at: { cmd: string; id: number }): void;
}

/**
 * Sends `bytes` as message `id` to `cmd`, while `go` holds. A part the app has is not sent again: after a refusal the
 * message goes on where it stood, in parts a quarter the size.
 */
export async function sendMessageParts(
  s: PartSender,
  cmd: string,
  id: number,
  message: MessageBytes,
  go: () => boolean = () => true,
  sizes: { ipc: number; sharedMin: number; shared: number; slice?: number } = { ipc: IPC_PART_BYTES, sharedMin: SHARED_UPLOAD_MIN, shared: SHARED_PART_BYTES, slice: COPY_SLICE_BYTES },
): Promise<void> {
  const bytes = new Pieces(message instanceof Uint8Array ? [message] : message);
  const slice = Math.max(1, sizes.slice ?? COPY_SLICE_BYTES);
  let at = 0;
  if (s.shared && bytes.length >= sizes.sharedMin && s.sharedWorks !== false) {
    at = await sendShared(s, cmd, id, bytes, go, sizes.shared, slice);
    if (at < 0) return;
  }
  let size = sizes.ipc;
  let tries = 0;
  let was = false;
  for (; at === 0 || at < bytes.length; ) {
    if ((at > 0 || tries > 0) && !go()) break;
    const n = Math.min(size, bytes.length - at);
    try {
      const part = new Uint8Array(16 + n);
      new Uint32Array(part.buffer, 0, 4).set([id, bytes.length, at, 0]);
      await bytes.copy(part, 16, at, n);
      await s.invoke(cmd, part);
    } catch (e) {
      if (!s.refused) throw e;
      was = true;
      size = Math.max(Math.min(size, LEAST_PART_BYTES), size >> 2);
      await s.refused(e, ++tries, { cmd, id, sent: at, bytes: bytes.length });
      continue;
    }
    tries = 0;
    at += n;
    if (n === 0) break;
  }
  if (was) s.over?.({ cmd, id });
}

/** The shared-memory parts; the offset reached (the IPC sends the rest), -1 when `go` stopped it. */
async function sendShared(s: PartSender, cmd: string, id: number, bytes: Pieces, go: () => boolean, partBytes: number, slice: number): Promise<number> {
  const shared = s.shared!;
  shared.prepare();
  let at = 0;
  while (at < bytes.length) {
    if (at > 0 && !go()) return -1;
    const n = Math.min(partBytes, bytes.length - at);
    let key = -1;
    let buf: ArrayBuffer;
    try {
      key = (await s.invoke('viewport_upload', { bytes: 16 + n })) as number;
      buf = await shared.take(key, 30_000);
    } catch (e) {
      if (key >= 0) s.drop?.(key);
      if (s.sharedWorks === null) {
        s.sharedWorks = false;
        s.warn?.('native viewport: no shared memory for large messages, the IPC carries them', e);
      }
      return at;
    }
    s.sharedWorks = true;
    let held = true;
    try {
      new Uint32Array(buf, 0, 4).set([id, bytes.length, at, 0]);
      await copySliced(bytes, new Uint8Array(buf, 16, n), 0, at, n, slice);
      shared.release(buf);
      held = false;
      await s.invoke('viewport_upload_done', { id: key, cmd });
    } catch (e) {
      s.drop?.(key);
      // This part is not the app's: the IPC takes over from it, in small parts.
      if (!s.refused) throw e;
      if (held) shared.release(buf);
      s.warn?.('native viewport: a part in shared memory was not taken, the IPC carries the rest', e);
      return at;
    }
    at += n;
  }
  return at;
}
