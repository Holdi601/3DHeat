/**
 * A loaded column kept in the bytes it needs.
 *
 * A converted recording is wide and mostly empty: most rows are positions, and the hundred columns of its shots, hits
 * and damage hold a value on a few rows in a hundred. Held at four bytes a row each, a War Thunder load took 650 bytes
 * a row, 13.5 million rows took the page to 13.4 GB, and the browser's collector, which counts array memory, held
 * frames for 100-380 ms (`pageMemory.perf.test.ts` measures it). So a column is kept as what it is: one value for all
 * rows; the rows that hold one and their values; text ids in one or two bytes; and columns of the same contents (a
 * vehicle's id, its name and its short name) once.
 *
 * Every reader still finds `column.data[row]`: the whole array is made when first asked for, held while it is used and
 * let go some seconds after (`SWEEP_MS`). A reader of single rows, or of millions of them in steps, asks for
 * `rowReader(column)` instead, which reads the kept form and makes no array.
 */

import type { AttributeColumn, Dataset } from '../state/types';

export type Values = Float32Array | Uint32Array | Uint16Array | Uint8Array;

/** Which rows hold a value: a bit a row, and before each 32 rows how many did. */
export interface Presence {
  bits: Uint32Array;
  before: Uint32Array;
}

/** A column as kept; plain arrays, so it goes between workers as it is. */
export type Form =
  | { kind: 'dense'; data: Values }
  /** Every row the same. */
  | { kind: 'same'; value: number }
  /** `values` on the rows of `at`, `rest` on the others. */
  | { kind: 'sparse'; rest: number; at: Presence; values: Values };

/** The rows of another dataset's column, row `k` being its row `order[k]` (the figure overlay over the loaded rows). */
export interface Gather {
  kind: 'gather';
  order: Uint32Array;
  of: AttributeColumn;
}

type Kept = Form | Gather | { kind: 'parts'; parts: ColumnParts };

/** Rows under which a column is held whole, as it always was: nothing to gain. */
export const PACK_MIN_ROWS = 1 << 16;
/** How long a whole array made for a reader is held after its last use, at least. */
export const SWEEP_MS = 10_000;

/** What the whole arrays made for readers cost: for the probes that look for a frame's hitch. */
export const expandStats: { made: number; bytes: number; longestMs: number; longest: string; onMade: ((name: string) => void) | null } = { made: 0, bytes: 0, longestMs: 0, longest: '', onMade: null };

interface Holder {
  kept: Kept;
  rows: number;
  numeric: boolean;
  name: string;
  whole: Values | null;
  weak: WeakRef<Values> | null;
  used: boolean;
}

const holders = new WeakMap<object, Holder>();
const live = new Set<Holder>();
let timer: ReturnType<typeof setTimeout> | null = null;

function sweepLater(): void {
  if (timer !== null || typeof setTimeout === 'undefined') return;
  timer = setTimeout(() => {
    timer = null;
    sweepColumns();
    if (live.size) sweepLater();
  }, SWEEP_MS);
  (timer as { unref?: () => void }).unref?.();
}

/** Lets go of the whole arrays not used since the last sweep; one still held by its reader is found again. */
export function sweepColumns(): void {
  for (const h of live) {
    if (h.used) {
      h.used = false;
      continue;
    }
    if (h.whole && typeof WeakRef !== 'undefined') h.weak = new WeakRef(h.whole);
    h.whole = null;
    live.delete(h);
  }
}

/** Bytes of whole arrays held for readers now. */
export function expandedBytes(): number {
  let n = 0;
  for (const h of live) n += h.whole?.byteLength ?? 0;
  return n;
}

const popcount = (v: number): number => {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
};

function readerOf(k: Kept): (row: number) => number {
  if (k.kind === 'dense') {
    const d = k.data;
    return (r) => d[r];
  }
  if (k.kind === 'same') {
    const v = k.value;
    return () => v;
  }
  if (k.kind === 'gather') {
    const order = k.order;
    // Kept for as long as the column is: it must not hold a whole array of the other's.
    const inner = keptReader(k.of);
    return (r) => inner(order[r]);
  }
  if (k.kind === 'parts') return k.parts.reader();
  const { bits, before } = k.at;
  const { values, rest } = k;
  return (r) => {
    const w = r >>> 5;
    const b = bits[w];
    const m = 1 << (r & 31);
    return b & m ? values[before[w] + popcount(b & (m - 1))] : rest;
  };
}

