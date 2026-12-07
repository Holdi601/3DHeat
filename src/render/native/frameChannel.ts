/**
 * The native viewport's own channel (the app's `native/crates/app-tauri/src/frame_channel.rs`): the
 * page's frame packets and a held picture's name, over a WebSocket on this machine's loopback.
 *
 * A Tauri command reaches the app on its window's UI thread; while that thread was busy, a packet
 * the page sent on time waited there (up to 100 ms and more), and the view stood. The channel's
 * socket is read on a thread of its own, so a packet goes straight into the viewport's queue.
 *
 * Only the frames go this way. The large messages (figure meshes, the GPU tracks' store, levels,
 * chunks) stay on the commands: on one ordered channel a frame waited behind megabytes of them
 * (up to 2 s while a replay's store went over), and none of them has to arrive before a frame -
 * the viewport draws what it has.
 *
 * Every frame is answered, in order, with the viewport's counters (as `viewport_frame` answers).
 * A frame that must wait for a command still on its way through the UI thread (`barrier`: a new
 * dataset) waits, and every frame sent after it waits behind it: nothing overtakes. If the channel
 * cannot open, or closes, the commands carry the frames again (those not yet answered go again that
 * way, in order). `heat3d.viewportChannel` = `off` in local storage, or `?viewportChannel=off`,
 * keeps the commands; so does the app's `HEAT3D_VIEWPORT_CHANNEL=off`.
 */

/** The frame packet's command: sent as a bare binary message. */
export const FRAME = 'viewport_frame';
/** A held picture's name (`viewport_show`): a text message, no answer. */
export const SHOW = 'viewport_show';

/** The setting's key: 'off' keeps the commands. */
export const CHANNEL_KEY = 'heat3d.viewportChannel';

