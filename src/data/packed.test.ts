import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import {
  cell, columnBuffers, columnKey, ColumnPacker, ColumnParts, constantColumn, copyRows, expandedBytes, expandStats, heldBytes, isPacked, keptColumn, keptReader, narrowIds,
  openColumns, ownData, partsColumn, postedBuffers, rowReader, rowsIn, sealColumns, SWEEP_MS, sweepColumns, tally, tallyKnown, tallySteps, wholeSteps, type Values,
} from './packed';

const N = 5000;
const number = (name: string, data: Values, packer = new ColumnPacker()): AttributeColumn =>
  keptColumn({ name, kind: 'number', min: 0, max: 1 }, data.length, packer.pack(data, data.length, null));
const text = (name: string, ids: Values, labels: number, packer = new ColumnPacker()): AttributeColumn =>
  keptColumn({ name, kind: 'category', min: 0, max: 1, categories: Array.from({ length: labels }, (_, i) => `t${i}`) }, ids.length, packer.pack(ids, ids.length, labels));

const f32 = (at: (i: number) => number, n = N) => Float32Array.from({ length: n }, (_, i) => at(i));
const u32 = (at: (i: number) => number, n = N) => Uint32Array.from({ length: n }, (_, i) => at(i));

/** Every form a column takes, with the values it has to give back. */
const CASES: { name: string; kind: string; data: Values; labels?: number }[] = [
  { name: 'full numbers', kind: 'dense', data: f32((i) => i * 0.25) },
  { name: 'one number', kind: 'same', data: f32(() => 7) },
  { name: 'no number at all', kind: 'same', data: f32(() => NaN) },
  { name: 'few numbers, the rest none', kind: 'sparse', data: f32((i) => (i % 37 === 5 ? i : NaN)) },
  { name: 'few numbers, the rest zero', kind: 'sparse', data: f32((i) => (i % 41 === 0 ? -i - 1 : 0)) },
  { name: 'zeros among the values where most are none', kind: 'sparse', data: f32((i) => (i % 11 === 0 ? 0 : i % 13 === 0 ? i : NaN)) },
  { name: 'values only in the first and last row', kind: 'sparse', data: f32((i) => (i === 0 || i === N - 1 ? 3 : NaN)) },
  { name: 'text in a byte', kind: 'dense', data: u32((i) => i % 200), labels: 200 },
  { name: 'text in two bytes', kind: 'dense', data: u32((i) => i % 900), labels: 900 },
  { name: 'text in four bytes', kind: 'dense', data: u32((i) => i * 20), labels: 100_000 },
  { name: 'mostly one text, not the first', kind: 'sparse', data: u32((i) => (i % 29 === 0 ? i % 4 : 3)), labels: 4 },
  { name: 'one text', kind: 'same', data: u32(() => 2), labels: 3 },
];

const make = (c: (typeof CASES)[number]) => (c.labels ? text('c', c.data, c.labels) : number('c', c.data));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  sweepColumns();
  sweepColumns();
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