export type RowRead = (row: number) => number;

/** One reader an array, so who compares readers finds the same column the same. */
const plainReads = new WeakMap<object, RowRead>();

/**
 * Reads a column by row, for who holds the reader for longer than a pass: it holds no whole array made for another
 * reader (`rowReader` may), and one column's is always the same function.
 */
export function keptReader(a: { data: ArrayLike<number> }): RowRead {
  const read = (a as { [READ]?: RowRead })[READ];
  if (read) return read;
  const d = a.data;
  let f = plainReads.get(d);
  if (!f) plainReads.set(d, (f = (r) => d[r]));
  return f;
}

/** Reads a column by row, for one pass over it, without making its whole array. */
export function rowReader(a: { data: ArrayLike<number> }): (row: number) => number {
  const h = holders.get(a);
  if (!h) {
    const d = a.data;
    return (r) => d[r];
  }
  // Made already and in use: the plain array is the fastest.
  if (h.whole) return readerOf({ kind: 'dense', data: h.whole });
  return readerOf(h.kept);
}

/** Where a packed column carries its kept form's reader (`cell`); not enumerable, so a copy has it no more. */
const READ = Symbol('packed column reader');

/** A column's value at one row: no whole array is made, and nothing is made anew a call. */
export function cell(a: { data: ArrayLike<number> }, row: number): number {
  const read = (a as { [READ]?: (row: number) => number })[READ];
  return read ? read(row) : a.data[row];
}

function wholeOf(h: Holder): Values {
  const k = h.kept;
  if (k.kind === 'dense') return k.data;
  if (k.kind === 'parts') return k.parts.whole();
  const n = h.rows;
  const out: Values = h.numeric ? new Float32Array(n) : new Uint32Array(n);
  fill(out, k, 0, n);
  return out;
}

/** Rows `from` to `to` of a column as an array of their own, to hand on; the whole array is not made for them. */
export function copyRows(a: AttributeColumn, from: number, to: number): Float32Array | Uint32Array {
  const h = holders.get(a);
  const end = Math.min(to, h ? h.rows : a.data.length);
  const n = Math.max(0, end - from);
  const out = a.kind === 'number' ? new Float32Array(n) : new Uint32Array(n);
  if (!h) out.set(a.data.subarray(from, end));
  else if (h.whole) out.set(h.whole.subarray(from, end));
  else if (h.kept.kind === 'parts') {
    const read = keptReader(a);
    for (let i = 0; i < n; i++) out[i] = read(from + i);
  } else fill(out, h.kept, from, end, from);
  return out;
}

/** How many rows a column has; its array is not made to ask. */
export const rowsIn = (a: { data: ArrayLike<number> }): number => holders.get(a)?.rows ?? a.data.length;

/** What a column is told apart by, for what is worked out from it: its array, or the column where that comes and goes. */
export const columnKey = (a: AttributeColumn): object => (holders.has(a) ? a : a.data);

/** Rows a step of `tallySteps` counts. */
const TALLY_STEP = 1 << 20;
const tallies = new WeakMap<object, Uint32Array>();

/** How many rows hold each of a text column's values, once worked out; null before. */
export const tallyKnown = (a: AttributeColumn): Uint32Array | null => {
  const hit = tallies.get(columnKey(a));
  return hit && hit.length === (a.categories?.length ?? 0) ? hit : null;
};