/** Whether the page may use the channel (the person, or a probe, can turn it off). */
export function channelWanted(): boolean {
  try {
    if (new URLSearchParams(globalThis.location?.search ?? '').get('viewportChannel') === 'off') return false;
    return globalThis.localStorage?.getItem(CHANNEL_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** What the channel needs of a WebSocket (a fake one in tests). */
export interface SocketLike {
  binaryType: string;
  readonly readyState: number;
  send(data: string | ArrayBufferView): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  /** `bytes` copied into a buffer of the socket's own to send (`WorkerSocket`: one the worker gave back). */
  copyOut?(bytes: Uint8Array): Uint8Array;
}

/** A message's body: raw bytes, or a held picture's number (`SHOW`). */
export type Body = Uint8Array | number;
/** The command that carries a message when the channel does not. */
export type Fallback = (cmd: string, body: Body) => Promise<unknown>;

const noop = () => {};

export class FrameChannel {
  /** Messages sent and not answered yet, in order. */
  private readonly pending: { cmd: string; body: Body; resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
  private closed = false;
  /** Barriers and messages queued behind one; while any, every message joins the queue. */
  private waiting = 0;
  private tail: Promise<unknown> = Promise.resolve();
  /** Messages and bytes sent over the channel (probes). */
  sent = 0;
  bytes = 0;

  private constructor(
    private readonly ws: SocketLike,
    private readonly fallback: Fallback,
  ) {
    ws.onmessage = (ev) => this.answered(ev.data);
    ws.onclose = (ev) => this.lost((ev as { returned?: ArrayBuffer[] } | null)?.returned);
    ws.onerror = () => this.lost();
  }

  /** Opens the channel at `url`, or null when it does not open within `timeoutMs`. */
  static open(url: string, fallback: Fallback, make: (url: string) => SocketLike = defaultSocket, timeoutMs = 3000): Promise<FrameChannel | null> {
    return new Promise((resolve) => {
      let ws: SocketLike;
      try {
        ws = make(url);
      } catch {
        resolve(null);
        return;
      }
      ws.binaryType = 'arraybuffer';
      const timer = setTimeout(() => {
        ws.onopen = ws.onerror = ws.onclose = null;
        try {
          ws.close();
        } catch {
          // already gone
        }
        resolve(null);
      }, timeoutMs);
      ws.onopen = () => {
        clearTimeout(timer);
        resolve(new FrameChannel(ws, fallback));
      };
      ws.onerror = ws.onclose = () => {
        clearTimeout(timer);
        resolve(null);
      };
    });
  }

  /**
   * A packet's bytes copied to send (the writer's buffer is used again next frame): into a buffer the worker gave
   * back where the socket keeps some. A new half-megabyte array every frame (60 MB a second at 144 Hz) made the page
   * collect its garbage in pauses of 15-25 ms.
   */
  copyOut(bytes: Uint8Array): Uint8Array {
    return !this.closed && this.ws.copyOut ? this.ws.copyOut(bytes) : bytes.slice();
  }

  /** Whether messages still go over the channel. */
  get usable(): boolean {
    return !this.closed;
  }

  /**
   * Sends a frame packet (`FRAME`) or a held picture's number (`SHOW`); a frame resolves with the
   * viewport's counters. Queued behind a barrier or frames waiting for one.
   */
  send(cmd: string, body: Body): Promise<unknown> {
    if (this.waiting > 0) {
      this.waiting++;
      // The next in the queue goes once this one is sent, not once it is answered (boxed: not adopted).
      const sent = this.tail.then(() => {
        this.waiting--;
        return { answer: this.now(cmd, body) };
      });
      this.tail = sent.catch(noop);
      return sent.then((s) => s.answer);
    }
    return this.now(cmd, body);
  }

  /** Messages sent after this wait until `p` (a command through the UI thread) has run. */
  barrier(p: Promise<unknown>): void {
    if (this.closed) return;
    this.waiting++;
    this.tail = this.tail
      .then(() => p)
      .catch(noop)
      .then(() => {
        this.waiting--;
      });
  }

  close(): void {
    this.ws.onopen = this.ws.onmessage = this.ws.onclose = this.ws.onerror = null;
    try {
      this.ws.close();
    } catch {
      // already gone
    }
    this.lost();
  }

  private now(cmd: string, body: Body): Promise<unknown> {
    // Anything else than a frame or a held picture's name goes as its command.
    if (this.closed || (cmd !== FRAME && cmd !== SHOW)) return this.fallback(cmd, body);
    try {
      if (typeof body === 'number') {
        this.ws.send(`${SHOW} ${body >>> 0}`);
        this.sent++;
        return Promise.resolve(null);
      }
      // Counted before it goes: a worker's socket takes the bytes (`WorkerSocket`).
      this.bytes += body.byteLength;
      this.ws.send(body);
      this.sent++;
    } catch {
      this.lost();
      return this.fallback(cmd, body);
    }
    return new Promise((resolve, reject) => this.pending.push({ cmd, body, resolve, reject }));
  }

  private answered(data: unknown): void {
    const p = this.pending.shift();
    if (!p) return;
    p.resolve(typeof data === 'string' ? data : '');
  }

  /** The channel is gone: what it had not answered goes again over the commands, in order. */
  /**
   * The channel is gone: what it had not answered goes again over the commands, in order. Frames
   * handed to the worker went without a copy (`WorkerSocket`): the worker gives back those not
   * answered (`returned`); one it could not give back is answered empty, as a frame with no viewport.
   */
  private lost(returned?: ArrayBuffer[]): void {
    if (this.closed) return;
    this.closed = true;
    const back = returned ?? [];
    for (const p of this.pending.splice(0)) {
      if (typeof p.body !== 'number' && p.body.byteLength === 0) {
        const b = back.shift();
        if (!b) {
          p.resolve('');
          continue;
        }
        p.body = new Uint8Array(b);
      }
      this.fallback(p.cmd, p.body).then(p.resolve, p.reject);
    }
  }
}

/** The channel's socket: in a worker where the page can make one (`frameChannelWorker.ts`), else a WebSocket here. */
function defaultSocket(url: string): SocketLike {
  if (typeof Worker !== 'undefined') {
    try {
      return new WorkerSocket(url, new Worker(new URL('./frameChannelWorker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike);
    } catch {
      // no module workers: the page's own socket
    }
  }
  return new WebSocket(url) as unknown as SocketLike;
}

/** What the channel needs of a worker (a fake one in tests). */
export interface WorkerLike {
  postMessage(m: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: unknown) => void) | null;
}

/**
 * A WebSocket that lives in a worker (`frameChannelWorker.ts`): its bytes go out on the worker's
 * thread, whatever the page's main thread is busy with. Frames are handed over without a copy (the
 * page's array is let go); closed, the worker gives back those not answered (`onclose`'s `returned`).
 */
export class WorkerSocket implements SocketLike {
  binaryType = 'arraybuffer';
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  /** Buffers the worker gave back once their frames were answered, for the next packets (`copyOut`). */
  private readonly pool: ArrayBuffer[] = [];

  constructor(
    url: string,
    private readonly worker: WorkerLike,
  ) {
    worker.onmessage = (e) => {
      const d = e.data;
      if (d === 'open') {
        this.readyState = 1;
        this.onopen?.({});
      } else if (typeof d === 'string') this.onmessage?.({ data: d });
      else if (d && typeof d === 'object' && 'answer' in d) {
        // An answer with its frame's buffer back.
        const { answer, back } = d as { answer: string; back?: ArrayBuffer };
        if (back && this.pool.length < POOL_MAX) this.pool.push(back);
        this.onmessage?.({ data: answer });
      } else if (d && typeof d === 'object' && 'closed' in d) {
        this.readyState = 3;
        worker.terminate();
        this.onclose?.({ returned: (d as { closed: ArrayBuffer[] }).closed });
      }
    };
    worker.onerror = () => {
      this.readyState = 3;
      worker.terminate();
      this.onerror?.({});
    };
    worker.postMessage({ open: url });
  }

  copyOut(bytes: Uint8Array): Uint8Array {
    const n = bytes.byteLength;
    let buf: ArrayBuffer | undefined;
    for (let i = 0; i < this.pool.length; i++) {
      if (this.pool[i].byteLength < n) continue;
      buf = this.pool[i];
      this.pool.splice(i, 1);
      break;
    }
    // None big enough: a new one with room to spare, so a packet a little bigger next frame fits.
    if (!buf) {
      if (this.pool.length >= POOL_MAX) this.pool.shift();
      buf = new ArrayBuffer(Math.max(64 * 1024, Math.ceil((n * 1.25) / 4096) * 4096));
    }
    const out = new Uint8Array(buf, 0, n);
    out.set(bytes);
    return out;
  }

  send(data: string | ArrayBufferView): void {
    if (typeof data === 'string') return this.worker.postMessage(data);
    if (data.buffer instanceof ArrayBuffer && data.byteOffset === 0 && data.byteLength === data.buffer.byteLength) {
      this.worker.postMessage(data.buffer, [data.buffer]);
      return;
    }
    // A packet at the start of a bigger buffer (`copyOut`): handed over whole, with its length.
    const buf = data.buffer instanceof ArrayBuffer && data.byteOffset === 0 ? data.buffer : new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice().buffer;
    this.worker.postMessage({ buf, len: data.byteLength }, [buf]);
  }

  /** Closed from the page: the worker goes with its socket (nothing given back). */
  close(): void {
    this.worker.postMessage('close');
    this.worker.terminate();
  }
}

/** Buffers `WorkerSocket` keeps for the next packets: a few frames in flight. */
const POOL_MAX = 6;
