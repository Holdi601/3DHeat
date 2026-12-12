import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SourceBlock } from '../builder';

const sent: Array<{ body: { case: string; value: Record<string, unknown> }; payload?: Uint8Array }> = [];
let failAt = -1;
vi.mock('./core', async (original) => ({
  ...(await original<typeof import('./core')>()),
  call: vi.fn(async (_at: unknown, body: { case: string; value: Record<string, unknown> }, _expect: string, payload?: Uint8Array) => {
    sent.push({ body, payload });
    if (sent.length - 1 === failAt) throw new Error('core gone');
    return { body: { rows: BigInt(sent.length) } };
  }),
}));

const { blockRequests, CoreBlockSink, partDone, relayParts, sendPartShared } = await import('./blocks');
const { NativeError } = await import('./core');
const { ErrorCode } = await import('./gen/heat3d/v1/heat3d_pb');

function block(rows: number): SourceBlock {
  const f = (k: number) => Float32Array.from({ length: rows }, (_, i) => i * k);
  return {
    rows,
    px: f(1),
    py: f(2),
    pz: f(3),
    time: Float64Array.from({ length: rows }, (_, i) => 1e9 + i),
    timeIsAbsolute: true,
    yaw: null,
    pitch: null,
    personIds: Uint32Array.from({ length: rows }, (_, i) => i % 2),
    personLabels: ['a', 'b'],
    teamIds: null,
    teamLabels: [],
    sessionIds: null,
    sessionLabels: [],
    attrs: [
      { name: 'speed', kind: 'number', data: f(4) },
      { name: 'gear', kind: 'category', data: Uint32Array.from({ length: rows }, () => 0), categories: ['up'] },
    ],
    rejected: 3,
  } as unknown as SourceBlock;
}

afterEach(() => {
  sent.length = 0;
  failAt = -1;
});

describe('a block sent to the core', () => {
  it('goes in parts within the request size, the labels and rejected rows with the first', () => {
    // 12 + 8 + 4 + 8 bytes a row: 32; 100 bytes a part takes 3 rows.
    const parts = blockRequests('t', block(10), 'f.csv', 100);
    const v = parts.map((p) => p.body.value as unknown as { rows: bigint; more: boolean; rejected: bigint; person: { labels: string[] }; attrs: Array<{ categories?: string[] }>; sourceName: string });
    expect(v.map((x) => Number(x.rows))).toEqual([3, 3, 3, 1]);
    expect(v.map((x) => x.more)).toEqual([true, true, true, false]);
    expect(v.map((x) => Number(x.rejected))).toEqual([3, 0, 0, 0]);
    expect(v.map((x) => x.person.labels.length)).toEqual([2, 0, 0, 0]);
    expect(v.map((x) => x.attrs[1].categories!.length)).toEqual([1, 0, 0, 0]);
    expect(v.every((x) => x.sourceName === 'f.csv')).toBe(true);
    // The rows of each part, at 8-byte boundaries, in order.
    const xs = parts.flatMap((p) => {
      const x = (p.body.value as unknown as { x: { offset: bigint; length: bigint } }).x;
      expect(Number(x.offset) % 8).toBe(0);
      return Array.from(new Float32Array(p.payload.buffer.slice(Number(x.offset), Number(x.offset + x.length))));
    });
    expect(xs).toEqual(Array.from({ length: 10 }, (_, i) => i));
    for (const p of parts) expect(p.payload.byteLength).toBeLessThanOrEqual(100 + 8 * 8);
  });

  it('sends an empty block once', () => {
    const parts = blockRequests('t', block(0));
    expect(parts).toHaveLength(1);
    expect((parts[0].body.value as unknown as { more: boolean }).more).toBe(false);
  });

  it('sends the blocks in load order, a scanned CSV committed in its place', async () => {
    const sink = new CoreBlockSink({} as never, 'tok');
    sink.append(block(2), 'a');
    sink.append({ ...block(0), coreBlock: 5 }, 'b');
    sink.append(block(1), 'c');
    await sink.flush();
    expect(sent.map((s) => [s.body.case, s.body.value.sourceName, s.body.value.pending])).toEqual([
      ['appendBlock', 'a', undefined],
      ['appendBlock', 'b', 5],
      ['appendBlock', 'c', undefined],
    ]);
  });

  it('holds the next parse back while too much waits, and fails the load once a send failed', async () => {
    failAt = 0;
    const sink = new CoreBlockSink({} as never, 'tok', 1);
    sink.append(block(4), 'a');
    sink.append(block(4), 'b');
    await expect(sink.room()).rejects.toThrow('core gone');
    await expect(sink.flush()).rejects.toThrow('core gone');
    // Nothing after the failure goes.
    expect(sent).toHaveLength(1);
  });
});