/** How many rows hold each of a text column's values, a million rows a step; kept with the column. */
export function* tallySteps(a: AttributeColumn): Generator<void, Uint32Array, void> {
  const known = tallyKnown(a);
  if (known) return known;
  const out = new Uint32Array(a.categories?.length ?? 0);
  const key = columnKey(a);
  const k = holders.get(a)?.kept;
  const n = rowsIn(a);
  // Only the rows that hold another value than the most common one are looked at.
  const values = k?.kind === 'sparse' ? k.values : null;
  if (k?.kind === 'same' || k?.kind === 'sparse') {
    const rest = k.kind === 'same' ? k.value : k.rest;
    if (rest < out.length) out[rest] += n - (values?.length ?? 0);
  }
  if (k?.kind !== 'same') {
    const read: RowRead = values ? (i) => values[i] : rowReader(a);
    const rows = values ? values.length : n;
    for (let i = 0; i < rows; i++) {
      // A value kept as a decimal number is the nearest whole one.
      const v = Math.round(read(i));
      if (v >= 0 && v < out.length) out[v]++;
      if (i % TALLY_STEP === TALLY_STEP - 1) yield;
    }
  }
  tallies.set(key, out);
  return out;
}

/** `tallySteps` at once. */
export function tally(a: AttributeColumn): Uint32Array {
  const g = tallySteps(a);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** Rows `from` to `to` of a kept column into `out`, whose first row is `base`. */
function fill(out: Values, k: Kept, from: number, to: number, base = 0): void {
  if (k.kind === 'parts') k.parts.into(out);
  else if (k.kind === 'dense') out.set(k.data.subarray(from, to), from - base);
  else if (k.kind === 'same') out.fill(k.value, from - base, to - base);
  else if (k.kind === 'gather') {
    const { order } = k;
    const h = holders.get(k.of);
    const src = h ? (h.whole ?? (h.kept.kind === 'dense' ? h.kept.data : null)) : k.of.data;
    if (src) for (let r = from; r < to; r++) out[r - base] = src[order[r]];
    else {
      const at = readerOf(h!.kept);
      for (let r = from; r < to; r++) out[r - base] = at(order[r]);
    }
  } else {
    out.fill(k.rest, from - base, to - base);
    const { bits, before } = k.at;
    const { values } = k;
    for (let w = from >>> 5; w << 5 < to; w++) {
      let b = bits[w];
      if (!b) continue;
      let at = before[w];
      const first = w << 5;
      while (b) {
        const low = b & -b;
        const r = first + 31 - Math.clz32(low);
        if (r >= from && r < to) out[r - base] = values[at];
        at++;
        b ^= low;
      }
    }
  }
}

/** A column of `rows` rows over its kept form: `data` makes the whole array when asked. */
export function keptColumn(base: Omit<AttributeColumn, 'data'>, rows: number, kept: Kept): AttributeColumn {
  return putKept({ ...base } as AttributeColumn, rows, kept);
}

/** How a column is kept, to hand it on as it is (`insights/away/parcel.ts`); null where its rows are another's or still coming. */
export function formOf(a: AttributeColumn): Form | null {
  const k = holders.get(a)?.kept;
  if (!k) return { kind: 'dense', data: a.data as Values };
  return k.kind === 'gather' || k.kind === 'parts' ? null : k;
}

/** Gives `a`, the object itself, its rows in this form: a column whose rows come later (`insights/away/parcel.ts`). */
export function putKept(a: AttributeColumn, rows: number, kept: Kept): AttributeColumn {
  if (kept.kind === 'dense') {
    Object.defineProperty(a, 'data', { enumerable: true, configurable: true, writable: true, value: kept.data });
    return a;
  }
  const base = a;
  const h: Holder = { kept, rows, numeric: base.kind === 'number', name: base.name, whole: null, weak: null, used: false };
  holders.set(a, h);
  Object.defineProperty(a, READ, { enumerable: false, configurable: true, writable: true, value: readerOf(kept) });
  Object.defineProperty(a, 'data', {
    enumerable: true,
    configurable: true,
    get(): Values {
      if (h.whole) {
        h.used = true;
        return h.whole;
      }
      let w = h.weak?.deref() ?? null;
      if (!w) {
        const t0 = performance.now();
        w = wholeOf(h);
        const ms = performance.now() - t0;
        expandStats.made++;
        expandStats.bytes += w.byteLength;
        expandStats.onMade?.(h.name);
        if (ms > expandStats.longestMs) {
          expandStats.longestMs = ms;
          expandStats.longest = h.name;
        }
      }
      h.weak = null;
      h.whole = w;
      h.used = true;
      live.add(h);
      sweepLater();
      return w;
    },
    // A column put in its place (`a.data = ...`) is a plain one again.
    set(v: Values) {
      holders.delete(a);
      live.delete(h);
      (a as { [READ]?: unknown })[READ] = undefined;
      Object.defineProperty(a, 'data', { enumerable: true, configurable: true, writable: true, value: v });
    },
  });
  return a;
}

/** Rows a step of `wholeSteps` fills. */
const FILL_STEP = 1 << 17;

/** Makes a column's whole array in steps of well under a millisecond, for a reader that needs it in a frame soon. */
export function* wholeSteps(a: AttributeColumn): Generator<void, void, void> {
  const h = holders.get(a);
  if (!h || h.whole || h.kept.kind === 'dense') return;
  const out: Values = h.numeric ? new Float32Array(h.rows) : new Uint32Array(h.rows);
  for (let r = 0; r < h.rows; r += FILL_STEP) {
    fill(out, h.kept, r, Math.min(h.rows, r + FILL_STEP));
    yield;
  }
  if (h.whole) return;
  h.whole = out;
  h.used = true;
  live.add(h);
  sweepLater();
}

/**
 * The column's array for writing in: its own, held by nothing else, and kept from here on. A packed column's array is
 * let go after use, and what was written into it with it; a plain one may be another column's too.
 */
export function ownData(a: AttributeColumn): Values {
  const own = a.data.slice() as Values;
  a.data = own;
  return own;
}

/** Lets go of a column's whole array now (the load's own passes are through with it). */
export function dropWhole(a: AttributeColumn): void {
  const h = holders.get(a);
  if (!h) return;
  h.whole = null;
  h.weak = null;
  live.delete(h);
}

function buffersOf(k: Kept, out: Set<ArrayBufferLike>): void {
  if (k.kind === 'dense') out.add(k.data.buffer);
  else if (k.kind === 'sparse') {
    out.add(k.at.bits.buffer);
    out.add(k.at.before.buffer);
    out.add(k.values.buffer);
  } else if (k.kind === 'gather') out.add(k.order.buffer);
}

/** Every buffer a column holds of its own now, its whole array with them when one is made; makes none. */
export function columnBuffers(a: AttributeColumn): Set<ArrayBufferLike> {
  const out = new Set<ArrayBufferLike>();
  const h = holders.get(a);
  if (!h) {
    if (a.data) out.add(a.data.buffer);
    return out;
  }
  buffersOf(h.kept, out);
  if (h.whole) out.add(h.whole.buffer);
  return out;
}

/** What a column is, over other rows. (`{ ...a, data }` would first make the whole array of `a`, to throw it away.) */
export function withData(a: AttributeColumn, data: Values): AttributeColumn {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(a)) if (k !== 'data') out[k] = (a as unknown as Record<string, unknown>)[k];
  out.data = data;
  return out as unknown as AttributeColumn;
}

