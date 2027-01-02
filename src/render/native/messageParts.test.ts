import { describe, expect, it, vi } from 'vitest';
import { BLOB_READ_BYTES, COPY_SLICE_BYTES, COPY_TASK_MS, sendMessageParts, type PartSender } from './messageParts';

/** The viewport's side (`loader::Parts`): parts by id, the whole message once its bytes are in. */
function fakeApp(opts: { shared: boolean; failUploadAt?: number[] }) {
  const open = new Map<number, { buf: Uint8Array; got: number }>();
  const done: { cmd: string; bytes: Uint8Array }[] = [];
  const uploads = new Map<number, ArrayBuffer>();
  const calls: string[] = [];
  let next = 2 ** 50;
  let uploadNo = 0;
  const take = (cmd: string, part: Uint8Array) => {
    const w = new Uint32Array(part.buffer, part.byteOffset, 4);
    const [id, total, offset] = [w[0], w[1], w[2]];
    const body = part.subarray(16);
    expect(offset + body.length).toBeLessThanOrEqual(total);
    const m = open.get(id) ?? { buf: new Uint8Array(total), got: 0 };
    open.set(id, m);
    m.buf.set(body, offset);
    m.got += body.length;
    if (m.got >= total) {
      open.delete(id);
      done.push({ cmd, bytes: m.buf });
    }
  };
  const s: PartSender = {
    invoke: async (cmd, args) => {
      calls.push(cmd);
      if (cmd === 'viewport_upload') {
        const n = uploadNo++;
        if (opts.failUploadAt?.includes(n)) throw new Error('no buffer');
        const id = next++;
        uploads.set(id, new ArrayBuffer((args as { bytes: number }).bytes));
        return id;
      }
      if (cmd === 'viewport_upload_done') {
        const { id, cmd: target } = args as { id: number; cmd: string };
        const b = uploads.get(id)!;
        uploads.delete(id);
        take(target, new Uint8Array(b));
        return null;
      }
      take(cmd, args as Uint8Array);
      return null;
    },
    shared: opts.shared
      ? {
          prepare: () => {},
          take: async (id) => uploads.get(id)!,
          release: () => {},
        }
      : null,
    sharedWorks: null,
  };
  return { s, done, calls, open };
}

const message = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 255);
const sizes = { ipc: 100, sharedMin: 50, shared: 300 };