describe('packed columns', () => {
  for (const c of CASES) {
    it(`${c.name}: the same values by row and as an array`, () => {
      expect(new ColumnPacker().pack(c.data, N, c.labels ?? null).kind).toBe(c.kind);
      const made = expandStats.made;
      const a = make(c);
      const read = rowReader(a);
      expect(Array.from({ length: N }, (_, r) => read(r))).toEqual(Array.from(c.data));
      expect(Array.from({ length: N }, (_, r) => cell(a, r))).toEqual(Array.from(c.data));
      expect(expandStats.made).toBe(made);
      expect(Array.from(a.data)).toEqual(Array.from(c.data));
      expect(Array.from({ length: N }, (_, r) => cell(a, r))).toEqual(Array.from(c.data));
      expect(constantColumn(a)).toBe(c.kind === 'same');
    });

    it(`${c.name}: made in steps, between workers and from parts it is the same`, () => {
      const a = make(c);
      for (const _ of wholeSteps(a));
      expect(Array.from(a.data)).toEqual(Array.from(c.data));

      const d = { attrs: [make(c)] } as unknown as Dataset;
      const sealed = sealColumns(d);
      const out = new Set<ArrayBufferLike>();
      postedBuffers(sealed, out);
      const back = openColumns(structuredClone(sealed, { transfer: [...out] as ArrayBuffer[] }));
      expect(Array.from(back.attrs[0].data)).toEqual(Array.from(c.data));
      expect(back.attrs[0].categories).toEqual(d.attrs[0].categories);

      const parts = new ColumnParts(!!c.labels);
      parts.add(c.data.subarray(0, 1234) as Values, 1234, c.labels ?? 0);
      parts.pad(10);
      parts.pad(3);
      parts.add(c.data.subarray(1234) as Values, N - 1234, c.labels ?? 0);
      const want = [...c.data.subarray(0, 1234), ...new Array<number>(13).fill(c.labels ? 0 : NaN), ...c.data.subarray(1234)];
      const p = partsColumn({ name: 'p', kind: c.labels ? 'category' : 'number', min: 0, max: 0 }, parts);
      const read = rowReader(p);
      expect(Array.from({ length: N + 13 }, (_, r) => read(r))).toEqual(want);
      expect(read(0)).toEqual(want[0]);
      expect(Array.from(p.data)).toEqual(want);
    });
  }

  it('reads another dataset by its rows', () => {
    const of = number('of', f32((i) => (i % 50 === 0 ? i : NaN)));
    const order = u32((i) => (i * 7) % N, 800);
    const g = keptColumn({ name: 'g', kind: 'number', min: 0, max: 0 }, 800, { kind: 'gather', order, of });
    const want = Array.from(order, (r) => (r % 50 === 0 ? r : NaN));
    const read = rowReader(g);
    expect(Array.from({ length: 800 }, (_, r) => read(r))).toEqual(want);
    expect(Array.from(g.data)).toEqual(want);
    // Its own bytes are the row map, not the other dataset's column.
    sweepColumns();
    sweepColumns();
    expect([...columnBuffers(g)]).toEqual([order.buffer]);
  });

  it('holds columns of the same contents once', () => {
    const p = new ColumnPacker();
    const a = text('a', u32((i) => i % 90), 90, p);
    const b = text('b', u32((i) => i % 90), 90, p);
    const c = text('c', u32((i) => i % 89), 90, p);
    expect(b.data.buffer).toBe(a.data.buffer);
    expect(c.data.buffer).not.toBe(a.data.buffer);
    // The rows of a shot's columns are the same rows: one set of them.
    const x = number('x', f32((i) => (i % 40 === 0 ? i : NaN)), p);
    const y = number('y', f32((i) => (i % 40 === 0 ? -i : NaN)), p);
    const both = new Set([...columnBuffers(x), ...columnBuffers(y)]);
    expect(both.size).toBe(4);
  });

  it('keeps a column of few values in few bytes', () => {
    const a = number('few', f32((i) => (i % 100 === 0 ? i : NaN), 100_000));
    expect(isPacked(a)).toBe(true);
    expect(heldBytes(a)).toBeLessThan(100_000 * 0.35);
    expect(heldBytes(number('none', f32(() => NaN, 100_000)))).toBe(0);
  });

  it('lets a whole array go some seconds after its last use, not before', () => {
    const a = number('a', f32((i) => (i % 90 === 0 ? i : NaN)));
    const before = expandedBytes();
    expect(a.data.length).toBe(N);
    expect(a.data).toBe(a.data);
    expect(expandedBytes() - before).toBe(N * 4);
    vi.advanceTimersByTime(SWEEP_MS + 1);
    expect(expandedBytes() - before).toBe(N * 4);
    void a.data;
    vi.advanceTimersByTime(SWEEP_MS + 1);
    expect(expandedBytes() - before).toBe(N * 4);
    vi.advanceTimersByTime(SWEEP_MS + 1);
    expect(expandedBytes() - before).toBe(0);
    expect(a.data[90]).toBe(90);
  });

  it('gives a writer an array of its own that stays', () => {
    const p = new ColumnPacker();
    const a = text('a', u32((i) => i % 90), 90, p);
    const b = text('b', u32((i) => i % 90), 90, p);
    ownData(a)[3] = 77;
    expect(a.data[3]).toBe(77);
    expect(b.data[3]).toBe(3);
    const s = number('s', f32((i) => (i % 90 === 0 ? i : NaN)));
    ownData(s)[1] = 5;
    sweepColumns();
    sweepColumns();
    expect(s.data[1]).toBe(5);
    expect(cell(s, 1)).toBe(5);
    expect(rowReader(s)(1)).toBe(5);
    expect(isPacked(s)).toBe(false);
  });

  it('reads a plain column as it is, and a copy of a packed one', () => {
    const plain = { name: 'p', kind: 'number', data: f32((i) => i) } as unknown as AttributeColumn;
    expect(cell(plain, 9)).toBe(9);
    expect(rowReader(plain)(9)).toBe(9);
    const a = number('a', f32((i) => (i % 90 === 0 ? i : NaN)));
    const copy = { ...a };
    expect(cell(copy, 90)).toBe(90);
  });

  it('hands on some rows of any form without making the whole array', () => {
    for (const c of CASES) {
      const a = c.labels ? text(c.name, c.data, c.labels) : number(c.name, c.data);
      const made = expandStats.made;
      for (const [from, to] of [[0, N], [1000, 1001], [77, 3210], [N - 5, N + 5]]) {
        const got = copyRows(a, from, to);
        expect([...got]).toEqual([...c.data.subarray(from, to)]);
        expect(got.buffer.byteLength).toBe(got.length * 4);
      }
      expect(rowsIn(a)).toBe(c.data.length);
      expect(expandStats.made).toBe(made);
    }
    const order = u32((i) => N - 1 - i, 100);
    const of = number('of', f32((i) => (i % 90 === 0 ? i : NaN)));
    const g = keptColumn({ name: 'g', kind: 'number', min: 0, max: 1 }, 100, { kind: 'gather', order, of });
    expect([...copyRows(g, 40, 60)]).toEqual([...Array(20).keys()].map((i) => ((N - 41 - i) % 90 === 0 ? N - 41 - i : NaN)));
  });

  it('counts a text column once, and knows the count again after its whole array has come and gone', () => {
    for (const c of CASES.filter((x) => x.labels)) {
      const a = text(c.name, c.data, c.labels!);
      const want = new Uint32Array(c.labels!);
      for (const v of c.data) want[v]++;
      expect(tallyKnown(a)).toBeNull();
      expect([...tally(a)]).toEqual([...want]);
      const had = tallyKnown(a);
      const key = columnKey(a);
      void a.data;
      sweepColumns();
      sweepColumns();
      expect(tallyKnown(a)).toBe(had);
      expect(columnKey(a)).toBe(key);
    }
    // A plain column of more than a step of rows, its ids kept as decimal numbers.
    const plain = { name: 'p', kind: 'category', categories: ['x', 'y'], data: f32((i) => i % 2, (1 << 20) + 3) } as unknown as AttributeColumn;
    const g = tallySteps(plain);
    expect(g.next().done).toBe(false);
    expect([...(g.next().value as Uint32Array)]).toEqual([(1 << 19) + 2, (1 << 19) + 1]);
    expect(tallyKnown(plain)).not.toBeNull();
  });

  it('a reader that is kept is one a column and holds no whole array', () => {
    const a = number('a', f32((i) => (i % 90 === 0 ? i : NaN)));
    // Made while the whole array is there: it reads the kept form all the same.
    a.data.fill(5);
    const read = keptReader(a);
    expect(read(90)).toBe(90);
    expect(keptReader(a)).toBe(read);
    const g = keptColumn({ name: 'g', kind: 'number', min: 0, max: 1 }, 2, { kind: 'gather', order: u32((i) => i * 90, 2), of: a });
    expect(keptReader(g)(1)).toBe(90);
    const plain = { name: 'p', kind: 'number', data: f32((i) => i) } as unknown as AttributeColumn;
    expect(keptReader(plain)).toBe(keptReader({ ...plain }));
    expect(keptReader(plain)(9)).toBe(9);
  });

  it('two columns whose values have the same bytes in another width stay apart', () => {
    const n = 70_000;
    const packer = new ColumnPacker();
    // A 0 on 2,000 rows (8,000 bytes), and the first of three texts on 8,000 rows (8,000 bytes).
    const zeros = packer.pack(f32((i) => (i < 2000 ? 0 : NaN), n), n, null);
    const first = keptColumn({ name: 't', kind: 'category', min: 0, max: 0, categories: ['a', 'b', 'c'] }, n, packer.pack(u32((i) => (i < 8000 ? 0 : 1), n), n, 3));
    expect(zeros.kind).toBe('sparse');
    expect([cell(first, 0), cell(first, 7999), cell(first, 8000)]).toEqual([0, 0, 1]);
  });

  it('narrows ids to the labels there are', () => {
    expect(narrowIds([1, 2, 255], 256)).toBeInstanceOf(Uint8Array);
    expect(narrowIds([1, 2, 256], 257)).toBeInstanceOf(Uint16Array);
    expect(narrowIds([1, 2, 65536], 65537)).toBeInstanceOf(Uint32Array);
  });
});