/** Whether every row of a column is known to hold the same value. */
export const constantColumn = (a: AttributeColumn): boolean => holders.get(a)?.kept.kind === 'same';

/** Bytes a column holds now. */
export function heldBytes(a: AttributeColumn): number {
  let n = 0;
  for (const b of columnBuffers(a)) n += b.byteLength;
  return n;
}

/** Whether a column is kept other than as one array. */
export const isPacked = (a: AttributeColumn): boolean => holders.has(a);

// ------------------------------------------------------------------ packing

/** Text ids in the narrowest array `labels` values fit. */
export function narrowIds(ids: ArrayLike<number>, labels: number, n = ids.length): Uint8Array | Uint16Array | Uint32Array {
  const out = labels <= 256 ? new Uint8Array(n) : labels <= 65536 ? new Uint16Array(n) : new Uint32Array(n);
  if (ids.length === n) out.set(ids);
  else for (let i = 0; i < n; i++) out[i] = ids[i];
  return out;
}

const sameBytes = (a: ArrayBufferView, b: ArrayBufferView): boolean => {
  if (a.byteLength !== b.byteLength) return false;
  const words = a.byteLength >>> 2;
  const x = new Uint32Array(a.buffer, a.byteOffset, words);
  const y = new Uint32Array(b.buffer, b.byteOffset, words);
  for (let i = 0; i < words; i++) if (x[i] !== y[i]) return false;
  const p = new Uint8Array(a.buffer, a.byteOffset + words * 4, a.byteLength - words * 4);
  const q = new Uint8Array(b.buffer, b.byteOffset + words * 4, p.length);
  for (let i = 0; i < p.length; i++) if (p[i] !== q[i]) return false;
  return true;
};