describe('sendMessageParts', () => {
  it('the IPC alone in parts of its size where there is no shared memory', async () => {
    const app = fakeApp({ shared: false });
    const m = message(950);
    await sendMessageParts(app.s, 'viewport_level', 1, m, () => true, sizes);
    expect(app.calls).toEqual(Array(10).fill('viewport_level'));
    expect(app.done).toHaveLength(1);
    expect(app.done[0].bytes).toEqual(m);
  });

  it('a large message in shared buffers, the same bytes arriving', async () => {
    const app = fakeApp({ shared: true });
    const m = message(950);
    await sendMessageParts(app.s, 'viewport_chunk', 2, m, () => true, sizes);
    expect(app.calls.filter((c) => c === 'viewport_upload')).toHaveLength(4);
    expect(app.calls).not.toContain('viewport_chunk');
    expect(app.done).toEqual([{ cmd: 'viewport_chunk', bytes: m }]);
    expect(app.s.sharedWorks).toBe(true);
  });

  it('small messages and empty ones by the IPC', async () => {
    const app = fakeApp({ shared: true });
    await sendMessageParts(app.s, 'viewport_level', 3, message(40), () => true, sizes);
    await sendMessageParts(app.s, 'viewport_level', 4, new Uint8Array(0), () => true, sizes);
    expect(app.calls).toEqual(['viewport_level', 'viewport_level']);
    expect(app.done.map((d) => d.bytes.length)).toEqual([40, 0]);
  });

  it('no shared memory at the first try: the IPC carries it, and every message after', async () => {
    const app = fakeApp({ shared: true, failUploadAt: [0] });
    const m = message(500);
    await sendMessageParts(app.s, 'viewport_level', 5, m, () => true, sizes);
    expect(app.s.sharedWorks).toBe(false);
    await sendMessageParts(app.s, 'viewport_level', 6, m, () => true, sizes);
    expect(app.calls.filter((c) => c === 'viewport_upload')).toHaveLength(1);
    expect(app.done.map((d) => d.bytes)).toEqual([m, m]);
  });

  it('a buffer failing midway: the rest by the IPC under the same id, put together whole', async () => {
    const app = fakeApp({ shared: true, failUploadAt: [1] });
    const m = message(950);
    await sendMessageParts(app.s, 'viewport_level', 7, m, () => true, sizes);
    expect(app.calls.slice(0, 3)).toEqual(['viewport_upload', 'viewport_upload_done', 'viewport_upload']);
    expect(app.calls.slice(3)).toEqual(Array(7).fill('viewport_level'));
    expect(app.done).toEqual([{ cmd: 'viewport_level', bytes: m }]);
    // It worked once: later messages still try shared memory.
    expect(app.s.sharedWorks).toBe(true);
  });

  it('a buffer that does not come in time is given back to the app, and so is one whose viewport is gone', async () => {
    const app = fakeApp({ shared: true });
    const dropped: number[] = [];
    app.s.drop = (id) => void dropped.push(id);
    const m = message(500);
    app.s.shared!.take = async () => Promise.reject(new Error('never arrived'));
    await sendMessageParts(app.s, 'viewport_level', 8, m, () => true, sizes);
    expect(dropped).toEqual([2 ** 50]);
    expect(app.done).toEqual([{ cmd: 'viewport_level', bytes: m }]);

    const gone = fakeApp({ shared: true });
    let there = true;
    const invoke = gone.s.invoke;
    gone.s.invoke = async (cmd, args) => {
      if (cmd !== 'viewport_upload') throw new Error('no viewport');
      const id = await invoke(cmd, args);
      there = false;
      return id;
    };
    gone.s.drop = (id) => void dropped.push(id);
    gone.s.refused = async () => {};
    await sendMessageParts(gone.s, 'viewport_level', 8, m, () => there, sizes);
    expect(dropped).toEqual([2 ** 50, 2 ** 50]);
    expect(gone.done).toEqual([]);
  });

  it('a message given as its pieces arrives as their bytes in order, copied a slice at a time', async () => {
    for (const shared of [true, false]) {
      const app = fakeApp({ shared });
      const m = message(950);
      const pieces = [m.subarray(0, 18), m.subarray(18, 18), m.subarray(18, 401), m.subarray(401, 950)];
      await sendMessageParts(app.s, 'viewport_level', 9, pieces, () => true, { ...sizes, slice: 7 });
      expect(app.done).toEqual([{ cmd: 'viewport_level', bytes: m }]);
    }
  });

  it('a slow copy hands the thread back after every slice that ran past the task time', async () => {
    // The app's level copy into fresh shared memory: a 1 MB slice took 20-46 ms now and then, one long frame each.
    // Slices are small, and a slice that took the task's time ends the task.
    expect(COPY_SLICE_BYTES).toBeLessThanOrEqual(256 * 1024);
    const app = fakeApp({ shared: true });
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += COPY_TASK_MS + 1));
    const timers = vi.spyOn(globalThis, 'setTimeout');
    try {
      await sendMessageParts(app.s, 'viewport_level', 5, message(280), () => true, { ...sizes, slice: 10 });
    } finally {
      clock.mockRestore();
    }
    const yields = timers.mock.calls.filter(([, ms]) => ms === 0).length;
    timers.mockRestore();
    // 280 bytes in one shared part of slices of 10: a yield before each slice after the first.
    expect(yields).toBe(27);
    expect(app.done).toEqual([{ cmd: 'viewport_level', bytes: message(280) }]);
  });

  it('stops between parts once go turns false', async () => {
    const app = fakeApp({ shared: true });
    let left = 2;
    await sendMessageParts(app.s, 'viewport_chunk', 8, message(950), () => left-- > 0, sizes);
    expect(app.calls.filter((c) => c === 'viewport_upload_done')).toHaveLength(3);
    expect(app.done).toHaveLength(0);
  });

  it('Blob pieces read a window at a time as they are copied, never whole', async () => {
    // A big level's raw atlases (`imageLevels`): read whole they were 700 MB of buffers on the page at once.
    const body = message(BLOB_READ_BYTES * 2 + 1000);
    const blob = new Blob([body]);
    const reads: number[] = [];
    const slice = blob.slice.bind(blob);
    blob.slice = (a?: number, b?: number) => {
      const part = slice(a, b);
      reads.push(part.size);
      return part;
    };
    const head = message(30);
    for (const shared of [true, false]) {
      reads.length = 0;
      const app = fakeApp({ shared });
      await sendMessageParts(app.s, 'viewport_level', 9, [head, blob], () => true, { ipc: 1 << 20, sharedMin: 50, shared: 3 << 20, slice: 1 << 18 });
      const want = new Uint8Array(head.length + body.length);
      want.set(head);
      want.set(body, head.length);
      // Compared as bytes at once: toEqual over 8 MB took most of this test's time.
      expect(app.done.map((d) => d.cmd)).toEqual(['viewport_level']);
      expect(Buffer.compare(Buffer.from(app.done[0].bytes), Buffer.from(want))).toBe(0);
      expect(Math.max(...reads)).toBeLessThanOrEqual(BLOB_READ_BYTES);
      expect(reads.reduce((a, b) => a + b, 0)).toBeLessThan(body.length * 1.5);
    }
  });
});

