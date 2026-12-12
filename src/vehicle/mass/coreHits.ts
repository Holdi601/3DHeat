/**
 * The native app's hit store (docs/vehicle-hits.md#in-the-app): the hits of a vehicle-hit load held by the core
 * (`native/crates/core/src/hits.rs`), so the load is limited by the machine's memory, not the page's. The analysis
 * worker keeps the dictionaries (vehicles, players, shells: short lists) and the matches; it appends each batch of
 * hits on those codes here, asks back how many hits hold each code (the panel's lists) and the hits of the vehicle
 * shown, a page at a time. The wire format is pinned by shared vectors (`native/vectors/hits`, tested here and in
 * `native/crates/core/tests/hit_vectors.rs`).
 */

import { call, NativeError, view, type CoreEndpoint } from '../../data/native/core';
import { ErrorCode } from '../../data/native/gen/heat3d/v1/heat3d_pb';
import type { HitDerived } from './store';
import { COLUMN_NAMES, COLUMN_TYPES, type HitColumns } from './types';

/** What the load works out per hit, kept in the core beside the hit's columns. */
export const DERIVED_TYPES = { dSpeed: Uint16Array, dSpeedSrc: Uint8Array, dDescent: Int16Array, dDescentSrc: Uint8Array } as const;
type DerivedName = keyof typeof DERIVED_TYPES;
const DERIVED_OF: Record<DerivedName, keyof HitDerived> = { dSpeed: 'speed', dSpeedSrc: 'speedSrc', dDescent: 'descent', dDescentSrc: 'descentSrc' };

/** The core store's columns, in order: the hit's own (`types.ts`), then the derived ones. */
export const CORE_SCHEMA: { name: string; width: number }[] = [
  ...COLUMN_NAMES.map((name) => ({ name, width: COLUMN_TYPES[name].BYTES_PER_ELEMENT })),
  ...(Object.keys(DERIVED_TYPES) as DerivedName[]).map((name) => ({ name, width: DERIVED_TYPES[name].BYTES_PER_ELEMENT })),
];

/** Bytes a hit takes in the core. */
export const CORE_BYTES_PER_HIT = CORE_SCHEMA.reduce((a, c) => a + c.width, 0);

const pad8 = (n: number) => Math.ceil(n / 8) * 8;

/** The columns in schema order. */
function columnArrays(cols: HitColumns, d: HitDerived): ArrayBufferView[] {
  return [...COLUMN_NAMES.map((k) => cols[k] as ArrayBufferView), ...(Object.keys(DERIVED_TYPES) as DerivedName[]).map((k) => d[DERIVED_OF[k]] as ArrayBufferView)];
}

/** Hits `from`..`to` of `cols` and `d` as an append's payload: each column in schema order, every one at an 8-byte boundary. */
export function packHits(cols: HitColumns, d: HitDerived, from: number, to: number): Uint8Array {
  const n = to - from;
  let size = 0;
  for (const c of CORE_SCHEMA) size += pad8(n * c.width);
  const out = new Uint8Array(size);
  let at = 0;
  const arrays = columnArrays(cols, d);
  CORE_SCHEMA.forEach((c, k) => {
    const a = arrays[k];
    out.set(new Uint8Array(a.buffer, a.byteOffset + from * c.width, n * c.width), at);
    at += pad8(n * c.width);
  });
  return out;
}

/** A page of the core's hits as columns (typed views over the reply, not copies), what was worked out, each hit's index in the core. */
export interface HitPage {
  total: number;
  cols: HitColumns;
  derived: HitDerived;
  index: Uint32Array;
}

/** A `HitStoreRows` reply's buffers as columns (views over `frame`). */
export function unpackRows(frame: ArrayBuffer, payloadAt: number, rows: { total: bigint; rows: bigint; index?: { offset: bigint; length: bigint }; columns: { offset: bigint; length: bigint }[] }): HitPage {
  const n = Number(rows.rows);
  if (rows.columns.length !== CORE_SCHEMA.length) throw new Error(`the core sent ${rows.columns.length} hit columns, ${CORE_SCHEMA.length} expected`);
  const cols = { n } as HitColumns;
  const derived = {} as HitDerived;
  CORE_SCHEMA.forEach((c, k) => {
    const b = rows.columns[k];
    const Ctor = (k < COLUMN_NAMES.length ? COLUMN_TYPES[c.name as keyof typeof COLUMN_TYPES] : DERIVED_TYPES[c.name as DerivedName]) as unknown as Uint8ArrayConstructor;
    if (Number(b.length) !== n * c.width) throw new Error(`hit column ${c.name}: ${b.length} bytes, ${n * c.width} expected`);
    const a = new Ctor(frame, payloadAt + Number(b.offset), n);
    if (k < COLUMN_NAMES.length) (cols as unknown as Record<string, unknown>)[c.name] = a;
    else (derived as unknown as Record<string, unknown>)[DERIVED_OF[c.name as DerivedName]] = a;
  });
  return { total: Number(rows.total), cols, derived, index: view({ frame, payloadAt }, rows.index as never, Uint32Array) };
}