/** Packs the columns of one dataset; what two of them have in common is held once. */
export class ColumnPacker {
  private readonly pool = new Map<string, ArrayBufferView[]>();

  /** `a`, or an array of the same contents seen before. */
  private one<T extends Values>(a: T, tag: string): T {
    const words = a.byteLength >>> 2;
    const u = new Uint32Array(a.buffer, a.byteOffset, words);
    let h = 0;
    const by = Math.max(1, Math.floor(words / 4096));
    for (let i = 0; i < words; i += by) h = Math.imul(h ^ u[i], 0x01000193) ^ (h >>> 15);
    const key = `${tag}${a.BYTES_PER_ELEMENT}:${a.byteLength}:${h}`;
    const list = this.pool.get(key);
    if (!list) this.pool.set(key, [a]);
    else {
      for (const b of list) if (sameBytes(a, b)) return b as T;
      list.push(a);
    }
    return a;
  }

  /** The values of `src` (its first `n` rows; copied): numbers, or with `labels` ids of that many texts. */
  pack(src: Values, n: number, labels: number | null): Form {
    if (n === 0) return { kind: 'dense', data: labels === null ? new Float32Array(0) : new Uint32Array(0) };
    let rest: number;
    let filled: number;
    if (labels === null) {
      let none = 0, zero = 0, same = 0;
      const first = src[0];
      for (let i = 0; i < n; i++) {
        const v = src[i];
        if (v !== v) none++;
        else if (v === 0) zero++;
        if (v === first) same++;
      }
      if (same === n) return { kind: 'same', value: first };
      rest = none >= zero ? NaN : 0;
      filled = n - Math.max(none, zero);
    } else {
      const counts = new Uint32Array(Math.max(1, labels));
      for (let i = 0; i < n; i++) counts[src[i]]++;
      rest = 0;
      for (let v = 1; v < counts.length; v++) if (counts[v] > counts[rest]) rest = v;
      filled = n - counts[rest];
    }
    if (filled === 0) return { kind: 'same', value: rest };
    const width = labels === null || labels > 65536 ? 4 : labels > 256 ? 2 : 1;
    // Worth it only where it clearly saves: a row then costs two reads more.
    if (filled * width + n / 4 > 0.6 * width * n) {
      const data = labels === null ? new Float32Array(src.subarray(0, n) as Float32Array) : narrowIds(src.length === n ? src : src.subarray(0, n), labels);
      return { kind: 'dense', data: this.one(data, 'd') };
    }
    const words = (n + 31) >>> 5;
    const bits = new Uint32Array(words);
    const before = new Uint32Array(words);
    const values: Values = labels === null ? new Float32Array(filled) : width === 1 ? new Uint8Array(filled) : width === 2 ? new Uint16Array(filled) : new Uint32Array(filled);
    const none = rest !== rest;
    let at = 0;
    for (let i = 0; i < n; i++) {
      if ((i & 31) === 0) before[i >>> 5] = at;
      const v = src[i];
      if (none ? v !== v : v === rest) continue;
      bits[i >>> 5] |= 1 << (i & 31);
      values[at++] = v;
    }
    return { kind: 'sparse', rest, at: { bits: this.one(bits, 'b'), before: this.one(before, 'c') }, values: this.one(values, 'v') };
  }
}

/**
 * What the rows of a file without this number column read, among files that have it: nothing (NaN), not a 0 nobody
 * recorded; but a recording that never says who is visible or alive has everyone so.
 */
export function absentValue(column: string): number {
  return /^(visible|alive)$/i.test(column) ? 1 : NaN;
}