describe('a part through memory shared with the core', () => {
  type Call = { case: string; value: Record<string, unknown>; payload?: Uint8Array };
  const io = (calls: Call[], share: () => unknown) => ({
    call: vi.fn(async (_at: unknown, body: { case: string; value: Record<string, unknown> }, _e: string, payload?: Uint8Array) => {
      calls.push({ ...body, payload });
      if (body.case === 'shareUpload') return share();
      return { body: { rows: 42n } };
    }),
    take: vi.fn(async () => new ArrayBuffer(64)),
    release: vi.fn(),
    prepare: vi.fn(() => calls.push({ case: 'listening', value: {} })),
  });

  it('is written into the shared memory and appended from there, not uploaded', async () => {
    const calls: Call[] = [];
    const memory = new ArrayBuffer(256);
    const deps = { ...io(calls, () => ({ body: { sharedId: 7n } })), take: vi.fn(async () => memory) };
    const [part] = blockRequests('tok', block(3), 'f.acmi');
    const rows = await sendPartShared({} as never, part.body, part.payload, deps as never);
    expect(rows).toBe(42);
    // The window listens for the memory before the core posts it (it does so before it answers).
    expect(calls.map((c) => c.case)).toEqual(['listening', 'shareUpload', 'appendBlock']);
    expect(Number(calls[1].value.bytes)).toBe(part.payload.byteLength);
    expect(deps.take).toHaveBeenCalledWith(7);
    expect(new Uint8Array(memory, 0, part.payload.byteLength)).toEqual(part.payload);
    expect(deps.release).toHaveBeenCalledWith(memory);
    // The append names the memory and carries no payload; the rest is the part's own request.
    expect(calls[2].value.shared).toBe(7n);
    expect(calls[2].payload).toBeUndefined();
    expect({ ...calls[2].value, shared: undefined }).toEqual({ ...(part.body.value as Record<string, unknown>), shared: undefined });
  });

  it('goes in the request where the core shares no memory, from then on', async () => {
    const calls: Call[] = [];
    const deps = io(calls, () => {
      throw new NativeError(ErrorCode.UNSUPPORTED, 'no window');
    });
    const [part] = blockRequests('tok', block(3));
    expect(await sendPartShared({} as never, part.body, part.payload, deps as never)).toBe(42);
    expect(calls.map((c) => c.case)).toEqual(['listening', 'shareUpload', 'appendBlock']);
    expect(calls[2].payload).toBe(part.payload);
    calls.length = 0;
    await sendPartShared({} as never, part.body, part.payload, deps as never);
    expect(calls.map((c) => c.case)).toEqual(['appendBlock']);
  });

  it('is handed to the main thread with its payload moved, and the answer comes back', async () => {
    const posted: Array<{ m: { seq: number; kind: string }; t: Transferable[] }> = [];
    const send = relayParts(5, (m, t) => posted.push({ m, t }));
    const [part] = blockRequests('tok', block(3));
    const one = send(part.body, part.payload);
    const two = send(part.body, part.payload);
    expect(posted.map((p) => p.m.kind)).toEqual(['part', 'part']);
    expect(posted[0].t).toEqual([part.payload.buffer]);
    partDone({ id: 5, kind: 'part-done', seq: posted[1].m.seq, error: 'core gone' });
    partDone({ id: 5, kind: 'part-done', seq: posted[0].m.seq, rows: 3 });
    await expect(one).resolves.toBe(3);
    await expect(two).rejects.toThrow('core gone');
  });

  it('lets the sink send through the main thread instead of its own fetch', async () => {
    const via: string[] = [];
    const sink = new CoreBlockSink({} as never, 'tok', 1 << 30, async (body) => {
      via.push((body.value as { sourceName?: string }).sourceName ?? '');
      return via.length;
    });
    sink.append(block(2), 'a');
    sink.append(block(2), 'b');
    expect(await sink.flush()).toBe(2);
    expect(via).toEqual(['a', 'b']);
    expect(sent).toHaveLength(0);
  });
});