describe('a part refused', () => {
  /** The app and the page say no to the first `no` parts from the `from`-th on. */
  function refusing(from: number, no: number, opts = { shared: false }) {
    const f = fakeApp(opts);
    const inner = f.s.invoke;
    const sizesSent: number[] = [];
    const refused: { tries: number; sent: number; bytes: number }[] = [];
    let n = 0;
    let over = 0;
    f.s.invoke = async (cmd, args) => {
      if (args instanceof Uint8Array) {
        if (n >= from && n++ < from + no) throw new RangeError('Array buffer allocation failed');
        if (n < from) n++;
        sizesSent.push(args.byteLength - 16);
      }
      return inner(cmd, args);
    };
    f.s.refused = async (_e, tries, at) => void refused.push({ tries, sent: at.sent, bytes: at.bytes });
    f.s.over = () => over++;
    return { ...f, refused, sizesSent, overs: () => over };
  }
  const big = message(1_000_000);
  const bigSizes = { ipc: 400_000, sharedMin: 50, shared: 300_000 };

  it('goes again from where it stood, in smaller parts, until the message is whole', async () => {
    const f = refusing(1, 2);
    await sendMessageParts(f.s, 'viewport_chunk', 9, big, () => true, bigSizes);
    expect(f.done).toHaveLength(1);
    expect(f.done[0].bytes).toEqual(big);
    expect(f.refused).toEqual([
      { tries: 1, sent: 400_000, bytes: 1_000_000 },
      { tries: 2, sent: 400_000, bytes: 1_000_000 },
    ]);
    expect(f.sizesSent[0]).toBe(400_000);
    expect(Math.max(...f.sizesSent.slice(1))).toBe(65_536);
    expect(f.overs()).toBe(1);
  });

  it('is given up, and no longer waited for, once its data is gone', async () => {
    const f = refusing(0, 1e9);
    let go = true;
    f.s.refused = async (_e, tries) => {
      if (tries === 3) go = false;
    };
    await sendMessageParts(f.s, 'viewport_chunk', 9, big, () => go, bigSizes);
    expect(f.done).toHaveLength(0);
    expect(f.overs()).toBe(1);
  });

  it('of shared memory goes by the IPC', async () => {
    const f = fakeApp({ shared: true });
    const inner = f.s.invoke;
    let n = 0;
    f.s.invoke = async (cmd, args) => {
      if (cmd === 'viewport_upload_done' && n++ === 1) throw new Error('not taken');
      return inner(cmd, args);
    };
    f.s.refused = async () => {};
    await sendMessageParts(f.s, 'viewport_chunk', 9, big, () => true, bigSizes);
    expect(f.done).toHaveLength(1);
    expect(f.done[0].bytes).toEqual(big);
  });
});