/**
 * A column being put together file by file, each file's rows packed as they come: a load's peak is what it will hold,
 * not every column at four bytes a row. Rows of a file without the column are without a value: NaN (a number) or the
 * empty text.
 */
export class ColumnParts {
  private readonly parts: { from: number; to: number; form: Form }[] = [];
  private n = 0;

  constructor(private readonly text: boolean) {}

  get rows(): number {
    return this.n;
  }

  /** `count` rows without a value of their own: all `value` (the empty text, or no number). */
  pad(count: number, value = this.text ? 0 : NaN): void {
    if (count <= 0) return;
    const last = this.parts[this.parts.length - 1];
    if (last && last.form.kind === 'same' && Object.is(last.form.value, value)) last.to += count;
    else this.parts.push({ from: this.n, to: this.n + count, form: { kind: 'same', value } });
    this.n += count;
  }

  /** The first `count` values of `src`; ids below `labels` in a text column. */
  add(src: Values, count: number, labels = 0): void {
    if (count <= 0) return;
    this.parts.push({ from: this.n, to: this.n + count, form: new ColumnPacker().pack(src, count, this.text ? labels : null) });
    this.n += count;
  }

  /** Every row into `out`. */
  into(out: Values): void {
    for (const p of this.parts) {
      const at = out.subarray(p.from, p.to) as Values;
      fill(at, p.form, 0, p.to - p.from);
    }
  }

  /** The rows as one new array. */
  whole(): Float32Array | Uint32Array {
    const out = this.text ? new Uint32Array(this.n) : new Float32Array(this.n);
    this.into(out);
    return out;
  }

  /** Reads by row. */
  reader(): (row: number) => number {
    const parts = this.parts.map((p) => ({ from: p.from, to: p.to, at: readerOf(p.form) }));
    let last = parts[0];
    return (r) => {
      if (!last || r < last.from || r >= last.to) {
        let lo = 0, hi = parts.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (parts[mid].from <= r) lo = mid;
          else hi = mid - 1;
        }
        last = parts[lo];
      }
      return last.at(r - last.from);
    };
  }

  /** Lets go of the rows. */
  clear(): void {
    this.parts.length = 0;
  }
}

// ------------------------------------------------------------------ between workers

const NONE = new Uint8Array(0);

/** A column whose rows are still in their files' parts. */
export function partsColumn(base: Omit<AttributeColumn, 'data'>, parts: ColumnParts): AttributeColumn {
  return keptColumn(base, parts.rows, { kind: 'parts', parts });
}

/** A column as it goes between workers: its form beside it, no array made. */
type PostedColumn = Omit<AttributeColumn, 'data'> & { data: Values; form?: Form; rows?: number };

/** `ds` ready to be posted: packed columns as their form. A column gathered from another dataset goes as its whole array. */
export function sealColumns(ds: Dataset): Dataset {
  if (!ds.attrs.some(isPacked)) return ds;
  const attrs = ds.attrs.map((a): PostedColumn => {
    const h = holders.get(a);
    if (!h || h.kept.kind === 'gather' || h.kept.kind === 'parts') return a;
    const { name, kind, min, max, categories } = a;
    return { name, kind, min, max, ...(categories ? { categories } : {}), data: NONE, form: h.kept, rows: h.rows };
  });
  return { ...ds, attrs: attrs as AttributeColumn[] };
}

/** The other end of `sealColumns`: `ds` with its packed columns read by row again. */
export function openColumns(ds: Dataset): Dataset {
  ds.attrs = (ds.attrs as PostedColumn[]).map((a) => {
    if (!a.form) return a as AttributeColumn;
    const { form, rows, data: _none, ...base } = a;
    return keptColumn(base, rows!, form);
  });
  return ds;
}

/** The buffers of a posted dataset's packed columns, for its transfer list. */
export function postedBuffers(ds: Dataset, out: Set<ArrayBufferLike>): void {
  for (const a of ds.attrs as PostedColumn[]) {
    if (a.form) buffersOf(a.form, out);
    else if (a.data) out.add(a.data.buffer);
  }
}
