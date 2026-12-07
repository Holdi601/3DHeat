import { describe, expect, it } from 'vitest';
import { FRAME, FrameChannel, SHOW, WorkerSocket, type Body, type SocketLike, type WorkerLike } from './frameChannel';

/** The app's side (`frame_channel.rs`): a binary is a frame, answered in order; a text names a held picture. */
class FakeSocket implements SocketLike {
  binaryType = '';
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  /** What reached the viewport, in order. */
  readonly got: string[] = [];
  private unanswered = 0;
  constructor(readonly url: string) {}
  send(data: string | ArrayBufferView): void {
    if (typeof data === 'string') {
      this.got.push(data);
      return;
    }
    const first = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)[0];
    this.got.push(`${FRAME} ${first}`);
    this.unanswered++;
  }
  /** Answers the messages received so far (the app writes one text each). */
  answer(n = this.unanswered): void {
    for (let i = 0; i < n; i++) {
      this.unanswered--;
      this.onmessage?.({ data: '{"frames":1}' });
    }
  }
  close(): void {
    this.onclose?.({});
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

async function opened(fallback: (cmd: string, body: Body) => Promise<unknown> = async () => null) {
  let sock: FakeSocket | null = null;
  const p = FrameChannel.open('ws://127.0.0.1:1/viewport/k', fallback, (u) => (sock = new FakeSocket(u)), 1000);
  sock!.open();
  const ch = (await p)!;
  return { ch, sock: sock! };
}

describe('FrameChannel', () => {
  it('sends frames and held pictures over it, answering frames with the counters; anything else goes as its command', async () => {
    const calls: string[] = [];
    const { ch, sock } = await opened(async (cmd) => {
      calls.push(cmd);
      return null;
    });
    expect(sock.binaryType).toBe('arraybuffer');
    const a = ch.send(FRAME, new Uint8Array([1]));
    const b = ch.send(FRAME, new Uint8Array([2]));
    void ch.send(SHOW, 7);
    await ch.send('viewport_mesh', new Uint8Array([3]));
    sock.answer();
    expect(await a).toBe('{"frames":1}');
    expect(await b).toBe('{"frames":1}');
    expect(sock.got).toEqual(['viewport_frame 1', 'viewport_frame 2', 'viewport_show 7']);
    expect(calls).toEqual(['viewport_mesh']);
  });

  it('holds everything sent after a barrier until it has run, in the order sent', async () => {
    const { ch, sock } = await opened();
    let release!: () => void;
    const dataset = new Promise<void>((r) => (release = r));
    void ch.send(FRAME, new Uint8Array([1]));
    ch.barrier(dataset);
    void ch.send(SHOW, 2);
    void ch.send(FRAME, new Uint8Array([3]));
    await tick();
    expect(sock.got).toEqual(['viewport_frame 1']);
    release();
    await tick();
    void ch.send(FRAME, new Uint8Array([4]));
    await tick();
    expect(sock.got).toEqual(['viewport_frame 1', 'viewport_show 2', 'viewport_frame 3', 'viewport_frame 4']);
  });

  it('a failed barrier still lets the queue go', async () => {
    const { ch, sock } = await opened();
    ch.barrier(Promise.reject(new Error('no dataset')));
    void ch.send(FRAME, new Uint8Array([5]));
    await tick();
    expect(sock.got).toEqual(['viewport_frame 5']);
  });

  it('when it closes, what it had not answered goes again as commands, in order, and so does the rest', async () => {
    const calls: string[] = [];
    const { ch, sock } = await opened(async (cmd, body) => {
      calls.push(`${cmd} ${typeof body === 'number' ? body : body[0]}`);
      return cmd === FRAME ? 'ipc' : null;
    });
    const a = ch.send(FRAME, new Uint8Array([1]));
    const b = ch.send(FRAME, new Uint8Array([2]));
    sock.answer(1);
    sock.close();
    expect(await a).toBe('{"frames":1}');
    expect(await b).toBe('ipc');
    expect(ch.usable).toBe(false);
    expect(await ch.send(FRAME, new Uint8Array([3]))).toBe('ipc');
    await ch.send(SHOW, 9);
    expect(calls).toEqual(['viewport_frame 2', 'viewport_frame 3', 'viewport_show 9']);
  });

  it('is null when the socket does not open in time or fails', async () => {
    expect(
      await FrameChannel.open(
        'ws://x',
        async () => null,
        () => new FakeSocket('ws://x'),
        10,
      ),
    ).toBeNull();
    let sock: FakeSocket | null = null;
    const p = FrameChannel.open(
      'ws://x',
      async () => null,
      (u) => (sock = new FakeSocket(u)),
      1000,
    );
    sock!.onerror?.({});
    expect(await p).toBeNull();
  });

  it('through a worker: frames go without a copy, and those not answered come back to go as commands', async () => {
    /** The worker's side (`frameChannelWorker.ts`), its socket answering when told. */
    class FakeWorker implements WorkerLike {
      onmessage: ((e: { data: unknown }) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      held: ArrayBuffer[] = [];
      terminated = false;
      postMessage(m: unknown, transfer?: Transferable[]): void {
        // As a real post does: the page's buffer is let go.
        const got = structuredClone(m, { transfer: transfer ?? [] });
        if (got instanceof ArrayBuffer) this.held.push(got);
        else if (typeof got === 'object' && got && 'open' in got) queueMicrotask(() => this.onmessage?.({ data: 'open' }));
      }
      terminate(): void {
        this.terminated = true;
      }
      answer(): void {
        this.held.shift();
        this.onmessage?.({ data: '{"frames":2}' });
      }
      die(): void {
        const back = this.held.splice(0);
        this.onmessage?.({ data: { closed: back } });
      }
    }
    const fw = new FakeWorker();
    const calls: number[] = [];
    const p = FrameChannel.open(
      'ws://x',
      async (_cmd, body) => (calls.push(typeof body === 'number' ? body : body[0]), 'ipc'),
      (u) => new WorkerSocket(u, fw),
      1000,
    );
    const ch = (await p)!;
    const a = new Uint8Array([1, 1]);
    const ra = ch.send(FRAME, a);
    expect(a.byteLength).toBe(0); // handed over, not copied
    const rb = ch.send(FRAME, new Uint8Array([2, 2]));
    const rc = ch.send(FRAME, new Uint8Array([3, 3]));
    fw.answer();
    expect(await ra).toBe('{"frames":2}');
    // The worker gives back one of the two unanswered: that one goes as a command, the other is answered empty.
    fw.held.splice(1);
    fw.die();
    expect(fw.terminated).toBe(true);
    expect(await rb).toBe('ipc');
    expect(await rc).toBe('');
    expect(calls).toEqual([2]);
  });
});

describe('WorkerSocket buffers', () => {
  it('copies packets into buffers the worker gives back, and still sends an unanswered one again whole', async () => {
    /** The worker's side: it keeps what it was sent and answers with a pooled buffer back, as `frameChannelWorker.ts`. */
    class PoolWorker implements WorkerLike {
      onmessage: ((e: { data: unknown }) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      held: { buf: ArrayBuffer; len: number }[] = [];
      sent: number[][] = [];
      postMessage(m: unknown, transfer?: Transferable[]): void {
        const got = structuredClone(m, { transfer: transfer ?? [] }) as unknown;
        if (got && typeof got === 'object' && 'open' in got) queueMicrotask(() => this.onmessage?.({ data: 'open' }));
        else if (got && typeof got === 'object' && 'buf' in got) {
          const g = got as { buf: ArrayBuffer; len: number };
          this.held.push(g);
          this.sent.push([...new Uint8Array(g.buf, 0, g.len)]);
        }
      }
      terminate(): void {}
      answer(): void {
        const u = this.held.shift()!;
        // Marked past the packet: the page's next packet shows whether it got this very buffer.
        new Uint8Array(u.buf)[100] = 42;
        this.onmessage?.({ data: { answer: 'ok', back: u.buf } });
      }
      die(): void {
        const back = this.held.splice(0).map((u) => u.buf.slice(0, u.len));
        this.onmessage?.({ data: { closed: back } });
      }
    }
    const fw = new PoolWorker();
    const calls: number[][] = [];
    const ch = (await FrameChannel.open(
      'ws://x',
      async (_cmd, body) => (calls.push(typeof body === 'number' ? [body] : [...body]), 'ipc'),
      (u) => new WorkerSocket(u, fw),
      1000,
    ))!;
    const writer = new Uint8Array([7, 8, 9]);
    const a = ch.copyOut(writer);
    const size = a.buffer.byteLength;
    expect([...a]).toEqual([7, 8, 9]);
    expect(size).toBeGreaterThan(3);
    const ra = ch.send(FRAME, a);
    fw.answer();
    expect(await ra).toBe('ok');
    expect(fw.sent).toEqual([[7, 8, 9]]);
    // The next packet goes in the buffer given back (same size: one that came back, no new one).
    const b = ch.copyOut(new Uint8Array([4, 5]));
    expect(b.buffer.byteLength).toBe(size);
    expect(new Uint8Array(b.buffer)[100]).toBe(42);
    expect(a.byteLength).toBe(0); // the first went to the worker; this is the one it gave back
    expect([...b]).toEqual([4, 5]);
    const rb = ch.send(FRAME, b);
    // Closed before its answer: it goes again as a command, as long as the packet.
    fw.die();
    expect(await rb).toBe('ipc');
    expect(calls).toEqual([[4, 5]]);
  });
});
