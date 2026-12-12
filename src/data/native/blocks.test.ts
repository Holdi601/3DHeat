import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SourceBlock } from '../builder';

const sent: Array<{ body: { case: string; value: Record<string, unknown> }; payload?: Uint8Array }> = [];
let failAt = -1;
vi.mock('./core', () => ({
  call: vi.fn(async (_at: unknown, body: { case: string; value: Record<string, unknown> }, _expect: string, payload?: Uint8Array) => {
    sent.push({ body, payload });
    if (sent.length - 1 === failAt) throw new Error('core gone');
    return { body: { rows: BigInt(sent.length) } };
  }),
}));

const { blockRequests, CoreBlockSink } = await import('./blocks');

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