/** The core's answer to an append: the store and the machine's memory. */
export interface CoreHitInfo {
  handle: number;
  rows: number;
  bytes: number;
  total: number;
  available: number;
  reserve: number;
  full: boolean;
}

/** Hits a page of a selection brings (about 37 MB). */
export const PAGE_ROWS = 1 << 19;
/** Bytes of hits an append carries at most (the core's server takes requests of up to 64 MB). */
export const APPEND_BYTES = 16 << 20;

/** A hit store in the core: started by `start`, filled by `append`, asked by `counts` and `select`. */
export class CoreHits {
  handle = 0;
  rows = 0;
  bytes = 0;
  /** The machine's memory as the core last said, and the reserve it keeps free. */
  total = 0;
  available = 0;
  reserve = 0;
  constructor(readonly at: CoreEndpoint) {}

  private info(i: { handle: bigint; rows: bigint; bytes: bigint; totalBytes: bigint; availableBytes: bigint; reserveBytes: bigint; full: boolean }): CoreHitInfo {
    this.handle = Number(i.handle);
    this.rows = Number(i.rows);
    this.bytes = Number(i.bytes);
    this.total = Number(i.totalBytes);
    this.available = Number(i.availableBytes);
    this.reserve = Number(i.reserveBytes);
    return { handle: this.handle, rows: this.rows, bytes: this.bytes, total: this.total, available: this.available, reserve: this.reserve, full: i.full };
  }

  /** A new store (the core drops its last one). Throws when the core has none (an older core): the worker keeps the hits itself then. */
  async start(): Promise<CoreHitInfo> {
    const r = await call(this.at, { case: 'hitStoreAppend', value: { handle: 0n, columns: CORE_SCHEMA, rows: 0n } }, 'hitStoreInfo');
    return this.info(r.body);
  }

  /** Appends hits `from`..`to`; `full` in the answer: the machine's memory is full and they were not kept. */
  async append(cols: HitColumns, d: HitDerived, from: number, to: number): Promise<CoreHitInfo> {
    const payload = packHits(cols, d, from, to);
    const r = await call(this.at, { case: 'hitStoreAppend', value: { handle: BigInt(this.handle), columns: CORE_SCHEMA, rows: BigInt(to - from) } }, 'hitStoreInfo', payload);
    return this.info(r.body);
  }

  /** Per column named, how many hits hold each code. */
  async counts(columns: readonly string[]): Promise<Float64Array[]> {
    const r = await call(this.at, { case: 'hitStoreCount', value: { handle: BigInt(this.handle), columns: [...columns] } }, 'hitStoreCounts');
    return r.body.counts.map((b) => view(r, b, Float64Array));
  }

  /** The hits whose `column` code is one of `codes`, a page (`PAGE_ROWS`) at a time, in store order. */
  async *select(column: string, codes: readonly number[], pageRows = PAGE_ROWS): AsyncGenerator<HitPage> {
    let offset = 0;
    for (;;) {
      const r = await call(this.at, { case: 'hitStoreSelect', value: { handle: BigInt(this.handle), column, codes: [...codes], offset: BigInt(offset), limit: BigInt(pageRows) } }, 'hitStoreRows');
      const page = unpackRows(r.frame, r.payloadAt, r.body);
      yield page;
      offset += page.cols.n;
      if (page.cols.n === 0 || offset >= page.total) return;
    }
  }

  /** Gives the store's memory back. */
  async release(): Promise<void> {
    if (!this.handle) return;
    await call(this.at, { case: 'hitStoreRelease', value: { handle: BigInt(this.handle) } }, 'hitStoreInfo').catch(() => null);
    this.handle = 0;
  }
}

/** Whether a failure says the core does not keep hits (an older core): the worker keeps them itself. */
export function unsupported(e: unknown): boolean {
  return e instanceof NativeError && (e.unsupported || e.code === ErrorCode.IO);
}
